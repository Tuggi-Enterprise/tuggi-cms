'use client'

/**
 * /admin/tips-review (#1612, spec 1609 §7, m01 and m02): the approval queue of the versions of packages of tips, apart
 * from the route queue (decision 19). Same frame as `/admin/route-review` (padrao-paginas-cms 1.1, line 7): no filter,
 * the total is what waits, a dense table, the version in a drawer. BR-ROTA-006 item 3 applies as it is: every version
 * is approved by a person and the refusal carries the reason the author reads. Reads and writes go through the
 * gateway (`lib/tips/tips-gateway.ts`).
 */

import { useCallback, useEffect, useState } from 'react'
import { useFormatter, useTranslations } from 'next-intl'
import { Inbox, RefreshCw } from 'lucide-react'
import { cn } from '@/lib/utils'
import { CELL, DIM, DenseTableScroller, HEAD_SOLO, HEAD_SOLO_NUM, ROW_HEAD } from '@/components/ui/dense-table'
import {
  ERROR_PANEL, ICON_BOX, PAGE, PAGE_COLUMN, PANEL, SECONDARY_ACTION, SPINNER, STATE_PANEL, TABLE_ROW,
  TOOLBAR, TOOLBAR_COUNT, TOOLBAR_LABEL, TOOLBAR_ROW,
} from '@/components/ui/page-shell'
import { ReviewDrawer } from '@/components/admin/route-review/RouteReviewPageContent'
import { TipsReview } from './TipsReview'
import { alertsOf, approvalSummary, type TipsQueueItem } from '@/lib/tips/tips'
import { httpTipsGateway } from '@/lib/tips/tips-http-gateway'
import { type EventChoice, type TipsError, type TipsGateway } from '@/lib/tips/tips-gateway'

const ALERT_CLASS = { offer: 'bg-gray-900 text-white', event: 'bg-purple-100 text-purple-900', photo: 'bg-red-100 text-red-800' } as const

