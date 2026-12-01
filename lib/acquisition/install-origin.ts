/**
 * The ruler of Reports › Install origin (#1373, spec-cms-relatorio-origem-das-instalacoes-2026-12):
 * the instrument's frontier, the weeks of a period, the presets that fit, and every sum the page
 * prints. Pure, so `tests/api/install-origin.test.ts` proves it without mounting anything; the page
 * and `InstallOriginTable` only draw.
 *
 * BR-USUARIO-032 item 2.f.iii: internal, admin only, totals only. The read
 * (`drive.install_origin_report_v1`) already returns installs per week, method, origin and landing
 * page, never an account and never a campaign; nothing here adds either.
 *
 * DS-COMPONENTE-084: a week the instrument did not exist for is not a week with zero installs. No
 * week before the frontier is produced, so the page never prints a zero nobody measured.
 */

import { addDays } from '@/lib/engagement/months'

/**
 * The day `app-match-install` started writing `install_origins`: the frontier of the instrument.
 * Provisional; the release sets it to the deploy day of that Edge Function.
 */
export const INSTALL_ORIGIN_START = '2026-12-01'

/** Bottom to top in the columns, left to right in the legend and the tables. */
export const INSTALL_METHODS = ['play_referrer', 'ip_match', 'unknown'] as const
export type InstallMethod = (typeof INSTALL_METHODS)[number]

/** The closed list of landing pages the database normalises to; all eight always print. */
export const LANDING_PAGES = ['home', 'coverage', 'partner', 'invite', 'route', 'blog', 'legal', 'other'] as const
export type LandingPage = (typeof LANDING_PAGES)[number]

/** Two origin pairs that read better in words than in raw form (the raw pair stays in the title). */
export const ORIGIN_DIRECT = '(direct) / (none)'
export const ORIGIN_INVITE = 'tuggi_invite / referral'
/** The medium printed when a row has a source and no medium. */
const NO_MEDIUM = '(none)'

export const INSTALL_PERIOD_WEEKS = { '4w': 4, '12w': 12, '26w': 26 } as const
export type InstallPeriod = keyof typeof INSTALL_PERIOD_WEEKS | 'all'
export const INSTALL_PERIODS: readonly InstallPeriod[] = ['4w', '12w', '26w', 'all']
export const DEFAULT_INSTALL_PERIOD: InstallPeriod = '12w'

export interface InstallOriginRow {
  weekStart: string
  method: InstallMethod
  originSource: string | null
  originMedium: string | null
  landingPage: string | null
  installs: number
}

const DAY = /^\d{4}-\d{2}-\d{2}$/

/** The Monday of a `YYYY-MM-DD` day: the `week_start` of the read (`date_trunc('week')`, ISO). */
export function mondayOf(day: string): string {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay()
  return addDays(day, -((weekday + 6) % 7))
}

function presetFrom(weeks: number, today: string): string {
  return addDays(mondayOf(today), -7 * (weeks - 1))
}

/** Only the presets whose whole span is after the frontier, plus `all` always. */
export function availablePeriods(today: string): InstallPeriod[] {
  return INSTALL_PERIODS.filter((p) => p === 'all' || presetFrom(INSTALL_PERIOD_WEEKS[p], today) >= INSTALL_ORIGIN_START)
}

/** `?period=`: a valid preset that fits, else 12 weeks, else `all` (the measurement is shorter). */
export function resolvePeriod(param: string | null | undefined, today: string): InstallPeriod {
  const available = availablePeriods(today)
  const asked = available.find((p) => p === param)
  if (asked) return asked
  return available.includes(DEFAULT_INSTALL_PERIOD) ? DEFAULT_INSTALL_PERIOD : 'all'
}

export interface InstallRange {
  from: string
  to: string
}

/** `p_from` and `p_to` of the read, both calendar days in Sao Paulo; `p_from` never before the frontier. */
export function periodRange(period: InstallPeriod, today: string): InstallRange {
  const to = today < INSTALL_ORIGIN_START ? INSTALL_ORIGIN_START : today
  if (period === 'all') return { from: INSTALL_ORIGIN_START, to }
  const from = presetFrom(INSTALL_PERIOD_WEEKS[period], to)
  return { from: from < INSTALL_ORIGIN_START ? INSTALL_ORIGIN_START : from, to }
}

/** The period starts at the frontier: an empty read there means "never", not "only in this period". */
export function startsAtFrontier(range: InstallRange): boolean {
  return range.from === INSTALL_ORIGIN_START
}

/** Every Monday of the period, oldest first, including weeks the read returns no row for. */
export function periodWeeks(range: InstallRange): string[] {
  const out: string[] = []
  const last = mondayOf(range.to)
  for (let w = mondayOf(range.from); w <= last; w = addDays(w, 7)) out.push(w)
  return out
}

export type WeekNote = 'since' | 'until_today' | null

/** The week that starts before the frontier is the only partial one; the current week runs until today. */
export function weekNote(week: string, today: string): WeekNote {
  if (week < INSTALL_ORIGIN_START) return 'since'
  if (week === mondayOf(today)) return 'until_today'
  return null
}

const text = (v: unknown): v is string | null => v === null || typeof v === 'string'

/**
 * The rows of `drive.install_origin_report_v1`. `null` when any row breaks the interface: a read
 * that does not match is a failure the page shows, not rows it guesses around.
 */
