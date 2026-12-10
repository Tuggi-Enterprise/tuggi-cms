/**
 * #1403: the master pack asks for each model by name, and Vertex AI sits behind an environment variable.
 * No call goes to a supplier: `fetch` is a stub. BR-CONTEUDO-004 item 5 (a failed generation writes nothing)
 * is untouched here; this file proves the transport and the model names only.
 *
 * Run: deno test --allow-all --no-check --import-map=_tests/import_map.json _tests/master-pack-models-vertex.test.ts
 */
import { assert, assertEquals } from './assert.ts';
import { COMPOSE_MODELS, generateMasterPack, RETRIEVAL_MODELS } from '../_shared/masterPackGenerator.ts';
import { generatePartnerPack } from '../_shared/partnerPackGenerator.ts';
import { resetGeminiTokenCache, resolveGeminiTarget } from '../_shared/geminiTransport.ts';

const toPem = (der: ArrayBuffer): string => {
  const b64 = btoa(String.fromCharCode(...new Uint8Array(der)));
  return `-----BEGIN PRIVATE KEY-----\n${b64.match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----\n`;
};

const keyPair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true,
  ['sign', 'verify'],
);
const SERVICE_ACCOUNT = JSON.stringify({
  project_id: 'proj-test',
  client_email: 'svc@proj-test.iam.gserviceaccount.com',
  private_key: toPem(await crypto.subtle.exportKey('pkcs8', keyPair.privateKey)),
});

type Call = { url: string; headers: Record<string, string>; body: string };
const realFetch = globalThis.fetch;

/** Stubs fetch: token endpoint, then Gemini answers keyed by the stage (grounded when the body has google_search). */
const stubFetch = (calls: Call[]) => {
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = String(init?.body ?? '');
    calls.push({ url, headers, body });
    if (url.startsWith('https://oauth2.googleapis.com/token')) {
      return Promise.resolve(new Response(JSON.stringify({ access_token: 'tok-1', expires_in: 3600 }), { status: 200 }));
    }
    const retrieval = body.includes('google_search');
    const payload = retrieval
      ? {
        modelVersion: 'served-retrieve',
        candidates: [{
          finishReason: 'STOP',
          content: { parts: [{ text: '[character] An old stone chapel.\n[history] Built in 1750 by local fishermen.' }] },
          groundingMetadata: { webSearchQueries: ['a', 'b'], groundingChunks: [{}, {}, {}] },
        }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20 },
      }
      : {
        modelVersion: 'served-compose',
        candidates: [{
          finishReason: 'STOP',
          content: { parts: [{ text: '<master_description>A chapel by the sea that fishermen raised in 1750.</master_description>\n<master_facts>History|Built in 1750</master_facts>' }] },
        }],
        usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 7 },
      };
    return Promise.resolve(new Response(JSON.stringify(payload), { status: 200 }));
  }) as typeof fetch;
};

const withEnv = async (vars: Record<string, string | undefined>, fn: () => Promise<void>) => {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = Deno.env.get(k);
    if (v === undefined) Deno.env.delete(k); else Deno.env.set(k, v);
  }
  resetGeminiTokenCache();
  try { await fn(); } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of Object.entries(prev)) { if (v === undefined) Deno.env.delete(k); else Deno.env.set(k, v); }
  }
};

const run = () => generateMasterPack('Capela Teste', 'Buzios, RJ, Brasil', 'hint', 'en-us', 'api-key-123');
const modelOf = (url: string) => url.match(/models\/([^:]+):generateContent/)?.[1];

Deno.test('#1403: retrieval asks for a non-lite model by name and compose asks for gemini-3.5-flash-lite', async () => {
  assert(!RETRIEVAL_MODELS.some((m) => m.includes('lite')), 'no lite model in the search stage');
  assertEquals(RETRIEVAL_MODELS[0], 'gemini-3.8-flash');
  assertEquals(COMPOSE_MODELS[0], 'gemini-3.5-flash-lite');
  const calls: Call[] = [];
  await withEnv({ GEMINI_USE_VERTEX: undefined, VERTEX_SERVICE_ACCOUNT_JSON: undefined }, async () => {
    stubFetch(calls);
    await run();
  });
  const models = calls.map((c) => modelOf(c.url));
  assertEquals(models, ['gemini-3.8-flash', 'gemini-3.5-flash-lite']);
  assert(!JSON.stringify(models).includes('2.5'), 'the retired 2.5 family is not asked for');
});

