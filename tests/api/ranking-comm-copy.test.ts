/**
 * The ranking copy — #747, the `design` half.
 *
 * Since #1316 (epic #1312) the PUSH sentences are the campaigns `ranking_*` of the CMS. This file
 * keeps the e-mail catalogue, the ordinal and the language cascade, and proves that the push takes
 * the variables of this module, scoped per piece, from `rankingPushCopy`.
 *
 * The mechanism shipped with the catalogue EMPTY and the contract "a missing key means the piece
 * does not leave". The sentences exist now (`docs/design/spec-comunicacao-ranking-2026-09.md`
 * §1.2/§1.3/§1.4 and the `design` handover on #747), so this file proves two things at once: that
 * what is published is what `design` wrote, and that the fail-closed contract survived being
 * filled in.
 *
 * The rules under test, and what each one is defending:
 *   - **BR-RANKING-002 item 2** — never the number of participants, nor anything it can be
 *     deduced from. No literal digit in a sentence: every number comes from a variable about the
 *     recipient, or does not exist.
 *   - **BR-COMUNICACAO-012 item 1.4.e** and **DS-COPY-070** — no clock, and the ban reaches what
 *     can be deduced from one. Two clocks disagree here and neither is the tourist's.
 *   - **BR-COMUNICACAO-012 item 2** — no cadence promise while BR-COMUNICACAO-014 is `proposta`.
 *   - **BR-COMUNICACAO-017** — the e-mail channel, and why its nine keys are still closed.
 *   - **BR-RANKING-008** — the streak states its LENGTH, from `core.account_streak`, and the
 *     length is a present state, not a countdown.
 *
 * Run with: npm run test:api
 */

import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const MODULE_PATH = resolve(
  import.meta.dirname,
  '../../supabase/functions/_shared/ranking-comm-i18n.ts'
)
const ORCHESTRATOR_PATH = resolve(
  import.meta.dirname,
  '../../supabase/functions/daily-gamification-orchestrator/index.ts'
)

const PIECES = ['streak_at_risk', 'rank_at_risk', 'rank_drop'] as const

let mod: any
let communication: any
let campaign: any

before(async () => {
  mod = await import(pathToFileURL(MODULE_PATH).href)
  communication = await import(pathToFileURL(resolve(import.meta.dirname, '../../supabase/functions/_shared/ranking-communication.ts')).href)
  campaign = await import(pathToFileURL(resolve(import.meta.dirname, '../../supabase/functions/_shared/push-campaign.ts')).href)
})

/**
 * Swap a catalogue entry for the duration of one test and put the real one back.
 *
 * The earlier version of this file `delete`d the keys it had planted, which was harmless while
 * the catalogue was empty and would now ERASE the published sentence for every test that runs
 * after it. Snapshot and restore, never delete.
 */
function withCatalog(overrides: Record<string, unknown>, body: () => void): void {
  const previous = new Map<string, unknown>()
  for (const key of Object.keys(overrides)) {
    previous.set(key, mod.RANKING_COPY_CATALOG[key])
    mod.RANKING_COPY_CATALOG[key] = overrides[key]
  }
  try {
    body()
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete mod.RANKING_COPY_CATALOG[key]
      else mod.RANKING_COPY_CATALOG[key] = value
    }
  }
}

/** Every sentence the catalogue publishes today, flattened out of its plural pairs. */
function publishedSentences(): Array<{ key: string; lang: string; value: string }> {
  const out: Array<{ key: string; lang: string; value: string }> = []
  for (const [key, byLang] of Object.entries(mod.RANKING_COPY_CATALOG as Record<string, any>)) {
    for (const [lang, raw] of Object.entries(byLang as Record<string, any>)) {
      if (typeof raw === 'string') out.push({ key, lang, value: raw })
      else {
        out.push({ key, lang, value: raw.one })
        out.push({ key, lang, value: raw.other })
      }
    }
  }
  return out
}

// ===============================================================================================
// THE ORDINAL — the mirror, and the parity that keeps it from drifting
// ===============================================================================================

/**
 * Ranks 1 to 30 in the five languages, written out. This is a CITATION of spec §1.5 and of the
 * app's `ORDINAL_CONTEXT` (`tuggi-drive-v2/src/modules/wrapped/utils/rankingFormat.ts`), not a
 * second implementation of the rule: deriving the expectation from a rule in the test would make
 * the test agree with any bug the rule has.
 */
