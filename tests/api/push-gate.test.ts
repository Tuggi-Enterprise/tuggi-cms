/**
 * #955: the one gate of every push to a tourist (BR-COMUNICACAO-019 items 5 and 9). Since #1316
 * (epic #1312, operator 2026-11-27) there is no cap: the gate asks consent and, for a push nobody
 * asked for, the quiet hours, and records the campaign send after the provider accepted it.
 *
 * Two halves, as everywhere an Edge Function talks to the database:
 *  1. `_shared/push-gate.ts` is pure and is EXECUTED here against a fake `drive` client that
 *     answers like PostgREST: allowed, denied, function missing, requested and unrequested.
 *  2. a source ruler over `firebase-push-notification/index.ts` and the orchestrator, because both
 *     import a remote URL and Node cannot load them: every FCM send of the function is inside the
 *     gated sender, and the daily window no longer sends `daily_fomo`.
 *
 * The module is imported through a path built at runtime: a static import ending in `.ts` fails
 * `npm run type-check` for the whole repo.
 */
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const FUNCTIONS = resolve(import.meta.dirname, '../../supabase/functions')
const MODULE_PATH = resolve(FUNCTIONS, '_shared/push-gate.ts')
const RANKING_PATH = resolve(FUNCTIONS, '_shared/ranking-communication.ts')
const PUSH_PATH = resolve(FUNCTIONS, 'firebase-push-notification/index.ts')
const SENDER_PATH = resolve(FUNCTIONS, '_shared/push-send.ts')
const ORCHESTRATOR_PATH = resolve(FUNCTIONS, 'daily-gamification-orchestrator/index.ts')

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let gate: any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let ranking: any

before(async () => {
  gate = await import(pathToFileURL(MODULE_PATH).href)
  ranking = await import(pathToFileURL(RANKING_PATH).href)
})

type RpcAnswer = { data: unknown; error: { code?: string } | null }

/** A `drive` client whose answers are scripted per function, and which records every call. */
function fakeDrive(answers: Record<string, RpcAnswer>) {
  const calls: Array<{ fn: string; args: Record<string, unknown> | undefined }> = []
  return {
    calls,
    rpc(fn: string, args?: Record<string, unknown>) {
      calls.push({ fn, args })
      return Promise.resolve(answers[fn] ?? { data: null, error: { code: 'PGRST202' } })
    },
  }
}

const MISSING = { data: null, error: { code: 'PGRST202' } }
const USER = '00000000-0000-4000-8000-000000000001'

const CAMPAIGN_ID = '00000000-0000-4000-8000-0000000000cc'
const unrequested = (kind = 'cms_broadcast') => ({ userId: USER, kind, requested: false })
const requested = () => ({ userId: USER, kind: 'cms_direct', requested: true })
const CAMPAIGN = { campaignId: CAMPAIGN_ID, variant: 'default', language: 'pt' }

function deliverSpy(accepted = true) {
  const spy = { count: 0, fn: async () => { spy.count += 1; return accepted } }
  return spy
}

// ---------------------------------------------------------------------------------------------
// The helper: asks, sends on a yes, records after the provider accepted
// ---------------------------------------------------------------------------------------------

test('BR-COMUNICACAO-019 item 9 (#1316): allowed: sends once, then records the campaign send with what left', async () => {
  const drive = fakeDrive({ push_allowed: { data: true, error: null }, record_campaign_send: { data: null, error: null } })
  const deliver = deliverSpy(true)
  const result = await gate.sendThroughPushGate(drive, unrequested(), deliver.fn, CAMPAIGN)
  assert.deepEqual(result, { outcome: 'sent', campaignRecorded: true, sendLogged: null })
  assert.equal(deliver.count, 1)
  assert.deepEqual(drive.calls.map((c) => c.fn), ['push_allowed', 'record_campaign_send'])
  assert.deepEqual(drive.calls[0].args, { p_user_id: USER, p_kind: 'cms_broadcast', p_requested: false })
  assert.deepEqual(drive.calls[1].args, { p_campaign_id: CAMPAIGN_ID, p_user_id: USER, p_variant: 'default', p_language: 'pt' })
})

