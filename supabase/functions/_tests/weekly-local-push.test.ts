/**
 * #1047: the weekly push sender, `_shared/weekly-local-push.ts` and `weekly-local-push/index.ts`.
 * BR-COMUNICACAO-019 item 3.m, BR-COMUNICACAO-012 item 1.7.
 *
 * #1205: the claim is paged (`p_limit`), and the handler takes an optional `now` to replay an hour.
 *
 * The module gets a fake `drive` client and a fake `send`, so every claim row, every `/send` body
 * and every `finish_weekly_push` call is read back. The handler tests prove the gate in front and,
 * with the real sender of `_shared/push-send.ts`, that a run reaches FCM with no call to another
 * function (#1046).
 *
 * #1316 (epic #1312): the campaign of each kind (`drive.push_campaign_bundle`) is read once per run;
 * a campaign switched off sends nothing, the send names the campaign, and the same run pages the
 * fixed-text campaigns of the CMS (`drive.claim_campaign_push`, `finish_campaign_push`). The texts
 * below are fixtures; the product copy lives in the campaigns.
 */
import { assert, assertEquals } from './assert.ts';
import { fetchCalls, loadHandler, network, scenario } from './harness.ts';
import { type DriveRpc, PUSH_KINDS } from '../_shared/push-gate.ts';
import { bundleAnswer, bundleOf, CAMPAIGN_ID, forms } from './fakes/campaign-bundle.ts';
import { parsePushCampaignBundle } from '../_shared/push-campaign.ts';
import {
  CLAIM_PAGE_SIZE,
  MAX_CLAIM_PAGES,
  parseRunBody,
  runWeeklyLocalPush,
  SEND_CONCURRENCY,
  WEEKLY_PUSH_KINDS,
  type WeeklyPushDeps,
} from '../_shared/weekly-local-push.ts';
import { reminderReachable, tripQuestionPush } from '../_shared/trip-question.ts';

/** The tally of a run with no trip question in it. */
const NO_QUESTION = { asked: 0, marked: 0, already_spent: 0, mark_failed: 0 };

/** The tally of a run with no CMS campaign due. */
const NO_CAMPAIGNS = { claimed: 0, outcomes: { sent: 0, denied: 0, not_delivered: 0, failed: 0 }, invalid: 0, unfinished: 0, claim_error: null };

const SIX = ['pt', 'en', 'es', 'fr', 'it', 'de'] as const;
/** The question of the first Sunday, per language: fixtures, not copy. */
const QUESTION_TEXTS = {
  next_ask: Object.fromEntries(SIX.map((l) => [l, forms(`Next trip? ${l}`, `Add the date, we remind you ${l}`)])),
  next_ask_no_reminder: Object.fromEntries(SIX.map((l) => [l, forms(`Next trip? ${l}`, `Add the date ${l}`)])),
};
const PIECE_TEXTS = {
  event: { pt: forms('Evento {{name}}', 'Em {{city}}') },
  route: { pt: forms('Rota {{name}}', 'Em {{city}}') },
  reminder_city: { pt: forms('Lembrete', 'Em {{city}}'), en: forms('Reminder', 'In {{city}}') },
};

/** The bundle of each weekly kind, as `drive.push_campaign_bundle` answers it. */
function weeklyBundle(kind: unknown, over: Record<string, unknown> = {}): Record<string, unknown> {
  return bundleOf(String(kind), kind === 'weekly_first_sunday_local' ? QUESTION_TEXTS : PIECE_TEXTS, over);
}

const USER_A = '33333333-3333-4333-8333-333333333333';
const USER_B = '44444444-4444-4444-8444-444444444444';

function claimRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    send_id: 101,
    user_id: USER_A,
    piece: 'thursday',
    push_kind: 'weekly_thursday_local',
    local_date: '2026-10-29',
    language: 'pt',
    variant: 'event',
    title: 'Hoje à noite em Búzios: “Festival de Jazz”',
    body: 'Começa às 20h, a 3 km de você. Toque para ver.',
    deeplink: 'tuggi://event?id=55555555-5555-4555-8555-555555555555',
    item_id: '55555555-5555-4555-8555-555555555555',
    ...overrides,
  };
}

interface Trail {
  rpcs: Array<{ fn: string; args?: Record<string, unknown> }>;
  sends: Array<{ body: Record<string, unknown> }>;
  logs: string[];
}

type RpcAnswer = { data: unknown; error: { code?: string } | null };

/**
 * A fake run: `claim` is what the claim answers (a function answers per page, 1 first), `reply`
 * what the sender answers for each body. A fixed answer is the first page; later pages are empty.
 */
function fakeRun(
  claim: RpcAnswer | ((page: number) => RpcAnswer),
  reply: (body: Record<string, unknown>) => Response | Promise<Response>,
  finishAnswer: (args: Record<string, unknown>) => { data: unknown; error: { code?: string } | null } = () => ({
    data: true,
    error: null,
  }),
  other?: (fn: string, args: Record<string, unknown>) => RpcAnswer | undefined,
): { deps: WeeklyPushDeps; trail: Trail } {
  const trail: Trail = { rpcs: [], sends: [], logs: [] };
  let page = 0;
  const drive: DriveRpc = {
    rpc(fn, args) {
      trail.rpcs.push({ fn, args });
      if (fn === 'claim_weekly_push') {
        page += 1;
        if (typeof claim === 'function') return Promise.resolve(claim(page));
        return Promise.resolve(page === 1 ? claim : { data: [], error: null });
      }
      if (fn === 'finish_weekly_push') return Promise.resolve(finishAnswer(args ?? {}));
      const answer = other?.(fn, args ?? {});
      if (answer) return Promise.resolve(answer);
      if (fn === 'push_campaign_bundle') return Promise.resolve(bundleAnswer(weeklyBundle(args?.p_push_kind)));
      if (fn === 'claim_campaign_push') return Promise.resolve({ data: [], error: null });
      return Promise.resolve({ data: null, error: { code: 'unexpected' } });
    },
  };
  const deps: WeeklyPushDeps = {
    drive,
    // The answer `/send` would give, read the way the route writes it: status and JSON body.
    send: async (body) => {
      trail.sends.push({ body });
      const res = await reply(body);
      return { status: res.status, body: await res.json().catch(() => null) };
    },
    log: (line) => trail.logs.push(line),
  };
  return { deps, trail };
}

