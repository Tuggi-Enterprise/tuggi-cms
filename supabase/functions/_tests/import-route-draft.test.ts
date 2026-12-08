/**
 * #1479, BR-ROTA-006 item 2.h: `import-route-draft`, the route draft started from a post, a page, a text or a PDF of
 * the partner (contract `portal-roteiros.md` §13). The user is the token's; the Edge Function refuses before any
 * cost what is its own (`empty`, `too_long`, `unsupported_url`); the claim decides the rest; only `is_new` starts the
 * work; the author of a post is checked before the video is downloaded or the model is called; the text of a place
 * is literal and cut at 500 at its last whole sentence; what only the speech or the screen told is unconfirmed.
 * The database, the scraper, Gemini and Google Places are faked with the fixtures of both networks, a blog, a text and
 * a PDF: no call leaves the process.
 *
 * Run (in supabase/functions): ~/.deno/bin/deno test --allow-all --no-check \
 *   --import-map=_tests/import_map.json _tests/import-route-draft.test.ts
 */
import { assert, assertEquals } from './assert.ts';
import { fetchBodies, fetchCalls, loadHandler, network, request, scenario } from './harness.ts';
import {
  type ClaimArgs,
  type ClaimRow,
  classifySourceUrl,
  cutAtLastSentence,
  ExtractError,
  type ExtractionInput,
  type FinishArgs,
  GEOCODE_OUTCOMES,
  type GeocodeOutcome,
  googleGeocoder,
  handleImportRequest,
  IMPORT_TEXT_MAX_CHARS,
  type ImportJob,
  isOwnArea,
  locatePlaces,
  type MatchPois,
  type MatchRow,
  readCandidates,
  matchBox,
  parseClaimRow,
  PLACES_FIELD_MASK,
  PLACES_SEARCH_TEXT,
  POINT_BOX_HALF_DEG,
  precisionOfTypes,
  type PipelineDeps,
  runRouteImport,
  sha256Hex,
  validateExtraction,
} from '../_shared/route-import.ts';
import {
  apifyFetcher,
  cookieHeader,
  mp4SecondsFromHead,
  openFetcher,
  postFromApifyInstagram,
  postFromApifyTikTok,
  postFromInstagramUrlDirect,
  postFromTikTokPage,
  providerFor,
  type SocialPost,
  SocialFetchError,
} from '../_shared/social-fetch.ts';
import { fetchPageText, geminiExtractor, htmlToText } from '../_shared/route-import-io.ts';

const USER = '11111111-2222-4333-8444-555555555555';
const IMPORT = '3c2a0000-1479-4147-8147-000000001479';
const LIMITS = { dailyImports: 10, videoMaxSeconds: 180, tipMaxChars: 500 };
const fixture = (name: string) => Deno.readTextFileSync(new URL(`./fixtures/route-import/${name}`, import.meta.url));
const fixtureJson = (name: string) => JSON.parse(fixture(name));

const TIKTOK_URL = 'https://www.tiktok.com/@ana_tt/video/7301000000000000001';
// loaded once, before the tests: the module starts the rate limiter's timer
const handler = await loadHandler('import-route-draft');
const tiktokPost = (): SocialPost => postFromTikTokPage(fixture('tiktok-video-page.html'), 'ttwid=1; msToken=2');

// ── the answer at once ─────────────────────────────────────────────────────────────────────────

const claimRow = (over: Partial<ClaimRow> = {}): ClaimRow => ({
  allowed: true, reason: null, state: 'queued', isNew: true, limits: LIMITS, author: { platform: null, handle: null, host: null }, ...over,
});

function handlerFakes(claim: ClaimRow | { error: string | null } = claimRow()) {
  const trail = { claims: [] as ClaimArgs[], jobs: [] as ImportJob[] };
  return {
    trail,
    deps: {
      claim: (_uid: string, a: ClaimArgs) => {
        trail.claims.push(a);
        return Promise.resolve(claim);
      },
      startWork: (job: ImportJob) => trail.jobs.push(job),
    },
  };
}

const bodyOf = (source: Record<string, unknown>, over: Record<string, unknown> = {}) =>
  JSON.stringify({ importId: IMPORT, source, ownContent: true, ...over });

Deno.test('BR-ROTA-006 item 2.h (#1479): a user without a token is 401 before the body is read or anything is claimed', async () => {
  const { deps, trail } = handlerFakes();
  const out = await handleImportRequest(bodyOf({ kind: 'text', text: 'Praia de Geribá' }), null, deps);
  assertEquals(out.status, 401);
  assertEquals(out.body, { error: 'unauthorized' });
  assertEquals(trail.claims.length + trail.jobs.length, 0);
});

Deno.test('#1479: the real function asks auth.getUser for the token and stops at 401 with no claim and no fetch', async () => {
  scenario.user = null;
  const res = await handler(request({ importId: IMPORT, source: { kind: 'text', text: 'Praia de Geribá' }, ownContent: true }));
  assertEquals(res.status, 401);
  assertEquals(scenario.calls, ['auth:getUser']);
  assertEquals(fetchCalls.length, 0);
});

Deno.test('BR-ROTA-006 item 2.h.ii (#1479): without the mark "este conteúdo é meu" the import does not start (400, nothing claimed)', async () => {
  const { deps, trail } = handlerFakes();
  for (const own of [false, undefined, 'true']) {
    const out = await handleImportRequest(bodyOf({ kind: 'text', text: 'Praia de Geribá' }, { ownContent: own }), USER, deps);
    assertEquals(out.status, 400, String(own));
  }
  assertEquals(trail.claims.length, 0);
});

Deno.test('BR-ROTA-006 item 2.h.i (#1479): another network, an empty or too long text and a big PDF are refused before any cost', async () => {
  const { deps, trail } = handlerFakes();
  const cases: Array<[Record<string, unknown>, number, string | undefined]> = [
    [{ kind: 'url', url: 'https://www.youtube.com/watch?v=abc' }, 422, 'unsupported_url'],
    [{ kind: 'url', url: 'https://www.threads.net/@ana/post/1' }, 422, 'unsupported_url'],
    [{ kind: 'url', url: 'https://www.instagram.com/ana.ig/' }, 422, 'unsupported_url'],
    [{ kind: 'url', url: 'https://blog.test/a%2Fb' }, 422, 'unsupported_url'],
    [{ kind: 'url', url: 'https://blog.test/%2e%2e/admin' }, 422, 'unsupported_url'],
    [{ kind: 'url', url: 'http://10.0.0.1/roteiro' }, 422, 'unsupported_url'],
    // security review of #1478, finding 2: what the parser of the database and the fetch would read differently
    [{ kind: 'url', url: 'https://evil.test\\@myblog.test/post' }, 422, 'unsupported_url'],
    [{ kind: 'url', url: 'https://myblog.test/post?next=/../admin' }, 422, 'unsupported_url'],
    [{ kind: 'text', text: '   ' }, 422, 'empty'],
    [{ kind: 'text', text: 'a'.repeat(IMPORT_TEXT_MAX_CHARS + 1) }, 422, 'too_long'],
    [{ kind: 'pdf', pdfBase64: btoa('%PDF-' + 'x'.repeat(4 * 1024 * 1024)) }, 422, 'too_long'],
    [{ kind: 'pdf', pdfBase64: btoa('not a pdf') }, 400, undefined],
    [{ kind: 'text', text: 'ok', url: 'https://blog.test/' }, 400, undefined],
  ];
  for (const [source, status, reason] of cases) {
    const out = await handleImportRequest(bodyOf(source), USER, deps);
    assertEquals(out.status, status, JSON.stringify(source).slice(0, 60));
    assertEquals(out.body.reason, reason);
  }
  assertEquals(trail.claims.length, 0, 'no refusal reached the claim');
  // exactly 20,000 characters is accepted
  const ok = await handleImportRequest(bodyOf({ kind: 'text', text: 'a'.repeat(IMPORT_TEXT_MAX_CHARS) }), USER, deps);
  assertEquals(ok.status, 202);
});

Deno.test('#1479 (security review of #1478): the real function refuses a link with a backslash or a dot segment the claim would refuse, before any claim or fetch', async () => {
  scenario.user = { id: USER, email: 'parceiro@tuggi.app', is_anonymous: false };
  for (const url of ['https://evil.test\\@myblog.test/post', 'https://myblog.test/a?x=/../b', 'https://myblog.test/%2e%2e/admin']) {
    const res = await handler(request({ importId: IMPORT, source: { kind: 'url', url }, ownContent: true }));
    assertEquals(res.status, 422, url);
    assertEquals(await res.json(), { error: 'source_refused', reason: 'unsupported_url' });
    assertEquals(scenario.calls, ['auth:getUser'], 'no claim');
    assertEquals(fetchCalls.length, 0, 'no fetch');
  }
  scenario.user = null;
});

Deno.test('#1479 §13.4: a new import is 202 and starts the work once, with the limits the claim gave and the sha256 of the body', async () => {
  const { deps, trail } = handlerFakes(claimRow({ limits: { dailyImports: 10, videoMaxSeconds: 120, tipMaxChars: 300 } }));
  const raw = bodyOf({ kind: 'url', url: TIKTOK_URL });
  const out = await handleImportRequest(raw, USER, deps);
  assertEquals(out.status, 202);
  assertEquals(out.body, { importId: IMPORT, state: 'queued' });
  assertEquals(trail.claims[0], {
    importId: IMPORT, sourceKind: 'url', sourceUrl: TIKTOK_URL, sourcePlatform: 'tiktok', bodyHash: await sha256Hex(raw),
  });
  assertEquals(trail.jobs.length, 1);
  assertEquals(trail.jobs[0].limits, { dailyImports: 10, videoMaxSeconds: 120, tipMaxChars: 300 });
  assertEquals(trail.jobs[0].userId, USER);
});

Deno.test('#1479 §13.4: is_new false answers 200 with the state and never starts the scraper or the model again', async () => {
  const { deps, trail } = handlerFakes(claimRow({ isNew: false, state: 'reading' }));
  const out = await handleImportRequest(bodyOf({ kind: 'url', url: TIKTOK_URL }), USER, deps);
  assertEquals(out.status, 200);
  assertEquals(out.body, { importId: IMPORT, state: 'reading' });
  assertEquals(trail.jobs.length, 0);
});

Deno.test('BR-ROTA-006 items 1 and 2.h.ii (#1479 §13.4): the claim refusals become the contract answers, and none starts work', async () => {
  const cases: Array<[ClaimRow | { error: string | null }, number, Record<string, unknown>]> = [
    // partner.account_owns_source null: the account registered no network of that platform
    [claimRow({ allowed: false, reason: 'no_network_registered', isNew: false, author: { platform: 'tiktok', handle: 'ana_tt', host: null } }), 422, { error: 'source_refused', reason: 'no_network_registered', platform: 'tiktok', handle: 'ana_tt' }],
    // false: the account has others of that platform and not this one
    [claimRow({ allowed: false, reason: 'author_mismatch', isNew: false, author: { platform: 'tiktok', handle: 'ana_tt', host: null } }), 422, { error: 'source_refused', reason: 'author_mismatch', platform: 'tiktok', handle: 'ana_tt' }],
    [claimRow({ allowed: false, reason: 'not_allowed', isNew: false }), 403, { error: 'not_allowed' }],
    [claimRow({ allowed: false, reason: 'conflict', isNew: false }), 409, { error: 'import_conflict' }],
    // BR-ROTA-006 item 2.h.viii: the number the claim gave, no copy in the Portal
    [claimRow({ allowed: false, reason: 'daily_limit', isNew: false }), 429, { error: 'limit', reason: 'daily_limit', daily_imports: 10 }],
    [{ error: '42883' }, 503, { error: 'unavailable' }],
  ];
  for (const [claim, status, body] of cases) {
    const { deps, trail } = handlerFakes(claim);
    const out = await handleImportRequest(bodyOf({ kind: 'url', url: TIKTOK_URL }), USER, deps);
    assertEquals(out.status, status);
    assertEquals(out.body, body);
    assertEquals(trail.jobs.length, 0);
  }
});