test('#1316: a push without a campaign records nothing, and no cap is counted anywhere', async () => {
  const drive = fakeDrive({ push_allowed: { data: true, error: null } })
  const result = await gate.sendThroughPushGate(drive, unrequested(), deliverSpy(true).fn)
  assert.deepEqual(result, { outcome: 'sent', campaignRecorded: null, sendLogged: null })
  assert.deepEqual(drive.calls.map((c) => c.fn), ['push_allowed'])
  const source = readFileSync(MODULE_PATH, 'utf8')
  assert.doesNotMatch(source, /outsideCaps|vacancyPriority/)
})

test('BR-COMUNICACAO-019 items 5 and 9: denied: nothing is sent and nothing is recorded', async () => {
  const drive = fakeDrive({ push_allowed: { data: false, error: null } })
  const deliver = deliverSpy()
  const result = await gate.sendThroughPushGate(drive, unrequested(), deliver.fn, CAMPAIGN)
  assert.deepEqual(result, { outcome: 'denied', campaignRecorded: null, sendLogged: null })
  assert.equal(deliver.count, 0)
  assert.deepEqual(drive.calls.map((c) => c.fn), ['push_allowed'])
})

test('BR-COMUNICACAO-019 item 9: a gate answer that is not exactly true is not a yes', async () => {
  for (const data of [null, 'true', 1, {}]) {
    const drive = fakeDrive({ push_allowed: { data, error: null } })
    const deliver = deliverSpy()
    const result = await gate.sendThroughPushGate(drive, unrequested(), deliver.fn)
    assert.equal(result.outcome, 'denied', JSON.stringify(data))
    assert.equal(deliver.count, 0)
  }
})

test('#955: gate function missing: the unrequested push is withheld', async () => {
  for (const code of ['PGRST202', '42883']) {
    const drive = fakeDrive({ push_allowed: { data: null, error: { code } } })
    const deliver = deliverSpy()
    const result = await gate.sendThroughPushGate(drive, unrequested(), deliver.fn)
    assert.deepEqual(result, { outcome: 'gate_missing', campaignRecorded: null, sendLogged: null }, code)
    assert.equal(deliver.count, 0)
  }
})

test('#955: gate function missing: the requested push still leaves', async () => {
  const drive = fakeDrive({ push_allowed: MISSING })
  const deliver = deliverSpy(true)
  const result = await gate.sendThroughPushGate(drive, requested(), deliver.fn)
  assert.deepEqual(result, { outcome: 'sent', campaignRecorded: null, sendLogged: null })
  assert.equal(deliver.count, 1)
  assert.deepEqual(drive.calls.map((c) => c.fn), ['push_allowed'])
})

test('BR-COMUNICACAO-019 item 3.a: a requested push asks the gate with p_requested = true', async () => {
  const drive = fakeDrive({ push_allowed: { data: true, error: null } })
  await gate.sendThroughPushGate(drive, requested(), deliverSpy().fn)
  assert.equal(drive.calls[0].args?.p_requested, true)
})

test('#955: any other gate error sends nothing, requested or not: unknown is not consent', async () => {
  for (const request of [unrequested(), requested()]) {
    const drive = fakeDrive({ push_allowed: { data: null, error: { code: '57014' } } })
    const deliver = deliverSpy()
    const result = await gate.sendThroughPushGate(drive, request, deliver.fn)
    assert.equal(result.outcome, 'gate_error')
    assert.equal(deliver.count, 0)
  }
})

test('#955, #1316: the provider took nothing: no campaign send is recorded for a push nobody got', async () => {
  const drive = fakeDrive({ push_allowed: { data: true, error: null } })
  const result = await gate.sendThroughPushGate(drive, unrequested(), deliverSpy(false).fn, CAMPAIGN)
  assert.deepEqual(result, { outcome: 'not_delivered', campaignRecorded: null, sendLogged: null })
  assert.deepEqual(drive.calls.map((c) => c.fn), ['push_allowed'])
})

