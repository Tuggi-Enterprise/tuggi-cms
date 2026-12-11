/**
 * #1522: the server decides full, short or nothing by kind of content and by the sample of a creator's route
 * (BR-ROTA-009 item 7.g, BR-MONETIZACAO-092 item 9, BR-CONTEUDO-011 items 4 and 10). The pure decisions first, then
 * the stop mode of `generate-translated-audio` end to end on the fake client.
 *
 * Run (from supabase/functions): deno test --allow-all --no-check --import-map=_tests/import_map.json \
 *   _tests/generate-translated-audio-stop-variant.test.ts
 */
import { assert, assertEquals } from './assert.ts';
import { fetchBodies, fetchCalls, loadHandler, network, PERMANENT, request, scenario } from './harness.ts';
import {
  contentKindOf,
  CREATOR_SHORT_LICENSED_FROM,
  creatorShortLicensed,
  freeVariantOutsideRoute,
  sampleSizeOf,
  stopVariantOf,
} from '../_shared/short-narration.ts';
import { creatorStopPosition, stopTexts } from '../_shared/route-moderation.ts';
import {
  failedRecently,
  STOP_FAILURE_RETRY_AFTER_MS,
  stopAudioPath,
  stopRefOf,
  stopShortAudioPath,
} from '../_shared/creator-stop-short.ts';

// ── Pure decisions ──────────────────────────────────────────────────────────────────────────────

const FREE_STOP = {
  entitled: false,
  closed: false,
  sampleSize: 2,
  partnerPlace: false,
  creatorSwitchOn: true,
  creatorLicensed: true,
};

Deno.test('BR-ROTA-009 item 7.g.iii: the free account hears the first N stops with creator text whole, then his short with the switch on', () => {
  assertEquals(stopVariantOf({ ...FREE_STOP, creatorPosition: 0 }), { variant: 'full' });
  assertEquals(stopVariantOf({ ...FREE_STOP, creatorPosition: 1 }), { variant: 'full' });
  assertEquals(stopVariantOf({ ...FREE_STOP, creatorPosition: 2 }), { variant: 'short' });
  assertEquals(stopVariantOf({ ...FREE_STOP, creatorPosition: 7 }), { variant: 'short' });
});

Deno.test('#1522 (operator, 2026-12-10): with the creators\' switch off the stops after the sample play the POI narration, never silence; the sample does not depend on it', () => {
  const off = { ...FREE_STOP, creatorSwitchOn: false };
  assertEquals(stopVariantOf({ ...off, creatorPosition: 1 }), { variant: 'full' });
  assertEquals(stopVariantOf({ ...off, creatorPosition: 2 }), { variant: null, reason: 'play_poi_narration' });
});

Deno.test('BR-ROTA-009 item 7.g.iii: N is the configured number; zero sends the free account to the short from the first stop', () => {
  assertEquals(stopVariantOf({ ...FREE_STOP, sampleSize: 0, creatorPosition: 0 }), { variant: 'short' });
  assertEquals(stopVariantOf({ ...FREE_STOP, sampleSize: 3, creatorPosition: 2 }), { variant: 'full' });
});

Deno.test('BR-ROTA-009 item 7.g.ii: whoever pays hears every stop with creator text whole, whatever the switch and the position', () => {
  const paid = { ...FREE_STOP, entitled: true, creatorSwitchOn: false, creatorLicensed: false };
  assertEquals(stopVariantOf({ ...paid, creatorPosition: 9 }), { variant: 'full' });
  assertEquals(stopVariantOf({ ...paid, creatorPosition: 9, partnerPlace: true }), { variant: 'full' });
});

Deno.test('BR-ROTA-009 item 7.g.i: a stop without creator text plays what it plays outside the route (BR-MONETIZACAO-092 item 9)', () => {
  assertEquals(stopVariantOf({ ...FREE_STOP, creatorPosition: null }), { variant: null, reason: 'play_poi_narration' });
  assertEquals(stopVariantOf({ ...FREE_STOP, entitled: true, creatorPosition: null }), { variant: null, reason: 'play_poi_narration' });
});

Deno.test('BR-ROTA-009 item 7.g.iv: a place with a plan plays the creator whole inside the sample and its own story after it', () => {
  const place = { ...FREE_STOP, partnerPlace: true };
  assertEquals(stopVariantOf({ ...place, creatorPosition: 0 }), { variant: 'full' });
  assertEquals(stopVariantOf({ ...place, creatorPosition: 2 }), { variant: null, reason: 'play_poi_narration' });
  assertEquals(stopVariantOf({ ...place, creatorSwitchOn: false, creatorPosition: 2 }), { variant: null, reason: 'play_poi_narration' });
});

Deno.test('BR-ROTA-009 item 8.f: a closed stop stays silent for every tier, inside the sample too', () => {
  assertEquals(stopVariantOf({ ...FREE_STOP, closed: true, creatorPosition: 0 }), { variant: null, reason: 'stop_closed' });
  assertEquals(stopVariantOf({ ...FREE_STOP, entitled: true, closed: true, creatorPosition: 0 }), { variant: null, reason: 'stop_closed' });
});