/** The answer of a one-person `/send` whose gate said `outcome`. */
function gateAnswer(outcome: string, status = 200): Response {
  return new Response(JSON.stringify({ success: true, result: {}, gate: { [outcome]: 1 } }), { status });
}

function finishes(trail: Trail): Array<Record<string, unknown> | undefined> {
  return trail.rpcs.filter((c) => c.fn === 'finish_weekly_push').map((c) => c.args);
}

function claims(trail: Trail): Array<Record<string, unknown> | undefined> {
  return trail.rpcs.filter((c) => c.fn === 'claim_weekly_push').map((c) => c.args);
}

/** `count` claim rows with distinct send ids starting at `first`. */
function page(count: number, first: number): Record<string, unknown>[] {
  return Array.from({ length: count }, (_, i) => claimRow({ send_id: first + i }));
}

Deno.test('BR-COMUNICACAO-019 3.m (#1047): a claim row becomes one /send with the row push_kind and deeplink, then closes sent', async () => {
  const { deps, trail } = fakeRun({ data: [claimRow()], error: null }, () => gateAnswer('sent'));
  const report = await runWeeklyLocalPush(deps);

  assertEquals(trail.sends.length, 1);
  const send = trail.sends[0];
  assertEquals(send.body.type, 'user');
  assertEquals(send.body.userIds, [USER_A]);
  assertEquals(send.body.push_kind, 'weekly_thursday_local');
  const notification = send.body.notification as { data: Record<string, unknown> };
  assertEquals(notification.data.deeplink, 'tuggi://event?id=55555555-5555-4555-8555-555555555555');
  assertEquals(notification.data.type, 'weekly_thursday_local');
  assertEquals(finishes(trail), [{ p_send_id: 101, p_outcome: 'sent' }]);
  assertEquals(report, { claimed: 1, outcomes: { sent: 1, denied: 0, not_delivered: 0, failed: 0 }, invalid: 0, unfinished: 0, trip_question: NO_QUESTION, campaigns: NO_CAMPAIGNS });
});

Deno.test('BR-COMUNICACAO-019 3.m (#1047): title and body reach /send exactly as the database wrote them', async () => {
  const title = '  Sábado: “Rota dos Fortes”, Cabo Frio — 4 paradas ';
  const body = 'Linha 1\nLinha 2 com acento: é, ç, ã. {name}';
  const { deps, trail } = fakeRun(
    { data: [claimRow({ push_kind: 'weekly_saturday_local', variant: 'route', title, body, deeplink: 'tuggi://route?id=x' })], error: null },
    () => gateAnswer('sent'),
  );
  await runWeeklyLocalPush(deps);
  const notification = trail.sends[0].body.notification as Record<string, unknown>;
  assertEquals([notification.title, notification.body], [title, body]);
  assertEquals(trail.sends[0].body.push_kind, 'weekly_saturday_local');
  assertEquals((notification.data as Record<string, unknown>).variant, 'route');
});

Deno.test('BR-COMUNICACAO-019 3.m.8 (#1047): a send the gate denies closes denied', async () => {
  const { deps, trail } = fakeRun({ data: [claimRow()], error: null }, () => gateAnswer('denied'));
  const report = await runWeeklyLocalPush(deps);
  assertEquals(finishes(trail), [{ p_send_id: 101, p_outcome: 'denied' }]);
  assertEquals(report.outcomes.denied, 1);
});

Deno.test('BR-COMUNICACAO-019 3.m (#1047): no device closes not_delivered', async () => {
  const { deps, trail } = fakeRun({ data: [claimRow()], error: null }, () => gateAnswer('not_delivered'));
  await runWeeklyLocalPush(deps);
  assertEquals(finishes(trail), [{ p_send_id: 101, p_outcome: 'not_delivered' }]);
});

Deno.test('#1047: every error of the send closes failed and is logged without the person', async () => {
  const errors: Array<[string, (body: Record<string, unknown>) => Response | Promise<Response>]> = [
    ['thrown', () => Promise.reject(new TypeError('network down for 33333333-3333-4333-8333-333333333333'))],
    ['500', () => new Response('{"error":"boom"}', { status: 500 })],
    ['400 unknown kind', () => new Response('{"error":"INVALID_PUSH_KIND"}', { status: 400 })],
    ['2xx without a tally', () => new Response('{"success":true}', { status: 200 })],
    ['2xx not json', () => new Response('ok', { status: 200 })],
    ['gate_error', () => gateAnswer('gate_error')],
    ['gate_missing', () => gateAnswer('gate_missing')],
    ['failed', () => gateAnswer('failed')],
  ];
  for (const [name, reply] of errors) {
    const { deps, trail } = fakeRun({ data: [claimRow()], error: null }, reply);
    const report = await runWeeklyLocalPush(deps);
    assertEquals([name, finishes(trail)], [name, [{ p_send_id: 101, p_outcome: 'failed' }]]);
    assertEquals([name, report.outcomes.failed], [name, 1]);
    const logs = trail.logs.join('\n');
    assert(logs.includes('failed'), `${name}: the failure was not logged`);
    assert(!logs.includes(USER_A), `${name}: the log carries the user id`);
    assert(!logs.includes('Festival'), `${name}: the log carries the copy`);
  }
});

Deno.test('#1047: a row that cannot be read is not sent and closes failed', async () => {
  const bad = [
    claimRow({ send_id: 201, push_kind: 'cms_broadcast' }),
    claimRow({ send_id: 202, push_kind: 'weekly_podium' }),
    claimRow({ send_id: 203, title: '   ' }),
    claimRow({ send_id: 204, deeplink: 'https://evil.test' }),
    claimRow({ send_id: 205, user_id: 'not-a-uuid' }),
  ];
  const { deps, trail } = fakeRun({ data: bad, error: null }, () => gateAnswer('sent'));
  const report = await runWeeklyLocalPush(deps);
  assertEquals(trail.sends.length, 0);
  assertEquals(
    finishes(trail),
    [201, 202, 203, 204, 205].map((id) => ({ p_send_id: id, p_outcome: 'failed' })),
  );
  assertEquals([report.invalid, report.outcomes.failed, report.unfinished], [5, 5, 0]);
});

