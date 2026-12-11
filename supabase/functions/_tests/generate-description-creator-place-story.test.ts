/**
 * #1528: at the place a creator brought, whoever passes without following his route hears the name and then his story
 * (BR-ROTA-009 item 1.e; BR-MONETIZACAO-092 items 9.c, 9.e and 9.f; BR-CONTEUDO-011 item 10.g). Contract:
 * `docs/contracts/edge-functions.md`, `generate-description` section 10.
 *
 * The decision and the search of the route are proved with a client that records the arguments of each query; the
 * wiring of `generate-description` through the harness.
 *
 * Run (from supabase/functions): deno test --allow-all --no-check --import-map=_tests/import_map.json \
 *   _tests/generate-description-creator-place-story.test.ts
 */
import { assert, assertEquals } from './assert.ts';
import { fetchCalls, loadHandler, network, PERMANENT, request, scenario } from './harness.ts';
import { argsOf, type RecordedQuery, recordFetch, recordingAdmin, suppliersReply } from './fakes/recording-admin.ts';
import {
  creatorStoryDecisionOf,
  creatorStoryOf,
  type CreatorStoryStop,
  findCreatorStoryStop,
} from '../generate-description/creator-place-story.ts';

const PLACE_ID = '88888888-8888-4888-8888-888888888888';
const ANNOTATION = 'a8888888-8888-4888-8888-888888888888';
const OTHER_ANNOTATION = 'b8888888-8888-4888-8888-888888888888';
const ROUTE = 'r8888888-8888-4888-8888-888888888888';
const OTHER_ROUTE = 's8888888-8888-4888-8888-888888888888';
const REVISION = 'v8888888-8888-4888-8888-888888888888';
const OTHER_REVISION = 'w8888888-8888-4888-8888-888888888888';
const LICENSED = '2026-12-09T10:00:00-03:00';
const BEFORE_LICENCE = '2026-12-01T10:00:00-03:00';
const STORY = 'Bar do Zé: foi aqui que eu comi o melhor pastel da viagem, num balcão de madeira com vista para o mar.';
const SHORT = 'Bar do Zé: o pastel que eu comi aqui foi o melhor da viagem.';

const stopOf = (ref: string) => ({ kind: 'annotation', ref, title: 'Bar do Zé', description: STORY, point_type: 'establishment' });
const revision = (id: string, routeId: string, ref: string, decidedAt: string, submittedAt = LICENSED) =>
  ({ id, route_id: routeId, stops: [stopOf(ref)], submitted_at: submittedAt, decided_at: decidedAt });

// ── The decision (pure) ─────────────────────────────────────────────────────────────────────────────

Deno.test('BR-ROTA-009 1.e (#1528): whoever pays hears the story whole; without its long ready the app asks the stop mode', () => {
  assertEquals(creatorStoryDecisionOf({ entitled: true, licensed: false, longReady: true }), { variant: 'full' });
  assertEquals(creatorStoryDecisionOf({ entitled: true, licensed: true, longReady: false }), { variant: null, reason: 'stop_not_produced' });
});

Deno.test('BR-MONETIZACAO-092 9.c, 9.f and BR-CONTEUDO-011 10.g (#1528): the free account hears the creator short, and where it cannot come, the invite', () => {
  assertEquals(creatorStoryDecisionOf({ entitled: false, licensed: true, longReady: true }), { variant: 'short' });
  assertEquals(creatorStoryDecisionOf({ entitled: false, licensed: true, longReady: false }), { variant: 'invite', reason: 'short_unavailable' });
  assertEquals(creatorStoryDecisionOf({ entitled: false, licensed: false, longReady: true }), { variant: 'invite', reason: 'creator_licence_predates_short' });
});

// ── Which route tells the story (recording client) ───────────────────────────────────────────────────