Deno.test('BR-CONTEUDO-011 item 10.g: creator content sent before 2026-12-08 has no short after the sample; the stop plays the POI narration, as with the switch off', () => {
  assertEquals(stopVariantOf({ ...FREE_STOP, creatorLicensed: false, creatorPosition: 2 }), { variant: null, reason: 'play_poi_narration' });
  assertEquals(stopVariantOf({ ...FREE_STOP, creatorLicensed: false, creatorPosition: 1 }), { variant: 'full' });
});

Deno.test('BR-CONTEUDO-011 item 10.g: the licence starts at midnight in Brasilia on 2026-12-08; unknown dates are not licensed', () => {
  assertEquals(CREATOR_SHORT_LICENSED_FROM, '2026-12-08T00:00:00-03:00');
  assertEquals(creatorShortLicensed('2026-12-08T03:00:00Z'), true);
  assertEquals(creatorShortLicensed('2026-12-08T02:59:59Z'), false);
  assertEquals(creatorShortLicensed('2026-12-10T12:00:00+00:00'), true);
  assertEquals(creatorShortLicensed(null), false);
  assertEquals(creatorShortLicensed('not a date'), false);
});

Deno.test('BR-ROTA-009 item 7.g.iii: the sample size is read from the configuration and never invented', () => {
  assertEquals(sampleSizeOf(2), 2);
  assertEquals(sampleSizeOf(0), 0);
  for (const bad of [null, undefined, -1, 1.5, '2', Number.NaN]) assertEquals(sampleSizeOf(bad), null);
});

Deno.test('BR-ROTA-009 item 7.g.v: the position counts only the stops with creator text, in the order of the version', () => {
  const stops = stopTexts([
    { kind: 'annotation', ref: 'a1', title: 'Mirante', description: 'Vista.' },
    { kind: 'poi', ref: 'p0', title: 'Forte' },
    { kind: 'poi', ref: 'p1', description: 'O forte que eu gosto.' },
    { kind: 'annotation', ref: 'a2', title: '', description: '' },
    { kind: 'annotation', ref: 'a3', title: 'Praia', description: null },
  ]);
  assertEquals(creatorStopPosition(stops, { kind: 'annotation', ref: 'a1' }), 0);
  assertEquals(creatorStopPosition(stops, { kind: 'poi', ref: 'p0' }), null);
  assertEquals(creatorStopPosition(stops, { kind: 'poi', ref: 'p1' }), 1);
  assertEquals(creatorStopPosition(stops, { kind: 'annotation', ref: 'a2' }), null);
  assertEquals(creatorStopPosition(stops, { kind: 'annotation', ref: 'a3' }), 2);
  assertEquals(creatorStopPosition(stops, { kind: 'annotation', ref: 'p1' }), null, 'the kind is part of the key');
});

Deno.test('BR-CONTEUDO-011 item 4 and 10.b: the kind of content of a POI', () => {
  assertEquals(contentKindOf({ entity_kind: 'event' }), 'single');
  assertEquals(contentKindOf({ entity_kind: 'place', partner_client_id: 'c1' }), 'single');
  assertEquals(contentKindOf({ entity_kind: 'poi', partner_client_id: 'c1', source_annotation_id: 'a1' }), 'single', 'the place with a plan wins the creator (092 9.a)');
  assertEquals(contentKindOf({ entity_kind: 'place' }), 'place');
  assertEquals(contentKindOf({ entity_kind: 'poi', source_annotation_id: 'a1' }), 'creator');
  assertEquals(contentKindOf({ entity_kind: 'poi' }), 'tuggi');
  assertEquals(contentKindOf(null), 'tuggi');
});

Deno.test('BR-MONETIZACAO-092 item 9: what the free account gets outside a route, by kind', () => {
  const base = { audience: 'short' as const, creatorSwitchOn: true, creatorLicensed: true };
  assertEquals(freeVariantOutsideRoute({ ...base, kind: 'single' }), { variant: 'full' }, '9.a and item 4');
  assertEquals(freeVariantOutsideRoute({ ...base, kind: 'single', creatorSwitchOn: false }), { variant: 'full' }, '9.a does not depend on a switch');
  assertEquals(freeVariantOutsideRoute({ ...base, kind: 'place' }), { variant: 'full' }, '9.d: what it answered before');
  assertEquals(freeVariantOutsideRoute({ ...base, kind: 'tuggi', creatorSwitchOn: false }), { variant: 'short' }, '9.b');
  assertEquals(freeVariantOutsideRoute({ ...base, kind: 'creator' }), { variant: 'short' }, '9.c');
  assertEquals(freeVariantOutsideRoute({ ...base, kind: 'creator', creatorSwitchOn: false }), { variant: 'name', reason: 'creator_switch_off' }, '9.e and 9.f link ii');
  assertEquals(freeVariantOutsideRoute({ ...base, kind: 'creator', creatorLicensed: false }), { variant: 'name', reason: 'creator_licence_predates_short' }, '10.g and 9.f link ii');
  assertEquals(freeVariantOutsideRoute({ ...base, kind: 'tuggi', audience: 'premium_only' }), { variant: 'name', reason: 'premium_only' }, 'BR-MONETIZACAO-093 item 3: the name, never the short');
  assertEquals(freeVariantOutsideRoute({ ...base, kind: 'creator', audience: 'full', creatorSwitchOn: false }), { variant: 'full' }, 'a sponsorship that says full');
});

