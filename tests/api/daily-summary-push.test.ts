/**
 * #1071: the daily summary push, `_shared/daily-push-i18n.ts` and its sender,
 * `daily-gamification-orchestrator`. BR-COMUNICACAO-019 item 3.i, BR-COMUNICACAO-007,
 * BR-COMUNICACAO-008, BR-IDIOMA-001 item 3.
 *
 * #1316 (epic #1312): the text is the campaign `daily_summary`, edited in the CMS. What stays in
 * code, and is tested here, is which variant the two counts call for, which count picks the
 * plural form of the title and of the body, and the language fallback. The texts are fixtures.
 *
 * The modules are imported through a path built at runtime: a static import ending in `.ts` fails
 * `npm run type-check` for the whole repo. The orchestrator imports a remote URL, so it is read as
 * source.
 *
 * Run with: npm run test:api
 */
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const FUNCTIONS = resolve(import.meta.dirname, '../../supabase/functions')
const MODULE_PATH = resolve(FUNCTIONS, '_shared/daily-push-i18n.ts')
const CAMPAIGN_PATH = resolve(FUNCTIONS, '_shared/push-campaign.ts')
const ORCHESTRATOR_PATH = resolve(FUNCTIONS, 'daily-gamification-orchestrator/index.ts')

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let daily: any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let campaign: any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let bundle: any

const CAMPAIGN_ID = '00000000-0000-4000-8000-0000000000dd'
const f = (title: string, body: string, one?: { title: string; body: string }) =>
  one ? { other: { title, body }, one } : { other: { title, body } }

const TEXTS = {
  heard_and_missed: {
    pt: f('Ontem você ouviu {{heard}} histórias', 'Você também passou perto de {{missed}} lugares.', {
      title: 'Ontem você ouviu 1 história',
      body: 'Você também passou perto de 1 lugar.',
    }),
  },
  heard: {
    pt: f('Ontem você ouviu {{heard}} histórias', 'Veja no mapa.', { title: 'Ontem você ouviu 1 história', body: 'Veja no mapa.' }),
    de: f('Gestern hast du {{heard}} Geschichten gehört', 'Schau auf die Karte.'),
  },
  missed: {
    pt: f('Ontem você passou perto de {{missed}} lugares', 'Veja no mapa.', { title: 'Ontem você passou perto de 1 lugar', body: 'Veja no mapa.' }),
    en: f('Yesterday you passed near {{missed}} places', 'Check the map.'),
  },
}

before(async () => {
  daily = await import(pathToFileURL(MODULE_PATH).href)
  campaign = await import(pathToFileURL(CAMPAIGN_PATH).href)
  bundle = campaign.parsePushCampaignBundle('daily_summary', {
    campaign_id: CAMPAIGN_ID,
    is_active: true,
    module: 'yesterday_summary',
    variant_order: Object.keys(TEXTS),
    audience: {},
    texts: TEXTS,
  })
})

const compose = (lang: string, heard: number, missed: number) => daily.composeDailySummaryPush(bundle, lang, heard, missed)

test('BR-COMUNICACAO-019 3.i (#1316): the two counts pick the variant; both zero sends nothing', () => {
  assert.equal(daily.dailySummaryVariant(5, 123), 'heard_and_missed')
  assert.equal(daily.dailySummaryVariant(5, 0), 'heard')
  assert.equal(daily.dailySummaryVariant(0, 123), 'missed')
  for (const [h, m] of [[0, 0], [null, undefined], [-1, 0], ['x', NaN]]) {
    assert.equal(daily.dailySummaryVariant(h, m), null, `${h}/${m}`)
    assert.equal(compose('pt', h as number, m as number), null, `${h}/${m}`)
  }
})

test('BR-COMUNICACAO-007 (#1316): the title follows the heard count and the body the missed count, one and other apart', () => {
  const one = compose('pt', 1, 1)
  assert.deepEqual([one.copy.title, one.copy.body], ['Ontem você ouviu 1 história', 'Você também passou perto de 1 lugar.'])
  const mixed = compose('pt', 1, 5)
  assert.deepEqual([mixed.copy.title, mixed.copy.body], ['Ontem você ouviu 1 história', 'Você também passou perto de 5 lugares.'])
  const many = compose('pt', 5, 1)
  assert.deepEqual([many.copy.title, many.copy.body], ['Ontem você ouviu 5 histórias', 'Você também passou perto de 1 lugar.'])
  assert.equal(compose('pt', 0, 1).copy.title, 'Ontem você passou perto de 1 lugar')
  assert.deepEqual(compose('pt', 5, 0).copy.campaign, { campaignId: CAMPAIGN_ID, variant: 'heard', language: 'pt' })
})

