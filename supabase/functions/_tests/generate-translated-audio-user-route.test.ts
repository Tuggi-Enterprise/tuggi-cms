/**
 * #1106: `generate-translated-audio` on a user route after a person approved it (BR-ROTA-006 item 3)
 * translates and narrates the version on the air, the route text AND each annotation (BR-ROTA-008
 * item 5), whatever the model says about the text; a route still in review gets nothing; the batch
 * screens the PENDING version and only records a signal.
 *
 * Run: deno test --allow-env --allow-read --import-map=supabase/functions/_tests/import_map.json \
 *   supabase/functions/_tests/
 */
import { assert, assertEquals } from './assert.ts';
import { fetchBodies, fetchCalls, loadHandler, network, request as harnessRequest, scenario } from './harness.ts';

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

const ROUTE_ID = '44444444-4444-4444-8444-444444444444';
const LIVE_REVISION = '55555555-5555-4555-8555-555555555555';
const ANNOTATION = '66666666-6666-4666-8666-666666666666';
const CURATOR = { id: '77777777-7777-4777-8777-777777777777', email: 'curator@tuggi.app', is_anonymous: false };

const BODY = { routeId: ROUTE_ID, targetLanguage: 'en-us', voiceGender: 'male' };

function userRoute(status: string) {
  scenario.user = CURATOR;
  scenario.tables = {
    cms_users: { role: 'admin' },
    custom_routes: {
      name: 'Rota da orla', description: 'Pela praia.', metadata: { source: 'user_trip' },
      owner_user_id: '88888888-8888-4888-8888-888888888888', status, live_revision_id: LIVE_REVISION,
    },
    custom_route_revisions: {
      stops: [
        { kind: 'poi', ref: '99999999-9999-4999-8999-999999999999', title: 'Forte', photo_keys: [] },
        { kind: 'annotation', ref: ANNOTATION, title: 'Mirante', description: 'Vista do farol.', photo_keys: [] },
      ],
    },
  };
}

/** Gemini answers the translation with a "flagged" the code must ignore; TTS answers an mp3. */
function scriptProviders(answer: Record<string, unknown>) {
  network.reply = (url) => {
    if (url.includes('generativelanguage.googleapis.com')) {
      return new Response(JSON.stringify({
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(answer) }] } }],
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
  network.reply = () => new Response('{}', { status: 400 });
}

Deno.test('BR-ROTA-006 item 3 (#1106): an approved user route is translated even when the model flags its text, and its annotation is stored', async () => {
  userRoute('active');
  scriptProviders({
    name: 'Seafront route', description: 'Along the beach.',
    stops: [{ ref: ANNOTATION, title: 'Lookout', description: 'View of the lighthouse.' }],
    flagged: true, category: 'offensive',
  });
  const response = await handler(request(BODY));
  const body = await response.json();
  reset();

  assertEquals(response.status, 200, JSON.stringify(body));
  assertEquals(body.data.stops, 1);
  assertEquals(body.data.stopsFailed, 0);

  const route = scenario.writes.find((w) => w.table === 'custom_route_descriptions' && (w.values as { status?: string }).status === 'ready');
  assert(route, 'the route translation is stored ready');
  assertEquals((route.values as { name: string }).name, 'Seafront route');

  const stop = scenario.writes.find((w) => w.table === 'custom_route_stop_descriptions');
  assert(stop, 'BR-ROTA-008 item 5: the annotation is stored');
  const values = stop.values as Record<string, unknown>;
  assertEquals(values.revision_id, LIVE_REVISION);
  assertEquals(values.annotation_id, ANNOTATION);
  assertEquals(values.description, 'View of the lighthouse.');
  assertEquals(values.status, 'ready');
  assert(String(values.audio_url).includes(`route-audios/${ROUTE_ID}/stops/${LIVE_REVISION}/${ANNOTATION}-en-us-male.mp3`));

  assert(!scenario.calls.includes('rpc:set_route_moderation_result'), 'the route mode records no verdict');
  assertEquals(fetchCalls.filter((u) => u.includes('texttospeech')).length, 2, 'route audio and annotation audio');
  const prompt = fetchBodies[fetchCalls.findIndex((u) => u.includes('generativelanguage'))] ?? '';
  assert(prompt.includes('Vista do farol.'), 'the annotation text of the version on the air is what is translated');
});

Deno.test('BR-ROTA-006 edge case (#1106): a user route without description translates the name and its annotations', async () => {
  userRoute('active');
  (scenario.tables.custom_routes as Record<string, unknown>).description = null;
  scriptProviders({ name: 'Seafront route', stops: [{ ref: ANNOTATION, title: 'Lookout', description: 'View.' }] });
  const response = await handler(request(BODY));
  const body = await response.json();
  reset();

  assertEquals(response.status, 200, JSON.stringify(body));
  assertEquals(body.data.description, null);
  assertEquals(body.data.audioUrl, null, 'no description, no route audio');
  assert(scenario.writes.some((w) => w.table === 'custom_route_stop_descriptions'));
});

