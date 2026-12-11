/**
 * #1436: an account without the right to produce gets ONE story, the one of its guide sample
 * (BR-CONTEUDO-003 item 6, BR-AUDIO-030 item 3 step d and item 3.2), through `generate-description`.
 *
 * Run (from supabase/functions): deno test --allow-all --no-check --import-map=_tests/import_map.json \
 *   _tests/generate-description-guide-sample.test.ts
 */
import { assert, assertEquals } from './assert.ts';
import { fetchBodies, fetchCalls, GUEST, loadHandler, network, PERMANENT, request as harnessRequest, scenario } from './harness.ts';

const handler = await loadHandler('generate-description');

/**
 * #1378, BR-CONTEUDO-010: every production for an app account takes a slot of its day first. This suite is about
 * other rules, so the day always has room unless a test scripts `take_generation_slot` itself.
 */
function request(body: unknown): Request {
  const built = harnessRequest(body);
  scenario.rpcs.take_generation_slot ??= { data: true, error: null };
  return built;
}

const POI_ID = '77777777-7777-4777-8777-777777777777';
const SAMPLE = { poi_id: POI_ID, language: 'fr-fr', guide_sample: true };
const SOURCE_TEXT = 'O farol fica no alto do morro e guia os barcos desde mil oitocentos e pouco.';
const TRANSLATED = 'Le phare domine la colline et guide les bateaux.';

/** The three filters of the imported-row read: attraction, is_original, generated_by_source. */
const isImportedRead = (chain: string[]) => chain.includes('limit') && chain.filter((m) => m === 'eq').length === 3;

/** What each claim saw: its arguments and how many paid calls had already left. */
let claims: { args: Record<string, unknown> | undefined; paidCallsBefore: number }[] = [];
let releases: (Record<string, unknown> | undefined)[] = [];

function freeAccount(user = PERMANENT) {
  scenario.user = user;
  scenario.entitlement = { data: [{ state: 'free' }], error: null };
}

interface PoiShape {
  /** No story in any language: the fr-fr story is a fresh generation (`generateMasterPack`). */
  noSource?: boolean;
  /** The imported original of an event, in fr-fr (BR-EVENTO-009). */
  imported?: Record<string, unknown>;
  /** What the final upsert answers with `.select().single()`. */
  finalRow?: Record<string, unknown>;
}

/**
 * The POI has a pt-br story and nothing in fr-fr (or `stored` in fr-fr), so the fr-fr story is a
 * translation plus a voice: one Gemini call and one TTS call when both answer.
 */
function poiScenario(
  stored: Record<string, unknown> | null = null,
  claimAnswer: { data: unknown; error: { code?: string } | null } = { data: true, error: null },
  shape: PoiShape = {},
) {
  claims = [];
  releases = [];
  scenario.tables = {
    attractions: { name: 'Farol', city: 'Arraial do Cabo', state: 'RJ', country: 'Brazil' },
    attraction_descriptions: (chain: string[]) => {
      if (isImportedRead(chain)) return shape.imported ? [shape.imported] : [];
      if (chain.includes('upsert') && chain.includes('single')) return shape.finalRow ?? { id: 'row-1' };
      if (chain.includes('maybeSingle')) return stored;
      if (chain.includes('neq')) {
        if (shape.noSource) return [];
        return [{ description: SOURCE_TEXT, facts_pack_json: ['farol'], language: 'pt-br', generation_meta: null }];
      }
      return null;
    },
  };
  scenario.rpcs = {
    claim_guide_sample: (args) => {
      claims.push({ args, paidCallsBefore: fetchCalls.length });
      return claimAnswer;
    },
    release_guide_sample: (args) => {
      releases.push(args);
      return { data: null, error: null };
    },
  };
}

/** Gemini translates, Google speaks. */
function paidApisAnswer() {
  network.reply = (url) =>
    url.includes('texttospeech.googleapis.com')
      ? new Response(JSON.stringify({ audioContent: btoa('mp3') }), { status: 200 })
      : new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: TRANSLATED }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
}

