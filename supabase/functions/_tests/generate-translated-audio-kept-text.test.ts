/**
 * #1481: a CMS route that already has its text `ready` in a language (the Italian reviewed by hand,
 * db-tuggiApp 20261207130000) keeps it when the app asks for the audio. generate-translated-audio
 * narrates the stored text and never translates over it, so the name and the slug of the site do not
 * move (BR-CONTEUDO-001: content missing is produced; content that exists is not produced again).
 *
 * Run: deno test --allow-all --no-check --import-map=_tests/import_map.json _tests/generate-translated-audio-kept-text.test.ts
 */
import { assert, assertEquals } from './assert.ts';
import { fetchCalls, loadHandler, network, request as harnessRequest, scenario } from './harness.ts';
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

const ROUTE_ID = '14811481-1481-4481-8481-148114811481';
const CURATOR = { id: '77777777-7777-4777-8777-777777777777', email: 'curator@tuggi.app', is_anonymous: false };
const REVIEWED = { gender: 'male', name: 'Il centro storico di Roma', description: 'Una passeggiata tra le piazze.' };

type Row = { gender: string; name: string | null; description: string | null };

function cmsRoute(rows: Row[]) {
  scenario.user = CURATOR;
  const descriptions: TableAnswer = (chain) => (chain.includes('select') ? rows : null);
  scenario.tables = {
    cms_users: { role: 'admin' },
    custom_routes: { name: 'O centro histórico de Roma', description: 'Um passeio pelas praças.', metadata: {}, owner_user_id: null, status: 'active' },
    custom_route_descriptions: descriptions,
  };
}

/** Gemini answers a fresh translation; TTS answers an mp3, or fails when `ttsFails`. */
function providers(opts: { ttsFails?: boolean } = {}) {
  network.reply = (url) => {
    if (url.includes('generativelanguage.googleapis.com')) {
      return new Response(JSON.stringify({
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'Testo tradotto di nuovo' }] } }],
      }), { status: 200 });
    }
    if (url.includes('texttospeech.googleapis.com')) {
      return opts.ttsFails
        ? new Response('{"error":{"code":500}}', { status: 500 })
        : new Response(JSON.stringify({ audioContent: btoa('mp3') }), { status: 200 });
    }
    return new Response('{}', { status: 400 });
  };
}

function reset() {
  scenario.tables = {};
  network.reply = () => new Response('{}', { status: 400 });
}

const descriptionWrites = () =>
  scenario.writes.filter((w) => w.table === 'custom_route_descriptions').map((w) => w.values as Record<string, unknown>);
const askedGemini = () => fetchCalls.some((u) => u.includes('generativelanguage.googleapis.com'));
const askedTts = () => fetchCalls.some((u) => u.includes('texttospeech.googleapis.com'));

Deno.test('BR-CONTEUDO-001 (#1481): the app asking the audio of a route with its Italian ready narrates that text and never translates over it', async () => {
  cmsRoute([REVIEWED]);
  providers();
  const response = await handler(request({ routeId: ROUTE_ID, targetLanguage: 'it-it', voiceGender: 'male' }));
  const body = await response.json();
  const writes = descriptionWrites();
  const gemini = askedGemini(), tts = askedTts();
  reset();

  assertEquals(response.status, 200, JSON.stringify(body));
  assert(!gemini, 'no model call: the stored text is the text');
  assert(tts, 'the audio is produced');
  assertEquals(body.data.name, REVIEWED.name);
  assertEquals(body.data.description, REVIEWED.description);
  assert(writes.every((w) => w.status !== 'generating' && w.description !== '[GENERATING]'), 'the lock never covers the reviewed text');
  assertEquals(writes.length, 1, JSON.stringify(writes));
  assertEquals(writes[0].name, REVIEWED.name);
  assertEquals(writes[0].description, REVIEWED.description);
  assertEquals(writes[0].status, 'ready');
  assert(typeof writes[0].audio_url === 'string' && (writes[0].audio_url as string).length > 0, 'the audio is stored with the kept text');
});

Deno.test('BR-CONTEUDO-001 (#1481): when the voice fails, the reviewed text stays ready and untouched (no failed row over it)', async () => {
  cmsRoute([REVIEWED]);
  providers({ ttsFails: true });
  const response = await handler(request({ routeId: ROUTE_ID, targetLanguage: 'it-it', voiceGender: 'male' }));
  await response.body?.cancel();
  const writes = descriptionWrites();
  const gemini = askedGemini();
  reset();

  assert(response.status >= 400, `the failure shows (${response.status})`);
  assert(!gemini);
  assertEquals(writes, [], 'nothing is written over the row of the reviewed text');
});

Deno.test('BR-CONTEUDO-001 (#1481): asking only the text answers the stored one and writes nothing (its audio stays)', async () => {
  cmsRoute([REVIEWED]);
  providers();
  const response = await handler(request({ routeId: ROUTE_ID, targetLanguage: 'it-it', voiceGender: 'male', generateAudio: false }));
  const body = await response.json();
  const writes = descriptionWrites();
  const calls = [...fetchCalls];
  reset();

  assertEquals(response.status, 200, JSON.stringify(body));
  assertEquals(body.data.name, REVIEWED.name);
  assertEquals(body.data.description, REVIEWED.description);
  assertEquals(writes, []);
  assertEquals(calls, [], 'no paid call');
});

Deno.test('BR-CONTEUDO-001 (#1481): the other voice gets the same reviewed text, and the row of the reviewed voice is not touched', async () => {
  cmsRoute([REVIEWED]);
  providers();
  const response = await handler(request({ routeId: ROUTE_ID, targetLanguage: 'it-it', voiceGender: 'female' }));
  const body = await response.json();
  const writes = descriptionWrites();
  const gemini = askedGemini();
  reset();

  assertEquals(response.status, 200, JSON.stringify(body));
  assert(!gemini);
  assert(writes.every((w) => w.gender === 'female'), 'only the row of the asked voice is written');
  const ready = writes.find((w) => w.status === 'ready');
  assert(ready, JSON.stringify(writes));
  assertEquals(ready.name, REVIEWED.name);
  assertEquals(ready.description, REVIEWED.description);
});

Deno.test('#1481: a row without a name or with the lock placeholder is not a text to keep, and is translated', async () => {
  cmsRoute([{ gender: 'male', name: null, description: '[GENERATING]' }]);
  providers();
  const response = await handler(request({ routeId: ROUTE_ID, targetLanguage: 'it-it', voiceGender: 'male' }));
  await response.body?.cancel();
  const gemini = askedGemini();
  reset();

  assertEquals(response.status, 200);
  assert(gemini, 'nothing usable is stored: the route is translated as before');
});

Deno.test('#1481: the curator\'s "generate" in the CMS (retranslate) still translates from Portuguese over the stored text', async () => {
  cmsRoute([REVIEWED]);
  providers();
  const response = await handler(request({ routeId: ROUTE_ID, targetLanguage: 'it-it', voiceGender: 'male', retranslate: true }));
  await response.body?.cancel();
  const writes = descriptionWrites();
  const gemini = askedGemini();
  reset();

  assertEquals(response.status, 200);
  assert(gemini, 'the explicit act translates again');
  assert(writes.some((w) => w.status === 'generating'), 'and locks the row as before');
});