function routesWorld(opts: { links?: string[]; revisions: Record<string, unknown[]>; routes: unknown[] }) {
  return recordingAdmin((q: RecordedQuery) => {
    if (q.target === 'annotation_places') return { data: (opts.links ?? []).map((annotation_id) => ({ annotation_id })), error: null };
    if (q.target === 'custom_route_revisions') {
      const wanted = JSON.parse(String(argsOf(q, 'contains')![1]))[0].ref as string;
      return { data: opts.revisions[wanted] ?? [], error: null };
    }
    if (q.target === 'custom_routes') return { data: opts.routes, error: null };
    return { data: null, error: null };
  });
}

Deno.test('BR-ROTA-009 edge case of two creators (#1528): the route of who brought the place wins over a more recent one linked to it', async () => {
  const { admin, queries } = routesWorld({
    links: [OTHER_ANNOTATION],
    revisions: {
      [ANNOTATION]: [revision(REVISION, ROUTE, ANNOTATION, '2026-12-01T00:00:00Z')],
      [OTHER_ANNOTATION]: [revision(OTHER_REVISION, OTHER_ROUTE, OTHER_ANNOTATION, '2026-12-10T00:00:00Z')],
    },
    routes: [
      { id: ROUTE, live_revision_id: REVISION, owner_user_id: 'u-discoverer' },
      { id: OTHER_ROUTE, live_revision_id: OTHER_REVISION, owner_user_id: 'u-other' },
    ],
  });
  const stop = await findCreatorStoryStop(admin, { id: PLACE_ID, source_annotation_id: ANNOTATION });
  assertEquals([stop?.routeId, stop?.annotationId, stop?.ownerUserId, stop?.submittedAt], [ROUTE, ANNOTATION, 'u-discoverer', LICENSED]);
  const revisionRead = queries.find((q) => q.target === 'custom_route_revisions')!;
  assertEquals(argsOf(revisionRead, 'eq'), ['state', 'approved']);
  assertEquals(argsOf(revisionRead, 'contains'), ['stops', JSON.stringify([{ kind: 'annotation', ref: ANNOTATION }])]);
  const routeRead = queries.find((q) => q.target === 'custom_routes')!;
  assertEquals(routeRead.ops.filter((o) => o.method === 'eq').map((o) => o.args), [['is_active', true], ['status', 'active']]);
});

Deno.test('BR-ROTA-009 edge cases (#1528): without the route of who brought it on the air, the most recently approved of the others', async () => {
  const { admin } = routesWorld({
    links: [OTHER_ANNOTATION, 'c8888888-8888-4888-8888-888888888888'],
    revisions: {
      [ANNOTATION]: [revision(REVISION, ROUTE, ANNOTATION, '2026-12-01T00:00:00Z')],
      [OTHER_ANNOTATION]: [revision(OTHER_REVISION, OTHER_ROUTE, OTHER_ANNOTATION, '2026-12-10T00:00:00Z')],
      'c8888888-8888-4888-8888-888888888888': [revision('x1', 'route-old', 'c8888888-8888-4888-8888-888888888888', '2026-11-01T00:00:00Z')],
    },
    // The discoverer's route is paused or out: the status filter leaves it out of the answer.
    routes: [
      { id: OTHER_ROUTE, live_revision_id: OTHER_REVISION, owner_user_id: 'u-other' },
      { id: 'route-old', live_revision_id: 'x1', owner_user_id: 'u-old' },
    ],
  });
  const stop = await findCreatorStoryStop(admin, { id: PLACE_ID, source_annotation_id: ANNOTATION });
  assertEquals([stop?.routeId, stop?.ownerUserId], [OTHER_ROUTE, 'u-other']);
});