const ORDINAL_PARITY: Record<string, readonly string[]> = {
  pt: [
    '1º', '2º', '3º', '4º', '5º', '6º', '7º', '8º', '9º', '10º',
    '11º', '12º', '13º', '14º', '15º', '16º', '17º', '18º', '19º', '20º',
    '21º', '22º', '23º', '24º', '25º', '26º', '27º', '28º', '29º', '30º',
  ],
  it: [
    '1º', '2º', '3º', '4º', '5º', '6º', '7º', '8º', '9º', '10º',
    '11º', '12º', '13º', '14º', '15º', '16º', '17º', '18º', '19º', '20º',
    '21º', '22º', '23º', '24º', '25º', '26º', '27º', '28º', '29º', '30º',
  ],
  es: [
    '1.º', '2.º', '3.º', '4.º', '5.º', '6.º', '7.º', '8.º', '9.º', '10.º',
    '11.º', '12.º', '13.º', '14.º', '15.º', '16.º', '17.º', '18.º', '19.º', '20.º',
    '21.º', '22.º', '23.º', '24.º', '25.º', '26.º', '27.º', '28.º', '29.º', '30.º',
  ],
  en: [
    '1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th', '10th',
    '11th', '12th', '13th', '14th', '15th', '16th', '17th', '18th', '19th', '20th',
    '21st', '22nd', '23rd', '24th', '25th', '26th', '27th', '28th', '29th', '30th',
  ],
  fr: [
    '1er', '2e', '3e', '4e', '5e', '6e', '7e', '8e', '9e', '10e',
    '11e', '12e', '13e', '14e', '15e', '16e', '17e', '18e', '19e', '20e',
    '21e', '22e', '23e', '24e', '25e', '26e', '27e', '28e', '29e', '30e',
  ],
}

test('#747 spec §1.5: the server ordinal is identical to the app table for ranks 1 to 30, in the five languages', () => {
  for (const [lang, expected] of Object.entries(ORDINAL_PARITY)) {
    for (let rank = 1; rank <= 30; rank += 1) {
      assert.equal(
        mod.formatRankOrdinal(rank, lang),
        expected[rank - 1],
        `${lang}/${rank}: the Edge Function drifted from tuggi-drive-v2 rankingFormat.ts`
      )
    }
  }
})

test("#747 spec §1.5: one language's ordinal rule applied to another is the failure this mirror exists to catch", () => {
  // French: `er` belongs to the number 1 ALONE. An English-shaped rule prints `21er`.
  assert.equal(mod.formatRankOrdinal(1, 'fr'), '1er')
  assert.equal(mod.formatRankOrdinal(21, 'fr'), '21e')
  assert.equal(mod.formatRankOrdinal(31, 'fr'), '31e')
  // English: the teens exception is on the LAST TWO digits, so 11 is not `11st`.
  assert.equal(mod.formatRankOrdinal(11, 'en'), '11th')
  assert.equal(mod.formatRankOrdinal(12, 'en'), '12th')
  assert.equal(mod.formatRankOrdinal(13, 'en'), '13th')
  assert.equal(mod.formatRankOrdinal(21, 'en'), '21st')
  assert.equal(mod.formatRankOrdinal(112, 'en'), '112th')
  assert.equal(mod.formatRankOrdinal(121, 'en'), '121st')
})

// ===============================================================================================
// THE LANGUAGES — five for push, four for e-mail, and one Portuguese
// ===============================================================================================

test('#747 spec §1.6: there is ONE Portuguese — `pt-PT`, `pt-BR` and `pt` are the same set', () => {
  assert.equal(mod.normalizeCopyLang('pt'), 'pt')
  assert.equal(mod.normalizeCopyLang('pt-PT'), 'pt')
  assert.equal(mod.normalizeCopyLang('pt_BR'), 'pt')
  assert.equal(mod.normalizeCopyLang('pt-br'), 'pt')
  assert.equal(mod.normalizeCopyLang('it-IT'), 'it')
  assert.equal(mod.normalizeCopyLang(null), 'en')
})

test('push-2026-11 C.6.2 (#1073): the German ordinal is the number and a dot', () => {
  assert.equal(mod.formatRankOrdinal(3, 'de'), '3.')
  assert.equal(mod.formatRankOrdinal(12, 'de'), '12.')
  assert.equal(mod.formatRankOrdinal(1, 'de'), '1.')
})