test('#955: a delivery that throws is a failure, not a send', async () => {
  const drive = fakeDrive({ push_allowed: { data: true, error: null } })
  const result = await gate.sendThroughPushGate(drive, unrequested(), async () => {
    throw new Error('network')
  }, CAMPAIGN)
  assert.deepEqual(result, { outcome: 'failed', campaignRecorded: null, sendLogged: null })
  assert.deepEqual(drive.calls.map((c) => c.fn), ['push_allowed'])
})

test('#1316: a failed campaign record is reported, and the push already left', async () => {
  for (const error of [{ code: '23503' }, { code: 'PGRST202' }]) {
    const drive = fakeDrive({ push_allowed: { data: true, error: null }, record_campaign_send: { data: null, error } })
    const result = await gate.sendThroughPushGate(drive, unrequested(), deliverSpy().fn, CAMPAIGN)
    assert.deepEqual(result, { outcome: 'sent', campaignRecorded: false, sendLogged: null }, error.code)
  }
})

test('#1316: the campaign of a /send is exactly { campaign_id, variant, language }, or it is refused', () => {
  assert.deepEqual(gate.parsePushCampaign({ campaign_id: CAMPAIGN_ID, variant: 'heard_and_missed', language: 'de' }), {
    campaignId: CAMPAIGN_ID,
    variant: 'heard_and_missed',
    language: 'de',
  })
  for (const bad of [
    null,
    'x',
    [],
    { campaign_id: 'x', variant: 'default', language: 'pt' },
    { campaign_id: CAMPAIGN_ID, variant: 'Default', language: 'pt' },
    { campaign_id: CAMPAIGN_ID, variant: 'default', language: 'pt-BR' },
    { campaign_id: CAMPAIGN_ID, variant: 'default' },
  ]) {
    assert.equal(gate.parsePushCampaign(bad), null, JSON.stringify(bad))
  }
})

// ---------------------------------------------------------------------------------------------
// "Using the app": BR-COMUNICACAO-019 item 2, now read only by the ranking channel
// ---------------------------------------------------------------------------------------------

test('BR-COMUNICACAO-019 item 2: the window is the number of drive.unrequested_push_policy(), never one of ours', async () => {
  const drive = fakeDrive({ unrequested_push_policy: { data: [{ active_window_days: 7 }], error: null } })
  assert.equal(await gate.readActiveWindowDays(drive), 7)
  assert.equal(await gate.readActiveWindowDays(fakeDrive({ unrequested_push_policy: { data: [{ active_window_days: 3 }], error: null } })), 3)
  assert.equal(await gate.readActiveWindowDays(fakeDrive({})), null)
  assert.equal(await gate.readActiveWindowDays(fakeDrive({ unrequested_push_policy: { data: [{}], error: null } })), null)
  // And no 7 is written in the gate or the orchestrator.
  for (const path of [MODULE_PATH, ORCHESTRATOR_PATH]) {
    assert.doesNotMatch(readFileSync(path, 'utf8'), /p_days:\s*7\b/, path)
  }
})

// ---------------------------------------------------------------------------------------------
// The kinds: BR-COMUNICACAO-019 item 3
// ---------------------------------------------------------------------------------------------

test('#955: every ranking piece pushes under a kind the gate knows, and p_kind is valid SQL-side', () => {
  for (const type of Object.values(ranking.RANKING_PUSH_TYPE)) {
    assert.equal(gate.parsePushKind(type), type)
  }
  for (const kind of Object.keys(gate.PUSH_KINDS)) {
    assert.match(kind, /^[a-z0-9_]{1,64}$/, kind)
  }
  assert.equal(gate.parsePushKind('cms_campaign'), 'cms_campaign')
})

test('BR-COMUNICACAO-019 items 3.a, 3.o, 3.o.7, 3.r, 3.s, 3.t and 5 (#1316, #1336): only what the person asked for leaves the quiet hours', () => {
  const asked = Object.entries(gate.PUSH_KINDS as Record<string, { requested: boolean }>)
    .filter(([, policy]) => policy.requested)
    .map(([kind]) => kind)
    .sort()
  assert.deepEqual(asked, ['account_welcome', 'cms_direct', 'poi_suggestion', 'route_revision', 'trip_reminder'])
  const known = ['requested', 'inboxAlways', 'requiresActive', 'sendLog']
  for (const [kind, policy] of Object.entries(gate.PUSH_KINDS) as Array<[string, any]>) {
    assert.deepEqual(Object.keys(policy).filter((k) => !known.includes(k)), [], kind)
  }
})

