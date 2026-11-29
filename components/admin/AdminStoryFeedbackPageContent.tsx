'use client'

/**
 * Client-side content of /admin/story-feedback, cards #950 and #1016, BR-CONTEUDO-009 item 5, spec
 * `docs/design/spec-voto-na-historia-2026-10.md` §7. The frame is the list with the filter rail
 * (padrao-paginas-cms §1, line 4, #1320 lote 6): kind, language and reason in the URL over a base
 * paged by 50, the order by column in the headers of the dense table.
 *
 * One row per item (POI, event, place, route) and language with at least one down on the current
 * text. A click on the row opens the newest comments below it, rendered as plain text: anyone votes,
 * guests included. Nothing on this screen identifies the tourist (item 7): the route answers no
 * author, and nothing here asks for one.
 */

import { Fragment, Suspense, useEffect, useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Filter, RefreshCw, RotateCcw, ThumbsDown } from 'lucide-react'
import Link from 'next/link'
import { useLocale, useTranslations } from 'next-intl'
import { cn } from '@/lib/utils'
import { CELL, DIM, DenseTableScroller, HEAD_SOLO, HEAD_SOLO_NUM, NUM, ROW_HEAD, SortHead } from '@/components/ui/dense-table'
import {
  CLEAR_FILTERS,
  ERROR_PANEL,
  ICON_BOX,
  MAIN,
  PAGE,
  PAGE_ROW,
  PAGER_BUTTON,
  PANEL,
  SECONDARY_ACTION,
  SIDEBAR,
  SIDEBAR_HEADING,
  SIDEBAR_PANEL,
  SIDEBAR_SELECT,
  SIDEBAR_TITLE,
  SPINNER,
  STATE_PANEL,
  TABLE_ROW,
  TOOLBAR,
  TOOLBAR_COUNT,
  TOOLBAR_LABEL,
  TOOLBAR_ROW,
} from '@/components/ui/page-shell'
import { useCmsUser } from '@/lib/hooks/useCmsUser'
import { formatDate } from '@/lib/contract/snapshot'
import {
  FEEDBACK_KINDS,
  STORY_LANGUAGES,
  STORY_REASON_FILTERS,
  feedbackEditHref,
  isFeedbackKind,
  isStoryLanguage,
  isStoryReasonFilter,
  isStorySort,
  type FeedbackItem,
  type StorySort,
} from '@/lib/story-feedback'

const PAGE_SIZE = 50

export interface StoryFeedbackViewProps {
  rows: FeedbackItem[]
  loading: boolean
  error: boolean
  filtered: boolean
  sort: StorySort
  /** `/<locale>/admin/story-feedback?…`, where the POI and place editors send the curator back. */
  returnTo: string
  onSort: (sort: StorySort) => void
  onClearFilters: () => void
  onRetry: () => void
}

