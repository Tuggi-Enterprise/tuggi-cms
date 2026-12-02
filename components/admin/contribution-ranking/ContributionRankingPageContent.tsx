'use client'

/**
 * The contribution ranking (#1347, BR-ROTA-011 item 5): position, @, points and level, overall or by
 * state, in the order the database answers (contract, Parte 35). Full-width list with one filter
 * (padrao-paginas-cms, "Escolha da moldura", line 5): the state is a `select` under the bar, in the
 * URL as `?state=BR-SP`.
 *
 * The `user_id` never reaches the screen (#1347): it is only the door to the user's file, through
 * `AppUserLink`. Without an @ the row says so and opens nothing, instead of printing the id.
 */

import { Suspense, useEffect, useState } from 'react'
import { useFormatter, useTranslations } from 'next-intl'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { ListOrdered, RefreshCw, RotateCcw } from 'lucide-react'
import { cn } from '@/lib/utils'
import { CELL, DenseTableScroller, HEAD_SOLO, HEAD_SOLO_NUM, NUM } from '@/components/ui/dense-table'
import {
  CLEAR_FILTERS, ERROR_PANEL, ICON_BOX, PAGE, PAGE_COLUMN, PANEL, SECONDARY_ACTION, SIDEBAR_SELECT,
  SPINNER, STATE_PANEL, TABLE_ROW, TOOLBAR, TOOLBAR_COUNT, TOOLBAR_LABEL, TOOLBAR_ROW,
} from '@/components/ui/page-shell'
import { AppUserLink } from '@/components/dashboard/AppUserLink'
import {
  parseSubdivision,
  type ContributionRankingRow,
  type ContributionSubdivision,
  type RankingError,
} from '@/lib/contribution-ranking/contribution-ranking'

export interface ContributionRankingViewProps {
  rows: ContributionRankingRow[]
  subdivisions: ContributionSubdivision[]
  /** `null` is the overall ranking. */
  subdivision: string | null
  loading: boolean
  error: RankingError | null
  onSubdivision: (code: string | null) => void
  onRetry: () => void
}