Deno.test('#1522: the stop of a request is a kind and a uuid, nothing else', () => {
  const ref = '66666666-6666-4666-8666-666666666666';
  assertEquals(stopRefOf({ kind: 'poi', ref }), { kind: 'poi', ref });
  assertEquals(stopRefOf({ kind: 'annotation', ref }), { kind: 'annotation', ref });
  for (const bad of [null, 'x', [], { kind: 'route', ref }, { kind: 'poi', ref: '../x' }, { kind: 'poi' }]) assertEquals(stopRefOf(bad), null);
});

Deno.test('#1522 contract Parte 38: the short of a stop lives beside its long under route-audios, never under a swept folder', () => {
  const stop = { kind: 'poi' as const, ref: 'p1' };
  assertEquals(stopAudioPath('r', 'v', stop, 'en', 'male'), 'route-audios/r/stops/v/poi-p1-en-male.mp3');
  const short = stopShortAudioPath('r', 'v', stop, 'en', 'male', 'tk');
  assertEquals(short, 'route-audios/r/stops/v/poi-p1-en-male-short-tk.mp3');
  for (const swept of ['short_audio/', 'master_audio/', '/audio/']) assert(!short.includes(swept));
});

Deno.test('#1522 security review: a stop stored failed is not produced again inside the retry window; outside it, or without a date, it is', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  const failed = (updatedAt: string | null) => ({
    id: 'r', title: null, description: null, audio_url: null, status: 'failed', short_description: null,
    short_audio_url: null, updated_at: updatedAt,
  });
  assertEquals(failedRecently(failed(new Date(now - 1000).toISOString()), now), true);
  assertEquals(failedRecently(failed(new Date(now - STOP_FAILURE_RETRY_AFTER_MS + 1000).toISOString()), now), true);
  assertEquals(failedRecently(failed(new Date(now - STOP_FAILURE_RETRY_AFTER_MS).toISOString()), now), false);
  assertEquals(failedRecently(failed(null), now), false);
  assertEquals(failedRecently(failed('not a date'), now), false);
  assertEquals(failedRecently({ ...failed(new Date(now).toISOString()), status: 'ready' }, now), false);
  assertEquals(failedRecently(null, now), false);
});

// ── The stop mode of generate-translated-audio ──────────────────────────────────────────────────

const handler = await loadHandler('generate-translated-audio');

const ROUTE_ID = '44444444-4444-4444-8444-444444444444';
const LIVE_REVISION = '55555555-5555-4555-8555-555555555555';
const A1 = 'a1111111-1111-4111-8111-111111111111';
const P0 = 'b0000000-0000-4000-8000-000000000000';
const P1 = 'b1111111-1111-4111-8111-111111111111';
const A2 = 'a2222222-2222-4222-8222-222222222222';
const P2 = 'b2222222-2222-4222-8222-222222222222';
const SHORT_TEXT = 'Praia do Forno: a trilha até ela foi aberta por pescadores.';

/** An MP3 of `seconds` (MPEG 2 Layer III, 24 kHz, 32 kbps), the format Google answers. */
function fakeMp3(seconds: number): Uint8Array {
  const frames = Math.round(seconds / 0.024);
  const out = new Uint8Array(frames * 96);
  for (let f = 0; f < frames; f++) out.set([0xff, 0xf3, 0x44, 0xc0], f * 96);
  return out;
}

interface StopWorld {
  state?: string;
  config?: Record<string, unknown>;
  submittedAt?: string;
  /** The rows of core.custom_route_stop_descriptions, by stop ref. */
  rows?: Record<string, Record<string, unknown>>;
  poi?: Record<string, unknown>;
}

let slotCalls = 0;

let uploads: { path: string; options: Record<string, unknown> }[] = [];
let removed: string[] = [];

