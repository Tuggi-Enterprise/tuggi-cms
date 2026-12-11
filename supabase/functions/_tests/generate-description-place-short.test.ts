/**
 * #1527: the short of a place whose plan ended, served or written from the archive of its last story
 * (BR-MONETIZACAO-092 item 9.d, BR-B2B-019 item 9, BR-CONTEUDO-011 items 7 and 10.c; contract banco-para-cms Parte 40).
 *
 * Module level, with a client that records the arguments of every query, so the filters, the lock written before the
 * first paid call, and the absence of the migration `20261210231000` are proved, not assumed.
 *
 * Run (from supabase/functions): deno test --allow-all --no-check --import-map=_tests/import_map.json \
 *   _tests/generate-description-place-short.test.ts
 */
import { assert, assertEquals } from './assert.ts';
import { argsOf, type Answer, type RecordedQuery, recordFetch, recordingAdmin, suppliersReply, writeOf } from './fakes/recording-admin.ts';
import {
  PLACE_SHORT_LOCK_TEXT,
  pickPlaceShortSource,
  placeShortServable,
  serveOrProducePlaceShort,
} from '../generate-description/short-variant.ts';
import { GenerationFailure } from '../_shared/generation-failures.ts';

const PLACE_ID = '77777777-7777-4777-8777-777777777777';
const ARCHIVE_ID = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1';
const STORY = 'O Bar do Zé abriu em 1962 e o pastel de camarão nasceu na cozinha da dona Lia, que ainda frita aos sábados.';
const SHORT = 'Bar do Zé: o pastel de camarão nasceu aqui, em 1962, na cozinha da dona Lia.';
const SOURCE = { archive_id: ARCHIVE_ID, language: 'pt-br', gender: 'male', description: STORY };

function world(opts: {
  row?: Record<string, unknown> | null;
  rowError?: string;
  sources?: unknown[] | null;
  sourcesError?: string;
  insertError?: string;
  lockTaken?: boolean;
  voiceLockTaken?: boolean;
}): Answer {
  return (q: RecordedQuery) => {
    if (q.kind === 'rpc' && q.target === 'place_short_source') {
      return opts.sourcesError ? { data: null, error: { code: opts.sourcesError } } : { data: opts.sources ?? [], error: null };
    }
    if (q.target === 'attraction_descriptions') return { data: [], error: null };
    if (q.target !== 'attraction_free_descriptions') return { data: null, error: null };
    const write = writeOf(q);
    if (!write) return opts.rowError ? { data: null, error: { code: opts.rowError } } : { data: opts.row ?? null, error: null };
    if (write === 'insert') return opts.insertError ? { data: null, error: { code: opts.insertError } } : { data: { id: 'new-row' }, error: null };
    if (write === 'update') {
      const values = argsOf(q, 'update')![0] as Record<string, unknown>;
      if (!('description_text' in values) && values.generating_by && opts.voiceLockTaken) return { data: [], error: null };
      return { data: values.description_text === PLACE_SHORT_LOCK_TEXT && opts.lockTaken ? [] : [{ id: 'x' }], error: null };
    }
    return { data: null, error: null };
  };
}

const guardTrail = (trail: string[]) => ({
  claim: () => {
    trail.push('slot');
    return Promise.resolve();
  },
  paying: () => {},
});

const REQ = { poiId: PLACE_ID, language: 'pt-br', gender: 'male' as const, withVoice: true, poiName: 'Bar do Zé' };
const deps = (admin: unknown) => ({ admin, geminiKey: 'g', ttsKey: 't' });
const writes = (queries: RecordedQuery[]) => queries.filter((q) => q.target === 'attraction_free_descriptions' && writeOf(q));
const paid = (trail: string[]) => trail.filter((t) => t.startsWith('fetch:'));