export function ContributionRankingView({
  rows, subdivisions, subdivision, loading, error, onSubdivision, onRetry,
}: ContributionRankingViewProps) {
  const t = useTranslations('Pages.ContributionRanking')
  const format = useFormatter()

  // A state from the URL that has no points yet is still a choice the select must show.
  const options = subdivision && !subdivisions.some((s) => s.subdivision_code === subdivision)
    ? [...subdivisions, { subdivision_code: subdivision, contributors: 0, points: 0 }]
    : subdivisions

  return (
    <div className={PAGE}>
      {/* A div, not a main: the layout of the admin group already has the page's main. */}
      <div className={PAGE_COLUMN}>
        <div className={TOOLBAR}>
          <div className={TOOLBAR_ROW}>
            <div className="flex flex-wrap items-center gap-x-8 gap-y-3 pl-2">
              <div className="flex items-center gap-3">
                <div className={ICON_BOX}><ListOrdered className="h-5 w-5 text-tuggi-blue" aria-hidden="true" /></div>
                <div className="flex flex-col">
                  <h1 className={TOOLBAR_LABEL}>{t('title')}</h1>
                  <span className={TOOLBAR_COUNT} aria-live="polite">{loading || error ? ' ' : format.number(rows.length)}</span>
                </div>
              </div>
              <div className="hidden h-8 w-px bg-gray-200 dark:bg-gray-800 lg:block" aria-hidden="true" />
              <p className="max-w-md text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">{t('subtitle')}</p>
            </div>
          </div>
        </div>

        {/* Row of filters (padrao-paginas-cms 1.1, line 5): in the URL, the reset at the end once one is on. */}
        <div className="mb-6 flex flex-wrap items-center gap-3">
          <select
            aria-label={t('scope_label')}
            value={subdivision ?? ''}
            onChange={(e) => onSubdivision(parseSubdivision(e.target.value))}
            className={cn(SIDEBAR_SELECT, 'w-auto min-w-[160px]')}
          >
            <option value="">{t('scope_all')}</option>
            {options.map((s) => (
              <option key={s.subdivision_code} value={s.subdivision_code}>
                {t('scope_option', { code: s.subdivision_code, contributors: s.contributors })}
              </option>
            ))}
          </select>
          {subdivision && (
            <button type="button" onClick={() => onSubdivision(null)} title={t('clear')} aria-label={t('clear')} className={CLEAR_FILTERS}>
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>

        {loading ? (
          <div role="status" className={`${STATE_PANEL} flex flex-col items-center`}>
            <div className={SPINNER} />
            <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500">{t('loading')}</p>
          </div>
        ) : error ? (
          <div role="alert" className={ERROR_PANEL}>
            <p className="text-sm text-red-800 dark:text-red-300">{error === 'not_available' ? t('not_available') : t('error')}</p>
            <button type="button" onClick={onRetry} className={`${SECONDARY_ACTION} mt-4 inline-flex items-center gap-2`}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" /> {t('retry')}
            </button>
          </div>
        ) : rows.length === 0 ? (
          <div className={STATE_PANEL}>
            <p className="text-gray-600 dark:text-gray-300">{subdivision ? t('empty_state', { code: subdivision }) : t('empty')}</p>
          </div>
        ) : (
          <>
            <section className={`${PANEL} overflow-hidden`}>
              <DenseTableScroller>
                <table className="w-full border-collapse">
                  <thead>
                    <tr>
                      <th scope="col" className={cn(HEAD_SOLO_NUM, 'w-24')}>{t('col_position')}</th>
                      <th scope="col" className={HEAD_SOLO}>{t('col_handle')}</th>
                      <th scope="col" className={HEAD_SOLO_NUM}>{t('col_points')}</th>
                      <th scope="col" className={HEAD_SOLO_NUM}>{t('col_level')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <tr key={row.user_id} className={TABLE_ROW}>
                        <td className={NUM}>{format.number(row.rank_position)}</td>
                        <th scope="row" className={cn(CELL, 'text-left font-semibold')}>
                          {row.nickname?.trim() ? (
                            <span className="inline-flex">
                              <span aria-hidden="true">@</span>
                              <AppUserLink user={{ user_id: row.user_id, nickname: row.nickname }} />
                            </span>
                          ) : (
                            <span className="font-normal text-gray-500 dark:text-gray-400">{t('no_handle')}</span>
                          )}
                        </th>
                        <td className={NUM}>{format.number(row.points)}</td>
                        <td className={NUM}>{format.number(row.level)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DenseTableScroller>
            </section>
            <p className="mt-4 text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">{t('note')}</p>
          </>
        )}
      </div>
    </div>
  )
}

type Fetched =
  | { ok: true; rows: ContributionRankingRow[]; subdivisions: ContributionSubdivision[] }
  | { ok: false; error: RankingError }

async function fetchRanking(code: string | null): Promise<Fetched> {
  try {
    const query = code ? `?subdivision=${encodeURIComponent(code)}` : ''
    const res = await fetch(`/api/contribution-ranking${query}`, { cache: 'no-store' })
    const body = await res.json().catch(() => null)
    if (!res.ok) return { ok: false, error: (body?.error as RankingError) ?? 'failed' }
    return { ok: true, rows: body?.rows ?? [], subdivisions: body?.subdivisions ?? [] }
  } catch {
    return { ok: false, error: 'failed' }
  }
}

function ContributionRankingContent() {
  const searchParams = useSearchParams()
  const router = useRouter()
  const pathname = usePathname()
  const subdivision = parseSubdivision(searchParams.get('state'))

  const [rows, setRows] = useState<ContributionRankingRow[]>([])
  const [subdivisions, setSubdivisions] = useState<ContributionSubdivision[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<RankingError | null>(null)
  const [attempt, setAttempt] = useState(0)

  // One read per scope and per retry; a late answer of a scope already left is dropped.
  useEffect(() => {
    let gone = false
    void fetchRanking(subdivision).then((r) => {
      if (gone) return
      setLoading(false)
      if (r.ok) {
        setError(null)
        setRows(r.rows)
        setSubdivisions(r.subdivisions)
      } else {
        setError(r.error)
      }
    })
    return () => { gone = true }
  }, [subdivision, attempt])

  const choose = (code: string | null) => {
    if (code === subdivision) return
    setLoading(true)
    router.replace(code ? `${pathname}?state=${encodeURIComponent(code)}` : pathname)
  }

  const retry = () => {
    setLoading(true)
    setAttempt((n) => n + 1)
  }

  return (
    <ContributionRankingView
      rows={rows}
      subdivisions={subdivisions}
      subdivision={subdivision}
      loading={loading}
      error={error}
      onSubdivision={choose}
      onRetry={retry}
    />
  )
}

export function ContributionRankingPageContent() {
  return (
    <Suspense fallback={null}>
      <ContributionRankingContent />
    </Suspense>
  )
}