/** Gemini answers, Google refuses to speak (what it does past 5000 bytes): a plain `Error` from the TTS. */
function modelAnswersVoiceRefuses() {
  network.reply = (url) =>
    url.includes('texttospeech.googleapis.com')
      ? new Response('{"error":{"message":"input too long"}}', { status: 400, statusText: 'Bad Request' })
      : new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: TRANSLATED }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
}

/** The lock (`upsert` of `[PROCESSING]`, no `.single()`) fails: nothing paid has run. */
function lockFails() {
  scenario.tableErrors = {
    attraction_descriptions: (chain) => chain.includes('upsert') && !chain.includes('single') ? { code: '23514' } : null,
  };
}

/** The same scenario for an account with the right: the answer the sample must give unchanged. */
async function answerOfToday(body: Record<string, unknown>, arrange: () => void) {
  scenario.user = PERMANENT;
  scenario.entitlement = { data: [{ state: 'metered' }], error: null };
  arrange();
  const response = await handler(request(body));
  return { status: response.status, body: await response.json() };
}

const paidCalls = () =>
  fetchCalls.filter((u) => u.includes('generativelanguage.googleapis.com') || u.includes('texttospeech.googleapis.com'));

function reset() {
  scenario.tables = {};
  scenario.tableErrors = {};
  scenario.rpcs = {};
  network.reply = () => new Response('{}', { status: 400 });
}

const lockWrites = () =>
  scenario.writes.filter((w) => w.table === 'attraction_descriptions' && (w.values as Record<string, unknown>).description === '[PROCESSING]');

const NOT_ENTITLED = { error: 'content_production_not_entitled', rule: 'BR-CONTEUDO-003', state: 'free' };

Deno.test('BR-CONTEUDO-003 item 6.d: without the right, the guide sample claims before the model and gets its story once', async () => {
  freeAccount();
  poiScenario();
  paidApisAnswer();
  try {
    const response = await handler(request(SAMPLE));
    const answer = await response.json();
    assertEquals(response.status, 200, JSON.stringify(answer));
    assertEquals(answer.data.status, 'generated');
    const story = scenario.writes.find((w) =>
      w.table === 'attraction_descriptions' && w.op === 'upsert' &&
      (w.values as Record<string, unknown>).description === TRANSLATED
    );
    assert(story, `the story was never written: ${JSON.stringify(scenario.writes)}`);
    assert(
      String((story.values as Record<string, unknown>).audio_url).includes(`${POI_ID}-fr-fr-male.mp3`),
      'the sample asks for the voice, and the story was written without it',
    );

    assertEquals(claims.length, 1);
    assertEquals(claims[0].args, { p_user_id: PERMANENT.id, p_attraction_id: POI_ID, p_language: 'fr-fr' });
    assertEquals(claims[0].paidCallsBefore, 0, 'a paid call left before the claim');
    assert(fetchCalls.some((u) => u.includes('generativelanguage.googleapis.com')), JSON.stringify(fetchCalls));
    assert(fetchCalls.some((u) => u.includes('texttospeech.googleapis.com')), JSON.stringify(fetchCalls));
    assertEquals(releases, [], 'a story that was generated keeps its claim');
  } finally {
    reset();
  }
});

Deno.test('BR-CONTEUDO-003 item 6.c: a claimed sample answers 403 guide_sample_already_used, and nothing is paid or locked', async () => {
  freeAccount();
  poiScenario(null, { data: false, error: null });
  paidApisAnswer();
  try {
    const response = await handler(request(SAMPLE));
    assertEquals(response.status, 403);
    assertEquals(await response.json(), { error: 'guide_sample_already_used', rule: 'BR-CONTEUDO-003' });
    assertEquals(claims.length, 1);
    assertEquals(fetchCalls, []);
    assertEquals(lockWrites(), []);
    assertEquals(releases, [], 'a claim this request did not take is not given back');
  } finally {
    reset();
  }
});