Deno.test('BR-ROTA-006 item 10 (#1494): a paused user route is still translated, for whoever saved it and for the version approved during the pause', async () => {
  userRoute('paused');
  scriptProviders({ name: 'Seafront route', description: 'Along the beach.', stops: [{ ref: ANNOTATION, title: 'Lookout', description: 'View.' }] });
  const response = await handler(request(BODY));
  const body = await response.json();
  reset();

  assertEquals(response.status, 200, JSON.stringify(body));
  assert(scenario.writes.some((w) => w.table === 'custom_route_descriptions' && (w.values as { status?: string }).status === 'ready'));
});

Deno.test('BR-ROTA-006 item 5.c (#1494): a user route its author deleted gets 422 and nothing paid runs', async () => {
  userRoute('removed_by_author');
  const response = await handler(request(BODY));
  const body = await response.json();
  reset();

  assertEquals(response.status, 422);
  assertEquals(body.error, 'route_unavailable');
  assertEquals(fetchCalls, []);
});

Deno.test('BR-ROTA-006 item 3 (#1106): a user route still in review gets 422 and nothing paid runs, even for the CMS', async () => {
  userRoute('pending_review');
  const response = await handler(request(BODY));
  const body = await response.json();
  reset();

  assertEquals(response.status, 422);
  assertEquals(body.error, 'route_under_review');
  assertEquals(fetchCalls, []);
  assert(!scenario.writes.some((w) => w.table === 'custom_route_descriptions'), 'no lock taken');
});

Deno.test('BR-ROTA-006 item 3 (#1106): the batch screens the PENDING version and only records the signal', async () => {
  scenario.user = null;
  scenario.tables = {
    custom_route_revisions: { name: 'Pending name', description: 'Pending text', stops: [] },
  };
  scenario.rpcs = { claim_user_routes_for_moderation: { data: [{ id: ROUTE_ID, attempt: 1 }], error: null } };
  scriptProviders({ flagged: true, category: 'hate' });
  const req = new Request('http://edge.test/fn', {
    method: 'POST',
    headers: { authorization: 'Bearer test-service-role-key', 'content-type': 'application/json', 'x-forwarded-for': '10.9.9.9' },
    body: JSON.stringify({ mode: 'moderate_pending_user_routes', limit: 5 }),
  });
  scenario.calls.length = 0;
  scenario.writes.length = 0;
  fetchCalls.length = 0;
  fetchBodies.length = 0;
  const response = await handler(req);
  const body = await response.json();
  scenario.rpcs = {};
  reset();

  assertEquals(response.status, 200, JSON.stringify(body));
  assertEquals(body.flagged, 1);
  assert(scenario.calls.includes('from:custom_route_revisions'), 'reads the pending version');
  assert(scenario.calls.includes('rpc:set_route_moderation_result'));
  assert(!scenario.calls.includes('from:custom_routes'), 'never the text on the air');
  assertEquals(fetchCalls.filter((u) => u.includes('texttospeech')).length, 0, 'no audio');
  assert(!scenario.writes.some((w) => w.table === 'custom_route_descriptions'), 'no translation');
  const prompt = fetchBodies[0] ?? '';
  assert(prompt.includes('Pending text'));
});

Deno.test('BR-ROTA-009 item 2 (#1336): a version written in the asked language is voiced as written, with no model call', async () => {
  userRoute('active');
  (scenario.tables.custom_route_revisions as Record<string, unknown>).text_language = 'EN-US';
  (scenario.tables.custom_routes as Record<string, unknown>).name = 'Seafront route';
  (scenario.tables.custom_routes as Record<string, unknown>).description = 'Along the beach.';
  scriptProviders({ name: 'must not be asked' });
  const response = await handler(request(BODY));
  const body = await response.json();
  reset();

  assertEquals(response.status, 200, JSON.stringify(body));
  assertEquals([body.data.name, body.data.description], ['Seafront route', 'Along the beach.']);
  assertEquals(fetchCalls.filter((u) => u.includes('generativelanguage')), []);
  assertEquals(fetchCalls.filter((u) => u.includes('texttospeech')).length, 2, 'route audio and annotation audio');
});

Deno.test('#1336: a version in another language, or sent before text_language existed, is translated', async () => {
  for (const textLanguage of ['pt-br', null]) {
    userRoute('active');
    (scenario.tables.custom_route_revisions as Record<string, unknown>).text_language = textLanguage;
    scriptProviders({ name: 'Seafront route', description: 'Along the beach.', stops: [{ ref: ANNOTATION, title: 'Lookout', description: 'View.' }] });
    const response = await handler(request(BODY));
    await response.json();
    reset();
    assertEquals(response.status, 200);
    assertEquals(fetchCalls.filter((u) => u.includes('generativelanguage')).length, 1, String(textLanguage));
  }
});

// ── #1495: the creator's text on a POI stop ──────────────────────────────────

const POI = '99999999-9999-4999-8999-999999999999';
const CREATOR_TEXT = 'Subi o morro cedo e vi o sol nascer atrás do forte.';

