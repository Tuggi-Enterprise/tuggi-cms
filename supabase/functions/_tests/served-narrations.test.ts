/**
 * #1531, BR-AUDIO-033 items 12 and 13: what an Edge Function served with a voice is written to
 * `drive.record_served_narrations`, and nothing of it can hold back or break the narration. Contract:
 * `docs/contracts/edge-functions.md`, section "Registro do que foi servido". The wiring of each function is proved in
 * its own suite (`generate-description-free-short`, `generate-description-creator-place-story`,
 * `generate-translated-audio-stop-variant`).
 *
 * Run (from supabase/functions): deno test --allow-all --no-check --import-map=_tests/import_map.json \
 *   _tests/served-narrations.test.ts
 */
import { assert, assertEquals } from './assert.ts';
import { recordingAdmin } from './fakes/recording-admin.ts';
import {
  creatorTextServed,
  MAX_SERVED_ITEMS_PER_CALL,
  pointNarrationServed,
  recordServedNarrations,
  type ServedNarration,
} from '../_shared/served-narrations.ts';

const USER = '22222222-2222-4222-8222-222222222222';
const POINT = '55555555-5555-4555-8555-555555555555';
const ROUTE = '44444444-4444-4444-8444-444444444444';

/** Captures the console while `run` runs. */
export async function captureLogs(run: () => Promise<unknown>): Promise<string[]> {
  const lines: string[] = [];
  const saved = { log: console.log, warn: console.warn, error: console.error };
  const keep = (...args: unknown[]) => void lines.push(args.map(String).join(' '));
  console.log = keep;
  console.warn = keep;
  console.error = keep;
  try {
    await run();
  } finally {
    Object.assign(console, saved);
  }
  return lines;
}

Deno.test('BR-AUDIO-033 item 1 (#1531): only full and short with a voice are served narrations; the name, the invite, null and text are not', () => {
  assertEquals(pointNarrationServed(POINT, { variant: 'full', audio_url: 'http://a/l.mp3' }), {
    point_ref: POINT, source: 'point_narration', variant: 'full', route_id: null,
  });
  assertEquals(pointNarrationServed(POINT, { variant: 'short', audio_url: 'http://a/s.mp3' })?.variant, 'short');
  for (const answer of [
    { variant: 'name', audio_url: 'http://a/n.mp3' },
    { variant: 'invite', audio_url: null },
    { variant: null, audio_url: null },
    { variant: 'full', audio_url: null },
    { variant: 'short', audio_url: '' },
    null,
  ]) {
    assertEquals(pointNarrationServed(POINT, answer), null, JSON.stringify(answer));
    assertEquals(creatorTextServed(POINT, ROUTE, answer), null, JSON.stringify(answer));
  }
});

Deno.test('BR-AUDIO-033 item 13 (#1531): the creator text carries its route, the point narration never does', () => {
  assertEquals(creatorTextServed(POINT, ROUTE, { variant: 'short', audio_url: 'http://a/s.mp3' }), {
    point_ref: POINT, source: 'creator_text', variant: 'short', route_id: ROUTE,
  });
  assertEquals(creatorTextServed(POINT, '', { variant: 'full', audio_url: 'http://a/l.mp3' }), null);
});

Deno.test('#1531: one call to drive.record_served_narrations with the account and every item, a repeated item once', async () => {
  const { admin, queries } = recordingAdmin(() => ({ data: { items: 2, recorded: 2 }, error: null }));
  const full = pointNarrationServed(POINT, { variant: 'full', audio_url: 'x' })!;
  const story = creatorTextServed(POINT, ROUTE, { variant: 'full', audio_url: 'y' })!;
  await recordServedNarrations(admin, USER, [full, story, { ...full }], 'Test');
  assertEquals(queries.map((q) => [q.schema, q.target, q.kind]), [['drive', 'record_served_narrations', 'rpc']]);
  assertEquals(queries[0].rpcArgs, { p_user_id: USER, p_items: [full, story] });
});

Deno.test('#1531: nothing served, or no account, makes no call', async () => {
  const { admin, queries } = recordingAdmin(() => ({ data: null, error: null }));
  await recordServedNarrations(admin, USER, [], 'Test');
  await recordServedNarrations(admin, '', [pointNarrationServed(POINT, { variant: 'full', audio_url: 'x' })!], 'Test');
  assertEquals(queries.length, 0);
});

Deno.test('#1531: above 1000 items the answer goes in pieces of 1000', async () => {
  const { admin, queries } = recordingAdmin(() => ({ data: { recorded: 0 }, error: null }));
  const items: ServedNarration[] = Array.from({ length: MAX_SERVED_ITEMS_PER_CALL + 1 }, (_, i) => ({
    point_ref: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, source: 'point_narration', variant: 'full', route_id: null,
  }));
  await recordServedNarrations(admin, USER, items, 'Test');
  assertEquals(queries.map((q) => (q.rpcArgs!.p_items as unknown[]).length), [1000, 1]);
});

Deno.test('#1531: an error of the database, the function missing or a throw never rejects, and the log names no account and no point', async () => {
  const item = creatorTextServed(POINT, ROUTE, { variant: 'full', audio_url: 'x' })!;
  for (const failing of [
    recordingAdmin(() => ({ data: null, error: { code: 'PGRST202', message: `function for ${USER}` } })).admin,
    recordingAdmin(() => ({ data: null, error: { code: '22023' } })).admin,
    { schema: () => ({ rpc: () => Promise.reject(new TypeError(`fetch failed for ${POINT}`)) }) },
    { schema: () => ({ rpc: () => { throw new Error(USER); } }) },
  ]) {
    const lines = await captureLogs(() => recordServedNarrations(failing, USER, [item], 'Test'));
    assertEquals(lines.length, 1, lines.join('\n'));
    assert(lines[0].startsWith('[Test] served narrations not recorded ('), lines[0]);
    for (const secret of [USER, POINT, ROUTE]) assert(!lines[0].includes(secret), lines[0]);
  }
});

Deno.test('#1531: the answer of the database is logged with counts and the reason only (guest, objected, switch off)', async () => {
  for (const [data, line] of [
    [{ items: 1, recorded: 1 }, '[Test] served narrations: 1 recorded of 1'],
    [{ items: 1, recorded: 0, reason: 'guest' }, '[Test] served narrations: 0 recorded of 1, reason: guest'],
    [{ items: 1, recorded: 0, reason: 'objected' }, '[Test] served narrations: 0 recorded of 1, reason: objected'],
  ] as const) {
    const { admin } = recordingAdmin(() => ({ data, error: null }));
    const lines = await captureLogs(() =>
      recordServedNarrations(admin, USER, [pointNarrationServed(POINT, { variant: 'full', audio_url: 'x' })!], 'Test')
    );
    assertEquals(lines, [line]);
  }
});