function arrange(world: StopWorld = {}) {
  slotCalls = 0;
  uploads = [];
  removed = [];
  scenario.storage = {
    upload: (_bucket, args) => {
      uploads.push({ path: args[0] as string, options: args[2] as Record<string, unknown> });
      return { data: { path: args[0] }, error: null };
    },
    remove: (_bucket, args) => {
      removed.push(...(args[0] as string[]));
      return { data: [], error: null };
    },
  };
  scenario.user = PERMANENT;
  scenario.entitlement = { data: [{ state: world.state ?? 'free' }], error: null };
  scenario.tableErrors = {};
  scenario.rpcs = {
    content_config: () => ({
      data: world.config ?? { free_short_audio: true, poi_audience: false, free_short_creator: true, free_short_place: false, creator_route_full_stops: 2 },
      error: null,
    }),
    take_generation_slot: () => {
      slotCalls++;
      return { data: true, error: null };
    },
  };
  const rows = world.rows ?? {};
  scenario.tables = {
    custom_routes: {
      name: 'Rota da orla', description: 'Pela praia.', metadata: { source: 'user_trip' },
      owner_user_id: '88888888-8888-4888-8888-888888888888', status: 'active', live_revision_id: LIVE_REVISION,
    },
    custom_route_revisions: {
      submitted_at: world.submittedAt ?? '2026-12-09T15:00:00Z',
      text_language: 'pt-br',
      stops: [
        { kind: 'annotation', ref: A1, title: 'Mirante', description: 'Vista do farol.' },
        { kind: 'poi', ref: P0, title: 'Forte' },
        { kind: 'poi', ref: P1, description: 'O forte onde eu paro sempre.' },
        { kind: 'annotation', ref: A2, title: 'Praia do Forno', description: 'A trilha é curta e a água é fria.' },
        { kind: 'poi', ref: P2, description: 'O bar da esquina.' },
      ],
    },
    attractions: () => world.poi ?? { approved: true, is_active: true, partner_client_id: null, name: 'Forte' },
    attraction_descriptions: () => [],
    custom_route_stop_descriptions: (chain: string[]) => {
      if (chain.includes('update')) return [{ id: 'row' }];
      const ref = lastStopRef;
      return rows[ref] ?? null;
    },
  };
}

let lastStopRef = '';

function stopRequest(stop: { kind: string; ref: string }, extra: Record<string, unknown> = {}) {
  lastStopRef = stop.ref;
  return request({
    routeId: ROUTE_ID, targetLanguage: 'pt-br', device_language: 'pt-BR', voiceGender: 'female', accepts_variant: true, stop, ...extra,
  });
}

const readyRow = (ref: string, extra: Record<string, unknown> = {}) => ({
  id: `row-${ref}`, title: ref === A2 ? 'Praia do Forno' : null, description: 'O texto inteiro do criador.',
  audio_url: `http://a/${ref}.mp3`, status: 'ready', short_description: null, short_audio_url: null, ...extra,
});

function suppliers(seconds = 11) {
  network.reply = (url) => {
    if (url.includes('texttospeech.googleapis.com')) {
      return new Response(JSON.stringify({ audioContent: btoa(String.fromCharCode(...fakeMp3(seconds))) }), { status: 200 });
    }
    const body = fetchBodies[fetchBodies.length - 1] ?? '';
    const text = body.includes('SHORT version') ? `<master_description>${SHORT_TEXT}</master_description>` : 'Forte';
    return new Response(JSON.stringify({
      candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }],
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
    }), { status: 200 });
  };
}

const paidCalls = () =>
  fetchCalls.filter((u) => u.includes('generativelanguage.googleapis.com') || u.includes('texttospeech.googleapis.com')).length;
const stopWrites = () => scenario.writes.filter((w) => w.table === 'custom_route_stop_descriptions');

Deno.test('BR-ROTA-009 item 7.g.iii: the free account on the 1st and 2nd stops with creator text gets them whole, with no paid call and no slot', async () => {
  for (const stop of [{ kind: 'annotation', ref: A1 }, { kind: 'poi', ref: P1 }]) {
    arrange({ rows: { [stop.ref]: readyRow(stop.ref) } });
    suppliers();
    const response = await handler(stopRequest(stop));
    assertEquals(response.status, 200);
    const { data } = await response.json();
    assertEquals([data.variant, data.audio_url], ['full', `http://a/${stop.ref}.mp3`]);
    assertEquals([slotCalls, paidCalls(), stopWrites().length], [0, 0, 0]);
  }
});

Deno.test('BR-ROTA-009 item 7.g.iii, BR-CONTEUDO-011 item 10: the 3rd stop gets the creator\'s short, written from his text and kept in four columns of its row', async () => {
  arrange({ rows: { [A2]: readyRow(A2) } });
  suppliers();
  const response = await handler(stopRequest({ kind: 'annotation', ref: A2 }));
  assertEquals(response.status, 200);
  const { data } = await response.json();
  assertEquals(data.variant, 'short');
  assertEquals(data.description, SHORT_TEXT);
  const shortPath = new RegExp(`^route-audios/${ROUTE_ID}/stops/${LIVE_REVISION}/${A2}-pt-br-female-short-[0-9a-f-]{36}\\.mp3$`);
  assertEquals(uploads.length, 1);
  assert(shortPath.test(uploads[0].path), uploads[0].path);
  assertEquals(data.audio_url, `http://supabase.test/storage/v1/object/public/travel-app-audios/${uploads[0].path}`);
  const writes = stopWrites();
  assertEquals(writes.length, 1);
  const values = writes[0].values as Record<string, unknown>;
  assertEquals(Object.keys(values).sort(), ['short_audio_url', 'short_description', 'short_model', 'short_prompt_version']);
  assertEquals(values.short_prompt_version, 'short-1378');
  assert(typeof values.short_model === 'string' && values.short_model.length > 0);
  assertEquals(slotCalls, 1, 'BR-CONTEUDO-010: one slot for the production');
  const composeBody = fetchBodies.find((b) => (b ?? '').includes('SHORT version')) ?? '';
  assert(composeBody.includes('O texto inteiro do criador.'), 'the short is written from the creator\'s long');
  assert(!fetchBodies.some((b) => (b ?? '').includes('google_search')), 'no search for creator content');
});

