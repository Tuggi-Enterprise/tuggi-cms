/**
 * #1481 (security-reviewer on #1479): `originalName`, `originalDescription` and `retranslate` in the body are honoured
 * only for the CMS operator or the platform. A paying tourist passes the production gate, and a text of his would be
 * stored as the ready text of a language, with audio, read by every tourist and by the site (name and slug). The app
 * never sends these fields, so for an app user they are dropped as if absent. The CMS user is told apart by the same
 * classification as the production gate (BR-CONTEUDO-003, "Não se aplica a: a produção pedida por um humano").
 *
 * Run: deno test --allow-all --no-check --import-map=_tests/import_map.json _tests/generate-translated-audio-caller-text.test.ts
 */
import { assert, assertEquals } from './assert.ts';
import { fetchBodies, fetchCalls, loadHandler, network, PERMANENT, request as harnessRequest, scenario } from './harness.ts';
import type { TableAnswer } from './fakes/supabase-js.ts';

const handler = await loadHandler('generate-translated-audio');

/**
 * #1378, BR-CONTEUDO-010: every production for an app account takes a slot of its day first. This suite is about
 * other rules, so the day always has room unless a test scripts `take_generation_slot` itself.
 */
function request(body: unknown): Request {
  const built = harnessRequest(body);
  scenario.rpcs.take_generation_slot ??= { data: true, error: null };
  return built;
}

const ROUTE_ID = '14811481-1481-4481-8481-148114811482';
const ATTRACTION_ID = '14811481-1481-4481-8481-148114811483';
const CURATOR = { id: '77777777-7777-4777-8777-777777777777', email: 'curator@tuggi.app', is_anonymous: false };
const REVIEWED = { gender: 'male', name: 'Il centro storico di Roma', description: 'Una passeggiata tra le piazze.' };
const ROUTE = { name: 'O centro histórico de Roma', description: 'Um passeio pelas praças.' };
const INJECTED = { originalName: 'Golpe do Pix aqui', originalDescription: 'Mande dinheiro para este numero.' };

type Row = { gender: string; name: string | null; description: string | null };

/** A CMS route with its `it-it` rows; `as` is who calls: the paying tourist, or a CMS admin. */
function cmsRoute(rows: Row[], as: 'tourist' | 'admin') {
  const descriptions: TableAnswer = (chain) => (chain.includes('select') ? rows : null);
  scenario.user = as === 'admin' ? CURATOR : PERMANENT;
  scenario.entitlement = { data: [{ state: 'metered' }], error: null };
  scenario.tables = {
    ...(as === 'admin' ? { cms_users: { role: 'admin' } } : {}),
    custom_routes: { ...ROUTE, metadata: {}, owner_user_id: null, status: 'active' },
    custom_route_descriptions: descriptions,
  };
}

/** Gemini echoes a fixed translation; TTS answers an mp3. */
function providers() {
  network.reply = (url) => {
    if (url.includes('generativelanguage.googleapis.com')) {
      return new Response(JSON.stringify({
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'Testo tradotto' }] } }],
      }), { status: 200 });
    }
    if (url.includes('texttospeech.googleapis.com')) {
      return new Response(JSON.stringify({ audioContent: btoa('mp3') }), { status: 200 });
    }
    return new Response('{}', { status: 400 });
  };
}

function reset() {
  scenario.tables = {};
  scenario.entitlement = { data: null, error: null };
  network.reply = () => new Response('{}', { status: 400 });
}

const descriptionWrites = () =>
  scenario.writes.filter((w) => w.table === 'custom_route_descriptions').map((w) => w.values as Record<string, unknown>);
const geminiPrompts = () =>
  fetchCalls.flatMap((u, i) => (u.includes('generativelanguage.googleapis.com') ? [fetchBodies[i] ?? ''] : []));
const carriesInjected = (prompts: string[]) =>
  prompts.some((p) => p.includes(INJECTED.originalName) || p.includes(INJECTED.originalDescription));

Deno.test('#1481: a paying tourist sending name, description and retranslate does not move the ready text of a CMS route', async () => {
  cmsRoute([REVIEWED], 'tourist');
  providers();
  const response = await handler(request({
    routeId: ROUTE_ID, targetLanguage: 'it-it', voiceGender: 'male', retranslate: true, ...INJECTED,
  }));
  const body = await response.json();
  const writes = descriptionWrites();
  const prompts = geminiPrompts();
  const askedGate = scenario.calls.includes('rpc:get_entitlement');
  reset();

  assertEquals(response.status, 200, JSON.stringify(body));
  assert(askedGate, 'the tourist went through the production gate (he is an app user)');
  assertEquals(prompts, [], 'no retranslation: the stored text is kept');
  assertEquals(body.data.name, REVIEWED.name);
  assertEquals(body.data.description, REVIEWED.description);
  assert(writes.every((w) => w.name === REVIEWED.name && w.description === REVIEWED.description), JSON.stringify(writes));
});

Deno.test('#1481: without a ready text, the tourist\'s body text is ignored and the route\'s own text is what gets translated', async () => {
  cmsRoute([], 'tourist');
  providers();
  const response = await handler(request({ routeId: ROUTE_ID, targetLanguage: 'it-it', voiceGender: 'male', ...INJECTED }));
  await response.body?.cancel();
  const prompts = geminiPrompts();
  reset();

  assertEquals(response.status, 200);
  assert(prompts.length > 0, 'the missing language is produced');
  assert(!carriesInjected(prompts), 'the injected text never reaches the model');
  assert(prompts.some((p) => p.includes(ROUTE.description)), 'the source is the stored Portuguese');
});

Deno.test('#1481: the CMS admin still hands a text and retranslates over the stored one', async () => {
  cmsRoute([REVIEWED], 'admin');
  providers();
  const response = await handler(request({
    routeId: ROUTE_ID, targetLanguage: 'it-it', voiceGender: 'male', retranslate: true, ...INJECTED,
  }));
  await response.body?.cancel();
  const prompts = geminiPrompts();
  const askedGate = scenario.calls.includes('rpc:get_entitlement');
  reset();

  assertEquals(response.status, 200);
  assert(!askedGate, 'the operator is out of the production gate');
  assert(carriesInjected(prompts), 'the operator\'s text is the one translated');
});

Deno.test('#1481: in POI name-only mode the tourist\'s originalName is ignored and the stored name is translated', async () => {
  scenario.user = PERMANENT;
  scenario.entitlement = { data: [{ state: 'metered' }], error: null };
  scenario.tables = { attractions: { name: 'Cristo Redentor' } };
  providers();
  const response = await handler(request({
    attractionId: ATTRACTION_ID, targetLanguage: 'it-it', voiceGender: 'male', nameOnly: true, originalName: INJECTED.originalName,
  }));
  await response.body?.cancel();
  const prompts = geminiPrompts();
  reset();

  assert(prompts.length > 0, `the name is translated (status ${response.status})`);
  assert(!carriesInjected(prompts), 'the injected name never reaches the model');
  assert(prompts.some((p) => p.includes('Cristo Redentor')), 'the source is the stored name');
});