// ---------------------------------------------------------------------------------------------
// Epic #1312, Tech Lead item 7: "using the app" is the audience, not a cap (item 2, 12.h)
// ---------------------------------------------------------------------------------------------

test('BR-COMUNICACAO-019 item 2, 3.e, 3.j, 3.p, 3.q (#1316): ranking, podium, referral hours, caravan and gift are only for whoever uses the app, as before #1312', () => {
  const active = Object.entries(gate.PUSH_KINDS as Record<string, { requiresActive?: true }>)
    .filter(([, policy]) => policy.requiresActive === true)
    .map(([kind]) => kind)
    .sort()
  assert.deepEqual(active, [
    'caravan_joined',
    'hours_gifted',
    'ranking_rank_at_risk',
    'ranking_rank_drop',
    'ranking_streak_at_risk',
    'referral_hours_credited',
    'weekly_podium',
  ])
  // None of them is a push the person asked for, so the test is never skipped by `requested`.
  for (const kind of active) assert.equal(gate.PUSH_KINDS[kind].requested, false, kind)
  assert.equal(gate.pushGateRequest(USER, 'weekly_podium', 7).requiresActive, true)
  assert.equal(gate.pushGateRequest(USER, 'weekly_podium', 7).activeWindowDays, 7)
  assert.equal(gate.pushGateRequest(USER, 'weekly_thursday_local', 7).requiresActive, false)
})

test('BR-COMUNICACAO-019 item 2 (#1316): using the app: asked with the run window, then consent, then sent', async () => {
  const drive = fakeDrive({ user_active_within_days: { data: true, error: null }, push_allowed: { data: true, error: null } })
  const deliver = deliverSpy(true)
  const result = await gate.sendThroughPushGate(drive, gate.pushGateRequest(USER, 'ranking_rank_drop', 7), deliver.fn)
  assert.deepEqual(result, { outcome: 'sent', campaignRecorded: null, sendLogged: null })
  assert.deepEqual(drive.calls.map((c) => c.fn), ['user_active_within_days', 'push_allowed'])
  assert.deepEqual(drive.calls[0].args, { p_user_id: USER, p_days: 7 })
  assert.equal(deliver.count, 1)
})

test('BR-COMUNICACAO-019 item 2 (#1316): not using the app is inactive: no consent asked, nothing sent, nothing recorded', async () => {
  for (const data of [false, null, 'true']) {
    const drive = fakeDrive({ user_active_within_days: { data, error: null }, push_allowed: { data: true, error: null } })
    const deliver = deliverSpy(true)
    const result = await gate.sendThroughPushGate(drive, gate.pushGateRequest(USER, 'caravan_joined', 7), deliver.fn, CAMPAIGN)
    assert.deepEqual(result, { outcome: 'inactive', campaignRecorded: null, sendLogged: null }, JSON.stringify(data))
    assert.deepEqual(drive.calls.map((c) => c.fn), ['user_active_within_days'])
    assert.equal(deliver.count, 0)
  }
  assert.ok(gate.PUSH_GATE_OUTCOMES.includes('inactive'))
})

test('BR-COMUNICACAO-019 item 2 (#1316): unknown is not active: no window, a missing or failing function, nothing leaves', async () => {
  const noWindow = fakeDrive({ push_allowed: { data: true, error: null } })
  assert.equal((await gate.sendThroughPushGate(noWindow, gate.pushGateRequest(USER, 'hours_gifted'), deliverSpy().fn)).outcome, 'gate_error')
  assert.deepEqual(noWindow.calls, [])
  const cases: Array<[{ code: string }, string]> = [[{ code: 'PGRST202' }, 'gate_missing'], [{ code: '57014' }, 'gate_error']]
  for (const [error, outcome] of cases) {
    const drive = fakeDrive({ user_active_within_days: { data: null, error }, push_allowed: { data: true, error: null } })
    const deliver = deliverSpy()
    const result = await gate.sendThroughPushGate(drive, gate.pushGateRequest(USER, 'referral_hours_credited', 7), deliver.fn)
    assert.equal(result.outcome, outcome, error.code)
    assert.equal(deliver.count, 0)
  }
})