test('BR-COMUNICACAO-017: the promotional e-mail sender publishes FOUR languages, and `fr` is not one of them', () => {
  // Spec §2.1: `FOOTER_LABELS`, `FALLBACK_NAME` and `SITE_LOCALE` carry pt/en/es/it. A French
  // recipient would read a Portuguese footer and be called `traveler`, in English.
  assert.deepEqual([...mod.RANKING_EMAIL_LANGS], ['pt', 'en', 'es', 'it'])
  assert.equal(mod.mailableEmailLang('fr'), null)
  assert.equal(mod.mailableEmailLang('fr-CA'), null)
  // #1073: German is push only, and out of the e-mail audience like French.
  assert.equal(mod.mailableEmailLang('de'), null)
  assert.equal(mod.mailableEmailLang('zh'), 'en')
  assert.equal(mod.mailableEmailLang('pt-PT'), 'pt')
  assert.equal(mod.mailableEmailLang('it'), 'it')
})

// ===============================================================================================
// THE CATALOGUE — what is published, and what is still closed
// ===============================================================================================

test('#747, #1316: every key the mechanism can emit is declared, and none is a push key any more', () => {
  // 3 pieces × 3 e-mail keys. The push sentences are the campaigns of the CMS (epic #1312).
  assert.equal(mod.RANKING_COPY_KEYS.length, 9)
  assert.equal(new Set(mod.RANKING_COPY_KEYS).size, 9)
  for (const key of mod.RANKING_COPY_KEYS) {
    assert.match(key, /^ranking\.email\.(streak_at_risk|rank_at_risk|rank_drop)\./)
  }
  assert.equal(Object.keys(mod.RANKING_COPY_CATALOG).some((k) => k.startsWith('ranking.push.')), false)
  assert.equal('resolveRankingPushCopy' in mod, false)
})

test('BR-COMUNICACAO-017: the nine e-mail keys are FILLED, and the fail-closed contract survived being filled', () => {
  // These keys were empty until 2026-09-17 because the only e-mail copy that existed described an
  // account ABSENT from the roster, and this mechanism only ever resolves accounts that are IN
  // it — the refusal that became BR-COMUNICACAO-017 item 9.a. Spec §2.6 replaced it with nine
  // sentences for the account that is in the roster, and the audience gates are proved in
  // `tests/api/ranking-email.test.ts`. What this one keeps proving is the CONTRACT: all three
  // fields or none, and no fallback to another language.
  for (const piece of PIECES) {
    for (const lang of mod.RANKING_COPY_LANGS.filter((l: string) => l !== 'de')) {
      const vars = piece === 'streak_at_risk' ? { count: 3 } : { rank: mod.formatRankOrdinal(4, lang) }
      assert.ok(
        mod.resolveRankingEmailCopy(piece, lang, vars),
        `${piece}/${lang}: the e-mail copy did not resolve`
      )
    }
  }

  // Drop one of the three fields and the whole piece goes silent in that language, and only in
  // that language. A subject with no body is not a degraded e-mail, it is a defect.
  withCatalog({
    'ranking.email.rank_drop.body': { ...mod.RANKING_COPY_CATALOG['ranking.email.rank_drop.body'], pt: '' },
  }, () => {
    assert.equal(mod.resolveRankingEmailCopy('rank_drop', 'pt', { rank: '4º' }), null)
    assert.ok(mod.resolveRankingEmailCopy('rank_drop', 'en', { rank: '4th' }))
  })
})

// ===============================================================================================
// THE CEILINGS — structural, not editorial
// ===============================================================================================

test('BR-RANKING-002 item 2: no published sentence carries a digit, a percentage or a denominator', () => {
  for (const { key, lang, value } of publishedSentences()) {
    const withoutPlaceholders = value.replace(/\{\{\s*[a-z_]+\s*\}\}/g, '')
    assert.doesNotMatch(withoutPlaceholders, /\d/, `${key}/${lang} carries a literal digit`)
    assert.doesNotMatch(value, /%/, `${key}/${lang} carries a percentage`)
  }
})

