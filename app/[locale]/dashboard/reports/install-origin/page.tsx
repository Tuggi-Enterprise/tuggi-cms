'use client'

/**
 * Reports › Install origin (#1373, spec-cms-relatorio-origem-das-instalacoes-2026-12): where the people
 * who install the app come from, week by week, and how much of it is measured for real. One read,
 * `drive.install_origin_report_v1`, so the states belong to the page and not to each card.
 *
 * BR-USUARIO-032 item 2.f.iii: admin only (`resolveAccess` keeps `/dashboard/*` for admin; the only server gate is the admin route
 * `/api/dashboard/reports/install-origin` (`withAuth` admin), the function has no caller check), totals only, no account and no campaign. Every number is decided in
 * `lib/acquisition/install-origin.ts`; this page only draws.
 */

import { useMemo, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { BadgeCheck, CalendarDays, CircleHelp, FileText, Shuffle, Signpost, Smartphone } from 'lucide-react'
import { useLocale, useTranslations } from 'next-intl'

import { Link } from '@/navigation'
import { StatCard, StatCardRow } from '@/components/ui/StatCard'
import { WidgetCard, SectionHeader } from '@/components/dashboard/WidgetCard'
import { StackedMonthColumns, type StackedColumn } from '@/components/dashboard/reports/engagement/StackedMonthColumns'
import { InstallOriginTable, type InstallWeekColumn } from '@/components/dashboard/reports/acquisition/InstallOriginTable'
import { CardEmpty } from '@/components/dashboard/UsageCards'
import { CardError, CardLoading } from '@/components/admin/social/shared'
import { DIM } from '@/components/ui/dense-table'
import { REPORT_ICON, REPORT_PAGE, REPORT_SUBTITLE, REPORT_TITLE, SECONDARY_ACTION } from '@/components/ui/page-shell'
import { CHART_COLORS, CHART_NEUTRAL } from '@/lib/constants/chart-colors'
import { saoPauloDay } from '@/lib/engagement/months'
import { useInstallOrigins } from '@/lib/hooks/use-acquisition'
import {
  INSTALL_ORIGIN_START,
  availablePeriods,
  installOriginReport,
  methodShare,
  periodRange,
  periodWeeks,
  resolvePeriod,
  startsAtFrontier,
  weekNote,
  type InstallPeriod,
} from '@/lib/acquisition/install-origin'
import { cn } from '@/lib/utils'

const SELECT =
  'w-full rounded-xl border border-gray-200 bg-white px-4 py-2.5 text-sm font-bold text-gray-900 shadow-sm dark:border-gray-700 dark:bg-gray-900 dark:text-white md:w-auto'

/** Bottom to top, left to right: exact, guess, unknown, with the same colour everywhere on the page. */
const METHOD_COLORS = { exact: CHART_COLORS.blue, guess: CHART_COLORS.orange, unknown: CHART_NEUTRAL } as const
const METHOD_KEYS = ['exact', 'guess', 'unknown'] as const

export default function InstallOriginReportPage() {
  const t = useTranslations('Pages.Dashboard.reports.install_origin')
  const locale = useLocale()
  const router = useRouter()
  const params = useSearchParams()

  const today = useMemo(() => saoPauloDay(), [])
  const periods = useMemo(() => availablePeriods(today), [today])
  const [period, setPeriod] = useState<InstallPeriod>(() => resolvePeriod(params.get('period'), today))
  const range = useMemo(() => periodRange(period, today), [period, today])
  const weeks = useMemo(() => periodWeeks(range), [range])

  const { data: rows, isLoading, isFetching, isError, refetch } = useInstallOrigins(range.from, range.to)
  const report = useMemo(() => (rows ? installOriginReport(rows, weeks) : null), [rows, weeks])

  const fmt = useMemo(() => {
    const int = new Intl.NumberFormat(locale)
    const long = new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' })
    const short = new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', timeZone: 'UTC' })
    const at = (iso: string) => new Date(`${iso}T12:00:00Z`)
    return { int: (n: number) => int.format(n), day: (iso: string) => long.format(at(iso)), short: (iso: string) => short.format(at(iso)) }
  }, [locale])

  const onPeriodChange = (value: InstallPeriod) => {
    setPeriod(value)
    const next = new URLSearchParams(Array.from(params.entries()))
    next.set('period', value)
    router.replace(`?${next.toString()}`, { scroll: false })
  }

  const fromFrontier = startsAtFrontier(range)
  const noteText = (week: string) => {
    const note = weekNote(week, today)
    if (note === 'since') return t('week_since', { date: fmt.short(INSTALL_ORIGIN_START) })
    if (note === 'until_today') return t('week_until_today')
    return null
  }
  const weekColumns: InstallWeekColumn[] = weeks.map((w) => ({ key: w, label: fmt.short(w), note: noteText(w) }))
  const methodLabel = { exact: t('method_exact'), guess: t('method_guess'), unknown: t('method_unknown') }

  const totals = report?.totals
  const share = (n: number) => (totals ? t('stat_share', { pct: methodShare(n, totals.total) }) : undefined)
  const empty = report !== null && report.totals.total === 0

  const columns: StackedColumn[] = (report?.byWeek ?? weeks.map((week) => ({ week, exact: 0, guess: 0, unknown: 0, total: 0 }))).map((w) => ({
    key: w.week,
    label: fmt.short(w.week),
    untilToday: noteText(w.week),
    segments: METHOD_KEYS.map((m) => ({
      key: m,
      fraction: report && report.maxWeek > 0 ? w[m] / report.maxWeek : 0,
      title: t('segment_title', { method: methodLabel[m], count: fmt.int(w[m]) }),
      color: METHOD_COLORS[m],
      inner: fmt.int(w[m]),
    })),
    empty: report && w.total === 0 ? { text: '0' } : null,
    srText: t('week_sr', { date: fmt.day(w.week), total: fmt.int(w.total), exact: fmt.int(w.exact), guess: fmt.int(w.guess), unknown: fmt.int(w.unknown) }),
  }))

  return (
    <div className={REPORT_PAGE}>
      <div>
        <h1 className={REPORT_TITLE}>
          <Signpost className={REPORT_ICON} aria-hidden="true" />
          {t('title')}
        </h1>
        <p className={REPORT_SUBTITLE}>{t('subtitle')}</p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <label className="w-full md:w-auto">
          <span className="sr-only">{t('period_label')}</span>
          <select
            data-testid="install-origin-period"
            value={period}
            onChange={(e) => onPeriodChange(e.target.value as InstallPeriod)}
            className={SELECT}
          >
            {periods.map((p) => (
              <option key={p} value={p}>
                {t(`period_${p}`)}
              </option>
            ))}
          </select>
        </label>
        {isFetching && !isLoading && <span className={cn('text-[11px] uppercase tracking-widest', DIM)}>{t('updating')}</span>}
      </div>

      {isError ? (
        <CardError onRetry={() => void refetch()} message={t('failed')} retryLabel={t('retry')} />
      ) : (
        <>
          <StatCardRow columns={4}>
            <StatCard size="compact" icon={Smartphone} label={t('stat_total')} value={fmt.int(totals?.total ?? 0)} isLoading={isLoading}
              subtitle={fromFrontier ? t('since', { date: fmt.day(INSTALL_ORIGIN_START) }) : undefined} color={CHART_COLORS.blue} />
            <StatCard size="compact" icon={BadgeCheck} label={t('stat_exact')} value={fmt.int(totals?.exact ?? 0)} isLoading={isLoading}
              subtitle={share(totals?.exact ?? 0)} color={METHOD_COLORS.exact} />
            <StatCard size="compact" icon={Shuffle} label={t('stat_guess')} value={fmt.int(totals?.guess ?? 0)} isLoading={isLoading}
              subtitle={share(totals?.guess ?? 0)} color={METHOD_COLORS.guess} />
            <StatCard size="compact" icon={CircleHelp} label={t('stat_unknown')} value={fmt.int(totals?.unknown ?? 0)} isLoading={isLoading}
              subtitle={share(totals?.unknown ?? 0)} color={METHOD_COLORS.unknown} />
          </StatCardRow>

          {empty ? (
            <WidgetCard className="min-h-48 items-center gap-4">
              <CardEmpty
                icon={Signpost}
                text={fromFrontier
                  ? t('empty_never', { date: fmt.day(INSTALL_ORIGIN_START) })
                  : t('empty_period', { from: fmt.day(range.from), to: fmt.day(range.to) })}
              />
              {fromFrontier ? (
                <Link href="/dashboard/reports/acquisition" className={SECONDARY_ACTION}>{t('empty_never_action')}</Link>
              ) : (
                <button type="button" className={SECONDARY_ACTION} onClick={() => onPeriodChange('all')}>{t('empty_period_action')}</button>
              )}
            </WidgetCard>
          ) : (
            <>
              <WidgetCard>
                <SectionHeader as="h2" title={t('by_week')} icon={CalendarDays} hint={t('methods_hint')} />
                <StackedMonthColumns
                  mode="count"
                  testId="install-origin-weeks"
                  label={t('by_week')}
                  columns={columns}
                  axisTop={fmt.int(report?.maxWeek ?? 0)}
                  legend={METHOD_KEYS.map((m) => ({ key: m, label: methodLabel[m], color: METHOD_COLORS[m] }))}
                  loading={isLoading}
                />
              </WidgetCard>

              <WidgetCard padded={false}>
                <div className="px-4 pt-4">
                  <SectionHeader as="h2" title={t('by_origin')} icon={Signpost} hint={t('by_origin_hint')} />
                </div>
                {report ? (
                  <InstallOriginTable dimension="origin" title={t('by_origin')} weeks={weekColumns} table={report.origins} testId="install-origin-by-origin" />
                ) : (
                  <div className="px-4 pb-4"><CardLoading height="h-64" /></div>
                )}
              </WidgetCard>

              <WidgetCard padded={false}>
                <div className="px-4 pt-4">
                  <SectionHeader as="h2" title={t('by_landing')} icon={FileText} hint={t('by_landing_hint')} />
                </div>
                {report ? (
                  <InstallOriginTable dimension="landing" title={t('by_landing')} weeks={weekColumns} table={report.landings} testId="install-origin-by-landing" />
                ) : (
                  <div className="px-4 pb-4"><CardLoading height="h-64" /></div>
                )}
              </WidgetCard>
            </>
          )}

          <p className={cn('text-xs', DIM)}>{t('footnote')}</p>
        </>
      )}
    </div>
  )
}