test('#1316: a kind without "using the app" never asks it, even with the window known', async () => {
  const drive = fakeDrive({ push_allowed: { data: true, error: null } })
  await gate.sendThroughPushGate(drive, gate.pushGateRequest(USER, 'weekly_saturday_local', 7), deliverSpy().fn)
  assert.deepEqual(drive.calls.map((c) => c.fn), ['push_allowed'])
})

// ---------------------------------------------------------------------------------------------
// Epic #1312, Tech Lead item 19: the podium is still written to drive.push_send_log (3.j.2)
// ---------------------------------------------------------------------------------------------

test('BR-COMUNICACAO-019 3.j.2 (#1316): only weekly_podium is written to push_send_log, because the summary of 8h reads it', () => {
  const logged = Object.entries(gate.PUSH_KINDS as Record<string, { sendLog?: true }>)
    .filter(([, policy]) => policy.sendLog === true)
    .map(([kind]) => kind)
  assert.deepEqual(logged, ['weekly_podium'])
})

test('BR-COMUNICACAO-019 3.j.2 (#1316): a sent podium calls record_push_sent after the campaign record, with the gate arguments', async () => {
  const drive = fakeDrive({
    user_active_within_days: { data: true, error: null },
    push_allowed: { data: true, error: null },
    record_campaign_send: { data: null, error: null },
    record_push_sent: { data: null, error: null },
  })
  const result = await gate.sendThroughPushGate(drive, gate.pushGateRequest(USER, 'weekly_podium', 7), deliverSpy(true).fn, CAMPAIGN)
  assert.deepEqual(result, { outcome: 'sent', campaignRecorded: true, sendLogged: true })
  assert.deepEqual(drive.calls.map((c) => c.fn), ['user_active_within_days', 'push_allowed', 'record_campaign_send', 'record_push_sent'])
  assert.deepEqual(drive.calls[3].args, { p_user_id: USER, p_kind: 'weekly_podium', p_requested: false })
})

test('BR-COMUNICACAO-019 3.j.2 (#1316): a podium that did not leave is not logged, and a failed log is reported', async () => {
  for (const [allowed, accepted] of [[false, true], [true, false]] as const) {
    const drive = fakeDrive({ user_active_within_days: { data: true, error: null }, push_allowed: { data: allowed, error: null } })
    await gate.sendThroughPushGate(drive, gate.pushGateRequest(USER, 'weekly_podium', 7), deliverSpy(accepted).fn)
    assert.ok(!drive.calls.some((c) => c.fn === 'record_push_sent'), `${allowed} ${accepted}`)
  }
  const failing = fakeDrive({
    user_active_within_days: { data: true, error: null },
    push_allowed: { data: true, error: null },
    record_push_sent: { data: null, error: { code: '23503' } },
  })
  const result = await gate.sendThroughPushGate(failing, gate.pushGateRequest(USER, 'weekly_podium', 7), deliverSpy(true).fn)
  assert.deepEqual(result, { outcome: 'sent', campaignRecorded: null, sendLogged: false })
})

test('#1316: the sender reads the window once per run, only for a kind that needs it, and counts the podium it could not log', () => {
  const sender = readFileSync(SENDER_PATH, 'utf8')
  assert.match(sender, /PUSH_KINDS\[kind\]\.requiresActive === true && activeWindowDays === undefined/)
  assert.match(sender, /activeWindowDays = await readActiveWindowDays\(driveRpc\)/)
  assert.match(sender, /pushGateRequest\(uid, kind, activeWindowDays \?\? null\)/)
  assert.match(sender, /result\.sendLogged === false/)
})

test('BR-COMUNICACAO-019 item 9: outside the quiet hours is never outside consent', async () => {
  const denied = fakeDrive({ push_allowed: { data: false, error: null } })
  const deliver = deliverSpy(true)
  const result = await gate.sendThroughPushGate(denied, gate.pushGateRequest(USER, 'trip_reminder'), deliver.fn)
  assert.deepEqual(result, { outcome: 'denied', campaignRecorded: null, sendLogged: null })
  assert.equal(deliver.count, 0)
})