/** The table, without data fetching or routing. */
export function StoryFeedbackView({ rows, loading, error, filtered, sort, returnTo, onSort, onClearFilters, onRetry }: StoryFeedbackViewProps) {
  const t = useTranslations('Pages.StoryFeedback')
  const locale = useLocale()
  const [open, setOpen] = useState<string | null>(null)
  const columns = 9

  const order = { key: sort, dir: -1 as const }
  const sortable = (key: StorySort, label: string) => (
    <SortHead column={key} label={label} title={label} className={HEAD_SOLO_NUM} sort={order} onToggle={onSort} />
  )

  if (loading) {
    return (
      <div role="status" className={`${STATE_PANEL} flex flex-col items-center`}>
        <div className={SPINNER} />
        <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500">{t('loading')}</p>
      </div>
    )
  }

  if (error) {
    return (
      <div role="alert" className={ERROR_PANEL}>
        <p className="text-sm text-red-800 dark:text-red-300">{t('error')}</p>
        <button type="button" onClick={onRetry} className={cn(SECONDARY_ACTION, 'mt-4 inline-flex items-center gap-2')}>
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          {t('retry')}
        </button>
      </div>
    )
  }

  if (rows.length === 0) {
    return (
      <div className={STATE_PANEL}>
        <div className="mb-4 inline-flex rounded-2xl bg-gray-100 p-4 dark:bg-gray-800">
          <ThumbsDown className="h-8 w-8 text-gray-500 dark:text-gray-400" aria-hidden="true" />
        </div>
        <p className="text-gray-500 dark:text-gray-400">{filtered ? t('emptyFiltered') : t('empty')}</p>
        {filtered && (
          <button type="button" onClick={onClearFilters} className={cn(SECONDARY_ACTION, 'mt-6 inline-flex items-center gap-2')}>
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            {t('clearFilters')}
          </button>
        )}
      </div>
    )
  }

  return (
    <section className={`${PANEL} overflow-hidden`}>
      <DenseTableScroller>
        <table className="w-full border-collapse">
          <caption className="sr-only">{t('title')}</caption>
          <thead>
            <tr>
              <th scope="col" className={cn(HEAD_SOLO, 'left-0 z-20')}>{t('headers.item')}</th>
              <th scope="col" className={HEAD_SOLO}>{t('headers.kind')}</th>
              <th scope="col" className={HEAD_SOLO}>{t('headers.lang')}</th>
              {sortable('wrong', t('headers.wrong'))}
              {sortable('dislike', t('headers.dislike'))}
              {sortable('downNoReason', t('headers.downNoReason'))}
              {sortable('up', t('headers.up'))}
              {sortable('lastVote', t('headers.lastVote'))}
              <th scope="col" className={HEAD_SOLO}>
                <span className="sr-only">{t('comments')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const key = `${r.kind}:${r.itemId}:${r.language ?? ''}`
              const expanded = open === key
              const href = feedbackEditHref(r, { locale, returnTo, returnLabel: t('backHere') })
              const name = r.itemName ?? '—'
              return (
                <Fragment key={key}>
                  <tr className={cn(TABLE_ROW, 'cursor-pointer')} onClick={() => setOpen(expanded ? null : key)}>
                    <th scope="row" className={cn(ROW_HEAD, 'max-w-[240px] whitespace-normal text-sm font-bold text-gray-900 dark:text-white sm:max-w-none')}>
                      {href ? (
                        <Link href={href} onClick={(e) => e.stopPropagation()} className="hover:text-tuggi-blue hover:underline">
                          {name}
                        </Link>
                      ) : (
                        name
                      )}
                    </th>
                    <td className={CELL}>{t(`kinds.${r.kind}`)}</td>
                    <td className={CELL}>{r.language ? r.language.toUpperCase() : t('langBase')}</td>
                    <td className={cn(NUM, 'font-semibold text-gray-900 dark:text-white')}>{r.wrong}</td>
                    <td className={NUM}>{r.disliked}</td>
                    <td className={NUM}>{r.downNoReason}</td>
                    <td className={NUM}>{r.up}</td>
                    <td className={cn(NUM, 'text-xs', DIM)}>{r.lastVoteAt ? formatDate(r.lastVoteAt) : '—'}</td>
                    <td className={cn(CELL, 'text-right')}>
                      <button
                        type="button"
                        aria-expanded={expanded}
                        aria-label={t('comments')}
                        onClick={(e) => {
                          e.stopPropagation()
                          setOpen(expanded ? null : key)
                        }}
                        className="rounded-lg p-1 text-gray-500 hover:bg-tuggi-blue/5 hover:text-tuggi-blue dark:text-gray-400"
                      >
                        {expanded ? <ChevronUp className="h-4 w-4" aria-hidden="true" /> : <ChevronDown className="h-4 w-4" aria-hidden="true" />}
                      </button>
                    </td>
                  </tr>
                  {expanded && (
                    <tr className="border-t border-gray-100 bg-gray-50/60 dark:border-gray-800 dark:bg-gray-800/40">
                      <td colSpan={columns} className="px-6 py-3">
                        {r.comments.length === 0 ? (
                          <p className={cn('text-sm', DIM)}>{t('noComment')}</p>
                        ) : (
                          <ul className="space-y-2">
                            {r.comments.map((c, i) => (
                              <li key={`${c.at}-${i}`} className="text-sm text-gray-700 dark:text-gray-300">
                                <span className={cn('mr-2 text-xs', DIM)}>{formatDate(c.at)}</span>
                                <span className="mr-2 text-xs font-semibold text-gray-600 dark:text-gray-400">
                                  {t(`reasons.${c.reason ?? 'none'}`)}
                                  {c.gender ? ` · ${t('headers.voice')}: ${c.gender === 'male' || c.gender === 'female' ? t(`voices.${c.gender}`) : c.gender}` : ''}
                                </span>
                                <span className="whitespace-pre-wrap">{c.comment}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </DenseTableScroller>
    </section>
  )
}

function AdminStoryFeedbackContent() {
  const t = useTranslations('Pages.StoryFeedback')
  const tFilters = useTranslations('Shared.FiltersSidebar')
  const locale = useLocale()
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  // Same gate as the route: admin only.
  const { isAdmin, isLoading: authChecking } = useCmsUser()
  const isAuthorized = !authChecking && isAdmin

  const rawKind = searchParams.get('kind')
  const rawLang = searchParams.get('lang')
  const rawReason = searchParams.get('reason')
  const rawSort = searchParams.get('sort')
  const kind = isFeedbackKind(rawKind) ? rawKind : ''
  const lang = isStoryLanguage(rawLang) ? rawLang : ''
  const reason = isStoryReasonFilter(rawReason) ? rawReason : ''
  const sort: StorySort = isStorySort(rawSort) ? rawSort : 'wrong'
  const filtered = Boolean(kind || lang || reason)

  const [rows, setRows] = useState<FeedbackItem[]>([])
  const [page, setPage] = useState(1)
  const [pagination, setPagination] = useState({ page: 1, limit: PAGE_SIZE, total: 0, pages: 1 })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)

  useEffect(() => {
    if (!authChecking && !isAdmin) router.push('/unauthorized')
  }, [authChecking, isAdmin, router])

  const query = (next: { kind?: string; lang?: string; reason?: string; sort?: string }) => {
    const params = new URLSearchParams()
    const k = next.kind ?? kind
    const l = next.lang ?? lang
    const r = next.reason ?? reason
    const s = next.sort ?? sort
    if (k) params.set('kind', k)
    if (l) params.set('lang', l)
    if (r) params.set('reason', r)
    if (s !== 'wrong') params.set('sort', s)
    return params.toString()
  }
  const setFilter = (next: { kind?: string; lang?: string; reason?: string; sort?: string }) => {
    const qs = query(next)
    router.push(qs ? `${pathname}?${qs}` : pathname)
  }

  const fetchPage = async (target: number) => {
    try {
      setLoading(true)
      const params = new URLSearchParams({ page: String(target), limit: String(PAGE_SIZE), sort })
      if (kind) params.set('kind', kind)
      if (lang) params.set('lang', lang)
      if (reason) params.set('reason', reason)
      const res = await fetch(`/api/admin/story-feedback?${params}`)
      const data = await res.json()
      if (!res.ok) {
        setRows([])
        // Before the migration the function does not exist: the screen is just empty.
        setError(data.code !== 'not_available')
        return
      }
      setError(false)
      setRows(data.items || [])
      setPagination(data.pagination)
      setPage(target)
    } catch {
      setError(true)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!isAuthorized) return
    fetchPage(1)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthorized, kind, lang, reason, sort])

  if (authChecking) return <PageWait />
  if (!isAuthorized) return null

  const clearFilters = () => router.push(sort === 'wrong' ? pathname : `${pathname}?sort=${sort}`)
  const qs = query({})
  const returnTo = `/${locale}/admin/story-feedback${qs ? `?${qs}` : ''}`

  return (
    <div className={PAGE}>
      <div className={PAGE_ROW}>
        <aside className={SIDEBAR}>
          <div className={SIDEBAR_PANEL}>
            <div className="space-y-6 p-6">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className={ICON_BOX}>
                    <Filter className="h-5 w-5 text-tuggi-blue" aria-hidden="true" />
                  </div>
                  <h2 className={SIDEBAR_TITLE}>{tFilters('title')}</h2>
                </div>
                {filtered && (
                  <button type="button" onClick={clearFilters} title={t('clearFilters')} aria-label={t('clearFilters')} className={CLEAR_FILTERS}>
                    <RotateCcw className="h-4 w-4" aria-hidden="true" />
                  </button>
                )}
              </div>

              <div>
                <label htmlFor="story-feedback-kind" className={cn(SIDEBAR_HEADING, 'block')}>{t('filters.kind')}</label>
                <select id="story-feedback-kind" value={kind} onChange={(e) => setFilter({ kind: e.target.value })} className={SIDEBAR_SELECT}>
                  <option value="">{t('filters.kindAll')}</option>
                  {FEEDBACK_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {t(`kinds.${k}`)}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="story-feedback-lang" className={cn(SIDEBAR_HEADING, 'block')}>{t('headers.lang')}</label>
                <select id="story-feedback-lang" value={lang} onChange={(e) => setFilter({ lang: e.target.value })} className={SIDEBAR_SELECT}>
                  <option value="">{t('filters.langAll')}</option>
                  {STORY_LANGUAGES.map((l) => (
                    <option key={l} value={l}>
                      {l.toUpperCase()}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="story-feedback-reason" className={cn(SIDEBAR_HEADING, 'block')}>{t('filters.reason')}</label>
                <select id="story-feedback-reason" value={reason} onChange={(e) => setFilter({ reason: e.target.value })} className={SIDEBAR_SELECT}>
                  <option value="">{t('filters.reasonAll')}</option>
                  {STORY_REASON_FILTERS.map((r) => (
                    <option key={r} value={r}>
                      {t(`filters.${r}`)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        </aside>

        <div className={MAIN}>
          <div className={TOOLBAR}>
            <div className={TOOLBAR_ROW}>
              <div className="flex flex-wrap items-center gap-x-8 gap-y-3 pl-2">
                <div className="flex flex-col">
                  <h1 className={TOOLBAR_LABEL}>{t('title')}</h1>
                  <span className={TOOLBAR_COUNT}>{loading ? ' ' : pagination.total}</span>
                </div>
                <div className="hidden h-8 w-px bg-gray-200 dark:bg-gray-800 lg:block" aria-hidden="true" />
                <p className="max-w-md text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">{t('subtitle')}</p>
              </div>
            </div>
          </div>

          <StoryFeedbackView
            rows={rows}
            loading={loading}
            error={error}
            filtered={filtered}
            sort={sort}
            returnTo={returnTo}
            onSort={(s) => setFilter({ sort: s })}
            onClearFilters={clearFilters}
            onRetry={() => void fetchPage(page)}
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
    </div>
  )
}

/** The wait of the session check and of the Suspense, in the page frame. */
function PageWait() {
  const t = useTranslations('Pages.StoryFeedback')
  return (
    <div className={PAGE}>
      <div role="status" className={`${STATE_PANEL} mt-6 flex flex-col items-center`}>
        <div className={SPINNER} />
        <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500">{t('loading')}</p>
      </div>
    </div>
  )
}

export function AdminStoryFeedbackPageContent() {
  return (
    <Suspense fallback={<PageWait />}>
      <AdminStoryFeedbackContent />
    </Suspense>
  )
}