function withCreatorText() {
  userRoute('active');
  (scenario.tables.custom_route_revisions as Record<string, unknown>).stops = [
    { kind: 'poi', ref: POI, title: 'Forte', description: CREATOR_TEXT, categories: ['monument'], photo_keys: [] },
    { kind: 'annotation', ref: ANNOTATION, title: 'Mirante', description: 'Vista do farol.', photo_keys: [] },
  ];
}

Deno.test('BR-ROTA-009 item 7.c (#1495): the creator text on a POI stop is translated with the version and stored by attraction_id, with its own audio', async () => {
  withCreatorText();
  scriptProviders({
    name: 'Seafront route', description: 'Along the beach.',
    stops: [
      { ref: POI, description: 'I climbed the hill early and saw the sun rise behind the fort.' },
      { ref: ANNOTATION, title: 'Lookout', description: 'View of the lighthouse.' },
    ],
  });
  const response = await handler(request(BODY));
  const body = await response.json();
  reset();

  assertEquals(response.status, 200, JSON.stringify(body));
  assertEquals([body.data.stops, body.data.stopsFailed], [2, 0]);
  const stops = scenario.writes.filter((w) => w.table === 'custom_route_stop_descriptions');
  const poi = stops.find((w) => (w.values as Record<string, unknown>).attraction_id === POI);
  assert(poi, 'the POI stop row is keyed by attraction_id');
  const values = poi.values as Record<string, unknown>;
  assertEquals(values.annotation_id, undefined, 'a POI stop never writes its id as an annotation id');
  assertEquals([values.revision_id, values.title, values.status], [LIVE_REVISION, null, 'ready']);
  assertEquals(values.description, 'I climbed the hill early and saw the sun rise behind the fort.');
  assert(String(values.audio_url).includes(`route-audios/${ROUTE_ID}/stops/${LIVE_REVISION}/poi-${POI}-en-us-male.mp3`));
  assertEquals((poi.options as { onConflict?: string }).onConflict, 'revision_id,attraction_id,language,gender');
  const annotation = stops.find((w) => (w.values as Record<string, unknown>).annotation_id === ANNOTATION);
  assert(annotation, 'the annotation keeps its own key');
  assertEquals((annotation.options as { onConflict?: string }).onConflict, 'revision_id,annotation_id,language,gender');
  assertEquals(fetchCalls.filter((u) => u.includes('texttospeech')).length, 3, 'route, POI stop and annotation');
  const prompt = fetchBodies[fetchCalls.findIndex((u) => u.includes('generativelanguage'))] ?? '';
  assert(prompt.includes('Subi o morro cedo'), 'the creator text goes to the translation');
  const ttsBodies = fetchBodies.filter((_, i) => fetchCalls[i].includes('texttospeech'));
  assert(ttsBodies.some((b) => b.includes('saw the sun rise')), 'the POI stop is voiced by the translated creator text');
});

Deno.test("BR-ROTA-009 item 7.c (#1495): in the author's language the creator text is voiced as written, no model call", async () => {
  withCreatorText();
  (scenario.tables.custom_route_revisions as Record<string, unknown>).text_language = 'en-us';
  scriptProviders({ name: 'must not be asked' });
  const response = await handler(request(BODY));
  await response.json();
  reset();

  assertEquals(response.status, 200);
  assertEquals(fetchCalls.filter((u) => u.includes('generativelanguage')), []);
  const poi = scenario.writes.find((w) => w.table === 'custom_route_stop_descriptions' && (w.values as Record<string, unknown>).attraction_id === POI);
  assertEquals((poi?.values as Record<string, unknown>).description, CREATOR_TEXT);
});

Deno.test('BR-ROTA-009 item 7.b (#1495): the batch screens the creator text of a POI stop of the pending version', async () => {
  scenario.user = null;
  scenario.tables = {
    custom_route_revisions: {
      name: 'Pending name', description: null,
      stops: [{ kind: 'poi', ref: POI, title: 'Forte', description: CREATOR_TEXT, photo_keys: [] }],
    },
  };
  scenario.rpcs = { claim_user_routes_for_moderation: { data: [{ id: ROUTE_ID, attempt: 1 }], error: null } };
  scriptProviders({ flagged: false, category: null });
  const req = new Request('http://edge.test/fn', {
    method: 'POST',
    headers: { authorization: 'Bearer test-service-role-key', 'content-type': 'application/json', 'x-forwarded-for': '10.9.9.8' },
    body: JSON.stringify({ mode: 'moderate_pending_user_routes', limit: 5 }),
  });
  scenario.calls.length = 0;
  scenario.writes.length = 0;
  fetchCalls.length = 0;
  fetchBodies.length = 0;
  const response = await handler(req);
  await response.json();
  scenario.rpcs = {};
  reset();

  assertEquals(response.status, 200);
  assert((fetchBodies[0] ?? '').includes('Subi o morro cedo'), 'the creator text is screened with the version');
});