test('BR-IDIOMA-001 item 3 (#1316): the person language, else English, else Portuguese; a missing `one` reads `other`', () => {
  assert.equal(compose('de-AT', 1, 0).copy.title, 'Gestern hast du 1 Geschichten gehört')
  assert.equal(compose('fr', 0, 3).copy.title, 'Yesterday you passed near 3 places')
  assert.equal(compose('fr', 3, 0).copy.campaign.language, 'pt')
  const off = campaign.parsePushCampaignBundle('daily_summary', { campaign_id: CAMPAIGN_ID, is_active: false, texts: TEXTS })
  assert.deepEqual(daily.composeDailySummaryPush(off, 'pt', 1, 1), { ok: false, reason: 'campaign_off' })
})

test('BR-COMUNICACAO-019 3.i: the send body carries the campaign, the date and the map', () => {
  const body = daily.dailySummarySendBody('u1', compose('pt', 5, 0).copy, '2026-11-27')
  assert.deepEqual(body.campaign, { campaign_id: CAMPAIGN_ID, variant: 'heard', language: 'pt' })
  assert.deepEqual(body.notification.data, { type: 'daily_summary', deeplink: 'tuggi://map', date: '2026-11-27' })
  assert.equal(body.push_kind, 'daily_summary')
})

test('BR-COMUNICACAO-019 3.i.2: the orchestrator sends the summary once a day, on the first pass, through the in-process sender', () => {
  const source = readFileSync(ORCHESTRATOR_PATH, 'utf8')
  assert.match(source, /from '\.\.\/_shared\/push-send\.ts'/)
  assert.match(source, /createPushSender\(/)
  // No call per person to another function (#1046).
  assert.doesNotMatch(source, /functions\/v1\/firebase-push-notification/)
  assert.match(source, /if \(attemptsSoFar === 0\) \{\s*const campaign = await campaignOf\(DAILY_SUMMARY_TYPE\);/)
  assert.match(
    source,
    /composeDailySummaryPush\(campaign\.bundle, user\.language, user\.heard_count, user\.missed_count, \{[^}]*kmYesterday: user\.km_yesterday,\s*goalStreakDays: user\.goal_streak_days,\s*goalMinutes: user\.goal_minutes,\s*\}\)/
  )
  assert.match(source, /dailySummarySendBody\(user\.user_id, daily\.copy, today\)/)
  // The local hour and "used yesterday" are the RPC's (SSOT): no hour test in the sender.
  assert.doesNotMatch(source, /getHours\(|getUTCHours\(|toLocaleString\(/)
})

test('#1316: no text of the summary is written in code any more', () => {
  const source = readFileSync(MODULE_PATH, 'utf8')
  assert.doesNotMatch(source, /DAILY_SUMMARY_COPY|histórias|stories|Geschichten/)
})

// #1459: the two facts of `drive.get_morning_push_candidates()`, km and the next step of the streak
// ladder. The texts are fixtures; the copy writes the real ones in the CMS (#1460).
const FACT_TEXTS = {
  ...TEXTS,
  goal: {
    pt: f('Hoje fecha {{goal_streak_days}} dias seguidos', 'Ontem: {{heard}} histórias em {{km_yesterday}} km.'),
  },
  km: {
    pt: f('Ontem: {{km_yesterday}} km e {{heard}} histórias', 'Veja no mapa.', {
      title: 'Ontem: {{km_yesterday}} km e 1 história',
      body: 'Veja no mapa.',
    }),
    en: f('Yesterday: {{km_yesterday}} km, {{heard}} stories', 'Check the map.'),
  },
}

const bundleOf = (texts: object) =>
  campaign.parsePushCampaignBundle('daily_summary', {
    campaign_id: CAMPAIGN_ID,
    is_active: true,
    module: 'yesterday_summary',
    variant_order: Object.keys(texts),
    audience: {},
    texts,
  })

const withFacts = (texts: object, lang: string, heard: number, missed: number, facts?: object) =>
  daily.composeDailySummaryPush(bundleOf(texts), lang, heard, missed, facts)

test('BR-COMUNICACAO-019 3.i (#1459): no story yesterday, no personal number and no goal that needs one; the counts speak', () => {
  const r = withFacts(FACT_TEXTS, 'pt', 0, 3, { kmYesterday: 12.4, goalStreakDays: 2 })
  assert.equal(r.copy.campaign.variant, 'missed')
  assert.equal(r.copy.title, 'Ontem você passou perto de 3 lugares')
  assert.equal(daily.dailySummaryKm(12.4, 0), null)
})

test('BR-COMUNICACAO-019 3.i (#1459): a story yesterday and no goal, the km variant carries the whole km in the language of the text', () => {
  const pt = withFacts(FACT_TEXTS, 'pt', 3, 2, { kmYesterday: 12.44, goalStreakDays: null })
  assert.deepEqual([pt.copy.campaign.variant, pt.copy.title], ['km', 'Ontem: 12 km e 3 histórias'])
  const en = withFacts(FACT_TEXTS, 'en', 3, 0, { kmYesterday: '12.44', goalStreakDays: null })
  assert.deepEqual([en.copy.campaign.language, en.copy.title], ['en', 'Yesterday: 12 km, 3 stories'])
  // The title follows the heard count, `one` at 1, as in the counts' variants.
  assert.equal(withFacts(FACT_TEXTS, 'pt', 1, 0, { kmYesterday: 5 }).copy.title, 'Ontem: 5 km e 1 história')
})

test('BR-COMUNICACAO-019 3.i and 12.c (#1459): a story yesterday and a goal, the goal variant speaks first', () => {
  const r = withFacts(FACT_TEXTS, 'pt', 3, 0, { kmYesterday: 12.4, goalStreakDays: 3 })
  assert.deepEqual([r.copy.campaign.variant, r.copy.title, r.copy.body], ['goal', 'Hoje fecha 3 dias seguidos', 'Ontem: 3 histórias em 12 km.'])
  // The goal does not depend on the number: a text that names only the goal leaves without a story yesterday.
  const goalOnly = { ...FACT_TEXTS, goal: { pt: f('Hoje fecha {{goal_streak_days}} dias seguidos', 'Veja no mapa.') } }
  assert.equal(withFacts(goalOnly, 'pt', 0, 3, { goalStreakDays: 2 }).copy.campaign.variant, 'goal')
})

test('BR-COMUNICACAO-019 3.i (#1459, copy #1460): km goes whole and rounded down, and only from 1 km', () => {
  // 0,3 km is no fact: the km variant gives way to the counts, as with no km at all.
  const below = withFacts(FACT_TEXTS, 'pt', 3, 0, { kmYesterday: 0.3, goalStreakDays: null })
  assert.equal(below.copy.campaign.variant, 'heard')
  assert.doesNotMatch(below.copy.title, /km/)
  assert.equal(withFacts(FACT_TEXTS, 'pt', 3, 0, { kmYesterday: 0.99 }).copy.campaign.variant, 'heard')
  assert.equal(withFacts(FACT_TEXTS, 'pt', 3, 0, { kmYesterday: 1.9 }).copy.title, 'Ontem: 1 km e 3 histórias')
  assert.equal(withFacts(FACT_TEXTS, 'pt', 3, 0, { kmYesterday: 42.7 }).copy.title, 'Ontem: 42 km e 3 histórias')
  assert.equal(withFacts(FACT_TEXTS, 'en', 3, 0, { kmYesterday: '42.7' }).copy.title, 'Yesterday: 42 km, 3 stories')
  // The goal text that names {{km_yesterday}} gives way below 1 km too.
  assert.equal(withFacts(FACT_TEXTS, 'pt', 3, 0, { kmYesterday: 0.3, goalStreakDays: 2 }).copy.campaign.variant, 'heard')
  assert.deepEqual([0.3, 1, 1.9, 42.7].map((raw) => daily.dailySummaryKm(raw, 3)), [null, 1, 1, 42])
})

test('BR-COMUNICACAO-019 12.c (#1459): a variant that misses its object gives way to the next', () => {
  // Goal text names {{km_yesterday}}, the distance is no fact: the goal gives way, the km variant has no object, the counts speak.
  assert.equal(withFacts(FACT_TEXTS, 'pt', 3, 0, { kmYesterday: 0.04, goalStreakDays: 2 }).copy.campaign.variant, 'heard')
  // Goal text that the copy has not written yet: the km variant speaks.
  const { goal: _goal, ...noGoal } = FACT_TEXTS
  void _goal
  assert.equal(withFacts(noGoal, 'pt', 3, 0, { kmYesterday: 7, goalStreakDays: 2 }).copy.campaign.variant, 'km')
  for (const raw of [null, undefined, '', 'x', -3, 0, Number.NaN]) {
    assert.equal(daily.dailySummaryKm(raw, 3), null, `km ${String(raw)}`)
    assert.equal(daily.dailySummaryGoal(raw), null, `goal ${String(raw)}`)
  }
})

test('BR-COMUNICACAO-019 3.i (#1459): fields absent (database before #1456) or texts not written, the push of before', () => {
  for (const facts of [undefined, {}, { kmYesterday: undefined, goalStreakDays: undefined }]) {
    const r = withFacts(FACT_TEXTS, 'pt', 5, 0, facts)
    assert.deepEqual([r.copy.campaign.variant, r.copy.title], ['heard', 'Ontem você ouviu 5 histórias'])
  }
  const old = daily.composeDailySummaryPush(bundle, 'pt', 5, 2, { kmYesterday: 9, goalStreakDays: 3 })
  assert.equal(old.copy.campaign.variant, 'heard_and_missed')
  assert.equal(withFacts(FACT_TEXTS, 'pt', 0, 0, { kmYesterday: 9, goalStreakDays: 3 }), null)
  const off = campaign.parsePushCampaignBundle('daily_summary', { campaign_id: CAMPAIGN_ID, is_active: false, texts: FACT_TEXTS })
  assert.deepEqual(daily.composeDailySummaryPush(off, 'pt', 3, 0, { kmYesterday: 9, goalStreakDays: 3 }), { ok: false, reason: 'campaign_off' })
})

// #1458: `goal_minutes`, the minutes the step of `goal_streak_days` pays, read from the database row.
const MINUTES_TEXTS = {
  ...FACT_TEXTS,
  goal: { pt: f('Hoje fecha {{goal_streak_days}} dias seguidos', 'Vale {{goal_minutes}} minutos de guia.') },
}

test('BR-COMUNICACAO-019 3.i and 12.c (#1458): the goal variant carries the minutes the database sent, as a whole number', () => {
  const r = withFacts(MINUTES_TEXTS, 'pt', 3, 0, { kmYesterday: 12.4, goalStreakDays: 3, goalMinutes: 20 })
  assert.deepEqual([r.copy.campaign.variant, r.copy.title, r.copy.body], ['goal', 'Hoje fecha 3 dias seguidos', 'Vale 20 minutos de guia.'])
  // Read as it came, never derived from the step: 30 minutes on day 3 leaves as 30.
  assert.equal(withFacts(MINUTES_TEXTS, 'pt', 0, 3, { goalStreakDays: 3, goalMinutes: '30' }).copy.body, 'Vale 30 minutos de guia.')
  assert.equal(daily.dailySummaryGoalMinutes(15), 15)
})

test('BR-COMUNICACAO-019 12.c (#1458): goal text that names the minutes, column null, gives way to the next variant', () => {
  const r = withFacts(MINUTES_TEXTS, 'pt', 3, 0, { kmYesterday: 7, goalStreakDays: 3, goalMinutes: null })
  assert.deepEqual([r.copy.campaign.variant, r.copy.title], ['km', 'Ontem: 7 km e 3 histórias'])
  // No story yesterday and no km: the counts close the list.
  assert.equal(withFacts(MINUTES_TEXTS, 'pt', 0, 3, { goalStreakDays: 3, goalMinutes: null }).copy.campaign.variant, 'missed')
  for (const raw of [null, undefined, '', 'x', -15, 0, Number.NaN]) {
    assert.equal(daily.dailySummaryGoalMinutes(raw), null, `minutes ${String(raw)}`)
  }
})

test('BR-COMUNICACAO-019 12.c (#1458): column absent (database before 20261206150000), the goal that names the minutes gives way', () => {
  const r = withFacts(MINUTES_TEXTS, 'pt', 3, 0, { kmYesterday: 7, goalStreakDays: 3 })
  assert.equal(r.copy.campaign.variant, 'km')
  // A goal text without {{goal_minutes}} still leaves when the column is absent.
  assert.equal(withFacts(FACT_TEXTS, 'pt', 3, 0, { kmYesterday: 7, goalStreakDays: 3 }).copy.campaign.variant, 'goal')
  // The minutes belong to the goal only: a km text that names them never resolves.
  const kmMinutes = { ...TEXTS, km: { pt: f('Ontem: {{km_yesterday}} km', 'Vale {{goal_minutes}} minutos.') } }
  assert.equal(withFacts(kmMinutes, 'pt', 3, 0, { kmYesterday: 7, goalStreakDays: null, goalMinutes: 20 }).copy.campaign.variant, 'heard')
})
