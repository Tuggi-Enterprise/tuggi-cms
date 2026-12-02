'use client'

/**
 * Client-side content of /admin/clients/cancellations, card #913, BR-B2B-060 item 7, spec
 * `docs/design/spec-cancelamento-places-2026-10.md` §5. Full width with a row of filters
 * (padrao-paginas-cms 1.1, line 5): two selects, so no rail. The bar carries the icon, the `h1`,
 * the total and the way back to the clients; the dense table of DS-COMPONENTE-081 in its panel.
 *
 * Every portal cancellation, including the ones that skipped the question: that is what measures
 * the answer rate. The filter lives in the URL (`?contact=pending|done|declined&reason=<code>`).
 */

import { Suspense, useEffect, useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { ChevronLeft, ChevronRight, ListChecks, RotateCcw } from 'lucide-react'
import Link from 'next/link'
import { useTranslations } from 'next-intl'
import { cn } from '@/lib/utils'
import { CELL, DIM, DenseTableScroller, HEAD_SOLO, ROW_HEAD } from '@/components/ui/dense-table'
import {
  CLEAR_FILTERS,
  ERROR_PANEL,
  ICON_BOX,
  PAGE,
  PAGE_COLUMN,
  PAGER_BUTTON,
  PANEL,
  SECONDARY_ACTION,
  SIDEBAR_SELECT,
  SPINNER,
  STATE_PANEL,
  TOOLBAR,
  TOOLBAR_COUNT,
  TOOLBAR_LABEL,
  TOOLBAR_ROW,
} from '@/components/ui/page-shell'
import { useCmsUser } from '@/lib/hooks/useCmsUser'
import { formatDate } from '@/lib/contract/snapshot'
import {
  CANCEL_REASONS,
  CONTACT_STATES,
  isCancelReason,
  isContactState,
  type Cancellation,
} from '@/lib/clients/cancellations'
import { CancellationContact, useContactToggle } from '@/components/admin/clients/CancellationContact'

const PAGE_SIZE = 20

export interface CancellationsViewProps {
  rows: Cancellation[]
  loading: boolean
  error: string | null
  unavailable: boolean
  filtered: boolean
  busyId: string | null
  onToggle: (row: Cancellation, mark: boolean) => void
  onClearFilters: () => void
}

/** The table, without data fetching or routing. */
export function CancellationsView({ rows, loading, error, unavailable, filtered, busyId, onToggle, onClearFilters }: CancellationsViewProps) {
  const t = useTranslations('Clients.cancellations')
  return (
    <>
      {/* A failed read or a failed save; the table stays under it when it has rows. */}
      {error && (
        <div role="alert" className={cn(ERROR_PANEL, 'mb-6')}>
          <p className="text-sm text-red-800 dark:text-red-300">{error}</p>
        </div>
      )}

      {loading ? (
        <div role="status" className={`${STATE_PANEL} flex flex-col items-center`}>
          <div className={SPINNER} />
          <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500">{t('loading')}</p>
        </div>
      ) : rows.length === 0 ? (
        <div className={STATE_PANEL}>
          <div className="mb-4 inline-flex rounded-2xl bg-gray-100 p-4 dark:bg-gray-800">
            <ListChecks className="h-8 w-8 text-gray-500 dark:text-gray-400" aria-hidden="true" />
          </div>
          <p className="text-gray-500 dark:text-gray-400">{unavailable ? t('unavailable') : filtered ? t('emptyFiltered') : t('empty')}</p>
          {filtered && !unavailable && (
            <button type="button" onClick={onClearFilters} className={cn(SECONDARY_ACTION, 'mt-6 inline-flex items-center gap-2')}>
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              {t('clearFilters')}
            </button>
          )}
        </div>
      ) : (
        <section className={`${PANEL} overflow-hidden`}>
          <DenseTableScroller>
            <table className="w-full border-collapse">
              <caption className="sr-only">{t('title')}</caption>
              <thead>
                <tr>
                  <th scope="col" className={cn(HEAD_SOLO, 'left-0 z-20')}>{t('headers.place')}</th>
                  <th scope="col" className={HEAD_SOLO}>{t('headers.canceledAt')}</th>
                  <th scope="col" className={HEAD_SOLO}>{t('headers.reason')}</th>
                  <th scope="col" className={HEAD_SOLO}>{t('headers.comment')}</th>
                  <th scope="col" className={HEAD_SOLO}>{t('headers.contact')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.feedbackId} className="border-t border-gray-100 hover:bg-gray-50 dark:border-gray-800 dark:hover:bg-gray-800/50">
                    <th scope="row" className={cn(ROW_HEAD, 'max-w-[200px] whitespace-normal text-sm font-bold text-gray-900 dark:text-white sm:max-w-none')}>
                      {r.clientId ? (
                        <Link href={`/admin/clients?clientId=${r.clientId}&tab=fiscal`} className="hover:text-tuggi-blue hover:underline">
                          {r.placeName ?? '—'}
                        </Link>
                      ) : (
                        (r.placeName ?? '—')
                      )}
                    </th>
                    <td className={cn(CELL, 'whitespace-nowrap text-xs', DIM)}>{formatDate(r.canceledAt)}</td>
                    <td className={CELL}>{t(`reasons.${r.reason ?? 'none'}`)}</td>
                    <td className={cn(CELL, 'min-w-[200px] max-w-[320px]')}>
                      <p className="line-clamp-2" title={r.comment ?? undefined}>
                        {r.comment ?? '—'}
                      </p>
                    </td>
                    <td className={CELL}>
                      <CancellationContact row={r} busy={busyId === r.feedbackId} onToggle={onToggle} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DenseTableScroller>
        </section>
      )}
    </>
  )
}

function AdminCancellationsContent() {
  const t = useTranslations('Clients.cancellations')
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  // Same gate as the route: admin only.
  const { isAdmin, isLoading: authChecking } = useCmsUser()
  const isAuthorized = !authChecking && isAdmin

  const rawContact = searchParams.get('contact')
  const rawReason = searchParams.get('reason')
  const contact = isContactState(rawContact) ? rawContact : ''
  const reason = isCancelReason(rawReason) ? rawReason : ''
  const filtered = Boolean(contact || reason)

  const [rows, setRows] = useState<Cancellation[]>([])
  const [page, setPage] = useState(1)
  const [pagination, setPagination] = useState({ page: 1, limit: PAGE_SIZE, total: 0, pages: 1 })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [unavailable, setUnavailable] = useState(false)

  useEffect(() => {
    if (!authChecking && !isAdmin) router.push('/unauthorized')
  }, [authChecking, isAdmin, router])

  const setFilter = (next: { contact?: string; reason?: string }) => {
    const params = new URLSearchParams()
    const c = next.contact ?? contact
    const r = next.reason ?? reason
    if (c) params.set('contact', c)
    if (r) params.set('reason', r)
    const qs = params.toString()
    router.push(qs ? `${pathname}?${qs}` : pathname)
  }

  /** `quiet`: a reread after a save keeps the table on screen. */
  const fetchPage = async (target: number, quiet = false) => {
    try {
      if (!quiet) setLoading(true)
      setUnavailable(false)
      const params = new URLSearchParams({ page: String(target), limit: String(PAGE_SIZE) })
      if (contact) params.set('contact', contact)
      if (reason) params.set('reason', reason)
      const res = await fetch(`/api/admin/clients/cancellations?${params}`)
      const data = await res.json()
      if (!res.ok) {
        setRows([])
        if (data.code === 'not_available') setUnavailable(true)
        else setError(t('loadFailed'))
        return
      }
      setError(null)
      setRows(data.cancellations || [])
      setPagination(data.pagination)
      setPage(target)
    } catch {
      setError(t('loadFailed'))
    } finally {
      setLoading(false)
    }
  }

  const { busy, toggle } = useContactToggle(
    setRows,
    (failed) => setError(failed ? t('saveFailed') : null),
    () => void fetchPage(page, true)
  )

  useEffect(() => {
    if (!isAuthorized) return
    fetchPage(1)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthorized, contact, reason])

  if (authChecking) return <PageWait />
  if (!isAuthorized) return null

  const clearFilters = () => router.push(pathname)

  return (
    <div className={PAGE}>
      {/* A div, not a main: the layout of the admin group already has the page's main. */}
      <div className={PAGE_COLUMN}>
        <div className={TOOLBAR}>
          <div className={TOOLBAR_ROW}>
            <div className="flex flex-wrap items-center gap-x-8 gap-y-3 pl-2">
              <div className="flex items-center gap-3">
                <div className={ICON_BOX}>
                  <ListChecks className="h-5 w-5 text-tuggi-blue" aria-hidden="true" />
                </div>
                <div className="flex flex-col">
                  <h1 className={TOOLBAR_LABEL}>{t('title')}</h1>
                  <span className={TOOLBAR_COUNT}>{loading ? ' ' : pagination.total}</span>
                </div>
              </div>
              <div className="hidden h-8 w-px bg-gray-200 dark:bg-gray-800 lg:block" aria-hidden="true" />
              <p className="max-w-md text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">{t('subtitle')}</p>
            </div>
            <div className="flex flex-wrap items-center gap-4 pr-2">
              <Link href="/admin/clients" className="text-sm font-semibold text-primary-800 hover:underline dark:text-tuggi-blue">
                {t('backToClients')}
              </Link>
            </div>
          </div>
        </div>

        {/* Row of filters (padrao-paginas-cms 1.1, line 5): in the URL, the reset at the end once one is on. */}
        <div className="mb-6 flex flex-wrap items-center gap-3">
          <select
            aria-label={t('headers.contact')}
            value={contact}
            onChange={(e) => setFilter({ contact: e.target.value })}
            className={cn(SIDEBAR_SELECT, 'w-auto min-w-[160px]')}
          >
            <option value="">{t('filters.contactAll')}</option>
            {CONTACT_STATES.map((c) => (
              <option key={c} value={c}>
                {t(`filters.${c}`)}
              </option>
            ))}
          </select>
          <select
            aria-label={t('headers.reason')}
            value={reason}
            onChange={(e) => setFilter({ reason: e.target.value })}
            className={cn(SIDEBAR_SELECT, 'w-auto min-w-[160px]')}
          >
            <option value="">{t('filters.reasonAll')}</option>
            {CANCEL_REASONS.map((r) => (
              <option key={r} value={r}>
                {t(`reasons.${r}`)}
              </option>
            ))}
          </select>
          {filtered && (
            <button type="button" onClick={clearFilters} className={CLEAR_FILTERS} title={t('clearFilters')} aria-label={t('clearFilters')}>
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>

        <CancellationsView
          rows={rows}
          loading={loading}
          error={error}
          unavailable={unavailable}
          filtered={filtered}
          busyId={busy}
          onToggle={toggle}
          onClearFilters={clearFilters}
        />

        {pagination.pages > 1 && (
          <div className="mt-8 flex items-center justify-center gap-3">
            <button
              type="button"
              disabled={page <= 1 || loading}
              onClick={() => fetchPage(page - 1)}
              aria-label={t('prev')}
              className={PAGER_BUTTON}
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>
            <span className="text-sm font-medium text-gray-500 dark:text-gray-400">
              {t('pagination', { current: pagination.page, total: pagination.pages, count: pagination.total })}
            </span>
            <button
              type="button"
              disabled={page >= pagination.pages || loading}
              onClick={() => fetchPage(page + 1)}
              aria-label={t('next')}
              className={PAGER_BUTTON}
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

/** The wait of the session check and of the Suspense, in the page frame. */
function PageWait() {
  const t = useTranslations('Clients.cancellations')
  return (
    <div className={PAGE}>
      <div role="status" className={`${STATE_PANEL} mt-6 flex flex-col items-center`}>
        <div className={SPINNER} />
        <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500">{t('loading')}</p>
      </div>
    </div>
  )
}

export function AdminCancellationsPageContent() {
  return (
    <Suspense fallback={<PageWait />}>
      <AdminCancellationsContent />
    </Suspense>
  )
}