test('#955: an unknown kind is refused, never defaulted', () => {
  for (const value of ['daily_fomo', 'hours_credited', '', null, undefined, 7, 'toString', '__proto__']) {
    assert.equal(gate.parsePushKind(value), null, String(value))
  }
})

test('#955: the one-person /send answer names its outcome; an answer without a tally names none', () => {
  const tally = { ...gate.emptyGateTally(), denied: 1 }
  assert.equal(gate.singleGateOutcome({ success: true, gate: tally }), 'denied')
  assert.equal(gate.singleGateOutcome({ success: true, gate: gate.emptyGateTally() }), null)
  assert.equal(gate.singleGateOutcome({ success: true, result: {} }), null)
  assert.equal(gate.singleGateOutcome(null), null)
})

// ---------------------------------------------------------------------------------------------
// The rulers: the functions import a remote URL and cannot be loaded here
// ---------------------------------------------------------------------------------------------

test('BR-COMUNICACAO-019 item 9: firebase-push-notification reaches FCM only from inside the gated sender', () => {
  // Since #1046 the sender lives in `_shared/push-send.ts`, shared with `weekly-local-push`; the
  // route file only creates it and answers HTTP.
  const route = readFileSync(PUSH_PATH, 'utf8')
  const sender = readFileSync(SENDER_PATH, 'utf8')
  const source = `${route}\n${sender}`
  assert.match(route, /from '\.\.\/_shared\/push-send\.ts'/)
  assert.doesNotMatch(route, /sendNotification\(|fcm\.googleapis\.com/, 'the route reaches FCM outside the shared sender')
  assert.match(sender, /from '\.\/push-gate\.ts'/)
  assert.match(sender, /sendThroughPushGate\(/)
  // `sendNotification(` is declared once and called once, in `deliverTo`, which only the gate (or
  // the partner path, `kind = null`) calls.
  const calls = sender.match(/await sendNotification\(/g) ?? []
  assert.equal(calls.length, 1, `sendNotification is called ${calls.length} times`)
  const deliverAt = sender.indexOf('const deliverTo = async')
  const callAt = sender.indexOf('await sendNotification(')
  const gatedEnd = sender.indexOf('const send = async')
  assert.ok(deliverAt > -1 && callAt > deliverAt && callAt < gatedEnd, 'the FCM send moved out of the gated sender')
  // The routes (`send` here, `/process-scheduled` in the route file) send only through it.
  const routes = `${sender.slice(gatedEnd)}\n${route}`
  assert.ok((routes.match(/gatedSendToUsers\(/g) ?? []).length >= 4, 'a route sends around the gate')
  // The topic send is gone: nothing addresses FCM by topic any more.
  assert.doesNotMatch(source, /message: \{ \.\.\.baseMessage, topic \}/)
  assert.match(source, /TOPIC_NOT_GATED/)
})

test('BR-COMUNICACAO-019, "Não se aplica a": only the partner template skips the gate, and only without a caller title', () => {
  const source = readFileSync(SENDER_PATH, 'utf8')
  assert.match(source, /const isPartnerTemplate = Boolean\(template\) && !notification\?\.title;/)
  assert.match(source, /if \(type === 'user' && !isPartnerTemplate\) \{/)
  assert.match(source, /'cms_broadcast'/)
})

test('BR-COMUNICACAO-019 item 3.i: the daily window sends daily_summary, never the old daily_fomo', () => {
  const source = readFileSync(ORCHESTRATOR_PATH, 'utf8')
  assert.doesNotMatch(source, /daily_fomo'|getTranslation/)
  assert.match(source, /from '\.\.\/_shared\/daily-push-i18n\.ts'/)
  // What it still sends declares its kind to the gate.
  assert.match(source, /push_kind: RANKING_PUSH_TYPE\[decision\.piece\]/)
  assert.match(source, /dailyWindowStep\(/)
  assert.match(source, /readUserActive\(/)
})