Deno.test('BR-CONTEUDO-003 item 6.d: a claim that cannot be read is a 503 failure, and nothing is paid', async () => {
  freeAccount();
  poiScenario(null, { data: null, error: { code: '42883' } });
  paidApisAnswer();
  try {
    const response = await handler(request(SAMPLE));
    assertEquals(response.status, 503);
    assertEquals(await response.json(), { error: 'entitlement_unavailable', rule: 'BR-CONTEUDO-003' });
    assertEquals(fetchCalls, []);
    assertEquals(lockWrites(), []);
  } finally {
    reset();
  }
});

Deno.test('BR-CONTEUDO-003 item 6.b: an anonymous account asking for the sample gets the refusal of item 3, unchanged', async () => {
  freeAccount(GUEST);
  poiScenario();
  paidApisAnswer();
  try {
    const response = await handler(request(SAMPLE));
    assertEquals(response.status, 403);
    assertEquals(await response.json(), NOT_ENTITLED);
    assertEquals(claims, []);
    assertEquals(fetchCalls, []);
  } finally {
    reset();
  }
});

Deno.test('BR-CONTEUDO-003 item 6.a: a batch, a request without audio or without a language gets the refusal of item 3', async () => {
  freeAccount();
  poiScenario();
  paidApisAnswer();
  const bodies = [
    { language: 'fr-fr', guide_sample: true, requests: [{ poi_id: POI_ID }] },
    { ...SAMPLE, generate_audio: false },
    { poi_id: POI_ID, guide_sample: true },
    { ...SAMPLE, poi_id: 'not-a-uuid' },
    { ...SAMPLE, guide_sample: 'true' },
    { poi_id: POI_ID, language: 'fr-fr' },
  ];
  try {
    for (const body of bodies) {
      const response = await handler(request(body));
      assertEquals(response.status, 403, JSON.stringify(body));
      assertEquals(await response.json(), NOT_ENTITLED, JSON.stringify(body));
      assertEquals(fetchCalls, [], JSON.stringify(body));
    }
    assertEquals(claims, []);
  } finally {
    reset();
  }
});

Deno.test('BR-CONTEUDO-003 item 6: an unreadable state still answers 503, the sample is not read from the body', async () => {
  scenario.user = PERMANENT;
  scenario.entitlement = { data: null, error: { code: 'XX000' } };
  poiScenario();
  try {
    const response = await handler(request(SAMPLE));
    assertEquals(response.status, 503);
    assertEquals(await response.json(), { error: 'entitlement_unavailable', rule: 'BR-CONTEUDO-003' });
    assertEquals(claims, []);
    assertEquals(fetchCalls, []);
  } finally {
    reset();
  }
});

Deno.test('BR-CONTEUDO-003 item 6: a story that exists in the language is served without a claim, even with force', async () => {
  freeAccount();
  poiScenario({
    id: 'row-fr',
    updated_at: new Date().toISOString(),
    facts_pack_json: ['phare'],
    description: TRANSLATED,
    audio_url: 'https://stored.mp3',
    generation_meta: null,
    name: 'Phare',
    verification_status: null,
  });
  try {
    const response = await handler(request({ ...SAMPLE, force: true }));
    const answer = await response.json();
    assertEquals(response.status, 200, JSON.stringify(answer));
    assertEquals([answer.data.status, answer.data.audio_url], ['hit', 'https://stored.mp3']);
    assertEquals(claims, []);
    assertEquals(fetchCalls, []);
    assertEquals(lockWrites(), []);
  } finally {
    reset();
  }
});