export function TipsReviewPageContent({ gateway = httpTipsGateway }: { gateway?: TipsGateway }) {
  const t = useTranslations('Pages.Tips')
  const format = useFormatter()
  const [items, setItems] = useState<TipsQueueItem[]>([])
  const [loading, setLoading] = useState(true)
  const [listError, setListError] = useState<TipsError | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setListError(null)
    const res = await gateway.listQueue()
    if (res.ok) setItems(res.data)
    else setListError(res.error)
    setLoading(false)
  }, [gateway])

  useEffect(() => { void load() }, [load])

  const item = items.find((i) => i.revisionId === selected) ?? null

  const decide = async (run: () => Promise<{ ok: true; data: unknown } | { ok: false; error: TipsError }>, done: (data: unknown) => string) => {
    if (!item) return
    setBusy(true)
    setNotice(null)
    const res = await run()
    setBusy(false)
    if (!res.ok) {
      setNotice(res.error === 'already_decided' ? t('review.alreadyDecided') : t('review.failed'))
      return
    }
    setItems((prev) => prev.filter((i) => i.revisionId !== item.revisionId))
    setSelected(null)
    setNotice(done(res.data))
  }

  return (
    <div className={PAGE}>
      <div className={PAGE_COLUMN}>
        <div className={TOOLBAR}>
          <div className={TOOLBAR_ROW}>
            <div className="flex flex-wrap items-center gap-x-8 gap-y-3 pl-2">
              <div className="flex items-center gap-3">
                <div className={ICON_BOX}><Inbox className="h-5 w-5 text-tuggi-blue" aria-hidden="true" /></div>
                <div className="flex flex-col">
                  <h1 className={TOOLBAR_LABEL}>{t('queue.title')}</h1>
                  <span className={TOOLBAR_COUNT}>{loading || listError ? ' ' : items.length}</span>
                </div>
              </div>
              <div className="hidden h-8 w-px bg-gray-200 dark:bg-gray-800 lg:block" aria-hidden="true" />
              <p className="max-w-md text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">{t('queue.lead')}</p>
            </div>
          </div>
        </div>

        {notice && !selected && <p role="status" className="mb-6 rounded-lg border border-gray-200 px-4 py-3 text-sm dark:border-gray-800">{notice}</p>}

        {loading ? (
          <div role="status" className={cn(STATE_PANEL, 'flex flex-col items-center')}>
            <div className={SPINNER} />
            <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500">{t('loading')}</p>
          </div>
        ) : listError ? (
          <div role="alert" className={ERROR_PANEL}>
            <p className="text-sm text-red-800 dark:text-red-300">{t('review.failed')}</p>
            <button type="button" onClick={() => void load()} className={cn(SECONDARY_ACTION, 'mt-4 inline-flex items-center gap-2')}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" /> {t('retry')}
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className={STATE_PANEL}><p className="text-gray-500 dark:text-gray-400">{t('queue.empty')}</p></div>
        ) : (
          <section className={cn(PANEL, 'overflow-hidden')}>
            <DenseTableScroller>
              <table className="w-full border-collapse">
                <caption className="sr-only">{t('queue.title')}</caption>
                <thead>
                  <tr>
                    <th scope="col" className={cn(HEAD_SOLO, 'left-0 z-20')}>{t('columns.name')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('columns.creator')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('columns.tips')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('queue.columns.does')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('queue.columns.alert')}</th>
                    <th scope="col" className={HEAD_SOLO_NUM}>{t('queue.columns.submitted')}</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((i) => {
                    const s = approvalSummary(i.tips)
                    return (
                      <tr key={i.revisionId} onClick={() => { setSelected(i.revisionId); setNotice(null) }} aria-selected={selected === i.revisionId} className={cn(TABLE_ROW, 'cursor-pointer')}>
                        <th scope="row" className={cn(ROW_HEAD, 'max-w-[240px] whitespace-normal sm:max-w-none')}>
                          <button type="button" className="text-left text-sm font-bold text-gray-900 hover:text-tuggi-blue dark:text-white" onClick={(e) => { e.stopPropagation(); setSelected(i.revisionId); setNotice(null) }}>
                            {i.packageName}
                          </button>
                          <span className={cn(DIM, 'ml-2 text-xs')}>{i.isEdit ? t('queue.edit') : t('queue.first')}</span>
                        </th>
                        <td className={CELL}>@{i.authorHandle}</td>
                        <td className={CELL}>{i.tipCount}</td>
                        <td className={cn(CELL, 'text-xs')}>{t('queue.does', { pois: s.pois, events: s.events, cityTips: s.cityTips })}</td>
                        <td className={CELL}>
                          <span className="flex flex-wrap gap-1">
                            {alertsOf(i.tips).map((a) => (
                              <span key={a} className={cn('rounded px-1.5 text-[10px] font-bold', ALERT_CLASS[a])}>{t(`queue.alert.${a}`)}</span>
                            ))}
                          </span>
                        </td>
                        <td className={cn(CELL, 'whitespace-nowrap text-right text-xs', DIM)}>{format.dateTime(new Date(i.submittedAt), { dateStyle: 'medium' })}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </DenseTableScroller>
          </section>
        )}
      </div>

      {item && (
        <ReviewDrawer title={item.packageName} onClose={() => setSelected(null)}>
          <TipsReview
            item={item}
            busy={busy}
            notice={notice}
            onApprove={(choices: EventChoice[]) => void decide(
              () => gateway.approve(item.revisionId, choices),
              (data) => t((data as { posters?: string } | null)?.posters === 'failed' ? 'review.approvedPosterFailed' : 'review.approved'),
            )}
            onReject={(reason) => void decide(() => gateway.reject(item.revisionId, reason), () => t('review.rejected'))}
          />
        </ReviewDrawer>
      )}
    </div>
  )
}