Deno.test('BR-ROTA-009 edge case of the route off the air (#1528): an older version, a stop without text, or no route: no story', async () => {
  const onAirIsAnother = routesWorld({
    revisions: { [ANNOTATION]: [revision(REVISION, ROUTE, ANNOTATION, '2026-12-01T00:00:00Z')] },
    routes: [{ id: ROUTE, live_revision_id: 'a-newer-version-without-the-stop', owner_user_id: 'u' }],
  });
  assertEquals(await findCreatorStoryStop(onAirIsAnother.admin, { id: PLACE_ID, source_annotation_id: ANNOTATION }), null);
  const noText = routesWorld({
    revisions: { [ANNOTATION]: [{ ...revision(REVISION, ROUTE, ANNOTATION, '2026-12-01T00:00:00Z'), stops: [{ kind: 'annotation', ref: ANNOTATION }] }] },
    routes: [{ id: ROUTE, live_revision_id: REVISION, owner_user_id: 'u' }],
  });
  assertEquals(await findCreatorStoryStop(noText.admin, { id: PLACE_ID, source_annotation_id: ANNOTATION }), null);
  const none = routesWorld({ revisions: {}, routes: [] });
  assertEquals(await findCreatorStoryStop(none.admin, { id: PLACE_ID, source_annotation_id: null }), null);
  assertEquals(none.queries.filter((q) => q.target !== 'annotation_places').length, 0, 'no annotation, nothing else read');
});

// ── The story served (recording client) ──────────────────────────────────────────────────────────────

const STOP: CreatorStoryStop = { routeId: ROUTE, revisionId: REVISION, annotationId: ANNOTATION, submittedAt: LICENSED, ownerUserId: 'u' };
const READY = { id: 'sd', title: 'Bar do Zé', description: STORY, audio_url: 'http://a/stop-long.mp3', status: 'ready', short_description: null, short_audio_url: null };

function storyWorld(row: Record<string, unknown> | null) {
  return recordingAdmin((q: RecordedQuery) => {
    if (q.target === 'custom_route_stop_descriptions') return q.ops.some((o) => o.method === 'update') ? { data: [{ id: 'sd' }], error: null } : { data: row, error: null };
    return { data: null, error: null };
  });
}
const slotGuard = (trail: string[]) => ({ claim: () => (trail.push('slot'), Promise.resolve()), paying: () => {} });
const story = (admin: unknown, trail: string[], over: Partial<Parameters<typeof creatorStoryOf>[1]> = {}) =>
  creatorStoryOf({ admin, geminiKey: 'g', ttsKey: 't' }, {
    stop: STOP, entitled: false, language: 'pt-br', gender: 'male', creatorHandle: 'ana.viaja', guard: slotGuard(trail), ...over,
  });

Deno.test('BR-ROTA-009 1.e (#1528): whoever pays gets the long of the stop, served, with no slot and nothing paid', async () => {
  const { admin, trail } = storyWorld(READY);
  const answer = await story(admin, trail, { entitled: true });
  assertEquals(
    [answer.variant, answer.description, answer.audio_url, answer.route_id, answer.stop, answer.creator_handle],
    ['full', STORY, 'http://a/stop-long.mp3', ROUTE, { kind: 'annotation', ref: ANNOTATION }, 'ana.viaja'],
  );
  assertEquals(trail.filter((t) => t === 'slot' || t.startsWith('fetch:')), []);
});

Deno.test('BR-ROTA-009 1.e (#1528): whoever pays, with the long not produced in the language, is sent to the stop mode, nothing paid here', async () => {
  const { admin, trail } = storyWorld({ ...READY, status: 'pending', audio_url: null });
  const answer = await story(admin, trail, { entitled: true, language: 'en' });
  assertEquals([answer.variant, answer.reason, answer.route_id, answer.audio_url], [null, 'stop_not_produced', ROUTE, null]);
  assertEquals(trail.filter((t) => t === 'slot' || t.startsWith('fetch:')), []);
});