Deno.test('BR-ROTA-006 item 2.h.ii (#1479, spec of the Portal §11.2): the 422 of authorship names the network and the @ or the host the claim compared', async () => {
  const cases: Array<[string, ClaimRow['author'], Record<string, unknown>]> = [
    ['https://www.instagram.com/reel/Chunk8-jurw/', { platform: 'instagram', handle: null, host: null }, { platform: 'instagram', handle: null }],
    [TIKTOK_URL, { platform: 'tiktok', handle: 'ana_tt', host: null }, { platform: 'tiktok', handle: 'ana_tt' }],
    ['https://www.blog.test/paraty', { platform: 'web', handle: null, host: 'blog.test' }, { platform: 'web', host: 'blog.test' }],
  ];
  for (const reason of ['author_mismatch', 'no_network_registered']) {
    for (const [url, author, who] of cases) {
      const claim = claimRow({ allowed: false, reason, isNew: false, author });
      const out = await handleImportRequest(bodyOf({ kind: 'url', url }), USER, handlerFakes(claim).deps);
      assertEquals(out.status, 422);
      assertEquals(out.body, { error: 'source_refused', reason, ...who }, url);
    }
  }
});

Deno.test('#1479: the claim row is read with its three numbers, and a row without them is not trusted', () => {
  const row = parseClaimRow([{ allowed: true, reason: null, state: 'queued', is_new: true, daily_imports: 10, video_max_seconds: 180, tip_max_chars: 500, platform: null, handle: null, host: null }]);
  assertEquals(row, { allowed: true, reason: null, state: 'queued', isNew: true, limits: LIMITS, author: { platform: null, handle: null, host: null } });
  const refused = parseClaimRow([{ allowed: false, reason: 'author_mismatch', state: null, is_new: false, daily_imports: 10, video_max_seconds: 180, tip_max_chars: 500, platform: 'web', handle: null, host: 'blog.test' }]);
  assertEquals(refused?.author, { platform: 'web', handle: null, host: 'blog.test' });
  assertEquals(parseClaimRow([{ allowed: true, is_new: true, daily_imports: 10 }]), null);
});

Deno.test('#1479 C4: the links of each network are told apart, and the URL is the exact href the database keeps', () => {
  assertEquals(classifySourceUrl('https://www.instagram.com/reel/Chunk8-jurw/?igsh=x')?.platform, 'instagram');
  assertEquals(classifySourceUrl('https://www.instagram.com/reel/Chunk8-jurw/?igsh=x#a')?.url, 'https://www.instagram.com/reel/Chunk8-jurw/', 'a post loses its share marks');
  assertEquals(
    classifySourceUrl('https://www.tiktok.com/@ana_tt/video/7301?is_from_webapp=1&sender_device=pc')?.url,
    'https://www.tiktok.com/@ana_tt/video/7301',
  );
  assertEquals(classifySourceUrl('https://instagram.com/p/AbC123')?.platform, 'instagram');
  assertEquals(
    classifySourceUrl('https://www.instagram.com/brabelclub/reel/DPzcT3sjBA9/?igsh=x')?.url,
    'https://www.instagram.com/reel/DPzcT3sjBA9/',
    'a link copied from a profile is the same post, kept without the account',
  );
  assertEquals(classifySourceUrl('https://www.instagram.com/ana.ig/p/AbC123')?.url, 'https://www.instagram.com/p/AbC123');
  assertEquals(classifySourceUrl('https://www.instagram.com/brabelclub/')?.platform, undefined, 'a profile is not a post');
  assertEquals(classifySourceUrl('https://vm.tiktok.com/ZMabc123/')?.platform, 'tiktok');
  assertEquals(classifySourceUrl('https://www.tiktok.com/t/ZTabc/')?.platform, 'tiktok');
  assertEquals(classifySourceUrl('https://www.tiktok.com/@ana_tt')?.platform, undefined);
  assertEquals(classifySourceUrl('https://BLOG.test/a/../paraty')?.url, 'https://blog.test/paraty');
  // a page loses the fragment and the tracking, keeps the query that can be the page, untouched
  assertEquals(classifySourceUrl('https://blog.test/paraty#dia-2')?.url, 'https://blog.test/paraty');
  assertEquals(classifySourceUrl('https://blog.test/?p=123&utm_source=ig&fbclid=x')?.url, 'https://blog.test/?p=123');
  assertEquals(classifySourceUrl('https://blog.test/paraty?utm_content=https%3A%2F%2Fig.test%2Fx')?.url, 'https://blog.test/paraty', 'an encoded slash in a tracking parameter is no reason to refuse');
  assertEquals(classifySourceUrl('https://blog.test/busca?path=/a/b&utm_medium=x')?.url, 'https://blog.test/busca?path=/a/b', 'what stays is not rewritten');
  // what the claim would refuse with 22023 source_url is refused here, before it
  assertEquals(classifySourceUrl('https://blog.test/x?ref=a%2Fb'), null);
  assertEquals(classifySourceUrl('https://blog.test/x?go=/./y'), null);
  assertEquals(classifySourceUrl('https://evil.test\\@myblog.test/post'), null);
  assertEquals(classifySourceUrl('https://medium.com/@ana/%2e%2e/@bia/post'), null);
  assertEquals(classifySourceUrl('https://blog.test:8443/x'), null);
  assertEquals(classifySourceUrl('https://user:pw@blog.test/x'), null);
  assertEquals(classifySourceUrl('ftp://blog.test/x'), null);
});

// ── the background work ────────────────────────────────────────────────────────────────────────

const geminiTikTok = () => fixtureJson('gemini-answer-tiktok.json');

function pipelineFakes(opts: {
  author?: boolean;
  post?: SocialPost;
  postError?: Error;
  probe?: number | null;
  page?: string;
  pageFails?: boolean;
  raw?: unknown;
  extractError?: Error;
} = {}) {
  const trail = {
    states: [] as Array<[string, string | undefined, string | undefined]>,
    finishes: [] as FinishArgs[],
    extracts: [] as ExtractionInput[],
    posts: 0,
    probes: 0,
    pages: 0,
    located: [] as unknown[],
    logs: [] as string[],
  };
  const deps: PipelineDeps = {
    setState: (state, handle, mediaKind) => {
      trail.states.push([state, handle, mediaKind]);
      return Promise.resolve(handle !== undefined && opts.author === false ? 'failed' : state);
    },
    finish: (f) => {
      trail.finishes.push(f);
      return Promise.resolve();
    },
    social: () => ({
      provider: 'open',
      fetchPost: () => {
        trail.posts += 1;
        return opts.postError ? Promise.reject(opts.postError) : Promise.resolve(opts.post ?? tiktokPost());
      },
    }),
    probeSeconds: () => {
      trail.probes += 1;
      return Promise.resolve(opts.probe ?? null);
    },
    fetchPage: () => {
      trail.pages += 1;
      return opts.pageFails ? Promise.reject(new Error('login wall')) : Promise.resolve(opts.page ?? htmlToText(fixture('blog-page.html')));
    },
    extract: (input) => {
      trail.extracts.push(input);
      if (opts.extractError) return Promise.reject(opts.extractError);
      return Promise.resolve({ raw: opts.raw ?? geminiTikTok(), model: 'gemini-3.5-flash-lite', tokensIn: 21000, tokensOut: 1900 });
    },
    locate: (places) => {
      trail.located.push(places);
      return Promise.resolve({ places: places.map((p) => ({ ...p, match: { kind: 'none' } })), skippedArea: 0, geocodeCalls: 2, geocodeOutcomes: noOutcomes() });
    },
    log: (line) => trail.logs.push(line),
  };
  return { deps, trail };
}

const noOutcomes = () => Object.fromEntries(GEOCODE_OUTCOMES.map((o) => [o, 0])) as Record<GeocodeOutcome, number>;
const job = (source: ImportJob['source']): ImportJob => ({ userId: USER, importId: IMPORT, source, limits: LIMITS });
const tiktokJob = () => job({ kind: 'url', url: TIKTOK_URL, platform: 'tiktok' });

Deno.test('BR-ROTA-006 item 2.h.ii (#1479): a post that is not the account\'s stops at the @, before the video is downloaded or the model is called', async () => {
  const { deps, trail } = pipelineFakes({ author: false });
  const outcome = await runRouteImport(tiktokJob(), deps);
  assertEquals(outcome, 'author_mismatch');
  assertEquals(trail.states, [['fetching', undefined, undefined], ['fetching', 'ana_tt', 'video']]);
  assertEquals(trail.probes, 0, 'not even the head of the video');
  assertEquals(trail.extracts.length, 0, 'no model');
  assertEquals(trail.finishes.length, 0, 'the move already wrote failed / author_mismatch');
});

Deno.test('#1479: a post the scraper read without its @ fails as the scraper, never reaches the database without an author', async () => {
  const { deps, trail } = pipelineFakes({ author: true, post: { ...tiktokPost(), handle: '' } });
  assertEquals(await runRouteImport(tiktokJob(), deps), 'failed:scraper');
  assertEquals(trail.states, [['fetching', undefined, undefined]]);
  assertEquals(trail.extracts.length + trail.probes, 0);
});

Deno.test('BR-ROTA-006 item 2.h (#1479 §13.2): a post of the account goes fetching, reading, matching and ready, with its cost', async () => {
  const { deps, trail } = pipelineFakes({ author: true });
  const outcome = await runRouteImport(tiktokJob(), deps);
  assertEquals(outcome, 'ready');
  assertEquals(trail.states.map(([s]) => s), ['fetching', 'fetching', 'reading', 'matching']);
  // security review of #1478, finding 1: the @ of the TikTok link proves nothing, the @ of the scraper goes to the
  // database; spec of the Portal §11.1: the kind of media goes with it, when fetching ends
  assertEquals(trail.states[1], ['fetching', 'ana_tt', 'video']);
  assertEquals(trail.states.slice(2).map(([, h, m]) => [h, m]), [[undefined, undefined], [undefined, undefined]]);
  assertEquals(trail.probes, 0, 'the page told the seconds');
  const f = trail.finishes[0];
  assertEquals(f.state, 'ready');
  assertEquals(f.errorCode, null);
  assertEquals([f.scraperProvider, f.scraperActor, f.scraperCostUsd, f.mediaKind, f.mediaSeconds], ['open', 'open:tiktok', 0, 'video', 62]);
  assertEquals([f.model, f.promptVersion, f.tokensIn, f.tokensOut, f.geocodeCalls], ['gemini-3.5-flash-lite', 'route-import-v2', 21000, 1900, 2]);
  const places = f.result!.places as Array<Record<string, unknown>>;
  assertEquals(places.map((p) => p.name), ['Igreja Matriz', 'Café do Cais', 'Cachoeira do Tobogã']);
  assertEquals(places.map((p) => p.evidence), ['caption', 'caption', 'speech']);
  assertEquals(f.result!.dropped, { invented_name: 1 }, 'Museu do Amanhã is in no source');
  assertEquals(f.result!.text_language, 'pt-br');
  // the log carries no caption, no @ and no link
  for (const line of trail.logs) assert(!/ana_tt|Paraty|tiktok\.com/i.test(line), line);
});

