/**
 * The ruler of Reports › Install origin (#1373): the frontier of the instrument, the weeks and
 * presets of a period, and every sum the page prints. The page sums nothing, so these are the
 * numbers the operator reads, and the check the `qa` makes without asking: each week's column,
 * the footer of both tables and the first number on top close on the same total.
 *
 * Run with: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --experimental-test-module-mocks --test tests/api/install-origin.test.ts
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  INSTALL_ORIGIN_START,
  LANDING_PAGES,
  ORIGIN_DIRECT,
  availablePeriods,
  installOriginReport,
  methodShare,
  mondayOf,
  parseInstallOriginRows,
  periodRange,
  periodWeeks,
  resolvePeriod,
  startsAtFrontier,
  weekNote,
  type InstallMethod,
  type InstallOriginRow,
} from '../../lib/acquisition/install-origin'
import { addDays } from '../../lib/engagement/months'

const FRONTIER_WEEK = mondayOf(INSTALL_ORIGIN_START)
const W1 = addDays(FRONTIER_WEEK, 7)
const W2 = addDays(FRONTIER_WEEK, 14)
const W3 = addDays(FRONTIER_WEEK, 21)

const row = (
  weekStart: string,
  method: InstallMethod,
  installs: number,
  origin: [string | null, string | null] = [null, null],
  landingPage: string | null = null
): InstallOriginRow => ({ weekStart, method, originSource: origin[0], originMedium: origin[1], landingPage, installs })

const ROWS: InstallOriginRow[] = [
  row(FRONTIER_WEEK, 'play_referrer', 3, ['google', 'organic'], 'home'),
  row(FRONTIER_WEEK, 'ip_match', 2, ['(direct)', '(none)'], 'partner'),
  row(FRONTIER_WEEK, 'unknown', 4),
  row(W1, 'play_referrer', 5, ['google', 'organic'], 'coverage'),
  row(W1, 'ip_match', 1, ['instagram', 'social'], 'home'),
  row(W1, 'ip_match', 2, [null, null], null),
  row(W1, 'unknown', 6),
  // W2 has no row at all: a measured zero, filled by the page.
  row(W3, 'ip_match', 7, ['tuggi_invite', 'referral'], 'invite'),
  row(W3, 'unknown', 1),
]
const WEEKS = [FRONTIER_WEEK, W1, W2, W3]

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)

test('BR-USUARIO-032 item 2.f.iii: installs by week and by method, in totals only', () => {
  const r = installOriginReport(ROWS, WEEKS)
  assert.deepEqual(r.totals, { exact: 8, guess: 12, unknown: 11, total: 31 })
  assert.deepEqual(
    r.byWeek.map((w) => [w.week, w.exact, w.guess, w.unknown, w.total]),
    [
      [FRONTIER_WEEK, 3, 2, 4, 9],
      [W1, 5, 3, 6, 14],
      [W2, 0, 0, 0, 0],
      [W3, 0, 7, 1, 8],
    ]
  )
  assert.equal(r.maxWeek, 14)
})

test('BR-USUARIO-032 item 2.f.iii: footer of both tables = sum of the chart = first number on top', () => {
  const r = installOriginReport(ROWS, WEEKS)
  const chart = r.byWeek.map((w) => w.total)
  for (const table of [r.origins, r.landings]) {
    assert.deepEqual(table.footer.weeks, chart, 'each week of the footer is the column of that week')
    assert.equal(table.footer.total, r.totals.total)
    assert.equal(sum(table.footer.weeks), r.totals.total)
    assert.equal(table.footer.exact, r.totals.exact)
    assert.equal(table.footer.guess, r.totals.guess)
    const bodyTotal = sum(table.rows.map((x) => x.total)) + table.unknown.total
    assert.equal(bodyTotal, r.totals.total, 'body plus the unknown line closes on the total')
  }
  assert.equal(r.totals.exact + r.totals.guess + r.totals.unknown, r.totals.total)
})

test('a week without any row is a column of zeros, not a missing column', () => {
  const r = installOriginReport(ROWS, WEEKS)
  assert.equal(r.byWeek.length, WEEKS.length)
  assert.equal(r.byWeek[2].total, 0)
  for (const x of r.origins.rows) assert.equal(x.weeks[2], 0)
})

test('the unknown line is in both tables, with exact and guess a measured 0', () => {
  const r = installOriginReport(ROWS, WEEKS)
  for (const table of [r.origins, r.landings]) {
    assert.deepEqual(table.unknown, { weeks: [4, 6, 0, 1], total: 11 })
    assert.ok(table.rows.every((x) => x.value !== null || x.kind === 'missing'))
  }
})

test('by origin: exact and guess only, biggest first, no-origin row last and apart', () => {
  const r = installOriginReport(ROWS, WEEKS)
  assert.deepEqual(
    r.origins.rows.map((x) => [x.kind, x.value, x.total, x.exact, x.guess]),
    [
      ['value', 'google / organic', 8, 8, 0],
      ['value', 'tuggi_invite / referral', 7, 0, 7],
      ['value', ORIGIN_DIRECT, 2, 0, 2],
      ['value', 'instagram / social', 1, 0, 1],
      ['missing', null, 2, 0, 2],
    ]
  )
})

test('by origin: a tie is broken by the label, and a source without medium prints (none)', () => {
  const r = installOriginReport(
    [row(W1, 'ip_match', 2, ['zeta', 'cpc']), row(W1, 'ip_match', 2, ['alpha', null])],
    [W1]
  )
  assert.deepEqual(r.origins.rows.map((x) => x.value), ['alpha / (none)', 'zeta / cpc'])
})

test('by landing page: the eight pages always print, even at zero', () => {
  const r = installOriginReport([], WEEKS)
  assert.deepEqual(
    r.landings.rows.map((x) => x.value),
    [...LANDING_PAGES]
  )
  assert.ok(r.landings.rows.every((x) => x.total === 0 && x.weeks.every((n) => n === 0)))
  assert.equal(r.origins.rows.length, 0)
})

test('by landing page: the busiest first, a page outside the list and the missing page still count', () => {
  const r = installOriginReport([...ROWS, row(W3, 'play_referrer', 1, ['x', 'y'], 'pricing')], WEEKS)
  const rows = r.landings.rows
  assert.equal(rows.length, LANDING_PAGES.length + 2)
  assert.deepEqual(rows.slice(0, 3).map((x) => [x.value, x.total]), [['invite', 7], ['coverage', 5], ['home', 4]])
  const raw = rows.find((x) => x.value === 'pricing')
  assert.equal(raw?.total, 1)
  assert.deepEqual(rows[rows.length - 1], { key: 'missing', kind: 'missing', value: null, weeks: [0, 2, 0, 0], total: 2, exact: 0, guess: 2 })
})

test('a row outside the weeks of the period enters nothing, so every total still closes', () => {
  const r = installOriginReport([...ROWS, row(addDays(FRONTIER_WEEK, -7), 'ip_match', 50, ['a', 'b'], 'home')], WEEKS)
  assert.equal(r.totals.total, 31)
  assert.equal(r.origins.footer.total, 31)
})

test('DS-COMPONENTE-084: no week before the frontier; the frontier week is the only partial one', () => {
  const today = addDays(INSTALL_ORIGIN_START, 60)
  const weeks = periodWeeks(periodRange('all', today))
  assert.equal(weeks[0], FRONTIER_WEEK)
  assert.ok(weeks.every((w) => w >= FRONTIER_WEEK))
  assert.equal(weeks[weeks.length - 1], mondayOf(today))
  const notes = weeks.map((w) => weekNote(w, today))
  assert.equal(notes[0], FRONTIER_WEEK < INSTALL_ORIGIN_START ? 'since' : null)
  assert.equal(notes[notes.length - 1], 'until_today')
  assert.equal(notes.filter((n) => n === 'since').length, FRONTIER_WEEK < INSTALL_ORIGIN_START ? 1 : 0)
})

test('DS-COMPONENTE-084: a preset never reaches before the frontier', () => {
  for (const offset of [0, 3, 20, 90, 200]) {
    const today = addDays(INSTALL_ORIGIN_START, offset)
    for (const p of availablePeriods(today)) {
      assert.ok(periodRange(p, today).from >= INSTALL_ORIGIN_START, `${p} at +${offset} days`)
    }
  }
})

test('presets: only those that fit, plus all; 12 weeks by default, all when shorter', () => {
  assert.deepEqual(availablePeriods(INSTALL_ORIGIN_START), ['all'])
  assert.equal(resolvePeriod(null, INSTALL_ORIGIN_START), 'all')
  assert.equal(resolvePeriod('12w', INSTALL_ORIGIN_START), 'all', 'a preset that does not fit falls back')

  const later = addDays(INSTALL_ORIGIN_START, 100)
  assert.deepEqual(availablePeriods(later), ['4w', '12w', 'all'])
  assert.equal(resolvePeriod(null, later), '12w')
  assert.equal(resolvePeriod('nonsense', later), '12w')
  assert.equal(resolvePeriod('4w', later), '4w')
  assert.equal(resolvePeriod('26w', later), '12w')
  assert.equal(resolvePeriod('all', later), 'all')

  const range = periodRange('12w', later)
  assert.equal(range.to, later)
  assert.equal(periodWeeks(range).length, 12)
  assert.equal(range.from, periodWeeks(range)[0], 'a preset starts on a Monday')
  assert.equal(startsAtFrontier(range), false)
  assert.equal(startsAtFrontier(periodRange('all', later)), true)
})

test('weeks start on Monday, as the week_start of the read', () => {
  assert.equal(mondayOf('2026-12-01'), '2026-11-30')
  assert.equal(mondayOf('2026-11-30'), '2026-11-30')
  assert.equal(mondayOf('2026-12-06'), '2026-11-30')
})

test('the share of a method is a whole percentage of the same read', () => {
  assert.equal(methodShare(8, 31), 26)
  assert.equal(methodShare(12, 31), 39)
  assert.equal(methodShare(11, 31), 35)
  assert.equal(methodShare(0, 0), 0)
})

test('parse: the rows of the read, bigint as number or string; any broken row fails the whole read', () => {
  const ok = parseInstallOriginRows([
    { week_start: '2026-11-30', method: 'ip_match', origin_source: 'google', origin_medium: 'organic', landing_page: 'home', installs: 3 },
    { week_start: '2026-11-30', method: 'unknown', origin_source: null, origin_medium: null, landing_page: null, installs: '2' },
  ])
  assert.deepEqual(ok?.map((r) => [r.method, r.installs]), [['ip_match', 3], ['unknown', 2]])
  assert.deepEqual(parseInstallOriginRows([]), [])
  assert.equal(parseInstallOriginRows(null), null)
  const good = { week_start: '2026-11-30', method: 'ip_match', origin_source: null, origin_medium: null, landing_page: null, installs: 1 }
  for (const broken of [{ method: 'campaign' }, { week_start: '30/11/2026' }, { installs: -1 }, { installs: 1.5 }, { landing_page: 4 }]) {
    assert.equal(parseInstallOriginRows([good, { ...good, ...broken }]), null, JSON.stringify(broken))
  }
})