Deno.test('BR-CONTEUDO-003 item 6.d: a model failure after the call left keeps the claim and answers the error of today', async () => {
  // The answer of today: the same failure for an account with the right.
  scenario.user = PERMANENT;
  scenario.entitlement = { data: [{ state: 'metered' }], error: null };
  poiScenario();
  const today = await handler(request({ poi_id: POI_ID, language: 'fr-fr' }));
  const todayBody = await today.json();
  assert(today.status >= 500, `the model failure did not fail: ${today.status}`);

  freeAccount();
  poiScenario();
  try {
    const response = await handler(request(SAMPLE));
    assertEquals(response.status, today.status);
    assertEquals(await response.json(), todayBody);
    assertEquals(claims.length, 1);
    assertEquals(claims[0].paidCallsBefore, 0);
    assert(fetchCalls.length > 0, 'the model was never asked');
    assertEquals(releases, [], 'a paid call left, and the claim was given back: the account would pay again');
  } finally {
    reset();
  }
});

Deno.test('BR-CONTEUDO-003 item 6.d: a release that fails is logged and the generation error is still the answer', async () => {
  const today = await answerOfToday({ poi_id: POI_ID, language: 'fr-fr' }, () => {
    poiScenario();
    lockFails();
  });

  freeAccount();
  poiScenario();
  lockFails();
  scenario.rpcs.release_guide_sample = (args) => {
    releases.push(args);
    return { data: null, error: { code: '40001' } };
  };
  try {
    const response = await handler(request(SAMPLE));
    assertEquals(response.status, today.status);
    assertEquals(await response.json(), today.body);
    assertEquals(releases.length, 1);
  } finally {
    reset();
  }
});

Deno.test('BR-CONTEUDO-003 item 1: with the right, guide_sample changes nothing and no claim is taken', async () => {
  scenario.user = PERMANENT;
  scenario.entitlement = { data: [{ state: 'metered' }], error: null };
  poiScenario();
  paidApisAnswer();
  try {
    const response = await handler(request(SAMPLE));
    const answer = await response.json();
    assertEquals(response.status, 200, JSON.stringify(answer));
    assertEquals(answer.data.status, 'generated');
    assertEquals(claims, []);
    assertEquals(releases, []);
    assert(!scenario.calls.includes('rpc:claim_guide_sample'));
  } finally {
    reset();
  }
});

Deno.test('BR-CONTEUDO-003 item 6.a: the sample has no length of its own, audio_duration from the body never reaches the model', async () => {
  const LONG = { audio_duration: 900 };
  const asksForLong = () => fetchBodies.some((b) => b?.includes('~900s'));

  // Control: a CMS editor still sends its length to the model. An app account never does (#1522 security review).
  await answerOfToday({ poi_id: POI_ID, language: 'fr-fr', ...LONG }, () => {
    poiScenario(null, undefined, { noSource: true });
    scenario.tables.cms_users = { role: 'editor' };
    paidApisAnswer();
  });
  assert(asksForLong(), `the control never sent the length, the test proves nothing: ${JSON.stringify(fetchBodies)}`);
  reset();

  freeAccount();
  poiScenario(null, undefined, { noSource: true });
  paidApisAnswer();
  try {
    await handler(request({ ...SAMPLE, ...LONG }));
    assertEquals(claims.length, 1);
    assert(fetchCalls.some((u) => u.includes('generativelanguage.googleapis.com')), 'the model was never asked');
    assert(!asksForLong(), 'the length of the body reached the model on the guide sample');
  } finally {
    reset();
  }
});

Deno.test('BR-CONTEUDO-003 item 6.d: the voice refused after the text was paid keeps the claim and answers the error of today', async () => {
  const today = await answerOfToday({ poi_id: POI_ID, language: 'fr-fr' }, () => {
    poiScenario();
    modelAnswersVoiceRefuses();
  });
  assert(today.status >= 500, `the voice failure did not fail: ${today.status}`);

  freeAccount();
  poiScenario();
  modelAnswersVoiceRefuses();
  try {
    const response = await handler(request(SAMPLE));
    assertEquals(response.status, today.status);
    assertEquals(await response.json(), today.body);
    assertEquals(claims.length, 1);
    assert(fetchCalls.some((u) => u.includes('texttospeech.googleapis.com')), 'the voice was never asked');
    assertEquals(releases, [], 'the text was paid and the claim was given back: the next request pays it again');
    // #1436: the story the voice refused stays written, without audio, for the voice to be asked again.
    const story = scenario.writes.find((w) =>
      w.table === 'attraction_descriptions' && w.op === 'upsert' &&
      (w.values as Record<string, unknown>).description === TRANSLATED
    );
    assert(story, `the paid story was dropped: ${JSON.stringify(scenario.writes)}`);
    assertEquals((story.values as Record<string, unknown>).audio_url, null);
    assertEquals(today.body.reason, 'tts_failed');
  } finally {
    reset();
  }
});