Deno.test('#1047: a failed claim throws, so the handler answers 500 and nothing is sent', async () => {
  const { deps, trail } = fakeRun({ data: null, error: { code: '42501' } }, () => gateAnswer('sent'));
  let thrown = '';
  try {
    await runWeeklyLocalPush(deps);
  } catch (error) {
    thrown = (error as { code?: string }).code ?? '';
  }
  assertEquals(thrown, '42501');
  assertEquals(trail.sends.length, 0);
});

Deno.test('#1047: a finish that errors or finds the row closed is counted as unfinished, never hidden', async () => {
  const { deps, trail } = fakeRun(
    { data: [claimRow({ send_id: 301 }), claimRow({ send_id: 302, user_id: USER_B })], error: null },
    () => gateAnswer('sent'),
    (args) => (args.p_send_id === 301 ? { data: null, error: { code: '57014' } } : { data: false, error: null }),
  );
  const report = await runWeeklyLocalPush(deps);
  assertEquals([report.outcomes.sent, report.unfinished], [2, 2]);
  assert(trail.logs.some((l) => l.includes('finish 301') && l.includes('57014')));
  assert(trail.logs.some((l) => l.includes('finish 302') && l.includes('already closed')));
});

Deno.test('#1047: every claimed row is sent once and closed once, in batches', async () => {
  const rows = Array.from({ length: SEND_CONCURRENCY * 2 + 3 }, (_, i) => claimRow({ send_id: 1000 + i }));
  let inFlight = 0;
  let peak = 0;
  const { deps, trail } = fakeRun({ data: rows, error: null }, async () => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await new Promise((r) => setTimeout(r, 1));
    inFlight -= 1;
    return gateAnswer('sent');
  });
  const report = await runWeeklyLocalPush(deps);
  assertEquals(report.outcomes.sent, rows.length);
  assertEquals(finishes(trail).map((a) => a?.p_send_id).sort(), rows.map((r) => r.send_id).sort());
  assert(peak <= SEND_CONCURRENCY, `peak ${peak}`);
});

// ---- #1205: the claim in pages ----

Deno.test('BR-COMUNICACAO-019 3.m (#1205): three pages (50, 50, 7) are all sent and summed in one report', async () => {
  const pages = [page(50, 1000), page(50, 2000), page(7, 3000)];
  const { deps, trail } = fakeRun((n) => ({ data: pages[n - 1] ?? [], error: null }), () => gateAnswer('sent'));
  const report = await runWeeklyLocalPush(deps);
  assertEquals(CLAIM_PAGE_SIZE, 50);
  assertEquals(claims(trail).length, 3, 'the short page ends the run, no fourth claim');
  assertEquals(trail.sends.length, 107);
  assertEquals(finishes(trail).length, 107);
  assertEquals(report, { claimed: 107, outcomes: { sent: 107, denied: 0, not_delivered: 0, failed: 0 }, invalid: 0, unfinished: 0, trip_question: NO_QUESTION, campaigns: NO_CAMPAIGNS });
});

Deno.test('#1205: invalid rows, outcomes and unfinished rows of every page add up', async () => {
  const first = page(50, 1000);
  first[0] = claimRow({ send_id: 1000, push_kind: 'cms_broadcast' });
  const pages = [first, [claimRow({ send_id: 2000 }), claimRow({ send_id: 2001 })]];
  const { deps } = fakeRun(
    (n) => ({ data: pages[n - 1] ?? [], error: null }),
    (body) => gateAnswer((body.userIds as string[])[0] === USER_A ? 'denied' : 'sent'),
    (args) => (args.p_send_id === 2001 ? { data: false, error: null } : { data: true, error: null }),
  );
  const report = await runWeeklyLocalPush(deps);
  assertEquals(report, { claimed: 52, outcomes: { sent: 0, denied: 51, not_delivered: 0, failed: 1 }, invalid: 1, unfinished: 1, trip_question: NO_QUESTION, campaigns: NO_CAMPAIGNS });
});

Deno.test('#1205: a page shorter than the page size stops the run, an empty one too', async () => {
  for (const sizes of [[49], [0], [50, 0]]) {
    const { deps, trail } = fakeRun((n) => ({ data: page(sizes[n - 1] ?? 0, n * 1000), error: null }), () => gateAnswer('sent'));
    await runWeeklyLocalPush(deps);
    assertEquals([sizes, claims(trail).length], [sizes, sizes.length]);
  }
});

Deno.test('#1205: the page cap stops a claim that never runs dry, and says so in the log', async () => {
  const { deps, trail } = fakeRun((n) => ({ data: page(50, n * 1000), error: null }), () => gateAnswer('sent'));
  const report = await runWeeklyLocalPush(deps);
  assertEquals(MAX_CLAIM_PAGES, 40);
  assertEquals(claims(trail).length, MAX_CLAIM_PAGES);
  assertEquals(report.claimed, 50 * MAX_CLAIM_PAGES);
  assert(trail.logs.some((l) => l.includes('page cap')), 'the cap was not logged');
});

Deno.test('#1205: every claim carries p_limit, and p_now when the run has an instant', async () => {
  const now = new Date('2026-11-19T21:02:00.000Z');
  const pages = [page(50, 1000), page(3, 2000)];
  const { deps, trail } = fakeRun((n) => ({ data: pages[n - 1] ?? [], error: null }), () => gateAnswer('sent'));
  await runWeeklyLocalPush({ ...deps, now });
  assertEquals(claims(trail), [
    { p_limit: 50, p_now: '2026-11-19T21:02:00.000Z' },
    { p_limit: 50, p_now: '2026-11-19T21:02:00.000Z' },
  ]);

  const plain = fakeRun({ data: [], error: null }, () => gateAnswer('sent'));
  await runWeeklyLocalPush(plain.deps);
  assertEquals(claims(plain.trail), [{ p_limit: 50 }]);
});

Deno.test('#1205: a failed first claim still throws, with the code that aborted 2026-11-19', async () => {
  const { deps, trail } = fakeRun(() => ({ data: null, error: { code: '57014' } }), () => gateAnswer('sent'));
  let thrown = '';
  try {
    await runWeeklyLocalPush(deps);
  } catch (error) {
    thrown = (error as { code?: string }).code ?? '';
  }
  assertEquals(thrown, '57014');
  assertEquals(trail.sends.length, 0);
});