Deno.test('BR-ROTA-009 item 7.g.iii: a short already kept is served, with no paid call and no slot', async () => {
  arrange({ rows: { [A2]: readyRow(A2, { short_description: SHORT_TEXT, short_audio_url: 'http://a/short.mp3' }) } });
  suppliers();
  const { data } = await (await handler(stopRequest({ kind: 'annotation', ref: A2 }))).json();
  assertEquals([data.variant, data.audio_url], ['short', 'http://a/short.mp3']);
  assertEquals([slotCalls, paidCalls(), stopWrites().length], [0, 0, 0]);
});

Deno.test('#1522 (operator, 2026-12-10): with the creators\' switch off the 3rd stop answers play_poi_narration, and nothing is paid', async () => {
  arrange({
    config: { free_short_audio: true, poi_audience: false, free_short_creator: false, free_short_place: false, creator_route_full_stops: 2 },
    rows: { [A2]: readyRow(A2) },
  });
  suppliers();
  const response = await handler(stopRequest({ kind: 'annotation', ref: A2 }));
  assertEquals(response.status, 200);
  const { data } = await response.json();
  assertEquals([data.variant, data.description, data.audio_url, data.reason], [null, null, null, 'play_poi_narration']);
  assertEquals([slotCalls, paidCalls(), stopWrites().length], [0, 0, 0]);
});

Deno.test('BR-ROTA-009 item 7.g.iii: N comes from the configuration (3 makes the 3rd stop whole)', async () => {
  arrange({
    config: { free_short_audio: true, poi_audience: false, free_short_creator: true, free_short_place: false, creator_route_full_stops: 3 },
    rows: { [A2]: readyRow(A2) },
  });
  suppliers();
  const { data } = await (await handler(stopRequest({ kind: 'annotation', ref: A2 }))).json();
  assertEquals(data.variant, 'full');
});

Deno.test('BR-CONTEUDO-011 item 10.g: a version sent before 2026-12-08 gives no short after the sample, and the stop plays the POI narration', async () => {
  arrange({ submittedAt: '2026-12-07T20:00:00Z', rows: { [A2]: readyRow(A2) } });
  suppliers();
  const { data } = await (await handler(stopRequest({ kind: 'annotation', ref: A2 }))).json();
  assertEquals([data.variant, data.reason], [null, 'play_poi_narration']);
  assertEquals(paidCalls(), 0);
});

Deno.test('BR-ROTA-009 item 7.g.ii: whoever pays gets the 3rd stop whole', async () => {
  arrange({ state: 'unlimited', rows: { [A2]: readyRow(A2) } });
  suppliers();
  const { data } = await (await handler(stopRequest({ kind: 'annotation', ref: A2 }))).json();
  assertEquals([data.variant, data.audio_url], ['full', `http://a/${A2}.mp3`]);
  assertEquals(stopWrites().length, 0);
});

Deno.test('BR-ROTA-009 item 7.g.i: a POI stop without creator text answers play_poi_narration', async () => {
  arrange();
  suppliers();
  const { data } = await (await handler(stopRequest({ kind: 'poi', ref: P0 }))).json();
  assertEquals([data.variant, data.reason], [null, 'play_poi_narration']);
  assertEquals(paidCalls(), 0);
});

Deno.test('BR-ROTA-009 item 7.g.iv: after the sample, a place with a plan plays its own story (play_poi_narration), not the creator\'s short', async () => {
  arrange({ poi: { approved: true, is_active: true, partner_client_id: 'c1' }, rows: { [P2]: readyRow(P2) } });
  suppliers();
  const { data } = await (await handler(stopRequest({ kind: 'poi', ref: P2 }))).json();
  assertEquals([data.variant, data.reason], [null, 'play_poi_narration']);
  assertEquals(paidCalls(), 0);
});

Deno.test('BR-ROTA-009 item 8.f: a closed POI stop answers stop_closed, even inside the sample', async () => {
  arrange({ poi: { approved: true, is_active: false, partner_client_id: null }, rows: { [P1]: readyRow(P1) } });
  suppliers();
  const { data } = await (await handler(stopRequest({ kind: 'poi', ref: P1 }))).json();
  assertEquals([data.variant, data.reason], [null, 'stop_closed']);
});

Deno.test('BR-MONETIZACAO-092 item 3: without accepts_variant the free account gets the refusal of today, stop or not', async () => {
  arrange({ rows: { [A1]: readyRow(A1) } });
  suppliers();
  const response = await handler(stopRequest({ kind: 'annotation', ref: A1 }, { accepts_variant: undefined }));
  assertEquals(response.status, 403);
  assertEquals((await response.json()).error, 'content_production_not_entitled');
  assertEquals(paidCalls(), 0);
});

