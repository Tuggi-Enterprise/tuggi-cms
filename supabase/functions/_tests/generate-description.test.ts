/**
 * #1007, #1021: `generate-description` decides the guest by his state like any tourist (BR-CONTEUDO-003 item 1)
 * and refuses when the entitlement cannot be read (BR-CONTEUDO-003 item 5), before any paid call.
 *
 * Run: deno test --allow-env --allow-read --import-map=supabase/functions/_tests/import_map.json \
 *   supabase/functions/_tests/
 */
import { assert, assertEquals } from './assert.ts';
import { callsPastTheGate, fetchBodies, fetchCalls, GUEST, loadHandler, network, PERMANENT, request as harnessRequest, scenario } from './harness.ts';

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
/** The three filters of the imported-row read: attraction, is_original, generated_by_source (any language, #1088). */
const isImportedRead = (chain: string[]) => chain.includes('limit') && chain.filter((m) => m === 'eq').length === 3;
const BODY = { poi_id: '33333333-3333-4333-8333-333333333333', language: 'fr-fr' };

Deno.test('BR-CONTEUDO-003 item 1 (#1021): guest in free gets 403 content_production_not_entitled, nothing paid runs', async () => {
  scenario.user = GUEST;
  scenario.entitlement = { data: [{ state: 'free' }], error: null };
  const response = await handler(request(BODY));

  assertEquals(response.status, 403);
  assertEquals(await response.json(), { error: 'content_production_not_entitled', rule: 'BR-CONTEUDO-003', state: 'free' });
  assert(scenario.calls.includes('rpc:get_entitlement'), 'the guest is decided by his state');
  assert(!scenario.calls.includes('from:cms_users'), 'a guest has no operator row to look up');
  assertEquals(callsPastTheGate(), []);
  assertEquals(fetchCalls, []);
});

Deno.test('BR-CONTEUDO-003 item 1 (#1021): guest in metered passes the gate', async () => {
  scenario.user = GUEST;
  scenario.entitlement = { data: [{ state: 'metered' }], error: null };
  const response = await handler(request(BODY));
  await response.body?.cancel();

  assert(scenario.calls.includes('rpc:get_entitlement'));
  assert(callsPastTheGate().length > 0, `stopped at the gate with ${response.status}`);
  assert(fetchCalls.length > 0, 'the paid generator was never reached');
});

Deno.test('BR-CONTEUDO-003 item 5: get_entitlement error gives 503 entitlement_unavailable and no generation', async () => {
  scenario.user = PERMANENT;
  scenario.entitlement = { data: null, error: { code: 'XX000' } };
  const response = await handler(request(BODY));

  assertEquals(response.status, 503);
  assertEquals(await response.json(), { error: 'entitlement_unavailable', rule: 'BR-CONTEUDO-003' });
  assertEquals(callsPastTheGate(), []);
  assertEquals(fetchCalls, []);
});

Deno.test('BR-CONTEUDO-003 item 1: free permanent account still gets 403 content_production_not_entitled', async () => {
  scenario.user = PERMANENT;
  scenario.entitlement = { data: [{ state: 'free' }], error: null };
  const response = await handler(request(BODY));

  assertEquals(response.status, 403);
  assertEquals((await response.json()).error, 'content_production_not_entitled');
  assertEquals(callsPastTheGate(), []);
  assertEquals(fetchCalls, []);
});

Deno.test('BR-CONTEUDO-003 item 1: permanent account in metered passes the gate', async () => {
  scenario.user = PERMANENT;
  scenario.entitlement = { data: [{ state: 'metered' }], error: null };
  const response = await handler(request(BODY));
  await response.body?.cancel();

  assert(scenario.calls.includes('rpc:get_entitlement'));
  assert(callsPastTheGate().length > 0, `stopped at the gate with ${response.status}`);
  assert(fetchCalls.length > 0, 'the paid generator was never reached');
});