Deno.test('#1205: a failed second claim returns what already left, and logs the code', async () => {
  const { deps, trail } = fakeRun(
    (n) => (n === 1 ? { data: page(50, 1000), error: null } : { data: null, error: { code: '57014' } }),
    () => gateAnswer('sent'),
  );
  const report = await runWeeklyLocalPush(deps);
  assertEquals(claims(trail).length, 2);
  assertEquals(report, { claimed: 50, outcomes: { sent: 50, denied: 0, not_delivered: 0, failed: 0 }, invalid: 0, unfinished: 0, trip_question: NO_QUESTION, campaigns: NO_CAMPAIGNS });
  assert(trail.logs.some((l) => l.includes('claim page 2') && l.includes('57014')), 'the failed page was not logged');
});

// ---- #1205: the optional body of the handler ----

Deno.test('#1205: the body is empty, {} or carries an ISO 8601 now', () => {
  assertEquals(parseRunBody(''), {});
  assertEquals(parseRunBody('  '), {});
  assertEquals(parseRunBody('{}'), {});
  assertEquals(parseRunBody('{"other":1}'), {});
  const utc = parseRunBody('{"now":"2026-11-19T21:02:00Z"}') as { now: Date };
  assertEquals(utc.now.toISOString(), '2026-11-19T21:02:00.000Z');
  const offset = parseRunBody('{"now":"2026-11-19T18:02:00.000-03:00"}') as { now: Date };
  assertEquals(offset.now.toISOString(), '2026-11-19T21:02:00.000Z');
});

Deno.test('#1205: a now that is not an ISO 8601 date-time, or a body that is not an object, is invalid_now', () => {
  const bad = [
    '{"now":"2026-11-19"}',
    '{"now":"2026-11-19T18:02:00"}',
    '{"now":"19/11/2026 18:02"}',
    '{"now":"2026-13-40T99:99:00Z"}',
    '{"now":""}',
    '{"now":null}',
    '{"now":1763586120000}',
    '[]',
    '"2026-11-19T21:02:00Z"',
    'null',
    '{not json',
  ];
  for (const text of bad) assertEquals([text, parseRunBody(text)], [text, { error: 'invalid_now' }]);
});

Deno.test('BR-COMUNICACAO-019 3.m and 3.u.3 (#1047, #1276, #1316): the weekly kinds are unrequested, inside the quiet hours, with no cap', () => {
  for (const kind of [...WEEKLY_PUSH_KINDS, 'cms_campaign' as const]) {
    assertEquals([kind, PUSH_KINDS[kind]], [kind, { requested: false }]);
  }
  assertEquals([...WEEKLY_PUSH_KINDS], ['weekly_thursday_local', 'weekly_saturday_local', 'weekly_first_sunday_local']);
});

// ---- the handler: the gate in front of the run ----

const handler = await loadHandler('weekly-local-push');

function call(authorization: string | null, method = 'POST', body?: string): Promise<Response> {
  scenario.calls.length = 0;
  fetchCalls.length = 0;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (authorization !== null) headers.authorization = authorization;
  return Promise.resolve(handler(new Request('http://edge.test/weekly-local-push', { method, headers, body })));
}

Deno.test('#1047: without the machine key nothing is claimed and nothing is sent', async () => {
  for (const auth of [null, 'Bearer user-session-token', 'Bearer sb_publishable_xyz', 'test-service-role-key-but-wrong']) {
    const res = await call(auth);
    assertEquals([auth, res.status], [auth, 401]);
    assertEquals([auth, scenario.calls, fetchCalls], [auth, [], []]);
  }
  assertEquals((await call('Bearer test-service-role-key', 'GET')).status, 405);
});

Deno.test('#1047: the cron call with the machine key claims and answers the tally', async () => {
  const res = await call('Bearer test-service-role-key');
  assertEquals(res.status, 200);
  assertEquals(scenario.calls, ['rpc:claim_weekly_push', 'rpc:claim_campaign_push']);
  assertEquals(await res.json(), {
    claimed: 0,
    outcomes: { sent: 0, denied: 0, not_delivered: 0, failed: 0 },
    invalid: 0,
    unfinished: 0,
    trip_question: NO_QUESTION,
    campaigns: NO_CAMPAIGNS,
  });
});

Deno.test('#1205: the cron body {} runs for now; a past now reaches the claim as p_now', async () => {
  const seen: Array<Record<string, unknown> | undefined> = [];
  scenario.rpcs = { claim_weekly_push: (args) => (seen.push(args), { data: [], error: null }) };
  assertEquals((await call('Bearer test-service-role-key', 'POST', '{}')).status, 200);
  assertEquals((await call('Bearer test-service-role-key', 'POST', '{"now":"2026-11-19T21:02:00Z"}')).status, 200);
  assertEquals(seen, [{ p_limit: 50 }, { p_limit: 50, p_now: '2026-11-19T21:02:00.000Z' }]);
  scenario.rpcs = {};
});

Deno.test('#1205: an invalid now answers 400 and claims nothing; without the key it is still 401', async () => {
  const res = await call('Bearer test-service-role-key', 'POST', '{"now":"ontem"}');
  assertEquals(res.status, 400);
  assertEquals(await res.json(), { error: 'invalid_now' });
  assertEquals(scenario.calls, []);
  const replay = await call('Bearer user-session-token', 'POST', '{"now":"2026-11-19T21:02:00Z"}');
  assertEquals(replay.status, 401);
  assertEquals(scenario.calls, []);
});

// ---- #1046: the whole run, with the real sender, against the Supabase function-to-function budget ----