export function parseInstallOriginRows(data: unknown): InstallOriginRow[] | null {
  if (!Array.isArray(data)) return null
  const out: InstallOriginRow[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') return null
    const r = raw as Record<string, unknown>
    const installs = typeof r.installs === 'string' && r.installs.trim() !== '' ? Number(r.installs) : r.installs
    if (typeof r.week_start !== 'string' || !DAY.test(r.week_start)) return null
    if (!INSTALL_METHODS.includes(r.method as InstallMethod)) return null
    if (!text(r.origin_source) || !text(r.origin_medium) || !text(r.landing_page)) return null
    if (typeof installs !== 'number' || !Number.isInteger(installs) || installs < 0) return null
    out.push({
      weekStart: r.week_start,
      method: r.method as InstallMethod,
      originSource: r.origin_source,
      originMedium: r.origin_medium,
      landingPage: r.landing_page,
      installs,
    })
  }
  return out
}

export interface MethodCounts {
  exact: number
  guess: number
  unknown: number
  total: number
}

export interface WeekTotals extends MethodCounts {
  week: string
}

/** A row of one of the two tables: a value of the dimension, or "no value recorded" (`missing`). */
export interface DimensionRow {
  key: string
  kind: 'value' | 'missing'
  /** The landing page, or the `source / medium` pair; `null` on the `missing` row. */
  value: string | null
  /** Installs per week, aligned with the week list. */
  weeks: number[]
  total: number
  exact: number
  guess: number
}

export interface DimensionTable {
  rows: DimensionRow[]
  /** The unknown installs: no origin by construction, so exact and guess are a measured 0. */
  unknown: { weeks: number[]; total: number }
  footer: { weeks: number[]; total: number; exact: number; guess: number }
}

export interface InstallOriginReport {
  weeks: string[]
  totals: MethodCounts
  byWeek: WeekTotals[]
  /** The largest weekly total: the top of the column ruler. */
  maxWeek: number
  origins: DimensionTable
  landings: DimensionTable
}

const emptyCounts = (): MethodCounts => ({ exact: 0, guess: 0, unknown: 0, total: 0 })

function addTo(counts: MethodCounts, method: InstallMethod, n: number) {
  if (method === 'play_referrer') counts.exact += n
  else if (method === 'ip_match') counts.guess += n
  else counts.unknown += n
  counts.total += n
}

function originValue(row: InstallOriginRow): string | null {
  if (row.originSource === null) return null
  return `${row.originSource} / ${row.originMedium ?? NO_MEDIUM}`
}

type Rank = (value: string) => number

function dimensionTable(
  rows: InstallOriginRow[],
  weekIndex: Map<string, number>,
  valueOf: (r: InstallOriginRow) => string | null,
  always: readonly string[],
  rank: Rank
): DimensionTable {
  const size = weekIndex.size
  const blank = (key: string, kind: DimensionRow['kind'], value: string | null): DimensionRow => ({
    key,
    kind,
    value,
    weeks: new Array<number>(size).fill(0),
    total: 0,
    exact: 0,
    guess: 0,
  })
  const values = new Map<string, DimensionRow>(always.map((v) => [v, blank(v, 'value', v)]))
  const missing = blank('missing', 'missing', null)
  const unknown = { weeks: new Array<number>(size).fill(0), total: 0 }

  for (const r of rows) {
    const i = weekIndex.get(r.weekStart) as number
    if (r.method === 'unknown') {
      unknown.weeks[i] += r.installs
      unknown.total += r.installs
      continue
    }
    const v = valueOf(r)
    let target = missing
    if (v !== null) {
      if (!values.has(v)) values.set(v, blank(v, 'value', v))
      target = values.get(v) as DimensionRow
    }
    target.weeks[i] += r.installs
    target.total += r.installs
    if (r.method === 'play_referrer') target.exact += r.installs
    else target.guess += r.installs
  }

  const sorted = Array.from(values.values()).sort(
    (a, b) => b.total - a.total || rank(a.value as string) - rank(b.value as string) || ((a.value as string) < (b.value as string) ? -1 : 1)
  )
  const all = missing.total > 0 ? [...sorted, missing] : sorted

  const footer = { weeks: [...unknown.weeks], total: unknown.total, exact: 0, guess: 0 }
  for (const row of all) {
    row.weeks.forEach((n, i) => (footer.weeks[i] += n))
    footer.total += row.total
    footer.exact += row.exact
    footer.guess += row.guess
  }
  return { rows: all, unknown, footer }
}

/**
 * Every number of the page from one read. A row whose week is outside the period's weeks enters
 * nothing, so the chart, both tables and the four numbers always close on the same total.
 */
export function installOriginReport(rows: InstallOriginRow[], weeks: string[]): InstallOriginReport {
  const weekIndex = new Map(weeks.map((w, i) => [w, i]))
  const inPeriod = rows.filter((r) => weekIndex.has(r.weekStart))

  const totals = emptyCounts()
  const byWeek: WeekTotals[] = weeks.map((week) => ({ week, ...emptyCounts() }))
  for (const r of inPeriod) {
    addTo(totals, r.method, r.installs)
    addTo(byWeek[weekIndex.get(r.weekStart) as number], r.method, r.installs)
  }

  const landingRank: Rank = (v) => {
    const i = LANDING_PAGES.indexOf(v as LandingPage)
    return i === -1 ? LANDING_PAGES.length : i
  }

  return {
    weeks,
    totals,
    byWeek,
    maxWeek: byWeek.reduce((m, w) => Math.max(m, w.total), 0),
    origins: dimensionTable(inPeriod, weekIndex, originValue, [], () => 0),
    landings: dimensionTable(inPeriod, weekIndex, (r) => r.landingPage, LANDING_PAGES, landingRank),
  }
}

/** A method's share of the total, a whole percentage (`Math.round`); the three may miss 100 by rounding. */
export function methodShare(part: number, total: number): number {
  return total > 0 ? Math.round((part / total) * 100) : 0
}

/** Is the landing value one of the closed list, so it has a translated label? */
export function isLandingPage(value: string): value is LandingPage {
  return (LANDING_PAGES as readonly string[]).includes(value)
}