Deno.test('BR-ROTA-006 item 2.h.v (#1479): a video longer than video_max_seconds is refused before the download, by the provider or the file head', async () => {
  const long = { ...tiktokPost(), mediaSeconds: 181 };
  const a = pipelineFakes({ author: true, post: long });
  assertEquals(await runRouteImport(tiktokJob(), a.deps), 'failed:video_too_long');
  assertEquals(a.trail.extracts.length, 0);
  assertEquals(a.trail.finishes[0].mediaSeconds, 181);

  const b = pipelineFakes({ author: true, post: { ...tiktokPost(), mediaSeconds: null }, probe: 240 });
  assertEquals(await runRouteImport(tiktokJob(), b.deps), 'failed:video_too_long');
  assertEquals(b.trail.probes, 1);
  assertEquals(b.trail.extracts.length, 0);

  const c = pipelineFakes({ author: true, post: { ...tiktokPost(), mediaSeconds: 180 } });
  assertEquals(await runRouteImport(tiktokJob(), c.deps), 'ready', '3 minutes exactly passes');
});

Deno.test('#1479 §13.3: a post the provider cannot read finishes failed with the provider code, and nothing is read', async () => {
  for (const code of ['post_unavailable', 'scraper'] as const) {
    const { deps, trail } = pipelineFakes({ postError: new SocialFetchError(code, 'x') });
    assertEquals(await runRouteImport(tiktokJob(), deps), `failed:${code}`);
    assertEquals(trail.finishes[0].errorCode, code);
    assertEquals(trail.finishes[0].scraperProvider, 'open');
    assertEquals(trail.extracts.length, 0);
  }
});

Deno.test('BR-ROTA-006 item 2.h.i (#1479 §13.2): a pasted text skips fetching, every place is evidence text, and nothing is fetched', async () => {
  const text = fixture('pasted-list.txt');
  const raw = {
    title: 'Meu roteiro em Búzios', text_language: 'pt-br', transcript: null, on_screen_text: null,
    places: [
      { name: 'Praia de Geribá', locality: 'Armação dos Búzios', author_text: 'chegue antes das 9h para pegar sombra.', point_type: 'attraction', evidence: 'caption' },
      { name: 'Rua das Pedras', locality: 'Armação dos Búzios', author_text: 'à noite tem música ao vivo', point_type: 'attraction', evidence: 'text' },
      { name: 'Mirante do João Fernandes', locality: 'Armação dos Búzios', author_text: '', point_type: 'attraction', evidence: 'text' },
    ],
  };
  const { deps, trail } = pipelineFakes({ raw });
  assertEquals(await runRouteImport(job({ kind: 'text', text }), deps), 'ready');
  assertEquals(trail.states.map(([s]) => s), ['reading', 'matching']);
  assertEquals(trail.posts + trail.pages, 0);
  const places = trail.finishes[0].result!.places as Array<Record<string, unknown>>;
  assertEquals(places.map((p) => p.evidence), ['text', 'text', 'text']);
  assertEquals(places.map((p) => p.description), ['chegue antes das 9h para pegar sombra.', 'à noite tem música ao vivo', '']);
  assertEquals(trail.finishes[0].scraperProvider, null);
});

Deno.test('BR-ROTA-006 item 2.h.i (#1479): a PDF goes to the model whole, and its passages are checked against the transcript it gave', async () => {
  const pdf = new TextEncoder().encode('%PDF-1.4\n% fixture of #1479\n');
  const raw = {
    title: 'Ouro Preto', text_language: 'pt-br', on_screen_text: null,
    transcript: 'Igreja de São Francisco de Assis: obra de Aleijadinho, abre às 8h.',
    places: [
      { name: 'Igreja de São Francisco de Assis', locality: 'Ouro Preto', author_text: 'obra de Aleijadinho, abre às 8h.', point_type: 'attraction', evidence: 'text' },
      { name: 'Igreja de São Francisco de Assis', locality: 'Ouro Preto', author_text: 'A mais bonita de Minas.', point_type: 'attraction', evidence: 'text' },
    ],
  };
  const { deps, trail } = pipelineFakes({ raw });
  assertEquals(await runRouteImport(job({ kind: 'pdf', bytes: pdf }), deps), 'ready');
  assertEquals(trail.extracts[0].kind, 'pdf');
  const places = trail.finishes[0].result!.places as Array<Record<string, unknown>>;
  assertEquals(places.map((p) => p.description), ['obra de Aleijadinho, abre às 8h.', '']);
  assertEquals(trail.finishes[0].result!.dropped, { not_literal: 1 });
});

Deno.test('BR-ROTA-006 item 2.h.ii (#1479): a blog page of the account is read as text; one that cannot be read is fetch_failed', async () => {
  const raw = {
    title: 'Paraty em um dia', text_language: 'pt-br', transcript: null, on_screen_text: null,
    places: [{ name: 'Igreja Matriz', locality: 'Paraty', author_text: 'Vá cedo, antes das excursões & dos ônibus.', point_type: 'attraction', evidence: 'text' }],
  };
  const ok = pipelineFakes({ raw });
  assertEquals(await runRouteImport(job({ kind: 'url', url: 'https://blog.test/paraty', platform: 'web' }), ok.deps), 'ready');
  assertEquals(ok.trail.pages, 1);
  assertEquals((ok.trail.finishes[0].result!.places as Array<Record<string, unknown>>)[0].description, 'Vá cedo, antes das excursões & dos ônibus.');

  const bad = pipelineFakes({ pageFails: true });
  assertEquals(await runRouteImport(job({ kind: 'url', url: 'https://blog.test/paraty', platform: 'web' }), bad.deps), 'failed:fetch_failed');
  assertEquals(bad.trail.extracts.length, 0);
});

Deno.test('#1479: no place left is no_places; a model failure is its code; a video the model API measured too long is video_too_long', async () => {
  const none = pipelineFakes({ raw: { title: null, text_language: null, places: [{ name: 'Lugar Inventado', author_text: '' }] } });
  assertEquals(await runRouteImport(job({ kind: 'text', text: 'Fui à praia.' }), none.deps), 'failed:no_places');
  const broken = pipelineFakes({ raw: 'not an object' });
  assertEquals(await runRouteImport(job({ kind: 'text', text: 'Fui à praia.' }), broken.deps), 'failed:provider');
  const measured = pipelineFakes({ author: true, post: { ...tiktokPost(), mediaSeconds: null }, extractError: new ExtractError('video_too_long', 200, { in: 0, out: 0 }) });
  assertEquals(await runRouteImport(tiktokJob(), measured.deps), 'failed:video_too_long');
  assertEquals(measured.trail.finishes[0].mediaSeconds, 200);
});

// ── the literal text ───────────────────────────────────────────────────────────────────────────

Deno.test('BR-ROTA-006 item 2.h.iv (#1479): a text past tip_max_chars is cut at the last whole sentence before 500, and marked', () => {
  const sentence = 'Chegue cedo para pegar a melhor luz da manhã sobre a baía. '; // 59 characters
  const long = sentence.repeat(10).trim(); // 589
  const { text, cut } = cutAtLastSentence(long, 500);
  assert(cut);
  assertEquals(Array.from(text).length, 59 * 8 - 1);
  assert(text.endsWith('baía.'));
  // through the validation, with the source holding the whole text
  const v = validateExtraction(
    { title: 'x', text_language: 'pt-br', places: [{ name: 'Baía de Paraty', author_text: long, point_type: 'attraction' }] },
    { sources: [`Baía de Paraty: ${long}`], isPost: false, tipMaxChars: 500 },
  )!;
  assertEquals(v.places[0].description, text);
  assertEquals(v.places[0].description_truncated, true);
  // exactly 500 stays whole
  assertEquals(cutAtLastSentence('a'.repeat(500), 500), { text: 'a'.repeat(500), cut: false });
  // no sentence end before 500: the last blank, never a word in half
  const words = cutAtLastSentence('palavra '.repeat(80), 500);
  assert(words.cut && !words.text.endsWith('palavr'));
  // characters, not UTF-16 units: an emoji counts one, as char_length in the database
  assertEquals(cutAtLastSentence('😀'.repeat(500), 500).cut, false);
});

Deno.test('BR-ROTA-006 item 2.h.iv (#1479): a rewritten passage loses its text and keeps the name; a name in no source drops the place', () => {
  const v = validateExtraction(
    {
      title: 'x', text_language: 'xx-yy',
      places: [
        { name: 'Igreja Matriz', author_text: 'Uma igreja histórica linda.', point_type: 'attraction' },
        { name: 'A Igreja Matriz', author_text: '"vá cedo, antes das excursões."', point_type: 'nonsense', establishment_type: 'cafe' },
        { name: 'Cristo Redentor', author_text: 'vá cedo', point_type: 'attraction' },
      ],
    },
    { sources: ['Igreja Matriz: Vá cedo, antes das excursões'], isPost: false, tipMaxChars: 500 },
  )!;
  assertEquals(v.places.map((p) => [p.name, p.description]), [['Igreja Matriz', ''], ['A Igreja Matriz', '"vá cedo, antes das excursões."']]);
  assertEquals(v.places[1].point_type, 'attraction');
  assertEquals(v.places[1].establishment_type, null);
  assertEquals(v.dropped, { not_literal: 1, invented_name: 1 });
  assertEquals(v.textLanguage, null, 'a language off the list is null, which the database takes');
});

Deno.test('BR-ROTA-008 item 4 (#1479): a name past 60 is cut at a word and marked for the author to shorten', () => {
  const name = 'Restaurante e Pousada Recanto das Flores do Vale Encantado da Serra';
  const v = validateExtraction(
    { places: [{ name, author_text: '', point_type: 'establishment', establishment_type: 'restaurant' }] },
    { sources: [name], isPost: false, tipMaxChars: 500 },
  )!;
  assert(Array.from(v.places[0].name).length <= 60);
  assertEquals(v.places[0].name_truncated, true);
  assertEquals(v.places[0].establishment_type, 'restaurant');
});

// ── where each place is ────────────────────────────────────────────────────────────────────────

const PARATY = { lat: -23.2178, lng: -44.7131, label: 'Paraty', precision: 'city' as const, box: { south: -23.4, north: -22.9, west: -45.0, east: -44.4 } };