Deno.test('BR-COMUNICACAO-019 3.m (#1046): 120 claimed people all leave, through the gate, with no call to another function', async () => {
  const keyPair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  );
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', keyPair.privateKey));
  Deno.env.set('FIREBASE_PRIVATE_KEY', btoa(String.fromCharCode(...pkcs8)));
  Deno.env.set('FIREBASE_PROJECT_ID', 'tuggi-test');
  Deno.env.set('FIREBASE_CLIENT_EMAIL', 'push@tuggi-test.iam.gserviceaccount.test');

  const people = Array.from({ length: 120 }, (_, i) => `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`);
  const rows = people.map((user_id, i) => claimRow({ send_id: 5000 + i, user_id }));
  // The claim hands out at most `p_limit` rows a call, each already written, like the database does.
  const queue = [...rows];
  scenario.rpcs = {
    claim_weekly_push: (args) => ({ data: queue.splice(0, Number(args?.p_limit)), error: null }),
    push_allowed: { data: true, error: null },
    record_campaign_send: { data: null, error: null },
    finish_weekly_push: { data: true, error: null },
    push_campaign_bundle: (args) => bundleAnswer(weeklyBundle(args?.p_push_kind)),
    claim_campaign_push: { data: [], error: null },
  };
  scenario.tables = {
    fcm_tokens: people.map((user_id) => ({ user_id, fcm_token: `tok-${user_id}` })),
    profiles: [],
    user_notifications: (chain: string[]) => (chain.includes('insert') ? { id: crypto.randomUUID() } : null),
    notification_logs: [{ id: 1 }],
  };
  scenario.tableErrors = {};
  scenario.writes.length = 0;
  network.reply = (url) => {
    if (url.startsWith('https://oauth2.googleapis.com/')) {
      return new Response(JSON.stringify({ access_token: 'test-access-token' }), { status: 200 });
    }
    if (url.includes('fcm.googleapis.com')) return new Response('{"name":"projects/x/messages/1"}', { status: 200 });
    return new Response('{}', { status: 400 });
  };

  const res = await call('Bearer test-service-role-key');
  const report = await res.json();

  assertEquals(res.status, 200);
  assertEquals(report, { claimed: 120, outcomes: { sent: 120, denied: 0, not_delivered: 0, failed: 0 }, invalid: 0, unfinished: 0, trip_question: NO_QUESTION, campaigns: NO_CAMPAIGNS });
  assertEquals(fetchCalls.filter((u) => u.includes('/functions/v1/')), []);
  assertEquals(fetchCalls.filter((u) => u.startsWith('https://oauth2.googleapis.com/')).length, 1);
  assertEquals(fetchCalls.filter((u) => u.includes('fcm.googleapis.com')).length, 120);
  assertEquals(scenario.calls.filter((c) => c === 'rpc:push_allowed').length, 120);
  assertEquals(scenario.calls.filter((c) => c === 'rpc:record_push_sent').length, 0);
  // #1316: one campaign send per person the provider accepted, and the bundle read once per run.
  assertEquals(scenario.calls.filter((c) => c === 'rpc:record_campaign_send').length, 120);
  assertEquals(scenario.calls.filter((c) => c === 'rpc:push_campaign_bundle').length, 1);
  const inbox = scenario.writes.filter((w) => w.table === 'user_notifications' && w.op === 'insert');
  assertEquals(inbox.map((w) => (w.values as { user_id: string }).user_id).sort(), [...people].sort());
  assertEquals((inbox[0].values as { type: string }).type, 'weekly_thursday_local');
  assertEquals(scenario.writes.filter((w) => w.table === 'notification_logs').length, 120);
  assertEquals(scenario.calls.filter((c) => c === 'rpc:finish_weekly_push').length, 120);
  assertEquals(scenario.calls.filter((c) => c === 'rpc:claim_weekly_push').length, 3);
});

// ---- #1276, BR-COMUNICACAO-019 3.u.3 and 3.u.2: the trip question, a piece of its own on the first Sunday ----

/** 2026-12-06 is the first Sunday of December; 2026-12-05 the first Saturday. */
const FIRST_SUNDAY = '2026-12-06';
const FIRST_SATURDAY = '2026-12-05';

/** The row the claim returns for the question: no words, no link, no item (contract, Parte 4). */
function sundayRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return claimRow({
    piece: 'first_sunday_local',
    push_kind: 'weekly_first_sunday_local',
    local_date: FIRST_SUNDAY,
    variant: 'trip_next_ask',
    title: null,
    body: null,
    deeplink: null,
    item_id: null,
    ...overrides,
  });
}

function saturdayRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return claimRow({
    piece: 'saturday_local',
    push_kind: 'weekly_saturday_local',
    local_date: FIRST_SATURDAY,
    variant: 'route',
    title: 'Sábado em Búzios: “Rota dos Fortes”',
    body: 'Quatro paradas perto de você, em Búzios.',
    deeplink: 'tuggi://route?id=66666666-6666-4666-8666-666666666666',
    item_id: '66666666-6666-4666-8666-666666666666',
    ...overrides,
  });
}

const SETTINGS_ON = {
  switches: [
    { key: 'trip_reminder.enabled', is_on: true },
    { key: 'channel.push', is_on: true },
    { key: 'channel.email', is_on: true },
  ],
};

/** The other RPCs of a run with the question: the reminder switches and the mark. Nothing else answers. */
function questionRpcs(opts: { settings?: unknown; mark?: RpcAnswer } = {}): (fn: string, args: Record<string, unknown>) => RpcAnswer | undefined {
  return (fn) => {
    if (fn === 'cms_get_trip_settings') return { data: 'settings' in opts ? opts.settings : SETTINGS_ON, error: null };
    if (fn === 'mark_trip_question_sent') return opts.mark ?? { data: true, error: null };
    return undefined;
  };
}

const sentNotification = (trail: Trail, i = 0) =>
  trail.sends[i].body.notification as { title: string; body: string; data: Record<string, unknown> };

const marks = (trail: Trail) => trail.rpcs.filter((c) => c.fn === 'mark_trip_question_sent').map((c) => c.args);

const called = (trail: Trail, fn: string) => trail.rpcs.filter((c) => c.fn === fn).length;