Deno.test('BR-MONETIZACAO-092 item 1: with content.free_short_audio off the free account gets the refusal of today', async () => {
  arrange({ config: { free_short_audio: false, poi_audience: false, free_short_creator: true, creator_route_full_stops: 2 } });
  suppliers();
  const response = await handler(stopRequest({ kind: 'annotation', ref: A1 }));
  assertEquals(response.status, 403);
});

Deno.test('BR-ROTA-009 item 7.g.iii: a sample size that cannot be read (migration not applied) is a failure to retry, never a guess', async () => {
  arrange({ config: { free_short_audio: true, poi_audience: false } });
  suppliers();
  const response = await handler(stopRequest({ kind: 'annotation', ref: A1 }));
  assertEquals(response.status, 503);
  assertEquals(paidCalls(), 0);
});

Deno.test('#1522: a malformed stop is refused with 400 before anything is paid', async () => {
  arrange();
  suppliers();
  const response = await handler(stopRequest({ kind: 'route', ref: 'x' }));
  assertEquals(response.status, 400);
  assertEquals([slotCalls, paidCalls()], [0, 0]);
});

Deno.test('BR-CONTEUDO-011 item 7.a, #1522: a creator short past 15 s twice is not kept, and the stop plays the POI narration', async () => {
  arrange({ rows: { [A2]: readyRow(A2) } });
  suppliers(16);
  const response = await handler(stopRequest({ kind: 'annotation', ref: A2 }));
  assertEquals(response.status, 200);
  const { data } = await response.json();
  assertEquals([data.variant, data.audio_url, data.reason], [null, null, 'play_poi_narration']);
  assertEquals(stopWrites().length, 0);
});

Deno.test('#1522 (operator, 2026-12-10): a creator short whose voice fails is never silence, the stop plays the POI narration', async () => {
  arrange({ rows: { [A2]: readyRow(A2) } });
  suppliers();
  const shortSupplier = network.reply;
  network.reply = (url) => url.includes('texttospeech.googleapis.com') ? new Response('{}', { status: 500 }) : shortSupplier(url);
  const response = await handler(stopRequest({ kind: 'annotation', ref: A2 }));
  assertEquals(response.status, 200);
  const { data } = await response.json();
  assertEquals([data.variant, data.reason], [null, 'play_poi_narration']);
  assertEquals(stopWrites().length, 0);
});

Deno.test('#1522 (operator, 2026-12-10): after the sample, a long that failed a moment ago gives the free account the POI narration, not a 404', async () => {
  arrange({
    rows: { [A2]: { ...readyRow(A2), description: null, audio_url: null, status: 'failed', updated_at: new Date(Date.now() - 60_000).toISOString() } },
  });
  suppliers();
  const response = await handler(stopRequest({ kind: 'annotation', ref: A2 }));
  assertEquals(response.status, 200);
  assertEquals((await response.json()).data.reason, 'play_poi_narration');
  assertEquals([slotCalls, paidCalls()], [0, 0]);
});

Deno.test('#1522: after the sample, the daily lock reached gives the free account the POI narration, nothing paid', async () => {
  arrange({ rows: { [A2]: readyRow(A2) } });
  scenario.rpcs.take_generation_slot = () => {
    slotCalls++;
    return { data: false, error: null };
  };
  suppliers();
  const response = await handler(stopRequest({ kind: 'annotation', ref: A2 }));
  assertEquals(response.status, 200);
  assertEquals((await response.json()).data.reason, 'play_poi_narration');
  assertEquals([slotCalls, paidCalls()], [1, 0]);
});

Deno.test('BR-CONTEUDO-011 item 8: a long that changed while the creator short was written leaves no short over it, and the stop plays the POI narration', async () => {
  arrange({ rows: { [A2]: readyRow(A2) } });
  const rowsTable = scenario.tables.custom_route_stop_descriptions as (chain: string[]) => unknown;
  scenario.tables.custom_route_stop_descriptions = (chain: string[]) => (chain.includes('update') ? [] : rowsTable(chain));
  suppliers();
  const response = await handler(stopRequest({ kind: 'annotation', ref: A2 }));
  assertEquals(response.status, 200);
  assertEquals((await response.json()).data.reason, 'play_poi_narration');
  const update = scenario.calls.filter((c) => c === 'from:custom_route_stop_descriptions').length;
  assert(update >= 2, 'the write was tried and matched no row');
  assertEquals(removed, uploads.map((u) => u.path), 'the file no row names is removed (nothing sweeps route-audios/)');
});

Deno.test('#1522 security review: two productions of the same creator short upload two files, never one over the other', async () => {
  const paths: string[] = [];
  for (let i = 0; i < 2; i++) {
    arrange({ rows: { [A2]: readyRow(A2) } });
    suppliers();
    const { data } = await (await handler(stopRequest({ kind: 'annotation', ref: A2 }))).json();
    assertEquals(data.variant, 'short');
    assertEquals(uploads.length, 1);
    assertEquals(uploads[0].options.upsert, false, 'a fresh name is never written over');
    assert(data.audio_url.endsWith(uploads[0].path), 'the row names the file this production uploaded');
    paths.push(uploads[0].path);
  }
  assert(paths[0] !== paths[1], `the same file: ${paths[0]}`);
});