Deno.test('BR-MONETIZACAO-092 9.c (#1528): the free account gets the creator short, kept with the stop, served with no slot', async () => {
  const { admin, trail } = storyWorld({ ...READY, short_description: SHORT, short_audio_url: 'http://a/stop-short.mp3' });
  const answer = await story(admin, trail);
  assertEquals([answer.variant, answer.description, answer.audio_url, answer.creator_handle], ['short', SHORT, 'http://a/stop-short.mp3', 'ana.viaja']);
  assertEquals(trail.filter((t) => t === 'slot' || t.startsWith('fetch:')), []);
});

Deno.test('BR-MONETIZACAO-092 9.c (#1528): the creator short that is missing is written from his text, with one slot taken before the first paid call', async () => {
  const { admin, trail } = storyWorld(READY);
  const restore = recordFetch(trail, suppliersReply({ short: SHORT }));
  try {
    const answer = await story(admin, trail);
    assertEquals([answer.variant, answer.description], ['short', SHORT]);
  } finally {
    restore();
  }
  assertEquals(trail.filter((t) => t === 'slot').length, 1);
  assert(trail.indexOf('slot') < trail.findIndex((t) => t.startsWith('fetch:')), trail.join(' > '));
});

Deno.test('BR-MONETIZACAO-092 9.f, BR-CONTEUDO-011 10.g (#1528): content sent before the licence of the short gets the invite, nothing paid', async () => {
  const { admin, trail } = storyWorld(READY);
  const answer = await story(admin, trail, { stop: { ...STOP, submittedAt: BEFORE_LICENCE } });
  assertEquals([answer.variant, answer.reason, answer.description, answer.audio_url, answer.creator_handle], ['invite', 'creator_licence_predates_short', null, null, 'ana.viaja']);
  assertEquals(trail.filter((t) => t === 'slot' || t.startsWith('fetch:')), []);
});

Deno.test('BR-MONETIZACAO-092 9.f (#1528, never silence): a creator short that fails, or a long not produced, gives the free account the invite', async () => {
  const failing = storyWorld(READY);
  const restore = recordFetch(failing.trail, suppliersReply({ short: SHORT, ttsStatus: 500 }));
  try {
    const answer = await story(failing.admin, failing.trail);
    assertEquals([answer.variant, answer.reason], ['invite', 'short_unavailable']);
  } finally {
    restore();
  }
  const notProduced = storyWorld(null);
  const answer = await story(notProduced.admin, notProduced.trail);
  assertEquals([answer.variant, answer.reason], ['invite', 'short_unavailable']);
  assertEquals(notProduced.trail.filter((t) => t === 'slot' || t.startsWith('fetch:')), []);
});

// ── generate-description, through the harness ───────────────────────────────────────────────────────

const handler = await loadHandler('generate-description');

const CREATOR_PLACE = {
  id: PLACE_ID, name: 'Bar do Zé', city: 'Búzios', state: 'RJ', country: 'Brazil', entity_kind: 'place', type: 'creator',
  partner_client_id: null, source_annotation_id: ANNOTATION, discovered_by_user_id: 'u-discoverer',
};
/** The name row of a creator place, voiced, older than 30 days: served as it is (#1337). */
const NAME_ROW = {
  id: 'name-row', updated_at: new Date(Date.now() - 40 * 864e5).toISOString(), facts_pack_json: [], description: 'Bar do Zé',
  audio_url: 'https://a/name.mp3', generation_meta: { kind: 'partner_name_only', origin: 'creator_place' }, name: 'Bar do Zé',
  verification_status: 'approved', is_original: false, generation_kind: null, language: 'pt-br',
};