Deno.test('BR-MONETIZACAO-092 9.d (#1527): the short of a place with its source_archive_id is served, no slot and nothing paid', async () => {
  const { admin, queries, trail } = recordingAdmin(world({
    row: { id: 'ps', language: 'pt-br', gender: 'male', name: 'Bar do Zé', description_text: SHORT, audio_url: 'http://a/ps.mp3', source_archive_id: ARCHIVE_ID },
  }));
  const answer = await serveOrProducePlaceShort(deps(admin), { ...REQ, guard: guardTrail(trail) });
  assertEquals([answer?.variant, answer?.audio_url], ['short', 'http://a/ps.mp3']);
  const read = queries[0];
  assertEquals((argsOf(read, 'select')![0] as string).includes('source_archive_id'), true);
  assertEquals(read.ops.filter((o) => o.method === 'eq').map((o) => o.args), [['attraction_id', PLACE_ID], ['language', 'pt-br'], ['gender', 'male']]);
  assertEquals([trail.includes('slot'), paid(trail).length, writes(queries).length], [false, 0, 0]);
});

Deno.test('BR-B2B-019 item 9 (#1527): a row of another source is never the place short; it is replaced, with the lock written before the slot and the first paid call', async () => {
  const { admin, queries, trail } = recordingAdmin(world({
    row: { id: 'old', language: 'pt-br', gender: 'male', description_text: 'curta da Tuggi', audio_url: 'http://a/old.mp3', source_description_id: 'long-1', source_archive_id: null },
    sources: [SOURCE],
  }));
  const restore = recordFetch(trail, suppliersReply({ short: SHORT }));
  try {
    const answer = await serveOrProducePlaceShort(deps(admin), { ...REQ, guard: guardTrail(trail) });
    assertEquals([answer?.variant, answer?.description, answer?.status], ['short', SHORT, 'generated']);
  } finally {
    restore();
  }
  const [lock, finish] = writes(queries);
  const locked = argsOf(lock, 'update')![0] as Record<string, unknown>;
  assertEquals(
    [locked.description_text, locked.source_archive_id, locked.source_description_id, locked.source_free_description_id, locked.audio_url],
    [PLACE_SHORT_LOCK_TEXT, ARCHIVE_ID, null, null, null],
  );
  assertEquals(argsOf(lock, 'eq'), ['id', 'old']);
  assert(String(argsOf(lock, 'or')![0]).startsWith('generating_since.is.null,generating_since.lt.'), 'a live lock is respected');
  const lockAt = trail.findIndex((t) => t.startsWith('db:attraction_free_descriptions:update'));
  assert(lockAt >= 0 && lockAt < trail.indexOf('slot') && trail.indexOf('slot') < trail.findIndex((t) => t.startsWith('fetch:')), trail.join(' > '));
  const done = argsOf(finish, 'update')![0] as Record<string, unknown>;
  assertEquals([done.description_text, done.generating_by, done.generating_since], [SHORT, null, null]);
  assert(String(done.audio_url).includes(`short_audio/`), String(done.audio_url));
  assertEquals((done.generation_meta as Record<string, unknown>).kind, 'short_from_archive');
  assertEquals(finish.ops.filter((o) => o.method === 'eq').map((o) => o.args[0]), ['id', 'generating_by']);
});

Deno.test('BR-CONTEUDO-011 10.c (#1527): with no row, the short is written as a new row from the archive story in the language asked', async () => {
  const { admin, queries, trail } = recordingAdmin(world({
    row: null,
    sources: [{ ...SOURCE, language: 'en', description: 'Bar do Zé opened in 1962.' }, SOURCE],
  }));
  let composed = '';
  const restore = recordFetch(trail, (url, body) => {
    if (body.includes('SHORT version')) composed = body;
    return suppliersReply({ short: SHORT })(url, body);
  });
  try {
    await serveOrProducePlaceShort(deps(admin), { ...REQ, guard: guardTrail(trail) });
  } finally {
    restore();
  }
  const insert = argsOf(writes(queries)[0], 'insert')![0] as Record<string, unknown>;
  assertEquals([insert.attraction_id, insert.language, insert.gender, insert.source_archive_id], [PLACE_ID, 'pt-br', 'male', ARCHIVE_ID]);
  assert(composed.includes('pastel de camarão'), 'written from the pt-br story, not the English one');
});

