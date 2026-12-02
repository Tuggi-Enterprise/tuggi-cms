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
  assert.match(source, /composeDailySummaryPush\(campaign\.bundle, user\.language, user\.heard_count, user\.missed_count\)/)
  assert.match(source, /dailySummarySendBody\(user\.user_id, daily\.copy, today\)/)
  // The local hour and "used yesterday" are the RPC's (SSOT): no hour test in the sender.
  assert.doesNotMatch(source, /getHours\(|getUTCHours\(|toLocaleString\(/)
})

test('#1316: no text of the summary is written in code any more', () => {
  const source = readFileSync(MODULE_PATH, 'utf8')
  assert.doesNotMatch(source, /DAILY_SUMMARY_COPY|histórias|stories|Geschichten/)
})