Deno.test('BR-COMUNICACAO-019 3.u.3 and 3.u.2 (#1276): the first-Sunday row leaves with the words and the link of the question, then spends the month', async () => {
  const { deps, trail } = fakeRun({ data: [sundayRow()], error: null }, () => gateAnswer('sent'), undefined, questionRpcs());
  const report = await runWeeklyLocalPush(deps);

  assertEquals(trail.sends.length, 1);
  assertEquals(trail.sends[0].body.push_kind, 'weekly_first_sunday_local', 'the question takes its own slot of item 4.1');
  const n = sentNotification(trail);
  assertEquals([n.title, n.body], ['Next trip? pt', 'Add the date, we remind you pt']);
  assertEquals(trail.sends[0].body.campaign, { campaign_id: CAMPAIGN_ID, variant: 'next_ask', language: 'pt' });
  assertEquals(n.data, { type: 'weekly_first_sunday_local', deeplink: 'tuggi://trip?ask=1', variant: 'trip_next_ask', piece: 'trip_next_ask' });
  assertEquals(marks(trail), [{ p_user_id: USER_A, p_channel: 'push' }]);
  const order = trail.rpcs.map((c) => c.fn);
  assert(order.indexOf('mark_trip_question_sent') < order.indexOf('finish_weekly_push'), 'mark before the row closes');
  assertEquals(finishes(trail), [{ p_send_id: 101, p_outcome: 'sent' }]);
  assertEquals(called(trail, 'trip_question_audience'), 0, 'the database already chose who');
  assertEquals(report.trip_question, { asked: 1, marked: 1, already_spent: 0, mark_failed: 0 });
  assertEquals([report.invalid, report.outcomes.sent], [0, 1]);
});

Deno.test('BR-COMUNICACAO-019 3.m.3 and 3.u.3 (#1276): the first Saturday and the Thursday of the first week leave as always, with no question', async () => {
  const rows = [saturdayRow(), claimRow({ send_id: 102, user_id: USER_B, local_date: '2026-12-03' })];
  const { deps, trail } = fakeRun({ data: rows, error: null }, () => gateAnswer('sent'), undefined, questionRpcs());
  const report = await runWeeklyLocalPush(deps);

  const byUser = new Map(trail.sends.map((s) => [(s.body.userIds as string[])[0], s.body]));
  const saturday = byUser.get(USER_A)?.notification as { title: string; data: Record<string, unknown> };
  assertEquals(byUser.get(USER_A)?.push_kind, 'weekly_saturday_local');
  assertEquals([saturday.title, saturday.data.deeplink, saturday.data.variant, 'piece' in saturday.data], [
    'Sábado em Búzios: “Rota dos Fortes”',
    'tuggi://route?id=66666666-6666-4666-8666-666666666666',
    'route',
    false,
  ]);
  assertEquals((byUser.get(USER_B)?.notification as { data: Record<string, unknown> }).data.variant, 'event');
  assertEquals([called(trail, 'trip_question_audience'), called(trail, 'cms_get_trip_settings'), marks(trail).length], [0, 0, 0]);
  assertEquals(report.trip_question, NO_QUESTION);
});

Deno.test('BR-COMUNICACAO-019 3.u.2, 3.u.3.b and 3.m.8 (#1276): a question the gate drops, the quiet hours refuse or the FCM fails spends nothing and is never deferred', async () => {
  for (const [outcome, closed] of [['denied', 'denied'], ['not_delivered', 'not_delivered'], ['failed', 'failed'], ['gate_error', 'failed']] as const) {
    const { deps, trail } = fakeRun({ data: [sundayRow()], error: null }, () => gateAnswer(outcome), undefined, questionRpcs());
    const report = await runWeeklyLocalPush(deps);
    assertEquals([outcome, trail.sends.length, sentNotification(trail).data.piece], [outcome, 1, 'trip_next_ask']);
    assertEquals([outcome, marks(trail)], [outcome, []]);
    assertEquals([outcome, finishes(trail)], [outcome, [{ p_send_id: 101, p_outcome: closed }]]);
    assertEquals([outcome, report.trip_question], [outcome, { asked: 1, marked: 0, already_spent: 0, mark_failed: 0 }]);
  }
  const { deps, trail } = fakeRun({ data: [sundayRow()], error: null }, () => new Response('{}', { status: 500 }), undefined, questionRpcs());
  await runWeeklyLocalPush(deps);
  assertEquals([marks(trail), finishes(trail)], [[], [{ p_send_id: 101, p_outcome: 'failed' }]]);
});

Deno.test('BR-COMUNICACAO-019 3.u.2 (#1276): a month the e-mail already spent is only counted, and the row still closes sent', async () => {
  const { deps, trail } = fakeRun(
    { data: [sundayRow()], error: null },
    () => gateAnswer('sent'),
    undefined,
    questionRpcs({ mark: { data: false, error: null } }),
  );
  const report = await runWeeklyLocalPush(deps);
  assertEquals(report.trip_question, { asked: 1, marked: 0, already_spent: 1, mark_failed: 0 });
  assertEquals(finishes(trail), [{ p_send_id: 101, p_outcome: 'sent' }]);
  assertEquals(report.outcomes, { sent: 1, denied: 0, not_delivered: 0, failed: 0 });
  assert(trail.logs.some((l) => l.includes('already spent')));
  assert(!trail.logs.join('\n').includes(USER_A), 'the log carries the user id');
});

Deno.test('#1276: a mark that fails is counted and logged without the person; the row still closes sent', async () => {
  const { deps, trail } = fakeRun(
    { data: [sundayRow()], error: null },
    () => gateAnswer('sent'),
    undefined,
    questionRpcs({ mark: { data: null, error: { code: 'TGU37' } } }),
  );
  const report = await runWeeklyLocalPush(deps);
  assertEquals(report.trip_question.mark_failed, 1);
  assertEquals(finishes(trail), [{ p_send_id: 101, p_outcome: 'sent' }]);
  assert(trail.logs.some((l) => l.includes('TGU37')));
  assert(!trail.logs.join('\n').includes(USER_A));
});