Deno.test('#1527: before the migration 20261210231000 the place has no short, and nothing is claimed, paid or written', async () => {
  for (const world_ of [world({ rowError: '42703' }), world({ row: null, sourcesError: '42883' }), world({ row: null, sourcesError: 'PGRST202' })]) {
    const { admin, queries, trail } = recordingAdmin(world_);
    const restore = recordFetch(trail, suppliersReply({ short: SHORT }));
    try {
      assertEquals(await serveOrProducePlaceShort(deps(admin), { ...REQ, guard: guardTrail(trail) }), null);
    } finally {
      restore();
    }
    assertEquals([trail.includes('slot'), paid(trail).length, writes(queries).length], [false, 0, 0]);
  }
});

Deno.test('#1527: a read of the archive that fails for another reason is an error, never a guess', async () => {
  const { admin } = recordingAdmin(world({ row: null, sourcesError: '57014' }));
  let thrown = '';
  try {
    await serveOrProducePlaceShort(deps(admin), REQ);
  } catch (e) {
    thrown = String(e);
  }
  assert(thrown.includes('place_short_source_failed: 57014'), thrown);
});

Deno.test('BR-B2B-019 item 9 (#1527): an archive with no story, or a lock another request holds, plays the name, nothing paid', async () => {
  const cases: Answer[] = [
    world({ row: null, sources: [] }),
    world({ row: null, sources: [SOURCE], insertError: '23505' }),
    world({ row: { id: 'r', description_text: 'x', source_archive_id: null }, sources: [SOURCE], lockTaken: true }),
    world({ row: { id: 'r', description_text: PLACE_SHORT_LOCK_TEXT, source_archive_id: ARCHIVE_ID, generating_since: new Date().toISOString(), generating_by: 'other' } }),
  ];
  for (const answer of cases) {
    const { admin, trail } = recordingAdmin(answer);
    const restore = recordFetch(trail, suppliersReply({ short: SHORT }));
    try {
      assertEquals(await serveOrProducePlaceShort(deps(admin), { ...REQ, guard: guardTrail(trail) }), null);
    } finally {
      restore();
    }
    assertEquals([trail.includes('slot'), paid(trail).length], [false, 0], trail.join(' > '));
  }
});

Deno.test('#1527: a writing that fails leaves no locked row behind and throws the typed failure', async () => {
  const { admin, queries, trail } = recordingAdmin(world({ row: null, sources: [SOURCE] }));
  const restore = recordFetch(trail, suppliersReply({ short: SHORT, ttsStatus: 500 }));
  let failure: unknown;
  try {
    await serveOrProducePlaceShort(deps(admin), { ...REQ, guard: guardTrail(trail) });
  } catch (e) {
    failure = e;
  } finally {
    restore();
  }
  assert(failure instanceof GenerationFailure, String(failure));
  const dropped = writes(queries).find((q) => writeOf(q) === 'delete')!;
  assertEquals(dropped.ops.filter((o) => o.method === 'eq').map((o) => o.args), [['id', 'new-row'], ['generating_by', (argsOf(writes(queries)[0], 'insert')![0] as Record<string, unknown>).generating_by]]);
});

Deno.test('#1527: the lock text is never served, and a row without its voice is not served to the guide', () => {
  assertEquals(placeShortServable({ source_archive_id: ARCHIVE_ID, description_text: PLACE_SHORT_LOCK_TEXT, audio_url: 'http://a' }, false), false);
  assertEquals(placeShortServable({ source_archive_id: ARCHIVE_ID, description_text: SHORT, audio_url: null }, true), false);
  assertEquals(placeShortServable({ source_archive_id: ARCHIVE_ID, description_text: SHORT, audio_url: null }, false), true);
  assertEquals(placeShortServable({ source_archive_id: null, description_text: SHORT, audio_url: 'http://a' }, true), false);
});