function arrange(opts: { state: 'metered' | 'free'; creatorSwitch: boolean; routes?: unknown[]; submittedAt?: string; stopRow?: Record<string, unknown> }) {
  scenario.user = PERMANENT;
  scenario.entitlement = { data: [{ state: opts.state }], error: null };
  scenario.tableErrors = {};
  scenario.rpcs = {
    content_config: () => {
      return {
        data: { free_short_audio: true, poi_audience: false, free_short_creator: opts.creatorSwitch, free_short_place: false, creator_route_full_stops: 2, generation_daily_abuse_limit: 1000 },
        error: null,
      };
    },
    take_generation_slot: { data: true, error: null },
  };
  scenario.tables = {
    attractions: (chain: string[]) => (chain.includes('maybeSingle') ? { audience: 'all' } : chain.includes('in') ? [CREATOR_PLACE] : CREATOR_PLACE),
    attraction_descriptions: (chain: string[]) => {
      if (chain.includes('limit') && chain.filter((m) => m === 'eq').length === 3) return [];
      if (chain.includes('maybeSingle')) return NAME_ROW;
      if (chain.includes('neq')) return [NAME_ROW];
      return null;
    },
    annotation_places: [],
    custom_route_revisions: [revision(REVISION, ROUTE, ANNOTATION, '2026-12-09T12:00:00Z', opts.submittedAt ?? LICENSED)],
    custom_routes: opts.routes ?? [{ id: ROUTE, live_revision_id: REVISION, owner_user_id: 'u-discoverer' }],
    custom_route_stop_descriptions: opts.stopRow ?? { ...READY, short_description: SHORT, short_audio_url: 'http://a/stop-short.mp3' },
    profiles: { nickname: 'ana.viaja' },
  };
  network.reply = () => new Response('{}', { status: 400 });
}

const PAID_BODY = { poi_id: PLACE_ID, language: 'pt-br', gender: 'male', accepts_variant: true, origin: 'guide' };
const FREE_BODY = { ...PAID_BODY, device_language: 'pt-BR' };

Deno.test('BR-ROTA-009 1.e (#1528): at a creator place, whoever pays gets the name and, beside it, the creator story whole', async () => {
  arrange({ state: 'metered', creatorSwitch: true });
  const response = await handler(request(PAID_BODY));
  const { data } = await response.json();
  assertEquals(response.status, 200);
  assertEquals([data.description, data.audio_url], ['Bar do Zé', 'https://a/name.mp3'], 'the name, as before');
  assertEquals(
    [data.creator_story.variant, data.creator_story.audio_url, data.creator_story.route_id, data.creator_story.creator_handle],
    ['full', 'http://a/stop-long.mp3', ROUTE, 'ana.viaja'],
  );
  assertEquals(fetchCalls, []);
});

Deno.test('BR-MONETIZACAO-092 9.c (#1528): at a creator place, the free account gets the name and the creator short, in the batch too', async () => {
  arrange({ state: 'free', creatorSwitch: true });
  const single = await (await handler(request(FREE_BODY))).json();
  assertEquals([single.data.description, single.data.creator_story.variant, single.data.creator_story.audio_url], ['Bar do Zé', 'short', 'http://a/stop-short.mp3']);
  const { poi_id: _id, ...shared } = FREE_BODY;
  const batch = await (await handler(request({ ...shared, requests: [{ poi_id: PLACE_ID, trigger_point_id: 't1' }] }))).json();
  assert(batch.batch_results, JSON.stringify(batch));
  assertEquals(batch.batch_results[0].data.creator_story.variant, 'short');
  assertEquals(fetchCalls, []);
});

Deno.test('BR-MONETIZACAO-092 9.f (#1528): the free account hears only the invite after the name when the content predates the licence', async () => {
  arrange({ state: 'free', creatorSwitch: true, submittedAt: BEFORE_LICENCE });
  const { data } = await (await handler(request(FREE_BODY))).json();
  assertEquals([data.creator_story.variant, data.creator_story.reason, data.creator_story.creator_handle], ['invite', 'creator_licence_predates_short', 'ana.viaja']);
});

Deno.test('BR-ROTA-009 edge case of the route off the air (#1528): no route telling the story there answers creator_story null, the name plays', async () => {
  arrange({ state: 'metered', creatorSwitch: true, routes: [] });
  const { data } = await (await handler(request(PAID_BODY))).json();
  assertEquals([data.description, data.creator_story], ['Bar do Zé', null]);
});