Deno.test('#1403: without the Vertex variable the current API runs, key in the query, no token call', async () => {
  const calls: Call[] = [];
  await withEnv({ GEMINI_USE_VERTEX: undefined, VERTEX_SERVICE_ACCOUNT_JSON: SERVICE_ACCOUNT }, async () => {
    stubFetch(calls);
    await run();
  });
  assert(calls.every((c) => c.url.startsWith('https://generativelanguage.googleapis.com/v1beta/models/')));
  assert(calls.every((c) => c.url.endsWith('?key=api-key-123')));
  assert(calls.every((c) => !('Authorization' in c.headers)));
});

Deno.test('#1403: with the variable and the credential both stages go to Vertex with a bearer token, and generation_meta data comes back', async () => {
  const calls: Call[] = [];
  let result: Awaited<ReturnType<typeof run>> | undefined;
  await withEnv({ GEMINI_USE_VERTEX: 'true', VERTEX_SERVICE_ACCOUNT_JSON: SERVICE_ACCOUNT, VERTEX_LOCATION: undefined }, async () => {
    stubFetch(calls);
    result = await run();
  });
  const gen = calls.filter((c) => !c.url.startsWith('https://oauth2'));
  assertEquals(gen.length, 2);
  for (const c of gen) {
    assert(c.url.startsWith('https://aiplatform.googleapis.com/v1/projects/proj-test/locations/global/publishers/google/models/'), c.url);
    assertEquals(c.headers.Authorization, 'Bearer tok-1');
    assert(!c.url.includes('key='), 'the API key never travels to Vertex');
  }
  assertEquals(calls.filter((c) => c.url.startsWith('https://oauth2')).length, 1, 'token is cached across the two calls');
  assertEquals(result?.servedBy, { retrieve: 'served-retrieve', compose: 'served-compose', via: 'vertex' });
  assertEquals(result?.searchQueryCount, 2);
});

Deno.test('#1403: Vertex on but no credential falls back to the current API', async () => {
  const target = await withTarget({ GEMINI_USE_VERTEX: '1', VERTEX_SERVICE_ACCOUNT_JSON: undefined });
  assertEquals(target.via, 'api');
  const broken = await withTarget({ GEMINI_USE_VERTEX: '1', VERTEX_SERVICE_ACCOUNT_JSON: '{not json' });
  assertEquals(broken.via, 'api');
});

Deno.test('#1403: VERTEX_LOCATION picks the regional host', async () => {
  const calls: Call[] = [];
  await withEnv({ GEMINI_USE_VERTEX: 'true', VERTEX_SERVICE_ACCOUNT_JSON: SERVICE_ACCOUNT, VERTEX_LOCATION: 'us-central1' }, async () => {
    stubFetch(calls);
    const t = await resolveGeminiTarget('gemini-3.8-flash', 'k');
    assert(t.url.startsWith('https://us-central1-aiplatform.googleapis.com/v1/projects/proj-test/locations/us-central1/'), t.url);
  });
});

Deno.test('#1403: the partner story asks for the same compose ladder', async () => {
  const calls: Call[] = [];
  await withEnv({ GEMINI_USE_VERTEX: undefined }, async () => {
    stubFetch(calls);
    await generatePartnerPack({ blocks: [{ question: 'q', answer: 'a' }] } as never, 'en-us', 'k', 25).catch(() => {});
  });
  assertEquals(modelOf(calls[0]?.url ?? ''), COMPOSE_MODELS[0]);
});

async function withTarget(vars: Record<string, string | undefined>) {
  let out!: Awaited<ReturnType<typeof resolveGeminiTarget>>;
  await withEnv(vars, async () => { out = await resolveGeminiTarget('gemini-3.8-flash', 'k'); });
  return out;
}