Deno.test('#1527 (contract Parte 40): the story the short is written from: same language and voice, the language, pt-br male, pt-br, any', () => {
  const r = (language: string, gender: string) => ({ archive_id: ARCHIVE_ID, language, gender, description: `${language}/${gender}` });
  const rows = [r('es', 'female'), r('pt-br', 'female'), r('pt-br', 'male'), r('en', 'female')];
  assertEquals(pickPlaceShortSource(rows, 'en', 'female')?.description, 'en/female');
  assertEquals(pickPlaceShortSource(rows, 'en', 'male')?.description, 'en/female');
  assertEquals(pickPlaceShortSource(rows, 'fr', 'female')?.description, 'pt-br/male');
  assertEquals(pickPlaceShortSource([r('pt-br', 'female'), r('es', 'male')], 'fr', 'male')?.description, 'pt-br/female');
  assertEquals(pickPlaceShortSource([r('es', 'male')], 'fr', 'male')?.description, 'es/male');
  assertEquals(pickPlaceShortSource([], 'fr', 'male'), null);
});

Deno.test('#1527 security review: a language outside the app audio languages and the free ones plays the name before any read, slot or paid call', async () => {
  for (const language of ['xx-yy', 'PT-BR', 'en-us; drop', '']) {
    const { admin, queries, trail } = recordingAdmin(world({ row: null, sources: [SOURCE] }));
    const restore = recordFetch(trail, suppliersReply({ short: SHORT }));
    try {
      assertEquals(await serveOrProducePlaceShort(deps(admin), { ...REQ, language, guard: guardTrail(trail) }), null);
    } finally {
      restore();
    }
    assertEquals([queries.length, trail.includes('slot'), paid(trail).length], [0, false, 0], language);
  }
});

Deno.test('BR-MONETIZACAO-092 item 5 (#1527): the languages of the free account (en, es, fr, it) still get the place short written', async () => {
  for (const language of ['en', 'es', 'fr', 'it', 'en-us']) {
    const { admin, queries, trail } = recordingAdmin(world({ row: null, sources: [SOURCE] }));
    const restore = recordFetch(trail, suppliersReply({ short: SHORT }));
    try {
      await serveOrProducePlaceShort(deps(admin), { ...REQ, language, guard: guardTrail(trail) });
    } finally {
      restore();
    }
    const insert = writes(queries).find((q) => writeOf(q) === 'insert');
    assertEquals((argsOf(insert!, 'insert')![0] as Record<string, unknown>).language, language);
  }
});

Deno.test('BR-CONTEUDO-010 (#1527 security review): a kept text that only needs its voice takes the slot after the lock, and none when another holds it', async () => {
  const kept = { id: 'r', language: 'pt-br', gender: 'male', description_text: SHORT, audio_url: null, source_archive_id: ARCHIVE_ID };
  {
    const { admin, trail } = recordingAdmin(world({ row: kept, voiceLockTaken: true }));
    const restore = recordFetch(trail, suppliersReply({ short: SHORT }));
    let failure: unknown;
    try {
      await serveOrProducePlaceShort(deps(admin), { ...REQ, guard: guardTrail(trail) });
    } catch (e) {
      failure = e;
    } finally {
      restore();
    }
    assert(failure instanceof GenerationFailure && failure.code === 'generation_locked', String(failure));
    assertEquals([trail.includes('slot'), paid(trail).length], [false, 0], trail.join(' > '));
  }
  {
    const { admin, trail } = recordingAdmin(world({ row: kept }));
    const restore = recordFetch(trail, suppliersReply({ short: SHORT }));
    try {
      const answer = await serveOrProducePlaceShort(deps(admin), { ...REQ, guard: guardTrail(trail) });
      assertEquals(answer?.status, 'generated');
    } finally {
      restore();
    }
    const lockAt = trail.findIndex((t) => t.startsWith('db:attraction_free_descriptions:update'));
    assert(lockAt >= 0 && lockAt < trail.indexOf('slot') && trail.indexOf('slot') < trail.findIndex((t) => t.startsWith('fetch:')), trail.join(' > '));
  }
});