/** A Gemini `generateContent` answer the translation helper accepts. */
function geminiText(text: string): Response {
  return new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

/** Runs `fn` with every console method captured; returns what was printed, one string per call. */
async function capturingConsole<T>(fn: () => Promise<T>): Promise<{ result: T; printed: string[] }> {
  const printed: string[] = [];
  const methods = ['log', 'info', 'warn', 'error', 'debug'] as const;
  const saved = methods.map((m) => console[m]);
  for (const m of methods) {
    console[m] = (...args: unknown[]) => {
      printed.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    };
  }
  try {
    return { result: await fn(), printed };
  } finally {
    methods.forEach((m, i) => (console[m] = saved[i]));
  }
}

Deno.test('#1014: a generation that reaches the write records who asked without the e-mail, and logs no e-mail', async () => {
  scenario.user = PERMANENT;
  scenario.entitlement = { data: [{ state: 'metered' }], error: null };
  scenario.tables = {
    attractions: { name: 'Praia do Forno', city: 'Arraial do Cabo', state: 'RJ', country: 'Brazil' },
    attraction_descriptions: (chain: string[]) => {
      if (isImportedRead(chain)) return []; // BR-EVENTO-009 item 4: no imported text in fr-fr
      if (chain.includes('upsert') && chain.includes('single')) return { id: 'row-1' };
      if (chain.includes('maybeSingle')) return null;
      if (chain.includes('neq')) {
        return [{ description: 'Texto aprovado em português.', facts_pack_json: [], language: 'pt-br', generation_meta: null }];
      }
      return null;
    },
  };
  network.reply = () => geminiText('Texte traduit en français.');
  try {
    const { result: response, printed } = await capturingConsole(() =>
      Promise.resolve(handler(request({ ...BODY, generate_audio: false })))
    );
    const answer = await response.json();
    assertEquals(response.status, 200);

    const descriptionWrites = scenario.writes.filter((w) => w.table === 'attraction_descriptions');
    const tracking = descriptionWrites.find((w) =>
      w.op === 'update' && (w.values as Record<string, unknown>).generated_by_user_id !== undefined
    );
    assert(tracking, `the generated-by update never ran: ${JSON.stringify(descriptionWrites)}`);
    assertEquals(tracking.values, { generated_by_user_id: PERMANENT.id, generated_by_source: 'app_user' });

    for (const write of descriptionWrites) {
      const values = JSON.stringify(write.values);
      assert(!values.includes('generated_by_email'), `${write.op} wrote generated_by_email: ${values}`);
      assert(!values.includes(PERMANENT.email!), `${write.op} carried the e-mail: ${values}`);
    }
    assert(!JSON.stringify(answer).includes(PERMANENT.email!), 'the response carries the e-mail');
    const leaked = printed.filter((line) => line.includes(PERMANENT.email!));
    assertEquals(leaked, []);
  } finally {
    scenario.tables = {};
    network.reply = () => new Response('{}', { status: 400 });
  }
});

// ---------------------------------------------------------------------------------------------
// BR-EVENTO-009 item 4 (#1080): the description copied from an official source is not rewritten.

const EVENT_ID = '44444444-4444-4444-8444-444444444444';
const SOURCE_TEXT = 'Show gratuito na Praça das Artes, com a Orquestra Sinfônica Municipal.';
const IMPORTED_ROW = {
  id: 'imported-row',
  language: 'pt-br',
  gender: 'male',
  // Since #1082 the stored text is the source's alone; the credit is the `source_credit` field (migration 20261103140000).
  description: SOURCE_TEXT,
  description_hash: 'hash-of-the-source-text',
  facts_pack_json: null,
  audio_url: null,
  name: 'Concerto na Praça',
  verification_status: null,
  updated_at: null,
};

/** An event whose imported text is IMPORTED_ROW (pt-br); `translation` is the stored row of the asked language. */
function importedScenario(translation: Record<string, unknown> | null = null) {
  scenario.user = PERMANENT;
  scenario.entitlement = { data: [{ state: 'metered' }], error: null };
  scenario.tables = {
    attractions: { name: 'Concerto na Praça', city: 'São Paulo', state: 'SP', country: 'Brazil', entity_kind: 'event' },
    attraction_descriptions: (chain: string[]) => {
      if (isImportedRead(chain)) return [IMPORTED_ROW];
      if (chain.includes('update') && chain.includes('select')) return [{ id: IMPORTED_ROW.id }];
      if (chain.includes('upsert') && chain.includes('single')) return { id: 'translated-row' };
      if (chain.includes('maybeSingle')) return translation;
      if (chain.includes('neq')) {
        return [{ description: IMPORTED_ROW.description, facts_pack_json: null, language: 'pt-br', generation_meta: null }];
      }
      return null;
    },
  };
}

function reset() {
  scenario.tables = {};
  network.reply = () => new Response('{}', { status: 400 });
}

const descriptionWrites = () => scenario.writes.filter((w) => w.table === 'attraction_descriptions');

Deno.test('BR-EVENTO-009 item 4 (#1080, #1081): an old imported row with updated_at null keeps its text, and the TTS reads it whole', async () => {
  importedScenario();
  network.reply = (url) =>
    url.includes('texttospeech.googleapis.com')
      ? new Response(JSON.stringify({ audioContent: btoa('mp3') }), { status: 200 })
      : new Response('{}', { status: 400 });
  try {
    const response = await handler(request({ poi_id: EVENT_ID, language: 'pt-br', gender: 'male' }));
    const answer = await response.json();
    assert(response.status === 200, JSON.stringify(answer));
    assertEquals(answer.data.description, IMPORTED_ROW.description);

    // The only write is the voice: no lock, no upsert, no text, no generated-by stamp.
    assertEquals(descriptionWrites().map((w) => [w.op, Object.keys(w.values as object)]), [['update', ['audio_url']]]);

    // Only the TTS was paid for, with the source text, read without asking for the credit of the source (#1081).
    assert(fetchCalls.length === 1, JSON.stringify(fetchCalls));
    assert(fetchCalls[0].includes('texttospeech.googleapis.com'));
    const ssml = JSON.parse(fetchBodies[0]!).input.ssml as string;
    assert(ssml.includes('Show gratuito na Praça das Artes') && ssml.includes('Orquestra Sinfônica Municipal.'), ssml);
    assert(!ssml.includes('Informações'), `the credit line was spoken: ${ssml}`);
    assert(!ssml.includes('cidadedesaopaulo.com'), `the credit line was spoken: ${ssml}`);
  } finally {
    reset();
  }
});

Deno.test('BR-EVENTO-009 item 4 (#1080): the other gender and force in the source language still do not generate a text', async () => {
  importedScenario();
  try {
    const response = await handler(
      request({ poi_id: EVENT_ID, language: 'pt-br', gender: 'female', force: true, generate_audio: false }),
    );
    const answer = await response.json();
    assert(response.status === 200, JSON.stringify(answer));
    assertEquals(answer.data.description, IMPORTED_ROW.description);
    assertEquals(descriptionWrites(), []);
    assertEquals(fetchCalls, []);
  } finally {
    reset();
  }
});

Deno.test('BR-EVENTO-009 item 3 (#1081): a language the source did not write is translated from a text without the credit', async () => {
  importedScenario();
  network.reply = () => geminiText('Concert gratuit sur la Praça das Artes.');
  try {
    const response = await handler(request({ poi_id: EVENT_ID, language: 'fr-fr', generate_audio: false }));
    const answer = await response.json();
    assert(response.status === 200, JSON.stringify(answer));
    const upsert = descriptionWrites().find((w) =>
      w.op === 'upsert' && (w.values as Record<string, unknown>).description !== '[PROCESSING]'
    );
    assert(upsert, `no text was written: ${JSON.stringify(descriptionWrites())}`);
    assertEquals((upsert.values as Record<string, unknown>).language, 'fr-fr');
    assertEquals((upsert.values as Record<string, unknown>).description, 'Concert gratuit sur la Praça das Artes.');
    // The translation started from the stored source text, which carries no credit line to translate.
    const asked = fetchBodies.filter((b): b is string => typeof b === 'string' && b.includes('Orquestra Sinfônica'));
    assert(asked.length >= 1, `the source text was not sent to the translation: ${JSON.stringify(fetchCalls)}`);
    assert(asked.every((b) => !b.includes('Informações') && !b.includes('cidadedesaopaulo.com')), asked.join('\n'));
  } finally {
    reset();
  }
});

// ---------------------------------------------------------------------------------------------
// #1088, BR-EVENTO-009 item 4: a translation of an imported event follows the imported text it came from.

const TRANSLATED = 'Concert gratuit sur la Praça des Arts.';
const UPDATED_TRANSLATION = 'Concert gratuit, nouvelle date, sur la Praça des Arts.';

function storedTranslation(meta: Record<string, unknown> | null, audioUrl: string | null) {
  return {
    id: 'translated-row',
    updated_at: new Date().toISOString(),
    facts_pack_json: null,
    description: TRANSLATED,
    audio_url: audioUrl,
    generation_meta: meta,
    name: 'Concert sur la place',
    verification_status: null,
  };
}

/** Gemini answers the translation, Google answers the voice. */
function paidApis(translation: string) {
  network.reply = (url) =>
    url.includes('texttospeech.googleapis.com')
      ? new Response(JSON.stringify({ audioContent: btoa('mp3') }), { status: 200 })
      : geminiText(translation);
}

const textWrite = () =>
  descriptionWrites().find((w) => w.op === 'upsert' && (w.values as Record<string, unknown>).description !== '[PROCESSING]');
const trailWrite = () =>
  descriptionWrites().find((w) => w.op === 'update' && 'generation_meta' in (w.values as Record<string, unknown>));
/** Gemini calls that translated the description: the ones that carried the imported text (the name has its own call). */
const askedGemini = () =>
  fetchCalls.filter((u, i) => u.includes('generativelanguage.googleapis.com') && (fetchBodies[i] ?? '').includes('Orquestra Sinfônica'));
const askedTts = () => fetchCalls.filter((u) => u.includes('texttospeech.googleapis.com'));

Deno.test('BR-EVENTO-009 item 4 (#1088): the source changed the imported text, so the translation and its voice are redone in the same row', async () => {
  importedScenario(storedTranslation({ kind: 'translation', source_description_hash: 'hash-of-an-older-text' }, 'https://old.mp3'));
  paidApis(UPDATED_TRANSLATION);
  try {
    const response = await handler(request({ poi_id: EVENT_ID, language: 'fr-fr', gender: 'male' }));
    const answer = await response.json();
    assert(response.status === 200, JSON.stringify(answer));

    const written = textWrite();
    assert(written, `no text was written: ${JSON.stringify(descriptionWrites())}`);
    const values = written.values as Record<string, unknown>;
    assertEquals([values.language, values.gender, values.description], ['fr-fr', 'male', UPDATED_TRANSLATION]);
    assert(String(values.audio_url).includes(`${EVENT_ID}-fr-fr-male.mp3`), `the voice was not redone: ${values.audio_url}`);
    // The same row is rewritten (upsert on attraction, language, gender), never deleted, and the imported row is untouched.
    assert(!scenario.calls.some((c) => c === 'delete'), JSON.stringify(scenario.calls));
    assert(descriptionWrites().every((w) => (w.values as Record<string, unknown>).language !== 'pt-br'));

    // Translated from the imported text, and the trail records which text that was.
    assert(askedGemini().length === 1, `not translated once from the imported text: ${JSON.stringify(fetchCalls)}`);
    assert(askedTts().length === 1, JSON.stringify(fetchCalls));
    const trail = trailWrite();
    assert(trail, `no trail was written: ${JSON.stringify(descriptionWrites())}`);
    assertEquals((trail.values as { generation_meta: Record<string, unknown> }).generation_meta.source_description_hash, IMPORTED_ROW.description_hash);
  } finally {
    reset();
  }
});

Deno.test('BR-EVENTO-009 item 4 (#1088): the imported text did not change, so the translation and its voice are reused and nothing is paid', async () => {
  importedScenario(storedTranslation({ kind: 'translation', source_description_hash: IMPORTED_ROW.description_hash }, 'https://kept.mp3'));
  try {
    const response = await handler(request({ poi_id: EVENT_ID, language: 'fr-fr', gender: 'male' }));
    const answer = await response.json();
    assert(response.status === 200, JSON.stringify(answer));
    assertEquals([answer.data.description, answer.data.audio_url, answer.data.status], [TRANSLATED, 'https://kept.mp3', 'hit']);
    assertEquals(answer.data.generation_meta, undefined);
    assertEquals(descriptionWrites(), []);
    assertEquals(fetchCalls, []);
  } finally {
    reset();
  }
});

Deno.test('BR-EVENTO-009 item 4 (#1088): a current translation without voice gets only the TTS, and keeps the hash', async () => {
  importedScenario(storedTranslation({ kind: 'translation', source_description_hash: IMPORTED_ROW.description_hash }, null));
  paidApis('must not be asked');
  try {
    const response = await handler(request({ poi_id: EVENT_ID, language: 'fr-fr', gender: 'male' }));
    const answer = await response.json();
    assert(response.status === 200, JSON.stringify(answer));
    assertEquals((textWrite()?.values as Record<string, unknown>).description, TRANSLATED);
    assertEquals(askedGemini(), []);
    assert(askedTts().length === 1, JSON.stringify(fetchCalls));
    const meta = (trailWrite()?.values as { generation_meta: Record<string, unknown> }).generation_meta;
    assertEquals([meta.kind, meta.source_description_hash], ['tts_only', IMPORTED_ROW.description_hash]);
  } finally {
    reset();
  }
});

Deno.test('BR-EVENTO-009 item 4 (#1088): a translation written before the hash existed is translated once more', async () => {
  importedScenario(storedTranslation({ kind: 'translation', source_language: 'pt-br', grounded: null }, 'https://old.mp3'));
  paidApis(UPDATED_TRANSLATION);
  try {
    const response = await handler(request({ poi_id: EVENT_ID, language: 'fr-fr', gender: 'male', generate_audio: false }));
    const answer = await response.json();
    assert(response.status === 200, JSON.stringify(answer));
    assertEquals((textWrite()?.values as Record<string, unknown>).description, UPDATED_TRANSLATION);
    assert(askedGemini().length === 1, JSON.stringify(fetchCalls));
    const meta = (trailWrite()?.values as { generation_meta: Record<string, unknown> }).generation_meta;
    assertEquals(meta.source_description_hash, IMPORTED_ROW.description_hash);
  } finally {
    reset();
  }
});

// ---------------------------------------------------------------------------------------------
// #1336, BR-ROTA-010 item 4.a and BR-ROTA-009 item 2: an approved suggestion makes the author's text
// the original of its language; the generator only voices it, and translates the others from it.

const POI_ID = '55555555-5555-4555-8555-555555555555';
const AUTHOR_TEXT = 'O mirante fica no fim da trilha do Pontal, dez minutos a pé desde a praia.';
const OLD_PT_TEXT = 'Do alto do morro dá para ver a baía inteira e as ilhas em fila.';
const ORIGINAL_EN = {
  id: 'original-en',
  updated_at: '2026-01-01T00:00:00Z', // older than 30 days: an author's original is never stale by age
  facts_pack_json: null,
  description: 'The lookout sits at the end of the Pontal trail, ten minutes on foot from the beach.',
  audio_url: null as string | null,
  generation_meta: { kind: 'author_text', suggestion_id: 'x', corrected: false },
  name: 'Mirante do Pontal',
  verification_status: 'approved',
  is_original: true,
  generation_kind: 'author_text',
};
/** The pt-br row the approval outdated in place: same id, no audio, `updated_at` null. */
const OUTDATED_PT = {
  description: OLD_PT_TEXT, facts_pack_json: [{ f: 1 }], language: 'pt-br', is_original: false,
  generation_kind: 'master_2step', generation_meta: { kind: 'master_2step', outdated_by_suggestion: 'x' },
};

function authorScenario(asked: Record<string, unknown> | null, candidates: unknown[]) {
  scenario.user = PERMANENT;
  scenario.entitlement = { data: [{ state: 'metered' }], error: null };
  scenario.tables = {
    attractions: { name: 'Mirante do Pontal', city: 'Paraty', state: 'RJ', country: 'Brazil', entity_kind: 'poi' },
    attraction_descriptions: (chain: string[]) => {
      if (isImportedRead(chain)) return [];
      if (chain.includes('upsert') && chain.includes('single')) return { id: 'written-row' };
      if (chain.includes('maybeSingle')) return asked;
      if (chain.includes('neq')) return candidates;
      return null;
    },
  };
}

const ttsAndGemini = (translation: string) => {
  network.reply = (url) =>
    url.includes('texttospeech.googleapis.com')
      ? new Response(JSON.stringify({ audioContent: btoa('mp3') }), { status: 200 })
      : geminiText(translation);
};
const writtenText = () =>
  scenario.writes.find((w) =>
    w.table === 'attraction_descriptions' && w.op === 'upsert' &&
    (w.values as Record<string, unknown>).description !== '[PROCESSING]'
  );
const metaWrite = () =>
  scenario.writes.find((w) => w.op === 'update' && 'generation_meta' in (w.values as Record<string, unknown>));

Deno.test('BR-ROTA-009 item 2 (#1336): an author original with its voice is a hit, even with no facts and months old', async () => {
  authorScenario({ ...ORIGINAL_EN, audio_url: 'https://voice.mp3' }, []);
  ttsAndGemini('must not be asked');
  try {
    const response = await handler(request({ poi_id: POI_ID, language: 'en-us', gender: 'male' }));
    const answer = await response.json();
    assert(response.status === 200, JSON.stringify(answer));
    assertEquals(answer.data.description, ORIGINAL_EN.description);
    assertEquals(answer.data.status, 'hit');
    assert(!('is_original' in answer.data) && !('generation_kind' in answer.data), JSON.stringify(answer.data));
    assertEquals(fetchCalls, []);
    assertEquals(scenario.writes.filter((w) => w.table === 'attraction_descriptions'), []);
  } finally {
    reset();
  }
});

Deno.test('BR-ROTA-009 item 2 (#1336): an author original without voice, even with force, gets only the TTS of its own text', async () => {
  authorScenario({ ...ORIGINAL_EN }, [OUTDATED_PT]);
  ttsAndGemini('A rewritten text the model made up.');
  try {
    const response = await handler(request({ poi_id: POI_ID, language: 'en-us', gender: 'male', force: true }));
    const answer = await response.json();
    assert(response.status === 200, JSON.stringify(answer));
    assertEquals((writtenText()?.values as Record<string, unknown>).description, ORIGINAL_EN.description);
    assert(fetchCalls.some((u) => u.includes('texttospeech.googleapis.com')), JSON.stringify(fetchCalls));
    const meta = (metaWrite()?.values as { generation_meta: Record<string, unknown> }).generation_meta;
    assertEquals([meta.kind, meta.source_kind], ['tts_only', 'author_text']);
  } finally {
    reset();
  }
});

Deno.test('BR-ROTA-010 item 4.a (#1336): an outdated language is translated from the original, never from the outdated pt-br', async () => {
  const outdatedFr = {
    id: 'fr-row', updated_at: null, facts_pack_json: [{ f: 1 }], description: 'Du haut de la colline...',
    audio_url: null, generation_meta: { kind: 'translation', outdated_by_suggestion: 'x' }, name: 'Belvédère',
    verification_status: 'approved', is_original: false, generation_kind: 'translation',
  };
  const originalPt = {
    description: AUTHOR_TEXT, facts_pack_json: null, language: 'pt-br', is_original: true,
    generation_kind: 'author_text', generation_meta: { kind: 'tts_only' },
  };
  const outdatedDe = {
    description: 'Vom Hügel aus...', facts_pack_json: [{ f: 1 }], language: 'de-de', is_original: false,
    generation_kind: 'translation', generation_meta: { outdated_by_suggestion: 'x' },
  };
  authorScenario(outdatedFr, [outdatedDe, originalPt]);
  ttsAndGemini('Le belvédère est au bout du sentier du Pontal.');
  try {
    const response = await handler(request({ poi_id: POI_ID, language: 'fr-fr', gender: 'male', generate_audio: false }));
    const answer = await response.json();
    assert(response.status === 200, JSON.stringify(answer));
    assertEquals((writtenText()?.values as Record<string, unknown>).description, 'Le belvédère est au bout du sentier du Pontal.');
    const sent = fetchBodies.filter((b): b is string => typeof b === 'string');
    assert(sent.some((b) => b.includes('trilha do Pontal')), 'the original was not the source');
    assert(sent.every((b) => !b.includes('Vom Hügel') && !b.includes('Du haut de la colline')), 'an outdated row was the source');
    const meta = (metaWrite()?.values as { generation_meta: Record<string, unknown> }).generation_meta;
    assertEquals([meta.kind, meta.source_language, meta.source_kind], ['translation', 'pt-br', 'author_text']);
  } finally {
    reset();
  }
});

Deno.test('#1336: a translation of an author text with its voice is a hit next time, though it has no facts', async () => {
  const translatedFr = {
    id: 'fr-row', updated_at: new Date().toISOString(), facts_pack_json: null, description: 'Le belvédère...',
    audio_url: 'https://fr.mp3', generation_meta: { kind: 'translation', source_kind: 'author_text' }, name: 'Belvédère',
    verification_status: 'approved', is_original: false, generation_kind: 'translation',
  };
  authorScenario(translatedFr, []);
  ttsAndGemini('must not be asked');
  try {
    const response = await handler(request({ poi_id: POI_ID, language: 'fr-fr', gender: 'male' }));
    const answer = await response.json();
    assert(response.status === 200, JSON.stringify(answer));
    assertEquals(answer.data.status, 'hit');
    assertEquals(fetchCalls, []);
  } finally {
    reset();
  }
});

// ── #1337: the place of a creator speaks only its name (BR-ROTA-009 item 1.e, BR-B2B-016 item 10.b) ─────────────
const CREATOR_PLACE_ID = '66666666-6666-4666-8666-666666666666';
const PLACE_NAME = 'Bar do Zé';
/** The row `core.publish_route_annotations_as_pois` writes: the name, male, no audio, `updated_at` null. */
const NAME_ROW = {
  id: 'name-row', updated_at: null as string | null, facts_pack_json: [], description: PLACE_NAME,
  audio_url: null as string | null, generation_meta: { kind: 'partner_name_only', origin: 'creator_place' },
  name: PLACE_NAME, verification_status: 'approved', is_original: false, generation_kind: null,
};
const NAME_CANDIDATE = {
  description: PLACE_NAME, facts_pack_json: [], language: 'pt-br', is_original: false, generation_kind: null,
  generation_meta: NAME_ROW.generation_meta,
};
const DAYS_40_AGO = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString();

function creatorPlaceScenario(asked: Record<string, unknown> | null, candidates: unknown[]) {
  authorScenario(asked, candidates);
  scenario.tables.attractions = {
    name: PLACE_NAME, city: 'Búzios', state: 'RJ', country: 'Brazil', entity_kind: 'place', type: 'creator',
    partner_client_id: null,
  };
}
const askedAbout = (language: string, gender: 'male' | 'female', extra: Record<string, unknown> = {}) =>
  request({ poi_id: CREATOR_PLACE_ID, language, gender, ...extra });
/** The Master pack is the only call that sends the web search tool (`masterPackGenerator`). */
const searchedTheWeb = () => fetchBodies.some((b) => typeof b === 'string' && b.includes('google_search'));
const writtenMeta = () => (metaWrite()?.values as { generation_meta: Record<string, unknown> }).generation_meta;

Deno.test('BR-ROTA-009 item 1.e (#1337): the name row of a creator place with updated_at null gets only the TTS of the name', async () => {
  creatorPlaceScenario({ ...NAME_ROW }, [NAME_CANDIDATE]);
  ttsAndGemini('A story about the bar the model found on the web.');
  try {
    const response = await handler(request({ poi_id: CREATOR_PLACE_ID, language: 'pt-br', gender: 'male' }));
    const answer = await response.json();
    assert(response.status === 200, JSON.stringify(answer));
    assertEquals((writtenText()?.values as Record<string, unknown>).description, PLACE_NAME);
    assert(!searchedTheWeb(), 'the Master pack ran');
    assert(fetchCalls.some((u) => u.includes('texttospeech.googleapis.com')), JSON.stringify(fetchCalls));
    assertEquals([writtenMeta().kind, writtenMeta().origin, writtenMeta().via], ['partner_name_only', 'creator_place', 'tts_only']);
  } finally {
    reset();
  }
});

Deno.test('BR-ROTA-009 item 1.e (#1337): the female voice in the language of the name speaks the same name, never a new text', async () => {
  creatorPlaceScenario(null, [NAME_CANDIDATE]);
  ttsAndGemini('A story about the bar the model found on the web.');
  try {
    const response = await handler(askedAbout('pt-br', 'female'));
    const answer = await response.json();
    assert(response.status === 200, JSON.stringify(answer));
    assertEquals((writtenText()?.values as Record<string, unknown>).description, PLACE_NAME);
    assertEquals((writtenText()?.values as Record<string, unknown>).gender, 'female');
    assert(!searchedTheWeb(), 'the Master pack ran');
    assertEquals([writtenMeta().kind, writtenMeta().via], ['partner_name_only', 'tts_only']);
  } finally {
    reset();
  }
});

Deno.test('BR-ROTA-009 item 1.e (#1337): a name row older than 30 days with its voice is a hit, nothing is paid or written', async () => {
  creatorPlaceScenario({ ...NAME_ROW, updated_at: DAYS_40_AGO, audio_url: 'https://name.mp3' }, [NAME_CANDIDATE]);
  ttsAndGemini('must not be asked');
  try {
    const response = await handler(askedAbout('pt-br', 'male'));
    const answer = await response.json();
    assert(response.status === 200, JSON.stringify(answer));
    assertEquals([answer.data.status, answer.data.description], ['hit', PLACE_NAME]);
    assertEquals(fetchCalls, []);
    assertEquals(scenario.writes.filter((w) => w.table === 'attraction_descriptions'), []);
  } finally {
    reset();
  }
});

Deno.test('BR-ROTA-009 item 1.e (#1337): a name row older than 30 days without voice, even with force, gets only the TTS', async () => {
  creatorPlaceScenario({ ...NAME_ROW, updated_at: DAYS_40_AGO }, [NAME_CANDIDATE]);
  ttsAndGemini('A story about the bar the model found on the web.');
  try {
    const response = await handler(askedAbout('pt-br', 'male', { force: true }));
    const answer = await response.json();
    assert(response.status === 200, JSON.stringify(answer));
    assertEquals((writtenText()?.values as Record<string, unknown>).description, PLACE_NAME);
    assert(!searchedTheWeb(), 'the Master pack ran');
  } finally {
    reset();
  }
});

Deno.test('BR-ROTA-009 item 1.e (#1538): another language speaks the name as written, never a translation of it, and keeps the name-only trail', async () => {
  creatorPlaceScenario(null, [{ ...NAME_CANDIDATE, description: 'Vaca Véia' }]);
  ttsAndGemini('Old Cow');
  try {
    const response = await handler(askedAbout('en-us', 'male', { generate_audio: false }));
    const answer = await response.json();
    assert(response.status === 200, JSON.stringify(answer));
    assertEquals((writtenText()?.values as Record<string, unknown>).description, 'Vaca Véia');
    assert(!fetchBodies.some((b) => typeof b === 'string' && b.includes('Vaca Véia') && b.includes('generateContent')), 'the name went to the model');
    assert(!searchedTheWeb(), 'the Master pack ran');
    assertEquals([writtenMeta().kind, writtenMeta().source_language, writtenMeta().via], ['partner_name_only', 'pt-br', 'tts_only']);
  } finally {
    reset();
  }
});

Deno.test('BR-ROTA-009 item 1.e (#1337): with no name to reuse it is refused like a partner without input, and nothing is paid', async () => {
  creatorPlaceScenario(null, []);
  ttsAndGemini('A story about the bar the model found on the web.');
  try {
    const response = await handler(askedAbout('pt-br', 'male'));
    assertEquals(response.status, 500);
    assertEquals((await response.json()).error, 'Error: partner_place_requires_partner_input');
    assertEquals(fetchCalls, []);
    assertEquals(writtenText(), undefined);
  } finally {
    reset();
  }
});

Deno.test('#1337: a creator place that became a partner follows the partner guard, not the name-only one', async () => {
  creatorPlaceScenario(null, []);
  (scenario.tables.attractions as Record<string, unknown>).partner_client_id = '77777777-7777-4777-8777-777777777777';
  ttsAndGemini('A story about the bar the model found on the web.');
  try {
    const response = await handler(askedAbout('pt-br', 'male'));
    assertEquals(response.status, 500);
    assertEquals((await response.json()).error, 'Error: partner_place_requires_partner_input');
    assert(!searchedTheWeb(), 'the Master pack ran');
  } finally {
    reset();
  }
});

Deno.test('#1337: both reads of the attraction (single and batch) bring type in the same query as partner_client_id', async () => {
  const source = await Deno.readTextFile(new URL('../generate-description/index.ts', import.meta.url));
  // #1378: one list of columns, read by both paths.
  assertEquals(source.split('entity_kind, type, partner_client_id').length - 1, 1);
  assertEquals(source.split('.select(ATTRACTION_COLUMNS)').length - 1, 2);
});

// ── #1340: the name row of a partner's free tier keeps its trail (BR-B2B-016 item 10) ───────────────────────────
const PARTNER_PLACE_ID = '88888888-8888-4888-8888-888888888888';
const AFTER_TTS = JSON.parse(
  await Deno.readTextFile(new URL('./fixtures/partner-name-row/after-tts.json', import.meta.url)),
).row as { description: string; generation_meta: Record<string, unknown> };
/** The row `core.cms_apply_name_only_description` writes: the name, `updated_at` now, no audio, no origin. */
const PARTNER_NAME_ROW = {
  id: 'partner-name-row', updated_at: new Date().toISOString(), facts_pack_json: [], description: PLACE_NAME,
  audio_url: null as string | null, generation_meta: { kind: 'partner_name_only' },
  name: PLACE_NAME, verification_status: 'approved', is_original: false, generation_kind: null,
};

function partnerPlaceScenario(asked: Record<string, unknown> | null, candidates: unknown[]) {
  authorScenario(asked, candidates);
  scenario.tables.attractions = {
    name: PLACE_NAME, city: 'Búzios', state: 'RJ', country: 'Brazil', entity_kind: 'place', type: null,
    partner_client_id: '77777777-7777-4777-8777-777777777777',
  };
}
const askedAboutPartner = (language: string, gender: 'male' | 'female', extra: Record<string, unknown> = {}) =>
  request({ poi_id: PARTNER_PLACE_ID, language, gender, ...extra });

Deno.test('BR-B2B-016 item 10 (#1340): the TTS of the name row of a free tier partner keeps partner_name_only', async () => {
  partnerPlaceScenario({ ...PARTNER_NAME_ROW }, []);
  ttsAndGemini('A story about the bar the model found on the web.');
  try {
    const response = await handler(askedAboutPartner('pt-br', 'male'));
    const answer = await response.json();
    assert(response.status === 200, JSON.stringify(answer));
    assertEquals((writtenText()?.values as Record<string, unknown>).description, PLACE_NAME);
    assert(fetchCalls.some((u) => u.includes('texttospeech.googleapis.com')), JSON.stringify(fetchCalls));
    assert(!searchedTheWeb(), 'the Master pack ran');
    // The CMS side of the same row (tests/api/partner-name-row-after-tts-1340.test.ts) is seeded with this fixture.
    assertEquals(writtenMeta(), AFTER_TTS.generation_meta);
  } finally {
    reset();
  }
});

Deno.test('BR-B2B-016 item 10 (#1340): a translation of the name row of a free tier partner keeps partner_name_only', async () => {
  partnerPlaceScenario(null, [{ ...NAME_CANDIDATE, generation_meta: { kind: 'partner_name_only' } }]);
  ttsAndGemini("Zé's Bar");
  try {
    const response = await handler(askedAboutPartner('en-us', 'male', { generate_audio: false }));
    const answer = await response.json();
    assert(response.status === 200, JSON.stringify(answer));
    assertEquals((writtenText()?.values as Record<string, unknown>).description, "Zé's Bar");
    assertEquals([writtenMeta().kind, writtenMeta().via, writtenMeta().source_language], ['partner_name_only', 'translation', 'pt-br']);
    assertEquals(writtenMeta().origin, undefined);
  } finally {
    reset();
  }
});

Deno.test('BR-B2B-016 item 1 (#1340): the TTS of the paid story of a partner is tts_only, as before', async () => {
  partnerPlaceScenario({ ...PARTNER_NAME_ROW, description: 'Meu avô abriu a cantina em 1962.', generation_meta: { kind: 'partner_story_script' } }, []);
  ttsAndGemini('A story about the bar the model found on the web.');
  try {
    const response = await handler(askedAboutPartner('pt-br', 'male'));
    const answer = await response.json();
    assert(response.status === 200, JSON.stringify(answer));
    assertEquals((writtenText()?.values as Record<string, unknown>).description, 'Meu avô abriu a cantina em 1962.');
    assertEquals(writtenMeta().kind, 'tts_only');
  } finally {
    reset();
  }
});

Deno.test('BR-B2B-016 item 1 (#1340): a translation of the paid story of a partner is a translation, as before', async () => {
  partnerPlaceScenario(null, [{
    description: 'Meu avô abriu a cantina em 1962.', facts_pack_json: [], language: 'pt-br', is_original: false,
    generation_kind: null, generation_meta: { kind: 'partner_story_script' },
  }]);
  ttsAndGemini('My grandfather opened the canteen in 1962.');
  try {
    const response = await handler(askedAboutPartner('en-us', 'male', { generate_audio: false }));
    const answer = await response.json();
    assert(response.status === 200, JSON.stringify(answer));
    assertEquals([writtenMeta().kind, writtenMeta().source_language], ['translation', 'pt-br']);
  } finally {
    reset();
  }
});

Deno.test('BR-B2B-016 item 1 (#1340): force with the partner input over the name row writes the paid story, not the name', async () => {
  partnerPlaceScenario({ ...PARTNER_NAME_ROW }, []);
  // The partner input is an act of the CMS: from an app account it is dropped (#1522 security review).
  scenario.tables.cms_users = { role: 'editor' };
  ttsAndGemini('<master_description>Meu avô Aurélio abriu a cantina em 1962, no galpão do mercado.</master_description>');
  try {
    const response = await handler(askedAboutPartner('pt-br', 'male', {
      force: true,
      generate_audio: false,
      audio_duration: 12,
      partner_input: {
        name: PLACE_NAME, city: 'Búzios', socialHandle: null, withOffer: false,
        blocks: [{ id: 'story_founder', label: 'Who founded it?', answer: 'Meu avô Aurélio, em 1962.' }],
      },
    }));
    const answer = await response.json();
    assert(response.status === 200, JSON.stringify(answer));
    assert(((writtenText()?.values as Record<string, unknown>).description as string).includes('1962'));
    assertEquals(writtenMeta().kind, 'partner_story');
  } finally {
    reset();
  }
});

// ---------------------------------------------------------------------------------------------
// #1436: a TTS that throws after the text exists keeps the text (BR-CONTEUDO-004 items 4 and 5).

const VOICE_POI_ID = '66666666-6666-4666-8666-666666666666';
const PT_SOURCE = 'O farol fica no alto do morro e guia os barcos desde mil oitocentos e pouco.';
const FR_TEXT = 'Le phare domine la colline et guide les bateaux.';

/** Every chain on `attraction_descriptions`, to see the lock cleanup (`delete`) the fake does not record as a write. */
let descriptionChains: string[][] = [];

/** fr-fr is `stored` (or nothing), pt-br is a story to translate from. */
function voiceScenario(stored: Record<string, unknown> | null) {
  descriptionChains = [];
  scenario.user = PERMANENT;
  scenario.entitlement = { data: [{ state: 'metered' }], error: null };
  scenario.tables = {
    attractions: { name: 'Farol', city: 'Arraial do Cabo', state: 'RJ', country: 'Brazil', entity_kind: 'poi' },
    attraction_descriptions: (chain: string[]) => {
      descriptionChains.push([...chain]);
      if (isImportedRead(chain)) return [];
      if (chain.includes('upsert') && chain.includes('single')) return { id: 'fr-row' };
      if (chain.includes('maybeSingle')) return stored;
      if (chain.includes('neq')) {
        return [{ description: PT_SOURCE, facts_pack_json: ['farol'], language: 'pt-br', generation_meta: null }];
      }
      return null;
    },
  };
}

/** Gemini answers; Google refuses to speak (what it does past 5000 bytes), so the TTS throws a plain Error. */
function voiceRefused() {
  network.reply = (url) =>
    url.includes('texttospeech.googleapis.com')
      ? new Response('{"error":{"message":"input too long"}}', { status: 400, statusText: 'Bad Request' })
      : geminiText(FR_TEXT);
}

/** Model calls that write the text; the best-effort name translation (its prompt asks for an exonym) runs on every pass. */
const textModelCalls = () =>
  fetchCalls.filter((u, i) => u.includes('generativelanguage.googleapis.com') && !fetchBodies[i]?.includes('exonym'));
const ttsCalls = () => fetchCalls.filter((u) => u.includes('texttospeech.googleapis.com'));
/** The lock cleanup: the `delete` of a row with no text before, or the restore of the text before. */
const lockUndone = () => [
  ...descriptionChains.filter((c) => c.includes('delete')),
  ...descriptionWrites().filter((w) => w.op === 'update' && 'description' in (w.values as Record<string, unknown>)),
];

Deno.test('BR-CONTEUDO-004 item 4 (#1436): the TTS throws after the text was paid, the text is written without audio and answers 502', async () => {
  voiceScenario(null);
  voiceRefused();
  try {
    const response = await handler(request({ poi_id: VOICE_POI_ID, language: 'fr-fr', gender: 'male' }));
    const answer = await response.json();
    assertEquals(response.status, 502, JSON.stringify(answer));
    assertEquals(answer, { error: 'audio_synthesis_failed', rule: 'BR-CONTEUDO-004', reason: 'tts_failed' });
    assertEquals(textModelCalls().length, 1, JSON.stringify(fetchCalls));
    assertEquals(ttsCalls().length, 1, JSON.stringify(fetchCalls));
    const written = writtenText()?.values as Record<string, unknown> | undefined;
    assert(written, `the paid text was never written: ${JSON.stringify(descriptionWrites())}`);
    assertEquals([written.description, written.audio_url], [FR_TEXT, null]);
    assertEquals(lockUndone(), [], 'the catch undid the lock over the text just written');
  } finally {
    reset();
  }
});

Deno.test('BR-CONTEUDO-004 item 4 (#1436): the next request for the text without audio only asks the voice, no model call', async () => {
  voiceScenario(null);
  voiceRefused();
  const failed = await handler(request({ poi_id: VOICE_POI_ID, language: 'fr-fr', gender: 'male' }));
  await failed.body?.cancel();
  const kept = writtenText()?.values as Record<string, unknown>;
  assertEquals(failed.status, 502);

  // The row the failure left, as the next lookup reads it.
  voiceScenario({
    id: 'fr-row',
    updated_at: kept.updated_at,
    facts_pack_json: kept.facts_pack_json,
    description: kept.description,
    audio_url: null,
    generation_meta: { kind: 'translation', source_language: 'pt-br', grounded: null },
    name: 'Phare',
    verification_status: kept.verification_status,
    is_original: false,
    generation_kind: 'translation',
  });
  ttsAndGemini('A text the model must not be asked for.');
  try {
    const response = await handler(request({ poi_id: VOICE_POI_ID, language: 'fr-fr', gender: 'male' }));
    const answer = await response.json();
    assertEquals(response.status, 200, JSON.stringify(answer));
    assertEquals(textModelCalls(), [], 'the text was paid again');
    assertEquals(ttsCalls().length, 1);
    const written = writtenText()?.values as Record<string, unknown>;
    assertEquals(written.description, FR_TEXT);
    assert(String(written.audio_url).includes(`${VOICE_POI_ID}-fr-fr-male.mp3`), JSON.stringify(written));
    assertEquals(writtenMeta().kind, 'tts_only');
  } finally {
    reset();
  }
});

Deno.test('BR-CONTEUDO-004 item 4 (#1436): a text without audio whose voice is refused again keeps its text, and the retry costs only the TTS', async () => {
  voiceScenario({
    id: 'fr-row',
    updated_at: new Date().toISOString(),
    facts_pack_json: ['phare'],
    description: FR_TEXT,
    audio_url: null,
    generation_meta: { kind: 'translation' },
    name: 'Phare',
    verification_status: 'approved',
    is_original: false,
    generation_kind: 'translation',
  });
  voiceRefused();
  try {
    const response = await handler(request({ poi_id: VOICE_POI_ID, language: 'fr-fr', gender: 'male' }));
    const answer = await response.json();
    assertEquals(response.status, 502, JSON.stringify(answer));
    assertEquals(answer.reason, 'tts_failed');
    assertEquals(textModelCalls(), []);
    assertEquals(ttsCalls().length, 1);
    assertEquals((writtenText()?.values as Record<string, unknown>).description, FR_TEXT);
  } finally {
    reset();
  }
});