Deno.test('BR-CONTEUDO-003 item 6.d: a failure before any paid call (the lock) gives the claim back', async () => {
  const today = await answerOfToday({ poi_id: POI_ID, language: 'fr-fr' }, () => {
    poiScenario();
    lockFails();
  });

  freeAccount();
  poiScenario();
  lockFails();
  paidApisAnswer();
  try {
    const response = await handler(request(SAMPLE));
    assertEquals(response.status, today.status);
    assertEquals(await response.json(), today.body);
    assertEquals(claims.length, 1);
    assertEquals(paidCalls(), [], 'a paid call left before the lock');
    assertEquals(releases, [{ p_user_id: PERMANENT.id }]);
  } finally {
    reset();
  }
});

Deno.test('BR-CONTEUDO-003 item 6.d: the imported text without a voice claims before the voice and keeps the claim when the voice fails', async () => {
  const imported = {
    id: 'row-imported',
    language: 'fr-fr',
    gender: 'male',
    description: TRANSLATED,
    description_hash: 'hash-1',
    facts_pack_json: ['phare'],
    audio_url: null,
    name: 'Phare',
    verification_status: 'approved',
    updated_at: new Date().toISOString(),
  };
  const today = await answerOfToday({ poi_id: POI_ID, language: 'fr-fr' }, () => {
    poiScenario(null, undefined, { imported });
  });
  assert(today.status >= 500, `the voice failure did not fail: ${today.status}`);

  freeAccount();
  poiScenario(null, undefined, { imported });
  try {
    const response = await handler(request(SAMPLE));
    assertEquals(response.status, today.status);
    assertEquals(await response.json(), today.body);
    assertEquals(claims.length, 1);
    assertEquals(claims[0].paidCallsBefore, 0, 'the voice left before the claim');
    assertEquals(paidCalls().length, 1);
    assert(paidCalls()[0].includes('texttospeech.googleapis.com'), JSON.stringify(fetchCalls));
    assertEquals(releases, [], 'the voice was asked and the claim was given back');
  } finally {
    reset();
  }
});

Deno.test('BR-CONTEUDO-003 item 6: a regenerated row answers without the generated_by_* of the account before', async () => {
  freeAccount();
  poiScenario(null, undefined, {
    finalRow: {
      id: 'row-1',
      description: TRANSLATED,
      generated_by_user_id: '33333333-3333-4333-8333-333333333333',
      generated_by_source: 'app',
      generated_by_email: 'someone@example.test',
    },
  });
  paidApisAnswer();
  try {
    const response = await handler(request(SAMPLE));
    const answer = await response.json();
    assertEquals(response.status, 200, JSON.stringify(answer));
    assertEquals(answer.data.id, 'row-1');
    assertEquals(Object.keys(answer.data).filter((k) => k.startsWith('generated_by_')), []);
  } finally {
    reset();
  }
});

Deno.test('BR-CONTEUDO-010 (#1378): a sample refused by the daily slot gives its claim back, and nothing is paid', async () => {
  freeAccount();
  poiScenario();
  paidApisAnswer();
  scenario.rpcs.take_generation_slot = { data: false, error: null };
  try {
    const response = await handler(request(SAMPLE));
    assertEquals(response.status, 429);
    assertEquals((await response.json()).error, 'generation_limit_reached');
    assertEquals(claims.length, 1);
    assertEquals(releases.length, 1);
    assertEquals(paidCalls().length, 0);
  } finally {
    reset();
  }
});