Deno.test('BR-ROTA-009 1.e, BR-MONETIZACAO-092 9.c (#1528 security review): the creators\' switch qualifies only the free account; off, whoever pays still hears the story whole', async () => {
  arrange({ state: 'metered', creatorSwitch: false });
  let data = (await (await handler(request(PAID_BODY))).json()).data;
  assertEquals([data.description, data.creator_story?.variant, data.creator_story?.audio_url], ['Bar do Zé', 'full', 'http://a/stop-long.mp3']);
  arrange({ state: 'free', creatorSwitch: false });
  data = (await (await handler(request(FREE_BODY))).json()).data;
  assertEquals(['creator_story' in data, data.description], [false, 'Bar do Zé']);
  assertEquals(fetchCalls, []);
});

Deno.test('#1528: from the sheet, or from the published app, the answer is the one of before', async () => {
  let data;
  arrange({ state: 'free', creatorSwitch: true });
  data = (await (await handler(request({ ...FREE_BODY, origin: 'sheet' }))).json()).data;
  assertEquals('creator_story' in data, false);
  arrange({ state: 'metered', creatorSwitch: true });
  const { accepts_variant: _drop, ...published } = PAID_BODY;
  data = (await (await handler(request(published))).json()).data;
  assertEquals('creator_story' in data, false);
  assert(!scenario.calls.includes('from:custom_route_revisions'), 'the route was looked for');
});

// ── #1531, BR-AUDIO-033 items 1 and 13: at a creator place, only his story is a served narration ────────────

let servedCalls: Record<string, unknown>[] = [];
function recordsServed() {
  servedCalls = [];
  scenario.rpcs.record_served_narrations = (args) => {
    servedCalls.push(args!);
    return { data: { items: 1, recorded: 1 }, error: null };
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const creatorText = (variant: string) => ({ point_ref: ANNOTATION, source: 'creator_text', variant, route_id: ROUTE });

Deno.test('BR-AUDIO-033 items 1 and 13 (#1531): whoever pays at a creator place records the story whole with its route, never the name', async () => {
  arrange({ state: 'metered', creatorSwitch: true });
  recordsServed();
  const { data } = await (await handler(request(PAID_BODY))).json();
  await settle();
  assertEquals([data.variant, data.audio_url], ['full', 'https://a/name.mp3'], 'the name answers as the long');
  assertEquals(servedCalls, [{ p_user_id: PERMANENT.id, p_items: [creatorText('full')] }]);
});

Deno.test('BR-AUDIO-033 item 13 (#1531): the free account records the creator short, in the batch too, one call per answer', async () => {
  arrange({ state: 'free', creatorSwitch: true });
  recordsServed();
  await (await handler(request(FREE_BODY))).json();
  await settle();
  assertEquals(servedCalls, [{ p_user_id: PERMANENT.id, p_items: [creatorText('short')] }]);
  recordsServed();
  const { poi_id: _id, ...shared } = FREE_BODY;
  await (await handler(request({ ...shared, requests: [{ poi_id: PLACE_ID, trigger_point_id: 't1' }] }))).json();
  await settle();
  assertEquals(servedCalls, [{ p_user_id: PERMANENT.id, p_items: [creatorText('short')] }]);
});

Deno.test('BR-AUDIO-033 item 1 (#1531): the invite and the null story record nothing', async () => {
  arrange({ state: 'free', creatorSwitch: true, submittedAt: BEFORE_LICENCE });
  recordsServed();
  await (await handler(request(FREE_BODY))).json();
  arrange({ state: 'metered', creatorSwitch: true, routes: [] });
  scenario.rpcs.record_served_narrations = (args) => (servedCalls.push(args!), { data: null, error: null });
  await (await handler(request(PAID_BODY))).json();
  await settle();
  assertEquals(servedCalls, []);
});