// ── Security review of #1522: no per-hour limit, and a stop that failed ─────────────────────────

/** A stop request from a fixed address: the token is not a JWT, so a limiter keyed on the IP would see one caller. */
function stopRequestFrom(ip: string, stop: { kind: string; ref: string }) {
  const base = stopRequest(stop);
  const headers = new Headers(base.headers);
  headers.set('x-forwarded-for', ip);
  return new Request(base, { headers });
}

/** Three times the five an hour the stop mode had before the operator's order of 2026-12-10. */
const MANY = 15;

Deno.test('BR-ROTA-009 item 7.g.ii: whoever pays hears every stop of a long route; serving what exists is never refused', async () => {
  arrange({ state: 'unlimited', rows: { [A1]: readyRow(A1), [P1]: readyRow(P1), [A2]: readyRow(A2), [P2]: readyRow(P2) } });
  suppliers();
  const statuses: number[] = [];
  for (let i = 0; i < MANY; i++) {
    const stop = [{ kind: 'annotation', ref: A1 }, { kind: 'poi', ref: P1 }, { kind: 'annotation', ref: A2 }][i % 3];
    const response = await handler(stopRequestFrom('192.0.2.140', stop));
    statuses.push(response.status);
    await response.body?.cancel();
  }
  assertEquals(statuses.filter((s) => s !== 200), [], `refused while serving: ${statuses}`);
  assertEquals([slotCalls, paidCalls()], [0, 0]);
});

Deno.test('#1522 (operator, 2026-12-10): stop requests that produce are never refused 429, and each takes one slot of the day', async () => {
  const statuses: number[] = [];
  let slots = 0;
  for (let i = 0; i < MANY; i++) {
    arrange({ state: 'unlimited' });
    suppliers();
    const response = await handler(stopRequestFrom('192.0.2.141', { kind: 'annotation', ref: A2 }));
    statuses.push(response.status);
    await response.body?.cancel();
    slots += slotCalls;
  }
  assertEquals(statuses.filter((s) => s === 429), [], `refused: ${statuses}`);
  assertEquals(slots, MANY, 'each production took one slot (BR-CONTEUDO-010)');
});

Deno.test('#1522 security review: a stop stored failed a moment ago answers stop_not_produced without producing the route again', async () => {
  const failedRow = (updatedAt: string) => ({
    id: `row-${A2}`, title: 'Praia do Forno', description: null, audio_url: null, status: 'failed',
    short_description: null, short_audio_url: null, updated_at: updatedAt,
  });
  arrange({ state: 'unlimited', rows: { [A2]: failedRow(new Date(Date.now() - 60_000).toISOString()) } });
  suppliers();
  const response = await handler(stopRequest({ kind: 'annotation', ref: A2 }));
  assertEquals(response.status, 404);
  assertEquals((await response.json()).reason, 'stop_not_produced');
  assertEquals([slotCalls, paidCalls(), stopWrites().length], [0, 0, 0]);

  // Past the window the stop is produced once more.
  arrange({ state: 'unlimited', rows: { [A2]: failedRow(new Date(Date.now() - STOP_FAILURE_RETRY_AFTER_MS - 60_000).toISOString()) } });
  suppliers();
  const retried = await handler(stopRequest({ kind: 'annotation', ref: A2 }));
  await retried.body?.cancel();
  assertEquals(slotCalls, 1);
  assert(paidCalls() > 0, 'the route mode ran again');
});

// ── #1527: the place by its plan in force, with the places' switch on ───────────────────────────

const PLACES_ON = { free_short_audio: true, poi_audience: false, free_short_creator: true, free_short_place: true, creator_route_full_stops: 2 };

function placeStanding(planInForce: boolean) {
  scenario.rpcs.place_free_short_standing = () => ({
    data: [{ plan_in_force: planInForce, had_experience: true, short_terms_accepted: false }],
    error: null,
  });
}

Deno.test('BR-ROTA-009 item 7.g.iv (#1527): after the sample, a place whose plan ended gets the creator\'s short, not its own story', async () => {
  arrange({ config: PLACES_ON, poi: { approved: true, is_active: true, partner_client_id: 'c1', entity_kind: 'place' }, rows: { [P2]: readyRow(P2, { short_description: SHORT_TEXT, short_audio_url: 'http://a/p2-short.mp3' }) } });
  placeStanding(false);
  suppliers();
  const { data } = await (await handler(stopRequest({ kind: 'poi', ref: P2 }))).json();
  assertEquals([data.variant, data.reason], ['short', undefined]);
  assert(scenario.calls.includes('rpc:place_free_short_standing'));
});

Deno.test('BR-ROTA-009 item 7.g.iv (#1527): after the sample, a place with its plan in force plays its own story', async () => {
  arrange({ config: PLACES_ON, poi: { approved: true, is_active: true, partner_client_id: 'c1', entity_kind: 'place' }, rows: { [P2]: readyRow(P2) } });
  placeStanding(true);
  suppliers();
  const { data } = await (await handler(stopRequest({ kind: 'poi', ref: P2 }))).json();
  assertEquals([data.variant, data.reason], [null, 'play_poi_narration']);
  assertEquals(paidCalls(), 0);
});