Deno.test('BR-COMUNICACAO-023 item 5 (#1276): with the reminder or the push channel off, or unreadable, the question promises no reminder', async () => {
  const off = [
    { switches: [{ key: 'trip_reminder.enabled', is_on: false }, { key: 'channel.push', is_on: true }] },
    { switches: [{ key: 'trip_reminder.enabled', is_on: true }, { key: 'channel.push', is_on: false }] },
    { switches: [{ key: 'trip_reminder.enabled', is_on: true }, { key: 'channel.email', is_on: true }] },
    null,
  ];
  for (const settings of off) {
    const { deps, trail } = fakeRun({ data: [sundayRow()], error: null }, () => gateAnswer('sent'), undefined, questionRpcs({ settings }));
    await runWeeklyLocalPush(deps);
    assertEquals([JSON.stringify(settings), sentNotification(trail).body], [JSON.stringify(settings), 'Add the date pt']);
  }
  // Settings that cannot be read at all: no promise either, and the row still leaves.
  const { deps: failing, trail: failingTrail } = fakeRun({ data: [sundayRow()], error: null }, () => gateAnswer('sent'), undefined, (fn) =>
    fn === 'mark_trip_question_sent' ? { data: true, error: null } : undefined);
  await runWeeklyLocalPush(failing);
  assertEquals(sentNotification(failingTrail).body, 'Add the date pt');
  assertEquals(finishes(failingTrail), [{ p_send_id: 101, p_outcome: 'sent' }]);
  // The switches are read once per run, not once per person.
  const rows = [sundayRow(), sundayRow({ send_id: 102, user_id: USER_B })];
  const { deps, trail } = fakeRun({ data: rows, error: null }, () => gateAnswer('sent'), undefined, questionRpcs());
  await runWeeklyLocalPush(deps);
  assertEquals(called(trail, 'cms_get_trip_settings'), 1);
  assertEquals(marks(trail).length, 2);
});

Deno.test('#1276: a row with no words or no link is refused outside trip_next_ask, and the question kind goes only with its variant', async () => {
  const bad = [
    claimRow({ send_id: 301, title: null }),
    saturdayRow({ send_id: 302, body: null }),
    saturdayRow({ send_id: 303, deeplink: null }),
    sundayRow({ send_id: 304, variant: 'route' }),
    sundayRow({ send_id: 305, variant: null }),
    saturdayRow({ send_id: 306, variant: 'trip_next_ask', title: null, body: null, deeplink: null }),
    claimRow({ send_id: 307, variant: 'trip_next_ask' }),
  ];
  const { deps, trail } = fakeRun({ data: bad, error: null }, () => gateAnswer('sent'), undefined, questionRpcs());
  const report = await runWeeklyLocalPush(deps);
  assertEquals(trail.sends.length, 0);
  // Rows of one page run side by side, so they close in any order.
  const closed = finishes(trail).sort((a, b) => Number(a?.p_send_id) - Number(b?.p_send_id));
  assertEquals(closed, [301, 302, 303, 304, 305, 306, 307].map((id) => ({ p_send_id: id, p_outcome: 'failed' })));
  assertEquals([report.invalid, marks(trail).length, report.trip_question.asked], [7, 0, 0]);
  for (const reason of ['copy', 'deeplink', 'variant']) assert(trail.logs.some((l) => l.includes(`invalid ${reason}`)), reason);
});

Deno.test('BR-COMUNICACAO-019 3.u.5 and 11 (#1276, #1316): the question comes from the campaign, by language, then English, then Portuguese', () => {
  const bundle = parsePushCampaignBundle('weekly_first_sunday_local', weeklyBundle('weekly_first_sunday_local'))!;
  const reminder = tripQuestionPush('de-DE', true, bundle);
  assertEquals(reminder.ok && [reminder.copy.body, reminder.copy.campaign.variant], ['Add the date, we remind you de', 'next_ask']);
  const none = tripQuestionPush('xx', false, bundle);
  assertEquals(none.ok && [none.copy.title, none.copy.campaign.variant, none.copy.campaign.language], ['Next trip? en', 'next_ask_no_reminder', 'en']);
  const ptOnly = parsePushCampaignBundle('weekly_first_sunday_local', bundleOf('weekly_first_sunday_local', { next_ask: { pt: forms('Próxima?', 'Marque') } }))!;
  const fallback = tripQuestionPush('fr', true, ptOnly);
  assertEquals(fallback.ok && fallback.copy.campaign.language, 'pt');
  assertEquals(tripQuestionPush('fr', false, ptOnly), { ok: false, reason: 'no_text' });
});

Deno.test('BR-COMUNICACAO-019 3.u.5 and 11 (#1276): each claim language reaches the push, and words the claim might carry are never sent', async () => {
  const langs = SIX;
  const rows = langs.map((language, i) =>
    sundayRow({ send_id: 401 + i, user_id: `${'0'.repeat(7)}${i + 1}-0000-4000-8000-000000000000`, language, title: 'Volte a Búzios', body: 'Búzios espera', deeplink: 'tuggi://route?id=66666666-6666-4666-8666-666666666666' }));
  const { deps, trail } = fakeRun({ data: rows, error: null }, () => gateAnswer('sent'), undefined, questionRpcs());
  await runWeeklyLocalPush(deps);
  assertEquals(trail.sends.length, 6);
  const byId = new Map(trail.sends.map((s) => [(s.body.userIds as string[])[0], s.body.notification as { title: string; body: string; data: Record<string, unknown> }]));
  langs.forEach((lang, i) => {
    const n = byId.get(`${'0'.repeat(7)}${i + 1}-0000-4000-8000-000000000000`)!;
    assertEquals([lang, n.title, n.body, n.data.deeplink], [lang, `Next trip? ${lang}`, `Add the date, we remind you ${lang}`, 'tuggi://trip?ask=1']);
  });
  const sent = JSON.stringify(trail.sends.map((s) => s.body));
  assert(!sent.includes('Búzios') && !sent.includes('66666666'), 'a destination or an item reached the push');
});

Deno.test('BR-COMUNICACAO-023 item 5 (#1276): a reminder reaches the person only with the reminder and the channel both on', () => {
  assertEquals(reminderReachable(SETTINGS_ON, 'push'), true);
  assertEquals(reminderReachable(SETTINGS_ON, 'email'), true);
  assertEquals(reminderReachable({ switches: [{ key: 'trip_reminder.enabled', is_on: true }] }, 'push'), false);
  assertEquals(reminderReachable({ switches: [{ key: 'trip_reminder.enabled', is_on: 'true' }, { key: 'channel.push', is_on: true }] }, 'push'), false);
  for (const bad of [null, undefined, {}, { switches: 'on' }, []]) assertEquals(reminderReachable(bad, 'push'), false);
});

// ---- #1316, epic #1312: the campaign of each kind, and the fixed-text campaigns of the CMS ----