Deno.test('BR-ROTA-006 item 2.h.v and vii (#1479): what only the speech told is unconfirmed, and a POI match keeps the database verdict otherwise', async () => {
  const v = validateExtraction(geminiTikTok(), {
    sources: [tiktokPost().caption, geminiTikTok().transcript, geminiTikTok().on_screen_text], isPost: true, tipMaxChars: 500,
  })!;
  const matched: unknown[] = [];
  const out = await locatePlaces(v.places, {
    match: (rows) => {
      matched.push(...rows);
      return Promise.resolve([
        { index: 0, attraction_id: '1f0d0000-0000-4000-8000-000000000001', name: 'Igreja Matriz de N. S. dos Remédios', lat: -23.2185, lng: -44.7143, score: 0.81, confirmed: true },
        { index: 2, attraction_id: '1f0d0000-0000-4000-8000-000000000002', name: 'Cachoeira do Tobogã', lat: -23.17, lng: -44.79, score: 0.9, confirmed: true },
      ]);
    },
    geocoder: {
      place: () => Promise.resolve({ lat: -23.219, lng: -44.7131, label: 'Café do Cais, Paraty', precision: 'poi', box: null }),
      calls: () => 3,
    },
  });
  assertEquals(matched.length, 3, 'one call for all the places Google found');
  const m = out.places.map((p) => p.match as Record<string, unknown>);
  assertEquals([m[0].kind, m[0].confirmed], ['poi', true]);
  assertEquals([m[1].kind, m[1].provider, m[1].confirmed], ['geocoded', 'google', true]);
  assertEquals([m[2].kind, m[2].confirmed], ['poi', false], 'only said in the video');
});

// #1490: the POIs of the Tuggi the editor offers in place of the pin, as core.route_import_match sends them
const candidate = (n: number, score: number) => ({
  attraction_id: `1f0d0000-0000-4000-8000-00000000149${n}`, name: `POI ${n}`, category: 'church', city: 'Paraty',
  latitude: -23.21, longitude: -44.71, image_url: null, has_story: n === 1, score,
});

async function locateParaty(rows: unknown[]) {
  const v = validateExtraction(geminiTikTok(), {
    sources: [tiktokPost().caption, geminiTikTok().transcript, geminiTikTok().on_screen_text], isPost: true, tipMaxChars: 500,
  })!;
  return await locatePlaces(v.places, {
    match: () => Promise.resolve(rows as never),
    // a point Google found as a place: a point of city precision never goes to route_import_match
    geocoder: { place: () => Promise.resolve({ ...PARATY, precision: 'poi' as const }), calls: () => 3 },
  });
}

Deno.test('BR-ROTA-006 item 2.h.ix (#1490): every place carries the candidates of route_import_match, in its order, also a place with no match', async () => {
  const out = await locateParaty([
    { index: 0, attraction_id: candidate(1, 0.81).attraction_id, name: 'POI 1', lat: -23.2185, lng: -44.7143, score: 0.81, confirmed: true,
      candidates: [candidate(1, 0.81), candidate(2, 0.5), candidate(3, 0.3)] },
    { index: 1, candidates: [candidate(4, 0.35), { attraction_id: 'not-a-uuid', latitude: 1, longitude: 1 }, { attraction_id: candidate(5, 0.2).attraction_id }] },
    { index: 2, attraction_id: null, candidates: [] },
  ]);
  const [a, b, c] = out.places;
  assertEquals((a.candidates as Array<{ attraction_id: string }>).map((x) => x.attraction_id), [1, 2, 3].map((n) => candidate(n, 0).attraction_id));
  assertEquals((a.candidates as unknown[])[0], candidate(1, 0.81), 'the nine keys of the contract, as sent');
  assertEquals((a.match as Record<string, unknown>).kind, 'poi');
  assertEquals(b.candidates, [candidate(4, 0.35)], 'an element without a uuid or a position is dropped');
  assertEquals((b.match as Record<string, unknown>).kind, 'geocoded', 'candidates alone are no POI match: the point of Google stays');
  assertEquals((c.match as Record<string, unknown>).kind, 'geocoded', 'a null attraction_id is no POI match');
  assertEquals(c.candidates, []);
});

Deno.test('#1490: before the migration route_import_match sends no candidates, and every place carries []', async () => {
  const out = await locateParaty([
    { index: 0, attraction_id: candidate(1, 0.81).attraction_id, name: 'POI 1', lat: -23.2185, lng: -44.7143, score: 0.81, confirmed: true },
  ]);
  assertEquals(out.places.map((p) => p.candidates), [[], [], []]);
  assertEquals((out.places[0].match as Record<string, unknown>).kind, 'poi', 'the match is read as before');
  assertEquals([readCandidates(undefined), readCandidates(null), readCandidates({})], [[], [], []]);
});

Deno.test('#1490: a failed route_import_match leaves every place with [] and the point Google gave', async () => {
  const out = await locateParaty([]);
  assertEquals(out.places.map((p) => [p.candidates, (p.match as Record<string, unknown>).kind]), [[[], 'geocoded'], [[], 'geocoded'], [[], 'geocoded']]);
});

// #1491: a route of Tuscany written by an agency of Brussels. The text names Brussels only as the departure.
const TUSCANY_TEXT = [
  'Toscane en 5 jours, au départ de Bruxelles.',
  'Jours 1 et 2 à Florence.',
  'Galleria degli Uffizi : réservez vos billets en ligne.',
  'Ponte Vecchio : le plus beau au coucher du soleil.',
  'Duomo : montez à la coupole tôt le matin.',
  'Jour 3 à San Gimignano.',
  'Gelateria Dondoli : la meilleure glace de Toscane.',
].join('\n');
const tuscanyRaw = (area: unknown) => ({
  title: 'Toscane en 5 jours', text_language: 'fr-fr', transcript: null, on_screen_text: null, area,
  places: [
    { name: 'Galleria degli Uffizi', locality: null, author_text: 'réservez vos billets en ligne.', point_type: 'attraction', evidence: 'text' },
    { name: 'Ponte Vecchio', locality: null, author_text: 'le plus beau au coucher du soleil.', point_type: 'attraction', evidence: 'text' },
    { name: 'Duomo', locality: null, author_text: 'montez à la coupole tôt le matin.', point_type: 'attraction', evidence: 'text' },
    { name: 'Gelateria Dondoli', locality: 'San Gimignano', country_code: 'it', author_text: 'la meilleure glace de Toscane.', point_type: 'establishment', establishment_type: 'cafe', evidence: 'text' },
  ],
});
const CITY_HITS: Array<[RegExp, { lat: number; lng: number; label: string; precision: 'city'; box: { south: number; north: number; west: number; east: number } }]> = [
  [/florence|firenze/i, { lat: 43.7698, lng: 11.2556, label: 'Firenze', precision: 'city', box: { south: 43.7258, north: 43.8331, west: 11.1498, east: 11.3404 } }],
  [/gimignano/i, { lat: 43.4677, lng: 11.0432, label: 'San Gimignano', precision: 'city', box: { south: 43.4042, north: 43.5345, west: 10.9373, east: 11.1215 } }],
  [/brux|brussel/i, { lat: 50.8467, lng: 4.3525, label: 'Bruxelles', precision: 'city', box: { south: 50.7963, north: 50.9137, west: 4.3138, east: 4.4370 } }],
];
// the POIs that can be a stop; core.route_import_match only sees those inside the box of each place (its GiST)
const ACERVO = [
  { attraction_id: '1f0d0000-0000-4000-8000-000000001491', name: 'Galleria degli Uffizi', lat: 43.7678, lng: 11.2553 },
  { attraction_id: '1f0d0000-0000-4000-8000-000000001492', name: 'Ponte Vecchio', lat: 43.768, lng: 11.2531 },
  { attraction_id: '1f0d0000-0000-4000-8000-000000001493', name: 'Grand-Place', lat: 50.8467, lng: 4.3524 },
];
type MatchInput = Parameters<MatchPois>[0][number];
const insideBox = (b: { south: number; north: number; west: number; east: number }, lat: number, lng: number) =>
  lat >= b.south && lat <= b.north && lng >= b.west && lng <= b.east;

function tuscanyLocate(trail: { searches: string[]; boxes: MatchInput[] }): PipelineDeps['locate'] {
  return async (places) => {
    const out = await locatePlaces(places, {
      match: (rows) => {
        trail.boxes.push(...rows);
        return Promise.resolve(rows.flatMap((r) => {
          const poi = ACERVO.find((a) => insideBox(r, a.lat, a.lng) && a.name.toLowerCase() === r.name.toLowerCase());
          return poi ? [{ index: r.index, ...poi, score: 1, confirmed: true }] : [];
        }));
      },
      // Google finds a monument it knows as a point, and else answers the city
      geocoder: {
        place: ({ name, city }) => {
          trail.searches.push(`${name}, ${city}`);
          const known = ACERVO.find((a) => a.name === name);
          if (known) return Promise.resolve({ lat: known.lat, lng: known.lng, label: name, precision: 'poi' as const, box: null });
          return Promise.resolve(CITY_HITS.find(([re]) => re.test(city))?.[1] ?? null);
        },
        calls: () => 0,
      },
    });
    return { ...out, geocodeCalls: 0, geocodeOutcomes: noOutcomes() };
  };
}

Deno.test('BR-ROTA-006 item 2.h.vii (#1491): a route of Florence imported by a partner of Brussels is searched in the box of Florence, and the Uffizi and the Ponte Vecchio match', async () => {
  const { deps, trail } = pipelineFakes({ raw: tuscanyRaw({ locality: 'Florence', admin_area: 'Toscane', country_code: 'it' }) });
  const seen = { searches: [] as string[], boxes: [] as MatchInput[] };
  assertEquals(await runRouteImport(job({ kind: 'text', text: TUSCANY_TEXT }), { ...deps, locate: tuscanyLocate(seen) }), 'ready');
  assertEquals(seen.searches, ['Galleria degli Uffizi, Florence', 'Ponte Vecchio, Florence', 'Duomo, Florence', 'Gelateria Dondoli, San Gimignano'],
    'one search per place, with the city of the text; Brussels is never searched');
  assertEquals(seen.boxes.map((r) => r.index), [0, 1], 'the Duomo and the gelateria Google answered as a city go to no match');
  const box = (i: number) => seen.boxes.find((r) => r.index === i)!;
  for (const i of [0, 1]) {
    assert(insideBox(box(i), 43.7698, 11.2556), `place ${i} is searched around Florence`);
    assert(!insideBox(box(i), 50.8467, 4.3525), `place ${i} is not searched around Brussels`);
  }
  const f = trail.finishes[0];
  assertEquals(f.promptVersion, 'route-import-v2');
  const places = f.result!.places as Array<Record<string, unknown>>;
  const m = places.map((p) => p.match as Record<string, unknown>);
  assertEquals([m[0].kind, m[0].attraction_id], ['poi', '1f0d0000-0000-4000-8000-000000001491']);
  assertEquals([m[1].kind, m[1].attraction_id], ['poi', '1f0d0000-0000-4000-8000-000000001492']);
  assertEquals([m[2].precision, m[2].lat, m[2].confirmed], ['city', 43.7698, false], 'the Duomo stays at the point of Florence, unconfirmed');
  assertEquals([m[3].precision, m[3].lat, m[3].confirmed], ['city', 43.4677, false], 'a place in another city keeps its own city');
  assertEquals(places.map((p) => [p.locality, p.country_code]), [['Florence', 'IT'], ['Florence', 'IT'], ['Florence', 'IT'], ['San Gimignano', 'IT']]);
});