Deno.test('#1527: with the places\' switch off the stop mode does not read the plan', async () => {
  arrange({ poi: { approved: true, is_active: true, partner_client_id: 'c1', entity_kind: 'place' }, rows: { [P2]: readyRow(P2) } });
  scenario.rpcs.place_free_short_standing = () => ({ data: null, error: { code: '42883' } });
  suppliers();
  const { data } = await (await handler(stopRequest({ kind: 'poi', ref: P2 }))).json();
  assertEquals(data.reason, 'play_poi_narration');
  assert(!scenario.calls.includes('rpc:place_free_short_standing'));
});

// ── #1531, BR-AUDIO-033 item 13: the stop mode records the creator text it served, with its route ──────────

let servedCalls: Record<string, unknown>[] = [];
function recordsServed(answer: { data: unknown; error: { code?: string } | null } = { data: { items: 1, recorded: 1 }, error: null }) {
  servedCalls = [];
  scenario.rpcs.record_served_narrations = (args) => {
    servedCalls.push(args!);
    return answer;
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const creatorText = (ref: string, variant: string) => ({ point_ref: ref, source: 'creator_text', variant, route_id: ROUTE_ID });

Deno.test('BR-AUDIO-033 item 13 (#1531): a stop served whole records the stop ref as creator text of the route, annotation or POI stop', async () => {
  for (const stop of [{ kind: 'annotation', ref: A1 }, { kind: 'poi', ref: P1 }]) {
    arrange({ rows: { [stop.ref]: readyRow(stop.ref) } });
    recordsServed();
    suppliers();
    const { data } = await (await handler(stopRequest(stop))).json();
    await settle();
    assertEquals(data.variant, 'full');
    assertEquals(servedCalls, [{ p_user_id: PERMANENT.id, p_items: [creatorText(stop.ref, 'full')] }]);
    assert(scenario.rpcAuth.includes('record_served_narrations:admin'), scenario.rpcAuth.join(' '));
  }
});

Deno.test('BR-AUDIO-033 item 13 (#1531): the creator short served records the short variant', async () => {
  arrange({ rows: { [A2]: readyRow(A2, { short_description: SHORT_TEXT, short_audio_url: 'http://a/short.mp3' }) } });
  recordsServed();
  suppliers();
  await (await handler(stopRequest({ kind: 'annotation', ref: A2 }))).json();
  await settle();
  assertEquals(servedCalls, [{ p_user_id: PERMANENT.id, p_items: [creatorText(A2, 'short')] }]);
});

Deno.test('#1531: play_poi_narration and a closed stop record nothing here; the app asks generate-description', async () => {
  arrange();
  recordsServed();
  suppliers();
  assertEquals((await (await handler(stopRequest({ kind: 'poi', ref: P0 }))).json()).data.reason, 'play_poi_narration');
  arrange({ poi: { approved: false, is_active: true, partner_client_id: null }, rows: { [P1]: readyRow(P1) } });
  scenario.rpcs.record_served_narrations = (args) => (servedCalls.push(args!), { data: null, error: null });
  assertEquals((await (await handler(stopRequest({ kind: 'poi', ref: P1 }))).json()).data.variant, null);
  await settle();
  assertEquals(servedCalls, []);
});

Deno.test('#1531: a CMS request in stop mode records nothing', async () => {
  arrange({ state: 'unlimited', rows: { [A1]: readyRow(A1) } });
  scenario.tables.cms_users = { role: 'editor' };
  recordsServed();
  suppliers();
  const response = await handler(stopRequest({ kind: 'annotation', ref: A1 }));
  await settle();
  assertEquals(response.status, 200);
  assertEquals(servedCalls, []);
});

Deno.test('#1531: a record that fails answers the same stop, and its log names no account, no stop and no route', async () => {
  arrange({ rows: { [A1]: readyRow(A1) } });
  recordsServed();
  suppliers();
  const expected = await (await handler(stopRequest({ kind: 'annotation', ref: A1 }))).json();
  await settle();
  arrange({ rows: { [A1]: readyRow(A1) } });
  recordsServed({ data: null, error: { code: 'PGRST202' } });
  suppliers();
  const lines: string[] = [];
  const saved = { log: console.log, warn: console.warn, error: console.error };
  const keep = (...args: unknown[]) => void lines.push(args.map(String).join(' '));
  Object.assign(console, { log: keep, warn: keep, error: keep });
  let response: Response;
  try {
    response = await handler(stopRequest({ kind: 'annotation', ref: A1 }));
    await settle();
  } finally {
    Object.assign(console, saved);
  }
  assertEquals([response.status, await response.json()], [200, expected]);
  const line = lines.find((l) => l.includes('served narrations'));
  assertEquals(line, '[Generate-Translated-Audio] served narrations not recorded (sqlstate: PGRST202, items: 1)');
});
