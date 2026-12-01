'use client'

/**
 * One table, two dimensions (#1373, spec-cms-relatorio-origem-das-instalacoes-2026-12 §5.4): installs
 * by origin or by landing page, a column per week and three for the period. The anatomy is the stores
 * by country table of `AcquisitionAso` (DS-COMPONENTE-081): two header bands, the first column stuck
 * to the left, the scroller opening at the latest week.
 *
 * Draws only. Every number comes from `installOriginReport` in `lib/acquisition/install-origin.ts`;
 * the last body line is the unknown installs and the footer closes on the total of the page.
 */

import { useMemo } from 'react'
import { useLocale, useTranslations } from 'next-intl'

import { RawValue } from '@/components/admin/social/shared'
import { DIM, DenseTableScroller, EDGE, GROUP, HEAD, HEAD_NUM, NUM, ROW_HEAD } from '@/components/ui/dense-table'
import { ORIGIN_DIRECT, ORIGIN_INVITE, isLandingPage, type DimensionRow, type DimensionTable } from '@/lib/acquisition/install-origin'
import { cn } from '@/lib/utils'

export interface InstallWeekColumn {
  key: string
  /** `dd/mm` of the Monday. */
  label: string
  /** `week_until_today` or `week_since`, already translated; `null` on a whole past week. */
  note: string | null
}

/**
 * The stuck first column has a fixed width, so the left fade of the scroller can sit at its seam
 * (`leftFadeClassName`, as in `MonthGrid`); the label inside truncates and keeps the whole text in its title.
 */
const FIRST_COL = 'w-32 md:w-[13.5rem]'
const FIRST_COL_SEAM = 'left-32 md:left-[13.5rem]'
const ROW_LABEL = 'block max-w-[6.5rem] truncate md:max-w-[12rem]'
const ROW_BASE = 'text-sm font-normal text-gray-800 dark:text-gray-200'
const SEPARATOR = 'border-t border-dashed border-gray-200 dark:border-gray-800'

export function InstallOriginTable({
  dimension,
  title,
  weeks,
  table,
  testId,
}: {
  dimension: 'origin' | 'landing'
  /** The card's title: names the scroll box. */
  title: string
  weeks: InstallWeekColumn[]
  table: DimensionTable
  testId: string
}) {
  const t = useTranslations('Pages.Dashboard.reports.install_origin')
  const locale = useLocale()
  const int = useMemo(() => new Intl.NumberFormat(locale), [locale])

  const count = (n: number, bold = false) => (
    <span className={cn(n === 0 && DIM, bold && 'font-bold')}>{int.format(n)}</span>
  )

  const label = (row: DimensionRow) => {
    if (row.kind === 'missing') {
      return <span className={cn(ROW_LABEL, 'pl-3', DIM)}>{t(dimension === 'origin' ? 'row_no_origin' : 'row_no_landing')}</span>
    }
    const value = row.value as string
    if (dimension === 'landing') {
      return isLandingPage(value) ? <span className={ROW_LABEL} title={t(`landing.${value}`)}>{t(`landing.${value}`)}</span> : <span className={ROW_LABEL}><RawValue value={value} /></span>
    }
    if (value === ORIGIN_DIRECT) return <span className={ROW_LABEL} title={value}>{t('origin_direct')}</span>
    if (value === ORIGIN_INVITE) return <span className={ROW_LABEL} title={value}>{t('origin_invite')}</span>
    return <span className={cn(ROW_LABEL, 'font-mono text-xs')} title={value}>{value}</span>
  }

  const periodCells = (total: number, exact: number, guess: number, bold = false) => (
    <>
      <td className={cn(NUM, EDGE, 'font-bold')}>{count(total, true)}</td>
      <td className={NUM}>{count(exact, bold)}</td>
      <td className={NUM}>{count(guess, bold)}</td>
    </>
  )

  return (
    <DenseTableScroller label={title} startAtEnd leftFadeClassName={FIRST_COL_SEAM}>
      <table className="relative w-full border-collapse" data-testid={testId}>
        <thead>
          <tr>
            <td className={cn(GROUP, FIRST_COL, 'left-0 z-30')} />
            <th scope="colgroup" colSpan={weeks.length} className={cn(GROUP, 'text-gray-700 dark:text-gray-300')}>
              {t('group_weeks')}
            </th>
            <th scope="colgroup" colSpan={3} className={cn(GROUP, EDGE, 'text-gray-700 dark:text-gray-300')}>
              {t('group_period')}
            </th>
          </tr>
          <tr>
            <th scope="col" className={cn(HEAD, FIRST_COL, 'left-0 z-20')}>
              {t(dimension === 'origin' ? 'col_origin' : 'col_landing')}
            </th>
            {weeks.map((w) => (
              <th key={w.key} scope="col" className={HEAD_NUM} title={w.note ?? undefined}>
                {w.label}
              </th>
            ))}
            <th scope="col" className={cn(HEAD_NUM, EDGE)}>{t('col_total')}</th>
            <th scope="col" className={HEAD_NUM}>{t('col_exact')}</th>
            <th scope="col" className={HEAD_NUM}>{t('col_guess')}</th>
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row) => (
            <tr key={row.key} className="border-t border-gray-100 dark:border-gray-800" data-testid={`${testId}-row-${row.key}`}>
              <th scope="row" className={cn(ROW_HEAD, ROW_BASE)}>{label(row)}</th>
              {row.weeks.map((n, i) => (
                <td key={weeks[i].key} className={NUM}>{count(n)}</td>
              ))}
              {periodCells(row.total, row.exact, row.guess)}
            </tr>
          ))}
          <tr className={SEPARATOR} data-testid={`${testId}-row-unknown`}>
            <th scope="row" className={cn(ROW_HEAD, ROW_BASE)}>
              <span className={cn(ROW_LABEL, DIM)} title={t('row_unknown_hint')}>{t('row_unknown')}</span>
            </th>
            {table.unknown.weeks.map((n, i) => (
              <td key={weeks[i].key} className={NUM}>{count(n)}</td>
            ))}
            {periodCells(table.unknown.total, 0, 0)}
          </tr>
        </tbody>
        <tfoot>
          <tr className="border-t border-gray-200 dark:border-gray-700" data-testid={`${testId}-total`}>
            <th scope="row" className={cn(ROW_HEAD, ROW_BASE, 'font-bold')}>{t('row_total')}</th>
            {table.footer.weeks.map((n, i) => (
              <td key={weeks[i].key} className={cn(NUM, 'font-bold')}>{count(n, true)}</td>
            ))}
            {periodCells(table.footer.total, table.footer.exact, table.footer.guess, true)}
          </tr>
        </tfoot>
      </table>
    </DenseTableScroller>
  )
}

export default InstallOriginTable