Deno.test('BR-ROTA-006 item 2.h.vii (#1491): with no city in the source a place gets no box and no position, never a city that is not in it', async () => {
  const { deps, trail } = pipelineFakes({ raw: tuscanyRaw(null) });
  const seen = { searches: [] as string[], boxes: [] as MatchInput[] };
  assertEquals(await runRouteImport(job({ kind: 'text', text: TUSCANY_TEXT }), { ...deps, locate: tuscanyLocate(seen) }), 'ready');
  assertEquals(seen.searches, ['Gelateria Dondoli, San Gimignano']);
  assertEquals(seen.boxes.map((r) => r.index), [], 'San Gimignano came back as a city, so nothing goes to route_import_match');
  const places = trail.finishes[0].result!.places as Array<Record<string, unknown>>;
  assertEquals(places.slice(0, 3).map((p) => [p.locality, (p.match as Record<string, unknown>).kind]), [[null, 'none'], [null, 'none'], [null, 'none']]);
});

Deno.test('#1479 §13.7: the box sent to route_import_match is never over 1 degree per side, nor under the point with its least half side', () => {
  const big = matchBox({ ...PARATY, box: { south: -25, north: -20, west: -48, east: -42 } });
  assert(big.north - big.south <= 1 && big.east - big.west <= 1);
  const point = matchBox({ ...PARATY, box: null });
  assertEquals([point.south, point.west, point.north, point.east], [PARATY.lat - POINT_BOX_HALF_DEG, PARATY.lng - POINT_BOX_HALF_DEG, PARATY.lat + POINT_BOX_HALF_DEG, PARATY.lng + POINT_BOX_HALF_DEG]);
  const monument = matchBox({ ...PARATY, box: { south: -23.219, north: -23.2166, west: -44.7143, east: -44.7119 } });
  assertEquals(monument, point, 'the viewport of a monument is widened to the point box');
  const { south, west, north, east } = PARATY.box;
  assertEquals(matchBox(PARATY), { south, west, north, east }, 'a city viewport is kept as it came');
});

// #1479, measured in production 2026-12-08: Nominatim refuses (403) every request from the Supabase Edge, and no
// imported place ever got a position. Google Places API (New), Text Search, finds the place now, one billed search
// per place and none for a city (operator, 2026-12-08). The fake answers like the real one: a monument as
// `tourist_attraction`, a city as `locality` with its viewport, and nothing for a name it does not know.
const LUX_TEXT = [
  'Luxemburgo em um dia.',
  'Casemates du Bock: chegue cedo, antes dos grupos.',
  'Palais Grand-Ducal: veja a troca da guarda.',
  'Cidade Alta: suba a pé pelo Chemin de la Corniche.',
].join('\n');
const luxPlace = (name: string, author_text: string, locality = 'Luxembourg City', country_code = 'lu') =>
  ({ name, locality, country_code, author_text, point_type: 'attraction', evidence: 'text' });
const luxRaw = () => ({
  title: 'Luxemburgo em um dia', text_language: 'pt-br', transcript: null, on_screen_text: null,
  area: { locality: 'Luxembourg City', admin_area: null, country_code: 'lu' },
  places: [
    luxPlace('Casemates du Bock', 'chegue cedo, antes dos grupos.'),
    luxPlace('Palais Grand-Ducal', 'veja a troca da guarda.'),
    luxPlace('Cidade Alta', 'suba a pé pelo Chemin de la Corniche.'),
  ],
});
// The route of the operator's test, 2026-12-08: ten places, the city itself, the country by its Portuguese name, and
// a neighbour country the model wrote as its own city.
const LUX13_PLACES: Array<[string, string, string?, string?]> = [
  ['Casemates du Bock', 'chegue cedo, antes dos grupos.'],
  ['Palais Grand-Ducal', 'veja a troca da guarda.'],
  ['Cidade Alta', 'suba a pé pelo Chemin de la Corniche.'],
  ['Pont Adolphe', 'a melhor foto do vale.'],
  ['Cathédrale Notre-Dame', 'entrada livre.'],
  ['Place Guillaume II', 'feira aos sábados.'],
  ['Chemin de la Corniche', 'o balcão mais bonito da Europa.'],
  ['Grund', 'desça de elevador.'],
  ['Musée National', 'fecha às segundas.'],
  ['Philharmonie', 'veja a agenda antes.'],
  ['Luxembourg City', 'comece pelo centro.'],
  ['Luxemburgo', 'o país inteiro cabe num fim de semana.', 'Luxemburgo'],
  ['Alemanha', 'a fronteira fica a meia hora.', 'Alemanha', 'de'],
];
const LUX13_TEXT = ['Luxemburgo em um dia.', ...LUX13_PLACES.map(([n, t]) => `${n}: ${t}`)].join('\n');
const lux13Raw = () => ({
  ...luxRaw(),
  places: LUX13_PLACES.map(([n, t, locality, cc]) => luxPlace(n, t, locality, cc)),
});
const TEST_KEY = 'test-google-places-key';
const LUX_CITY = {
  id: 'ChIJRyEmyFJOlUcRVKqtF_vrxGg', displayName: { text: 'Luxembourg', languageCode: 'en' },
  formattedAddress: 'Luxembourg', location: { latitude: 49.6112768, longitude: 6.129799 },
  viewport: { low: { latitude: 49.5609875, longitude: 6.06917 }, high: { latitude: 49.6548682, longitude: 6.2036491 } },
  types: ['locality', 'political'],
};
const LUX_POIS: Record<string, Record<string, unknown>> = {
  'Casemates du Bock': {
    id: 'ChIJcasemates', displayName: { text: 'Casemates du Bock' }, formattedAddress: 'Montée de Clausen, 1343 Luxembourg',
    location: { latitude: 49.6116, longitude: 6.1372 }, types: ['tourist_attraction', 'historical_landmark', 'point_of_interest', 'establishment'],
  },
  'Palais Grand-Ducal': {
    id: 'ChIJpalais', displayName: { text: 'Palais Grand-Ducal' }, formattedAddress: '17 Rue du Marché-aux-Herbes, 1728 Luxembourg',
    location: { latitude: 49.6105, longitude: 6.1324 }, types: ['tourist_attraction', 'point_of_interest', 'establishment'],
    viewport: { low: { latitude: 49.6092, longitude: 6.1311 }, high: { latitude: 49.6118, longitude: 6.1337 } },
  },
};
// the POI of the Tuggi for the palace, a few metres from the point of Google
const TUGGI_PALAIS = { attraction_id: '1f0d0000-0000-4000-8000-000000001479', name: 'Palácio Grão-Ducal', lat: 49.6103, lng: 6.1318 };

interface GoogleAsk { url: string; headers: Headers; body: Record<string, unknown> }

/** A Places Text Search that answers like the real one, or refuses everything with `status` and `reason`. */
function luxGoogle(opts: { status?: number; reason?: string } = {}) {
  const asks: GoogleAsk[] = [];
  const fetchFn = ((url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    asks.push({ url, headers: new Headers(init.headers), body });
    if (opts.status) {
      const details = opts.reason ? [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: opts.reason }] : [];
      return Promise.resolve(Response.json({ error: { code: opts.status, message: 'Places API (New) has not been used', status: 'PERMISSION_DENIED', details } }, { status: opts.status }));
    }
    const q = String(body.textQuery);
    if (/^(Luxembourg City|Luxemburgo|Alemanha)(, |$)/.test(q)) return Promise.resolve(Response.json({ places: [LUX_CITY] }));
    const poi = Object.entries(LUX_POIS).find(([name]) => q === `${name}, Luxembourg City`);
    return Promise.resolve(Response.json(poi ? { places: [poi[1]] } : {}));
  }) as typeof fetch;
  return { fetchFn, asks };
}

/** `route_import_match` over the acervo: a POI that can be a stop inside the box of a place, by its name in Google. */
const luxMatch = (rows: MatchInput[]) =>
  rows.flatMap((r) => (r.name === 'Palais Grand-Ducal' && insideBox(r, TUGGI_PALAIS.lat, TUGGI_PALAIS.lng)
    ? [{ index: r.index, ...TUGGI_PALAIS, score: 0.92, confirmed: true }]
    : []));

function luxLocate(
  fetchFn: typeof fetch,
  trail: { boxes: MatchInput[]; logs: string[]; matchCalls?: number },
  opts: { apiKey?: string; deadlineMs?: number; match?: (rows: MatchInput[]) => MatchRow[] } = {},
): PipelineDeps['locate'] {
  const now = Date.parse('2026-12-08T10:00:00Z');
  return async (places) => {
    const geocoder = googleGeocoder({
      apiKey: opts.apiKey ?? TEST_KEY,
      fetch: fetchFn,
      now: () => now,
      deadline: now + (opts.deadlineMs ?? 45_000),
      log: (line) => trail.logs.push(line),
    });
    const out = await locatePlaces(places, {
      geocoder,
      match: (rows) => {
        trail.matchCalls = (trail.matchCalls ?? 0) + 1;
        trail.boxes.push(...rows);
        return Promise.resolve(opts.match ? opts.match(rows) : []);
      },
    });
    return { ...out, geocodeCalls: geocoder.calls(), geocodeOutcomes: geocoder.outcomes() };
  };
}

const matchesOf = (trail: { finishes: FinishArgs[] }) =>
  (trail.finishes[0].result!.places as Array<Record<string, unknown>>).map((p) => p.match as Record<string, unknown>);

Deno.test('BR-ROTA-006 item 2.h.vii (#1479): each place is one Google search by name and city in its country, with no search for the city, and a monument becomes a geocoded point of poi precision', async () => {
  const { deps, trail } = pipelineFakes({ raw: luxRaw() });
  const google = luxGoogle();
  const seen = { boxes: [] as MatchInput[], logs: trail.logs };
  assertEquals(await runRouteImport(job({ kind: 'text', text: LUX_TEXT }), { ...deps, locate: luxLocate(google.fetchFn, seen) }), 'ready');
  assertEquals(google.asks.map((a) => a.body), [
    { textQuery: 'Casemates du Bock, Luxembourg City', regionCode: 'LU', pageSize: 1 },
    { textQuery: 'Palais Grand-Ducal, Luxembourg City', regionCode: 'LU', pageSize: 1 },
    { textQuery: 'Cidade Alta, Luxembourg City', regionCode: 'LU', pageSize: 1 },
  ], 'no city search, no location bias');
  assertEquals(seen.boxes.map((r) => r.index), [0, 1], 'only the places Google found go to route_import_match');
  const casemates = matchBox({ lat: 49.6116, lng: 6.1372, label: null, precision: 'poi', box: null });
  assertEquals(seen.boxes[0], { index: 0, name: 'Casemates du Bock', ...casemates }, 'the box is around the point Google gave');
  const m = matchesOf(trail);
  assertEquals(m[0], {
    kind: 'geocoded', lat: 49.6116, lng: 6.1372, precision: 'poi', provider: 'google',
    label: 'Montée de Clausen, 1343 Luxembourg', confirmed: true,
  });
  assertEquals(m.map((x) => [x.kind, x.precision, x.confirmed]), [['geocoded', 'poi', true], ['geocoded', 'poi', true], ['none', undefined, undefined]]);
  assertEquals(trail.finishes[0].geocodeCalls, 3);
  const ready = trail.logs.find((l) => l.includes('outcome=ready'))!;
  assert(ready.includes('geo=hit:2,empty:1,skip_no_key:0,skip_deadline:0,http_error:0,fetch_error:0,skipped_area:0'), ready);
});