Deno.test('#1316: a weekly row names its campaign, read once per kind and run, and the language the text left in', async () => {
  const rows = [claimRow(), claimRow({ send_id: 102, user_id: USER_B, language: 'en', variant: 'reminder_city' })];
  const { deps, trail } = fakeRun({ data: rows, error: null }, () => gateAnswer('sent'));
  await runWeeklyLocalPush(deps);
  assertEquals(called(trail, 'push_campaign_bundle'), 1);
  const byUser = new Map(trail.sends.map((x) => [(x.body.userIds as string[])[0], x.body.campaign]));
  assertEquals(byUser.get(USER_A), { campaign_id: CAMPAIGN_ID, variant: 'event', language: 'pt' });
  // The claim's language is the language of the text it returned (§12): the record says that one.
  assertEquals(byUser.get(USER_B), { campaign_id: CAMPAIGN_ID, variant: 'reminder_city', language: 'en' });
});

Deno.test('#1316: a weekly campaign switched off or unreadable sends nothing and closes the row failed', async () => {
  const cases: Array<[RpcAnswer, string]> = [
    [bundleAnswer(weeklyBundle('weekly_thursday_local', { is_active: false })), 'campaign_off'],
    [{ data: null, error: { code: 'PGRST202' } }, 'bundle_unreadable'],
    [bundleAnswer(null), 'unknown_kind'],
  ];
  for (const [bundle, reason] of cases) {
    const { deps, trail } = fakeRun({ data: [claimRow()], error: null }, () => gateAnswer('sent'), undefined, (fn) =>
      fn === 'push_campaign_bundle' ? bundle : undefined);
    const report = await runWeeklyLocalPush(deps);
    assertEquals([reason, trail.sends.length, finishes(trail)], [reason, 0, [{ p_send_id: 101, p_outcome: 'failed' }]]);
    assertEquals([reason, report.invalid], [reason, 1]);
    assert(trail.logs.some((l) => l.includes(`invalid ${reason}`)), reason);
  }
});

function campaignRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    send_id: 901,
    campaign_id: CAMPAIGN_ID,
    user_id: USER_A,
    language: 'pt-BR',
    variant: 'default',
    title: 'Feriado em Búzios',
    body: 'Veja o que abre hoje.',
    deeplink: 'tuggi://map',
    ...overrides,
  };
}

Deno.test('#1316: a CMS campaign row leaves as cms_campaign with data.campaign_id, names its campaign and closes by finish_campaign_push', async () => {
  const { deps, trail } = fakeRun({ data: [], error: null }, () => gateAnswer('sent'), undefined, (fn) => {
    if (fn === 'claim_campaign_push') return { data: [campaignRow()], error: null };
    if (fn === 'finish_campaign_push') return { data: null, error: null };
    return undefined;
  });
  const report = await runWeeklyLocalPush(deps);
  assertEquals(trail.sends.length, 1);
  const body = trail.sends[0].body;
  assertEquals([body.push_kind, body.userIds, body.campaign], ['cms_campaign', [USER_A], { campaign_id: CAMPAIGN_ID, variant: 'default', language: 'pt' }]);
  assertEquals(body.notification, {
    title: 'Feriado em Búzios',
    body: 'Veja o que abre hoje.',
    data: { type: 'cms_campaign', campaign_id: CAMPAIGN_ID, variant: 'default', deeplink: 'tuggi://map' },
  });
  assertEquals(trail.rpcs.filter((c) => c.fn === 'finish_campaign_push').map((c) => c.args), [{ p_send_id: 901, p_outcome: 'sent' }]);
  assertEquals(report.campaigns, { claimed: 1, outcomes: { sent: 1, denied: 0, not_delivered: 0, failed: 0 }, invalid: 0, unfinished: 0, claim_error: null });
  // The weekly claim runs first, and the campaign claim takes the same instant and page size.
  const order = trail.rpcs.map((c) => c.fn);
  assert(order.indexOf('claim_weekly_push') < order.indexOf('claim_campaign_push'));
  assertEquals(trail.rpcs.find((c) => c.fn === 'claim_campaign_push')?.args, { p_limit: CLAIM_PAGE_SIZE });
});

Deno.test('#1316: claim_campaign_push is paged like the weekly claim, until a short page', async () => {
  const pages: unknown[][] = [
    Array.from({ length: CLAIM_PAGE_SIZE }, (_, i) => campaignRow({ send_id: 1000 + i })),
    Array.from({ length: 3 }, (_, i) => campaignRow({ send_id: 2000 + i })),
  ];
  let calls = 0;
  const { deps, trail } = fakeRun({ data: [], error: null }, () => gateAnswer('sent'), undefined, (fn) => {
    if (fn === 'claim_campaign_push') return { data: pages[calls++] ?? [], error: null };
    if (fn === 'finish_campaign_push') return { data: null, error: null };
    return undefined;
  });
  const report = await runWeeklyLocalPush(deps);
  assertEquals([calls, report.campaigns.claimed, report.campaigns.outcomes.sent, trail.sends.length], [2, CLAIM_PAGE_SIZE + 3, CLAIM_PAGE_SIZE + 3, CLAIM_PAGE_SIZE + 3]);
});

Deno.test('#1316: a campaign claim that fails keeps the weekly rows sent and reports the code; a bad row closes failed', async () => {
  const failing = fakeRun({ data: [claimRow()], error: null }, () => gateAnswer('sent'), undefined, (fn) =>
    fn === 'claim_campaign_push' ? { data: null, error: { code: 'PGRST202' } } : undefined);
  const report = await runWeeklyLocalPush(failing.deps);
  assertEquals([report.outcomes.sent, report.campaigns.claim_error], [1, 'PGRST202']);

  const bad = [campaignRow({ send_id: 1, campaign_id: 'x' }), campaignRow({ send_id: 2, title: ' ' }), campaignRow({ send_id: 3, deeplink: 'https://x' }), campaignRow({ send_id: 4, variant: 'A B' })];
  const { deps, trail } = fakeRun({ data: [], error: null }, () => gateAnswer('sent'), undefined, (fn) => {
    if (fn === 'claim_campaign_push') return { data: bad, error: null };
    if (fn === 'finish_campaign_push') return { data: null, error: null };
    return undefined;
  });
  const out = await runWeeklyLocalPush(deps);
  assertEquals([trail.sends.length, out.campaigns.invalid], [0, 4]);
  assertEquals(trail.rpcs.filter((c) => c.fn === 'finish_campaign_push').map((c) => c.args), [1, 2, 3, 4].map((id) => ({ p_send_id: id, p_outcome: 'failed' })));
});

