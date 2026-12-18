'use client'

/**
 * /tips (#1612, spec 1609 §7, m03): the list of packages of tips, apart from the custom routes (decision 19). Padrão
 * de página linha 5: search, two filters (state, with offer), a dense table, "Abrir" and "Tirar do ar" in sight.
 * "Abrir" is the public page `tuggi.app/t/<slug>` when there is a version on the air (BR-ROTA-014 item 8). Taking down
 * pauses; nothing is deleted (BR-ROTA-006 item 5).
 */

import { useCallback, useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { Lightbulb, RefreshCw, Search } from 'lucide-react'
import { cn } from '@/lib/utils'
import { CELL, DIM, DenseTableScroller, HEAD_SOLO, HEAD_SOLO_NUM, NUM, ROW_HEAD } from '@/components/ui/dense-table'
import {
  ERROR_PANEL, ICON_BOX, PAGE, PAGE_COLUMN, PANEL, SEARCH_INPUT, SECONDARY_ACTION, SPINNER, STATE_PANEL,
  STATUS_PILL, TABLE_ROW, TOOLBAR, TOOLBAR_COUNT, TOOLBAR_LABEL, TOOLBAR_ROW,
} from '@/components/ui/page-shell'
import type { PackageState, TipsPackageRow } from '@/lib/tips/tips'
import { httpTipsGateway } from '@/lib/tips/tips-http-gateway'
import { type PackagesFilter, type TipsError, type TipsGateway } from '@/lib/tips/tips-gateway'

const STATES: PackageState[] = ['draft', 'in_review', 'live', 'paused', 'rejected', 'removed']
const PILL: Record<PackageState, keyof typeof STATUS_PILL> = { draft: 'off', in_review: 'pending', live: 'on', paused: 'scheduled', rejected: 'failed', removed: 'off' }
const LINK = 'inline-flex items-center rounded-lg px-2 py-1 text-xs font-semibold text-primary-800 underline hover:bg-gray-100 dark:text-tuggi-blue dark:hover:bg-gray-800'

export function TipsPackagesPageContent({ gateway = httpTipsGateway }: { gateway?: TipsGateway }) {
  const t = useTranslations('Pages.Tips')
  const [filter, setFilter] = useState<PackagesFilter>({ search: '', state: 'all', withOffer: false })
  const [rows, setRows] = useState<TipsPackageRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<TipsError | null>(null)
  const [notice, setNotice] = useState('')

  const load = useCallback(async (f: PackagesFilter) => {
    setLoading(true)
    setError(null)
    const res = await gateway.listPackages(f)
    if (res.ok) setRows(res.data)
    else setError(res.error)
    setLoading(false)
  }, [gateway])

  useEffect(() => { void load(filter) }, [load, filter])

  const takeDown = async (row: TipsPackageRow) => {
    const res = await gateway.takeDown(row.id)
    setNotice(res.ok ? t('takenDown', { name: row.name }) : t('review.failed'))
    if (res.ok) void load(filter)
  }

  return (
    <div className={PAGE}>
      <div className={PAGE_COLUMN}>
        <div className={cn(TOOLBAR, 'mb-4')}>
          <div className={TOOLBAR_ROW}>
            <div className="flex flex-wrap items-center gap-x-8 gap-y-3 pl-2">
              <div className="flex items-center gap-3">
                <div className={ICON_BOX}><Lightbulb className="h-5 w-5 text-tuggi-blue" aria-hidden="true" /></div>
                <div className="flex flex-col">
                  <h1 className={TOOLBAR_LABEL}>{t('title')}</h1>
                  <span className={TOOLBAR_COUNT}>{loading || error ? ' ' : rows.length}</span>
                </div>
              </div>
              <div className="hidden h-8 w-px bg-gray-200 dark:bg-gray-800 lg:block" aria-hidden="true" />
              <p className="max-w-md text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">{t('lead')}</p>
            </div>
            <div className="flex flex-wrap items-center gap-3 pr-2">
              <label className="relative">
                <span className="sr-only">{t('search')}</span>
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500" aria-hidden="true" />
                <input type="search" value={filter.search} placeholder={t('search')} onChange={(e) => setFilter({ ...filter, search: e.target.value })} className={cn(SEARCH_INPUT, 'pl-9')} />
              </label>
              <label className="text-xs font-semibold">
                <span className="sr-only">{t('filter.state')}</span>
                <select value={filter.state} onChange={(e) => setFilter({ ...filter, state: e.target.value as PackagesFilter['state'] })} className="rounded-lg border border-gray-300 px-2 py-2 text-sm dark:border-gray-700 dark:bg-gray-900">
                  <option value="all">{t('filter.allStates')}</option>
                  {STATES.map((s) => <option key={s} value={s}>{t(`state.${s}`)}</option>)}
                </select>
              </label>
              <label className="inline-flex items-center gap-2 text-xs font-semibold">
                <input type="checkbox" checked={filter.withOffer} onChange={(e) => setFilter({ ...filter, withOffer: e.target.checked })} />
                {t('filter.withOffer')}
              </label>
            </div>
          </div>
        </div>

        <p aria-live="polite" className="sr-only">{notice}</p>
        {notice && <p className="mb-3 text-sm text-gray-700 dark:text-gray-300">{notice}</p>}

        {loading ? (
          <div role="status" className={cn(STATE_PANEL, 'flex flex-col items-center')}>
            <div className={SPINNER} />
            <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500">{t('loading')}</p>
          </div>
        ) : error ? (
          <div role="alert" className={ERROR_PANEL}>
            <p className="text-sm text-red-800 dark:text-red-300">{t('review.failed')}</p>
            <button type="button" onClick={() => void load(filter)} className={cn(SECONDARY_ACTION, 'mt-4 inline-flex items-center gap-2')}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" /> {t('retry')}
            </button>
          </div>
        ) : rows.length === 0 ? (
          <div className={STATE_PANEL}><p className="text-gray-500 dark:text-gray-400">{t('empty')}</p></div>
        ) : (
          <div className={cn(PANEL, 'overflow-hidden')}>
            <DenseTableScroller>
              <table className="w-full border-collapse">
                <caption className="sr-only">{t('title')}</caption>
                <thead>
                  <tr>
                    <th scope="col" className={cn(HEAD_SOLO, 'left-0 z-20')}>{t('columns.name')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('columns.creator')}</th>
                    <th scope="col" className={HEAD_SOLO_NUM}>{t('columns.tips')}</th>
                    <th scope="col" className={HEAD_SOLO_NUM}>{t('columns.offers')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('columns.state')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('columns.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className={TABLE_ROW}>
                      <th scope="row" className={ROW_HEAD}><span className="font-bold text-gray-900 dark:text-white">{r.name}</span></th>
                      <td className={cn(CELL, DIM)}>@{r.authorHandle}</td>
                      <td className={NUM}>{r.tipCount}</td>
                      <td className={NUM}>{r.offerCount}</td>
                      <td className={CELL}><span className={cn(STATUS_PILL.base, STATUS_PILL[PILL[r.state]], 'whitespace-nowrap')}>{t(`state.${r.state}`)}</span></td>
                      <td className={CELL}>
                        <div className="flex flex-wrap items-center gap-2">
                          {r.publicUrl && <a href={r.publicUrl} target="_blank" rel="noopener" className={LINK}>{t('open')}</a>}
                          {r.state === 'live' && <button type="button" onClick={() => void takeDown(r)} className={cn(LINK, 'text-red-700 dark:text-red-400')}>{t('takeDown')}</button>}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DenseTableScroller>
          </div>
        )}
      </div>
    </div>
  )
}