Deno.test('BR-ROTA-006 item 2.h.vii (#1479): Luxembourg with 13 places costs at most 10 Google searches, the city and the countries are never searched, and route_import_match runs once', async () => {
  const { deps, trail } = pipelineFakes({ raw: lux13Raw() });
  const google = luxGoogle();
  const seen = { boxes: [] as MatchInput[], logs: trail.logs, matchCalls: 0 };
  assertEquals(await runRouteImport(job({ kind: 'text', text: LUX13_TEXT }), { ...deps, locate: luxLocate(google.fetchFn, seen, { match: luxMatch }) }), 'ready');
  assert(google.asks.length <= 10, `${google.asks.length} searches`);
  assertEquals(google.asks.map((a) => a.body.textQuery), LUX13_PLACES.slice(0, 10).map(([n]) => `${n}, Luxembourg City`));
  assert(!google.asks.some((a) => /^(Luxembourg City|Luxemburgo|Alemanha)(,|$)/.test(String(a.body.textQuery))), 'no city nor country searched');
  assertEquals(seen.matchCalls, 1, 'one route_import_match for every place found');
  const places = trail.finishes[0].result!.places as Array<Record<string, unknown>>;
  const m = places.map((p) => p.match as Record<string, unknown>);
  assertEquals(m.slice(10), [{ kind: 'none' }, { kind: 'none' }, { kind: 'none' }], 'the city and the countries stay in the panel for the author to drop');
  assertEquals(places.slice(10).map((p) => p.candidates), [[], [], []]);
  assertEquals(trail.finishes[0].geocodeCalls, 10);
  const ready = trail.logs.find((l) => l.includes('outcome=ready'))!;
  assert(ready.includes('geo=hit:2,empty:8,skip_no_key:0,skip_deadline:0,http_error:0,fetch_error:0,skipped_area:3'), ready);
});

Deno.test('BR-ROTA-006 item 2.h.vii (#1479): a place Google found and the Tuggi has inside its box is the POI of the Tuggi, at the position of the Tuggi', async () => {
  const { deps, trail } = pipelineFakes({ raw: luxRaw() });
  const google = luxGoogle();
  const seen = { boxes: [] as MatchInput[], logs: trail.logs, matchCalls: 0 };
  assertEquals(await runRouteImport(job({ kind: 'text', text: LUX_TEXT }), { ...deps, locate: luxLocate(google.fetchFn, seen, { match: luxMatch }) }), 'ready');
  const palais = seen.boxes.find((r) => r.index === 1)!;
  assert(insideBox(palais, 49.6105, 6.1324) && insideBox(palais, TUGGI_PALAIS.lat, TUGGI_PALAIS.lng), 'the box holds the point of Google and the POI of the Tuggi');
  assert(palais.north - palais.south >= 2 * POINT_BOX_HALF_DEG - 1e-9, 'the viewport of the palace is widened to the point box');
  const m = matchesOf(trail);
  assertEquals(m[1], {
    kind: 'poi', attraction_id: TUGGI_PALAIS.attraction_id, name: TUGGI_PALAIS.name,
    lat: TUGGI_PALAIS.lat, lng: TUGGI_PALAIS.lng, score: 0.92, confirmed: true,
  });
  assertEquals([m[0].kind, m[2].kind], ['geocoded', 'none']);
});

Deno.test('BR-ROTA-006 item 2.h.vii (#1479): a place named as its own city or region is not searched; a different name, or a city in another language, still is', () => {
  const at = (name: string, locality: string | null, admin_area: string | null = null) => isOwnArea({ name, locality, admin_area });
  assertEquals(
    [at('Paris', 'Paris'), at('PARIS', 'paris'), at('São Paulo', 'Sao Paulo'), at('Luxembourg-City', 'Luxembourg City'), at('Toscana', 'Firenze', 'Toscana')],
    [true, true, true, true, true],
  );
  assertEquals([at('Museu de Paris', 'Paris'), at('Bruxelas', 'Brussels'), at('Alemanha', null)], [false, false, false],
    'only an equal folded name counts; no list of countries is guessed');
});

Deno.test('BR-ROTA-006 item 2.h.vii (#1479): a Google result of type locality is a point of city precision and is never confirmed', async () => {
  const fetchFn = (() => Promise.resolve(Response.json({ places: [LUX_CITY] }))) as typeof fetch;
  const { deps, trail } = pipelineFakes({ raw: luxRaw() });
  const seen = { boxes: [] as MatchInput[], logs: trail.logs };
  assertEquals(await runRouteImport(job({ kind: 'text', text: LUX_TEXT }), { ...deps, locate: luxLocate(fetchFn, seen) }), 'ready');
  const m = matchesOf(trail);
  assert(m.every((x) => x.kind === 'geocoded' && x.precision === 'city' && x.confirmed === false && x.provider === 'google'), JSON.stringify(m));
  assertEquals(seen.boxes, [], 'a point of city precision never goes to route_import_match');
});

// Import 933296e8, measured in production 2026-12-08: in a route of Luxembourg, "Bruxelas" came back from Google as
// the city of Brussels; the box of that city went to route_import_match, which matched the POI "Bourse - Beurs"
// with confirmed true, and a stop in Brussels entered the draft on its own.
Deno.test('BR-ROTA-006 item 2.h.vii (#1479, import 933296e8): a place Google answers as a locality stays geocoded city in the panel, never goes to route_import_match, and is no stop', async () => {
  const BRUSSELS = {
    id: 'ChIJZ2jHc-2kw0cRpwJzeGY6i8E', displayName: { text: 'Brussels', languageCode: 'en' }, formattedAddress: 'Brussels, Belgium',
    location: { latitude: 50.8476424, longitude: 4.3571696 },
    viewport: { low: { latitude: 50.7963, longitude: 4.3138 }, high: { latitude: 50.9137, longitude: 4.437 } },
    types: ['locality', 'political'],
  };
  const google = luxGoogle();
  const fetchFn = ((url: string, init: RequestInit) => String(JSON.parse(String(init.body)).textQuery).startsWith('Bruxelas, ')
    ? Promise.resolve(Response.json({ places: [BRUSSELS] }))
    : google.fetchFn(url, init)) as typeof fetch;
  const BOURSE = { attraction_id: '1f0d0000-0000-4000-8000-000000009332', name: 'Bourse - Beurs', lat: 50.848, lng: 4.3497 };
  // the database as it answered in production: anything inside the box of Brussels named like it is the Bourse
  const matchLikeProduction = (rows: MatchInput[]) => [
    ...luxMatch(rows),
    ...rows.filter((r) => insideBox(r, BOURSE.lat, BOURSE.lng)).map((r) => ({
      index: r.index, ...BOURSE, score: 0.76, confirmed: true,
      candidates: [{ ...candidate(1, 0.76), attraction_id: BOURSE.attraction_id, name: BOURSE.name, latitude: BOURSE.lat, longitude: BOURSE.lng }],
    })),
  ];
  const raw = { ...luxRaw(), places: [...luxRaw().places, luxPlace('Bruxelas', 'vale um bate e volta de trem.', 'Brussels', 'be')] };
  const { deps, trail } = pipelineFakes({ raw });
  const seen = { boxes: [] as MatchInput[], logs: trail.logs, matchCalls: 0 };
  const text = `${LUX_TEXT}\nBruxelas: vale um bate e volta de trem.`;
  assertEquals(await runRouteImport(job({ kind: 'text', text }), { ...deps, locate: luxLocate(fetchFn, seen, { match: matchLikeProduction }) }), 'ready');
  assertEquals(seen.matchCalls, 1, 'the palace still goes to route_import_match');
  assertEquals(seen.boxes.map((r) => r.name), ['Casemates du Bock', 'Palais Grand-Ducal'], 'Bruxelas is not sent to the match');
  const places = trail.finishes[0].result!.places as Array<Record<string, unknown>>;
  const bxl = places.find((p) => p.name === 'Bruxelas')!;
  assertEquals(bxl.match, {
    kind: 'geocoded', lat: 50.8476424, lng: 4.3571696, precision: 'city', provider: 'google', label: 'Brussels, Belgium', confirmed: false,
  });
  assertEquals(bxl.candidates, []);
  assertEquals(places.filter((p) => (p.match as Record<string, unknown>).confirmed === true).map((p) => p.name), ['Casemates du Bock', 'Palais Grand-Ducal'],
    'only what Google found as a place enters the draft on its own');
});

Deno.test('BR-ROTA-006 item 2.h.vii (#1479): the types of a Google place map to the precision of the import, and an area wins over everything', () => {
  assertEquals(
    [
      ['locality', 'political'],
      ['administrative_area_level_2', 'political'],
      ['country', 'political'],
      ['sublocality_level_1', 'sublocality', 'political'],
      ['neighborhood', 'political'],
      ['route'],
      ['street_address'],
      ['premise'],
      ['premise', 'point_of_interest', 'establishment'],
      ['tourist_attraction', 'point_of_interest', 'establishment'],
      ['restaurant', 'food', 'establishment'],
      ['natural_feature'],
      [],
      'nonsense',
    ].map(precisionOfTypes),
    ['city', 'city', 'city', 'city', 'city', 'street', 'street', 'street', 'poi', 'poi', 'poi', 'poi', 'poi', 'poi'],
  );
});

Deno.test('#1479: a request Google refuses is logged with its status and the reason, never the text, and the place stays with no position', async () => {
  const { deps, trail } = pipelineFakes({ raw: luxRaw() });
  const google = luxGoogle({ status: 403, reason: 'SERVICE_DISABLED' });
  const seen = { boxes: [] as MatchInput[], logs: trail.logs };
  assertEquals(await runRouteImport(job({ kind: 'text', text: LUX_TEXT }), { ...deps, locate: luxLocate(google.fetchFn, seen) }), 'ready');
  assertEquals(trail.logs.filter((l) => l.startsWith('geocode_http')), [
    'geocode_http status=403 reason=SERVICE_DISABLED',
    'geocode_http status=403 reason=SERVICE_DISABLED',
    'geocode_http status=403 reason=SERVICE_DISABLED',
  ]);
  assert(!trail.logs.some((l) => /casemates|palais|luxembourg|has not been used/i.test(l)), 'no place, city nor message of the provider in the log');
  assertEquals(matchesOf(trail).map((x) => x.kind), ['none', 'none', 'none']);
  const ready = trail.logs.find((l) => l.includes('outcome=ready'))!;
  assert(ready.includes('hit:0,empty:0,skip_no_key:0,skip_deadline:0,http_error:3,fetch_error:0'), ready);
});