test('DS-COPY-070 and BR-COMUNICACAO-012 item 1.4.e: no published sentence carries a clock, not even by deduction', () => {
  // The daily window and the streak day (midnight UTC) are two different clocks and neither is
  // the tourist's, so "today" is as false as "3 hours left" for somebody in UTC−3 at 22h.
  //
  // The scan is by TOKEN, not by substring, and that is deliberate: `ora` is Italian for *now*
  // and opens `Ora sei {{rank}} in classifica`, while `hora`/`heure`/`ora`/`hour` in the third
  // piece is the UNIT OF BALANCE (BR-MONETIZACAO-048), not a countdown. Banning them as
  // substrings would reject `design`'s own copy, which is why spec §6 item 7's literal scan
  // cannot be run as written.
  const CLOCK_WORDS = new Set([
    'hoje', 'today', "aujourd'hui", 'oggi', 'hoy',
    'amanhã', 'tomorrow', 'demain', 'domani', 'mañana',
    'minuto', 'minutos', 'minute', 'minutes', 'minuti',
    'prazo', 'deadline', 'tempo', 'temps', 'tiempo', 'time',
  ])
  for (const { key, lang, value } of publishedSentences()) {
    for (const token of value.toLowerCase().split(/[^\p{L}\p{M}']+/u)) {
      assert.equal(
        CLOCK_WORDS.has(token),
        false,
        `${key}/${lang}: the sentence says "${token}", which lets the reader estimate a deadline`
      )
    }
  }
})

test('BR-COMUNICACAO-012 item 2 and BR-RANKING-006: no published sentence promises a cadence or a prize', () => {
  const FORBIDDEN = [
    /\bspam\b/i, /\bsemanalmente\b/i, /\bweekly\b/i, /\bchaque semaine\b/i,
    /\bprêmio\b/i, /\bpremio\b/i, /\bprize\b/i, /\bprix\b/i, /\btroféu\b/i, /\btrophy\b/i, /\bbadge\b/i,
  ]
  for (const { key, lang, value } of publishedSentences()) {
    for (const pattern of FORBIDDEN) {
      assert.doesNotMatch(value, pattern, `${key}/${lang} matches ${pattern}`)
    }
  }
})

// ===============================================================================================
// THE PUSH — the campaigns of the CMS (epic #1312, #1316), with the variables of this module
// ===============================================================================================

const CAMPAIGN_ID = '00000000-0000-4000-8000-0000000000ee'
const pair = (title: string, body: string, one?: { title: string; body: string }) =>
  one ? { other: { title, body }, one } : { other: { title, body } }

/** A ranking campaign of the tests: variant `default`, texts by language. Fixtures, not copy. */
function rankingBundle(kind: string, byLang: Record<string, unknown>, over: Record<string, unknown> = {}) {
  return campaign.parsePushCampaignBundle(kind, {
    campaign_id: CAMPAIGN_ID,
    is_active: true,
    module: kind,
    variant_order: ['default'],
    audience: {},
    texts: { default: byLang },
    ...over,
  })
}

const DROP = () =>
  rankingBundle('ranking_rank_drop', {
    pt: pair('Você caiu para {{rank}} lugar', 'Alguém passou à sua frente.'),
    fr: pair('Tu passes {{rank}} au classement', 'Quelqu’un est passé devant toi.'),
    de: pair('Du bist jetzt auf dem {{rank}} Platz', 'Jemand ist vorbeigezogen.'),
    en: pair('You dropped to {{rank}} place', 'Someone moved ahead of you.'),
  })

test('#747 spec §1.5, §6 item 10 (#1316): `{{rank}}` arrives as the ordinal of the language the text leaves in', () => {
  const drop = DROP()
  const pt = communication.rankingPushCopy('rank_drop', drop, 'pt-BR', { rank: 3, points: 41 })
  assert.equal(pt.copy.title, 'Você caiu para 3º lugar')
  assert.equal(communication.rankingPushCopy('rank_drop', drop, 'fr', { rank: 4, points: 20 }).copy.title, 'Tu passes 4e au classement')
  assert.equal(communication.rankingPushCopy('rank_drop', drop, 'de-AT', { rank: 12, points: 20 }).copy.title, 'Du bist jetzt auf dem 12. Platz')
  // `it` has no text: it leaves in English, with the English ordinal, never `4º` inside English.
  const it = communication.rankingPushCopy('rank_drop', drop, 'it', { rank: 4, points: 20 })
  assert.deepEqual([it.copy.title, it.copy.campaign], ['You dropped to 4th place', { campaignId: CAMPAIGN_ID, variant: 'default', language: 'en' }])
})

test('BR-RANKING-008 (#1316): the streak title takes `one` or `other` by `{{count}}`; without a measured streak it does not leave', () => {
  const streak = rankingBundle('ranking_streak_at_risk', {
    pt: pair('Sua sequência está em {{count}} dias', 'Falta uma história.', { title: 'Sua sequência está em {{count}} dia', body: 'Falta uma história.' }),
  })
  assert.equal(communication.rankingPushCopy('streak_at_risk', streak, 'pt', { rank: 2, points: 9, streakDays: 1 }).copy.title, 'Sua sequência está em 1 dia')
  assert.equal(communication.rankingPushCopy('streak_at_risk', streak, 'pt', { rank: 2, points: 9, streakDays: 4 }).copy.title, 'Sua sequência está em 4 dias')
  for (const streakDays of [null, undefined, 0]) {
    assert.deepEqual(communication.rankingPushCopy('streak_at_risk', streak, 'pt', { rank: 2, points: 9, streakDays }), { ok: false, reason: 'missing_variable' })
  }
})

test('#747 (#1316): the variables stay scoped per piece — a text reaching for the other piece variable does not leave', () => {
  const streakWithRank = rankingBundle('ranking_streak_at_risk', { en: pair('You are {{rank}}', 'x') })
  assert.deepEqual(communication.rankingPushCopy('streak_at_risk', streakWithRank, 'en', { rank: 4, points: 20, streakDays: 3 }), { ok: false, reason: 'missing_variable' })
  const dropWithCount = rankingBundle('ranking_rank_drop', { en: pair('At {{count}} days', 'x') })
  assert.deepEqual(communication.rankingPushCopy('rank_drop', dropWithCount, 'en', { rank: 4, points: 20, streakDays: 3 }), { ok: false, reason: 'missing_variable' })
  const hours = rankingBundle('ranking_rank_at_risk', { en: pair('Ends in {{hours}}', 'x') })
  assert.deepEqual(communication.rankingPushCopy('rank_at_risk', hours, 'en', { rank: 4, points: 1 }), { ok: false, reason: 'missing_variable' })
  const off = rankingBundle('ranking_rank_drop', { en: pair('You dropped to {{rank}} place', 'x') }, { is_active: false })
  assert.deepEqual(communication.rankingPushCopy('rank_drop', off, 'en', { rank: 4, points: 20 }), { ok: false, reason: 'campaign_off' })
})

test('#747 (#1316): the orchestrator withholds the piece when the campaign has no text or is off, instead of sending it bare', () => {
  const source = readFileSync(ORCHESTRATOR_PATH, 'utf8')
  assert.match(source, /rankingPushCopy\(decision\.piece, campaign\.bundle, user\.language,/)
  assert.match(source, /campaignOf\(RANKING_PUSH_TYPE\[decision\.piece\]\)/)
  assert.match(source, /rankingCopy && decision \?/)
  assert.match(source, /campaign: campaignSendField\(rankingCopy\.campaign\)/)
  assert.equal(/title:\s*['"`][A-Za-zÀ-ÿ]/.test(source.split('rankingCopy')[1] ?? ''), false)
})

// ===============================================================================================
// THE ORCHESTRATOR — the source ruler, because the function imports a remote URL
// ===============================================================================================

test('BR-RANKING-008: the orchestrator reads the streak length from `core.account_streak` and from nowhere else', () => {
  const source = readFileSync(ORCHESTRATOR_PATH, 'utf8')
  // One counter, one owner (CLAUDE.md §6). The sibling RPC `drive.get_streak_v1()` identifies the
  // caller by `auth.uid()` and cannot answer about a third party, so it must not appear here.
  assert.match(source, /from\('account_streak'\)/)
  assert.match(source, /current_streak_days/)
  assert.equal(source.includes("rpc('get_streak_v1'"), false)
  // And it is a READ that fails closed: nothing in this function computes a day count.
  assert.equal(/streakDays:\s*\d/.test(source), false)
})

test('BR-MONETIZACAO-081 item 6.4: the balance piece taps into the paywall carrying its funnel origin', () => {
  const source = readFileSync(ORCHESTRATOR_PATH, 'utf8')
  assert.match(source, /rank_at_risk:\s*'tuggi:\/\/plans\?source=rank_at_risk'/)
  // The two pieces that speak of the table land on the table.
  assert.match(source, /streak_at_risk:\s*'tuggi:\/\/ranking'/)
  assert.match(source, /rank_drop:\s*'tuggi:\/\/ranking'/)
})

test('BR-COMUNICACAO-017: a language the sender cannot address stays out of the e-mail audience', () => {
  // The gate moved out of the orchestrator and into `_shared/ranking-email.ts` when the send was
  // wired (#747), which is what made it executable instead of grep-able — the behaviour itself is
  // proved in `tests/api/ranking-email.test.ts`. What is checked here is that the orchestrator
  // still routes through that one plan rather than growing a second copy of the gate.
  const source = readFileSync(ORCHESTRATOR_PATH, 'utf8')
  assert.match(source, /planRankingEmails/)
  assert.doesNotMatch(source, /mailableEmailLang\(/, 'the language gate has a second implementation')
  assert.match(
    readFileSync(
      resolve(import.meta.dirname, '../../supabase/functions/_shared/ranking-email.ts'),
      'utf8'
    ),
    /mailableEmailLang\(row\.language\)/
  )
})