Deno.test('#1479: the key goes in the X-Goog-Api-Key header and never in the URL nor in a log, with the field mask of Text Search Pro', async () => {
  const { deps, trail } = pipelineFakes({ raw: luxRaw() });
  const google = luxGoogle();
  const seen = { boxes: [] as MatchInput[], logs: trail.logs };
  assertEquals(await runRouteImport(job({ kind: 'text', text: LUX_TEXT }), { ...deps, locate: luxLocate(google.fetchFn, seen) }), 'ready');
  assertEquals(google.asks.length, 3);
  for (const a of google.asks) {
    assertEquals(a.url, PLACES_SEARCH_TEXT);
    assert(!a.url.includes(TEST_KEY) && !a.url.includes('?'), 'no key nor query string in the URL');
    assertEquals(a.headers.get('X-Goog-Api-Key'), TEST_KEY);
    assertEquals(a.headers.get('X-Goog-FieldMask'), 'places.id,places.displayName,places.formattedAddress,places.location,places.viewport,places.types');
    assert(!JSON.stringify(a.body).includes(TEST_KEY), 'no key in the body');
  }
  assertEquals(PLACES_FIELD_MASK, 'places.id,places.displayName,places.formattedAddress,places.location,places.viewport,places.types');
  assert(!/rating|openingHours|photos|websiteUri|priceLevel|reviews/.test(PLACES_FIELD_MASK), 'no field of the Enterprise SKU');
  assert(!trail.logs.some((l) => l.includes(TEST_KEY)), 'no key in the log');
});

Deno.test('#1479: nothing of Google is written to core.geocode_search_cache, and no slot of the Nominatim queue is taken', () => {
  const source = Deno.readTextFileSync(new URL('../import-route-draft/index.ts', import.meta.url));
  for (const word of ['geocode_search_cache', 'geocode_take_slot', 'nominatim', '.upsert(', '.insert(']) {
    assert(!source.toLowerCase().includes(word), `index.ts does not reach ${word}`);
  }
});

Deno.test('#1479: no key, a thrown request and a spent budget are told apart in the count, and none of them breaks the import', async () => {
  const thrower = (() => Promise.reject(new TypeError('network'))) as typeof fetch;
  for (const [opts, fetchFn, expected] of [
    [{ apiKey: '' }, luxGoogle().fetchFn, 'hit:0,empty:0,skip_no_key:3,skip_deadline:0,http_error:0,fetch_error:0'],
    [{}, thrower, 'hit:0,empty:0,skip_no_key:0,skip_deadline:0,http_error:0,fetch_error:3'],
    [{ deadlineMs: 0 }, luxGoogle().fetchFn, 'hit:0,empty:0,skip_no_key:0,skip_deadline:3,http_error:0,fetch_error:0'],
  ] as const) {
    const { deps, trail } = pipelineFakes({ raw: luxRaw() });
    const seen = { boxes: [] as MatchInput[], logs: trail.logs };
    assertEquals(await runRouteImport(job({ kind: 'text', text: LUX_TEXT }), { ...deps, locate: luxLocate(fetchFn, seen, opts) }), 'ready');
    const ready = trail.logs.find((l) => l.includes('outcome=ready'))!;
    assert(ready.includes(expected), ready);
    assertEquals(matchesOf(trail).map((x) => x.kind), ['none', 'none', 'none']);
  }
});

// ── the readers, on the fixtures of each network ───────────────────────────────────────────────

Deno.test('#1479: the TikTok page gives the @ in lower case, the caption, the seconds and the cookies the video asks', () => {
  const post = tiktokPost();
  assertEquals([post.handle, post.mediaKind, post.mediaSeconds, post.actor], ['ana_tt', 'video', 62, 'open:tiktok']);
  assert(post.caption.startsWith('Paraty em um dia'));
  assertEquals(post.video!.headers.Cookie, 'ttwid=1; msToken=2');
  let code = '';
  try {
    postFromTikTokPage(fixture('tiktok-video-page-gone.html'), '');
  } catch (err) {
    code = (err as SocialFetchError).code;
  }
  assertEquals(code, 'post_unavailable');
  const res = new Response('', { headers: [['set-cookie', 'ttwid=1%7Cx; Path=/; HttpOnly'], ['set-cookie', 'msToken=abc; Secure']] });
  assertEquals(cookieHeader(res), 'ttwid=1%7Cx; msToken=abc');
});

Deno.test('#1479: the open TikTok reader follows the short link and reads the page it lands on', async () => {
  const seen: Array<{ url: string; redirect?: string }> = [];
  const fetcher = openFetcher({
    fetch: ((url: string, init?: RequestInit) => {
      seen.push({ url, redirect: init?.redirect });
      return Promise.resolve(new Response(fixture('tiktok-video-page.html'), { headers: { 'set-cookie': 'ttwid=9; Path=/' } }));
    }) as typeof fetch,
    instagramGetUrl: () => Promise.reject(new Error('not used')),
  });
  const post = await fetcher.fetchPost('https://vm.tiktok.com/ZMabc123/', 'tiktok');
  assertEquals(seen, [{ url: 'https://vm.tiktok.com/ZMabc123/', redirect: 'follow' }]);
  assertEquals([post.handle, post.video!.headers.Cookie], ['ana_tt', 'ttwid=9']);
});

Deno.test('#1479: instagram-url-direct answers a reel, a carousel and a photo; its login wall is the scraper failing', async () => {
  const reel = postFromInstagramUrlDirect(fixtureJson('instagram-url-direct-reel.json'));
  assertEquals([reel.handle, reel.mediaKind, reel.mediaSeconds, reel.video!.url], ['ana.ig', 'video', null, 'https://scontent.cdninstagram.test/v/reel.mp4']);
  const carousel = postFromInstagramUrlDirect(fixtureJson('instagram-url-direct-carousel.json'));
  assertEquals([carousel.mediaKind, carousel.images.map((i) => i.url.split('/').pop())], ['carousel', ['1.jpg', '2.jpg', '3.jpg']]);
  const photo = postFromInstagramUrlDirect(fixtureJson('instagram-url-direct-photo.json'));
  assertEquals([photo.mediaKind, photo.images.length, photo.video], ['image', 1, null]);

  const wall = openFetcher({
    fetch: (() => Promise.reject(new Error('not used'))) as typeof fetch,
    instagramGetUrl: () => Promise.reject(new Error('Failed instagram request: Request failed with status code 401')),
  });
  const gone = openFetcher({
    fetch: (() => Promise.reject(new Error('not used'))) as typeof fetch,
    instagramGetUrl: () => Promise.reject(new Error('Failed instagram request: Only posts/reels supported, check if your link is valid.')),
  });
  for (const [f, code] of [[wall, 'scraper'], [gone, 'post_unavailable']] as const) {
    let got = '';
    await f.fetchPost('https://www.instagram.com/p/AbC123/', 'instagram').catch((e) => (got = e.code));
    assertEquals(got, code);
  }
});

Deno.test('#1479: the Apify reserve runs the actor, reads its dataset and its real cost, and never puts the token in a URL', async () => {
  const urls: string[] = [];
  const auths: string[] = [];
  const fetcher = apifyFetcher({
    token: 'apify-test-token',
    fetch: ((url: string, init?: RequestInit) => {
      urls.push(url);
      auths.push(String((init?.headers as Record<string, string>)?.Authorization));
      if (url.includes('/runs?')) {
        return Promise.resolve(Response.json({ data: { id: 'run1', status: 'SUCCEEDED', defaultDatasetId: 'ds1', usageTotalUsd: 0.006 } }));
      }
      return Promise.resolve(Response.json(fixtureJson('apify-tiktok-video.json')));
    }) as typeof fetch,
  });
  const post = await fetcher.fetchPost(TIKTOK_URL, 'tiktok');
  assertEquals(urls[0], 'https://api.apify.com/v2/actors/clockworks~tiktok-scraper/runs?waitForFinish=60&maxItems=1');
  assertEquals(urls[1], 'https://api.apify.com/v2/datasets/ds1/items?clean=true&limit=1');
  assert(urls.every((u) => !u.includes('apify-test-token')));
  assertEquals(auths, ['Bearer apify-test-token', 'Bearer apify-test-token']);
  assertEquals([post.handle, post.mediaSeconds, post.costUsd, post.provider, post.actor], ['ana_tt', 62, 0.006, 'apify', 'clockworks/tiktok-scraper']);
  assertEquals(post.video!.headers.Authorization, 'Bearer apify-test-token', 'the file in the Apify store is read with the token in the header');

  const ig = postFromApifyInstagram(fixtureJson('apify-instagram-sidecar.json')[0], 0.0027);
  assertEquals([ig.handle, ig.mediaKind, ig.images.length], ['ana.ig', 'carousel', 2]);
  let code = '';
  try {
    postFromApifyTikTok({ error: 'not found' }, null, 't');
  } catch (e) {
    code = (e as SocialFetchError).code;
  }
  assertEquals(code, 'post_unavailable');
});

Deno.test('#1479: each network picks its own provider, and the general one is the fallback', () => {
  const env = (vars: Record<string, string>) => (n: string) => vars[n];
  assertEquals(providerFor('instagram', env({})), 'open');
  assertEquals(providerFor('instagram', env({ SOCIAL_FETCH_PROVIDER: 'apify' })), 'apify');
  assertEquals(providerFor('instagram', env({ SOCIAL_FETCH_PROVIDER_INSTAGRAM: 'apify' })), 'apify');
  assertEquals(providerFor('tiktok', env({ SOCIAL_FETCH_PROVIDER_INSTAGRAM: 'apify' })), 'open');
});

Deno.test('BR-ROTA-006 item 2.h.v (#1479): the length of an MP4 is read from the mvhd of its head', () => {
  // ftyp (16 bytes) + moov { mvhd v0: timescale 1000, duration 62500 }
  const mvhd = new Uint8Array(8 + 100);
  const dv = new DataView(mvhd.buffer);
  dv.setUint32(0, mvhd.length);
  mvhd.set([0x6d, 0x76, 0x68, 0x64], 4); // mvhd
  dv.setUint32(8 + 12, 1000);
  dv.setUint32(8 + 16, 62500);
  const moov = new Uint8Array(8 + mvhd.length);
  new DataView(moov.buffer).setUint32(0, moov.length);
  moov.set([0x6d, 0x6f, 0x6f, 0x76], 4); // moov
  moov.set(mvhd, 8);
  const ftyp = new Uint8Array(16);
  new DataView(ftyp.buffer).setUint32(0, 16);
  ftyp.set([0x66, 0x74, 0x79, 0x70], 4); // ftyp
  const file = new Uint8Array([...ftyp, ...moov]);
  assertEquals(mp4SecondsFromHead(file), 63);
  assertEquals(mp4SecondsFromHead(ftyp), null, 'no moov in the head');
});

Deno.test('#1479: the blog page is read as text without script, style or menu, and a redirect off the site is refused', async () => {
  const text = htmlToText(fixture('blog-page.html'));
  assert(text.includes('Vá cedo, antes das excursões & dos ônibus.'));
  assert(!text.includes('tracker') && !text.includes('Contato') && !text.includes('color:red'));

  const page = await fetchPageText((() => Promise.resolve(new Response(fixture('blog-page.html'), { headers: { 'content-type': 'text/html; charset=utf-8' } }))) as typeof fetch, 'https://blog.test/paraty');
  assert(page.includes('Forte Defensor Perpétuo'));

  let refused = '';
  await fetchPageText(
    (() => Promise.resolve(new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest' } }))) as typeof fetch,
    'https://blog.test/paraty',
  ).catch((e) => (refused = e.message));
  assertEquals(refused, 'redirect off site');

  let shell = '';
  await fetchPageText((() => Promise.resolve(new Response('<html><body><div id="root"></div></body></html>', { headers: { 'content-type': 'text/html' } }))) as typeof fetch, 'https://blog.test/x')
    .catch((e) => (shell = e.message));
  assertEquals(shell, 'no readable text', 'a page painted by script is fetch_failed: the author pastes the text');
});

// ── Gemini ─────────────────────────────────────────────────────────────────────────────────────

Deno.test('#1479: the video goes to the Files API, is read in high resolution and deleted; the key goes in the header, never in a URL', async () => {
  const calls: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
  const fake = ((url: string, init: RequestInit = {}) => {
    calls.push({ url, method: init.method ?? 'GET', headers: (init.headers ?? {}) as Record<string, string> });
    if (url.includes('tiktok.test')) return Promise.resolve(new Response(new Uint8Array(1024), { headers: { 'content-type': 'video/mp4' } }));
    if (url.endsWith('/upload/v1beta/files')) return Promise.resolve(new Response('{}', { headers: { 'x-goog-upload-url': 'https://upload.test/session1' } }));
    if (url === 'https://upload.test/session1') return Promise.resolve(Response.json({ file: { name: 'files/abc', uri: 'https://gen.test/files/abc', state: 'PROCESSING' } }));
    if (url.endsWith('/v1beta/files/abc') && (init.method ?? 'GET') === 'GET') return Promise.resolve(Response.json({ name: 'files/abc', state: 'ACTIVE', videoMetadata: { videoDuration: '62.5s' } }));
    if (url.includes(':generateContent')) {
      return Promise.resolve(Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(geminiTikTok()) }] } }], usageMetadata: { promptTokenCount: 20000, candidatesTokenCount: 1500, thoughtsTokenCount: 400 } }));
    }
    return Promise.resolve(new Response('{}'));
  }) as typeof fetch;
  const extract = geminiExtractor({ fetch: fake, apiKey: 'gemini-test-key', sleep: () => Promise.resolve() });
  const post = tiktokPost();
  const out = await extract({ kind: 'post', caption: post.caption, video: post.video, images: [], videoMaxSeconds: 180 });
  assertEquals([out.tokensIn, out.tokensOut, out.model], [20000, 1900, 'gemini-3.5-flash-lite']);
  assertEquals(calls[0].headers.Cookie, 'ttwid=1; msToken=2', 'the video asked with the cookies of the page');
  assert(calls.some((c) => c.url.endsWith('/v1beta/files/abc') && c.method === 'DELETE'), 'the file is deleted');
  assert(calls.every((c) => !c.url.includes('gemini-test-key')));
  const gen = calls.find((c) => c.url.includes(':generateContent'))!;
  assertEquals(gen.headers['x-goog-api-key'], 'gemini-test-key');
});

Deno.test('BR-ROTA-006 item 2.h.v (#1479): a video the Files API measures over the cap is never read by the model, and is deleted', async () => {
  const calls: string[] = [];
  const fake = ((url: string, init: RequestInit = {}) => {
    calls.push(`${init.method ?? 'GET'} ${url}`);
    if (url.includes('tiktok.test')) return Promise.resolve(new Response(new Uint8Array(16)));
    if (url.endsWith('/upload/v1beta/files')) return Promise.resolve(new Response('{}', { headers: { 'x-goog-upload-url': 'https://upload.test/s' } }));
    if (url === 'https://upload.test/s') return Promise.resolve(Response.json({ file: { name: 'files/z', uri: 'u', state: 'ACTIVE', videoMetadata: { videoDuration: '240s' } } }));
    return Promise.resolve(new Response('{}'));
  }) as typeof fetch;
  const extract = geminiExtractor({ fetch: fake, apiKey: 'k', sleep: () => Promise.resolve() });
  let err: ExtractError | null = null;
  await extract({ kind: 'post', caption: '', video: tiktokPost().video, images: [], videoMaxSeconds: 180 }).catch((e) => (err = e));
  assertEquals([err!.code, err!.mediaSeconds], ['video_too_long', 240]);
  assert(!calls.some((c) => c.includes(':generateContent')));
  assert(calls.includes('DELETE https://generativelanguage.googleapis.com/v1beta/files/z'));
});

Deno.test('#1479 C3: an answer that is not JSON is asked once more, and the tokens of both count', async () => {
  let n = 0;
  const fake = (() => {
    n += 1;
    const text = n === 1 ? 'not json' : JSON.stringify({ title: null, text_language: null, places: [] });
    return Promise.resolve(Response.json({ candidates: [{ content: { parts: [{ text }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10 } }));
  }) as typeof fetch;
  const out = await geminiExtractor({ fetch: fake, apiKey: 'k', sleep: () => Promise.resolve() })({ kind: 'text', text: 'Fui à praia.' });
  assertEquals([n, out.tokensIn, out.tokensOut], [2, 200, 20]);
});

// ── the probe and the isolation ────────────────────────────────────────────────────────────────

Deno.test('#1479: the probe answers only to our key, and only booleans and counts: no caption, no @', async () => {
  network.reply = () => new Response(fixture('tiktok-video-page.html'), { headers: { 'content-type': 'text/html' } });
  scenario.user = null;
  const asUser = request({ probe: [TIKTOK_URL] });
  const refused = await handler(asUser);
  assertEquals(refused.status, 401);

  const req = new Request('http://edge.test/fn', {
    method: 'POST',
    headers: { authorization: 'Bearer test-service-role-key', 'content-type': 'application/json' },
    body: JSON.stringify({ probe: [TIKTOK_URL, 'https://www.youtube.com/watch?v=1'], provider: 'open' }),
  });
  const res = await handler(req);
  const text = await res.text();
  assertEquals(res.status, 200);
  const body = JSON.parse(text);
  assertEquals(body.results[0].ok, true);
  assertEquals(body.results[0].media_seconds, 62);
  assertEquals(body.results[1], { index: 1, ok: false, error: 'unsupported_url' });
  assert(!/ana_tt|Paraty|tiktok\.com/i.test(text), 'nothing of the post in the answer');
  assert(fetchBodies.length >= 1);
  network.reply = () => new Response('{}', { status: 400 });
});

// ── #1484: the CMS server's entry, for the admin's "Ver como o parceiro" ──────────────────────

const MACHINE_KEY = 'test-service-role-key';
let viewIp = 0;

/** A call as the CMS makes it for the view: our machine key and, when given, `x-tuggi-view-as`. */
function viewRequest(body: unknown, viewAs?: string, token = MACHINE_KEY): Request {
  scenario.calls.length = 0;
  fetchCalls.length = 0;
  fetchBodies.length = 0;
  viewIp += 1;
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
    'x-forwarded-for': `10.84.${Math.floor(viewIp / 250)}.${viewIp % 250}`,
  };
  if (viewAs !== undefined) headers['x-tuggi-view-as'] = viewAs;
  return new Request('http://edge.test/fn', { method: 'POST', headers, body: JSON.stringify(body) });
}

/** The claim as the database answers it, recording the account it was asked for. */
function claimAs(row: Record<string, unknown>) {
  const asked: unknown[] = [];
  scenario.rpcs.claim_route_import_as = (args) => {
    asked.push(args?.p_user_id);
    return { data: [{ daily_imports: 10, video_max_seconds: 180, tip_max_chars: 500, ...row }], error: null };
  };
  return asked;
}

const viewText = { importId: IMPORT, ownContent: true, source: { kind: 'text', text: 'Praia de Geribá e Mirante do Forno.' } };

Deno.test('BR-B2B-062 item 4.b (#1484): the view imports as the owner the CMS named, never as the key or the token', async () => {
  const owner = 'a1484a14-1484-4148-8148-a14841484a14';
  const asked = claimAs({ allowed: true, is_new: false, state: 'reading' });
  scenario.user = null;
  const res = await handler(viewRequest(viewText, owner.toUpperCase()));
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { importId: IMPORT, state: 'reading' });
  assertEquals(asked, [owner], 'the claim runs for the owner, lower case');
  assert(!scenario.calls.includes('auth:getUser'), 'the machine key is never read as a user token');
  assertEquals(fetchCalls.length, 0);
  delete scenario.rpcs.claim_route_import_as;
});

Deno.test("BR-ROTA-006 item 2.h.viii (#1484): in the view the daily cap and the authorship are the owner's, as the claim answers for that account", async () => {
  const owner = 'b1484b14-1484-4148-8148-b14841484b14';
  let asked = claimAs({ allowed: false, reason: 'daily_limit', daily_imports: 10 });
  scenario.user = null;
  const capped = await handler(viewRequest(viewText, owner));
  assertEquals(capped.status, 429);
  assertEquals(await capped.json(), { error: 'limit', reason: 'daily_limit', daily_imports: 10 });
  assertEquals(asked, [owner]);

  asked = claimAs({ allowed: false, reason: 'author_mismatch', platform: 'tiktok', handle: 'ana_tt' });
  const post = { importId: IMPORT, ownContent: true, source: { kind: 'url', url: TIKTOK_URL } };
  const other = await handler(viewRequest(post, owner));
  assertEquals(other.status, 422);
  assertEquals(await other.json(), { error: 'source_refused', reason: 'author_mismatch', platform: 'tiktok', handle: 'ana_tt' });
  assertEquals(asked, [owner]);
  assertEquals(fetchCalls.length, 0, 'nothing of the post is read before the claim');
  delete scenario.rpcs.claim_route_import_as;
});

Deno.test('#1484: the view without its seal is refused: a machine key without the header or with a malformed one is 401, nothing claimed', async () => {
  const asked = claimAs({ allowed: true, is_new: false, state: 'queued' });
  scenario.user = null;
  for (const viewAs of [undefined, '', 'owner', 'c1484c14-1484-4148-8148-c14841484c14/x']) {
    const res = await handler(viewRequest(viewText, viewAs));
    assertEquals(res.status, 401, String(viewAs));
    assertEquals(await res.json(), { error: 'unauthorized' });
  }
  assertEquals(asked, []);
  assertEquals(fetchCalls.length, 0);
  delete scenario.rpcs.claim_route_import_as;
});

Deno.test("#1484: a user's JWT with an owner in the view header imports as the token's user, never as that owner", async () => {
  const asked = claimAs({ allowed: true, is_new: false, state: 'queued' });
  scenario.user = { id: USER, is_anonymous: false };
  const res = await handler(viewRequest(viewText, 'd1484d14-1484-4148-8148-d14841484d14', 'user-session-token'));
  assertEquals(res.status, 200);
  assertEquals(asked, [USER]);
  assert(scenario.calls.includes('auth:getUser'));
  scenario.user = null;
  delete scenario.rpcs.claim_route_import_as;
});

Deno.test('#1479 C4: the post reader is isolated from the Meta collector, both ways', () => {
  const social = Deno.readTextFileSync(new URL('../_shared/social-fetch.ts', import.meta.url));
  const code = social.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n');
  assert(!/META_|social-collect|graph\.facebook/.test(code), 'social-fetch reads nothing of the Meta app');
  for (const entry of Deno.readDirSync(new URL('../social-collect/', import.meta.url))) {
    if (!entry.name.endsWith('.ts')) continue;
    const src = Deno.readTextFileSync(new URL(`../social-collect/${entry.name}`, import.meta.url));
    assert(!src.includes('social-fetch'), `social-collect/${entry.name} imports nothing of the import`);
  }
});
