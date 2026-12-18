'use client'

/**
 * The offers waiting for a person (#1612, BR-B2B-079 item 8): every offer of a creator or of a place passes here before it
 * appears. The curator reads the name, what the person receives, the seal and who offers, and, before approving, the
 * link, the phone, the WhatsApp and the code the owner published (parecer do #1610). A refusal carries the reason the
 * owner reads, up to 1,000 characters.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { useFormatter, useTranslations } from 'next-intl'
import { CheckCircle, Megaphone, RefreshCw } from 'lucide-react'
import { cn } from '@/lib/utils'
import { DialogShell } from '@/components/admin/credit/DialogShell'
import { RejectForm } from '@/components/admin/route-review/RejectForm'
import { CELL, DIM, DenseTableScroller, HEAD_SOLO, ROW_HEAD } from '@/components/ui/dense-table'
import { ERROR_PANEL, PANEL, SAVE_ACTION, SECONDARY_ACTION, TABLE_ROW } from '@/components/ui/page-shell'
import type { OfferQueueItem } from '@/lib/tips/tips'
import type { TipsError, TipsGateway } from '@/lib/tips/tips-gateway'
import { OfferContact } from './OfferContact'

export function OfferQueue({ gateway, onNotice }: { gateway: TipsGateway; onNotice: (text: string) => void }) {
  const t = useTranslations('Pages.Tips')
  const format = useFormatter()
  const [items, setItems] = useState<OfferQueueItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<TipsError | null>(null)
  const [open, setOpen] = useState<OfferQueueItem | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    const res = await gateway.listOfferQueue()
    if (res.ok) setItems(res.data)
    else setError(res.error)
    setLoading(false)
  }, [gateway])

  useEffect(() => { void load() }, [load])

  const done = (item: OfferQueueItem, key: 'queue.approved' | 'queue.rejected') => {
    setItems((prev) => prev.filter((i) => i.versionId !== item.versionId))
    setOpen(null)
    onNotice(t(`offers.${key}`, { name: item.name }))
  }

  if (loading) return <p role="status" className="mb-4 text-xs text-gray-500">{t('loading')}</p>
  if (error) {
    return (
      <div role="alert" className={cn(ERROR_PANEL, 'mb-4')}>
        <p className="text-sm text-red-800 dark:text-red-300">{t('offers.queue.failed')}</p>
        <button type="button" onClick={() => void load()} className={cn(SECONDARY_ACTION, 'mt-3 inline-flex items-center gap-2')}>
          <RefreshCw className="h-4 w-4" aria-hidden="true" /> {t('retry')}
        </button>
      </div>
    )
  }

  return (
    <section aria-labelledby="offer-queue-title" className="mb-6">
      <h2 id="offer-queue-title" className="mb-2 flex items-center gap-2 text-sm font-bold text-gray-900 dark:text-white">
        <Megaphone className="h-4 w-4 text-tuggi-blue" aria-hidden="true" /> {t('offers.queue.title')} <span className={cn(DIM, 'font-normal')}>({items.length})</span>
      </h2>
      {items.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">{t('offers.queue.empty')}</p>
      ) : (
        <div className={cn(PANEL, 'overflow-hidden')}>
          <DenseTableScroller>
            <table className="w-full border-collapse">
              <caption className="sr-only">{t('offers.queue.title')}</caption>
              <thead>
                <tr>
                  <th scope="col" className={cn(HEAD_SOLO, 'left-0 z-20')}>{t('offers.nameLabel')}</th>
                  <th scope="col" className={HEAD_SOLO}>{t('offers.queue.owner')}</th>
                  <th scope="col" className={HEAD_SOLO}>{t('offers.seal')}</th>
                  <th scope="col" className={HEAD_SOLO}>{t('offers.queue.submitted')}</th>
                  <th scope="col" className={HEAD_SOLO}>{t('columns.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((i) => (
                  <tr key={i.versionId} className={TABLE_ROW}>
                    <th scope="row" className={ROW_HEAD}>
                      <span className="font-bold text-gray-900 dark:text-white">{i.name}</span>
                      <span className={cn(DIM, 'ml-2 text-xs')}>{i.isEdit ? t('queue.edit') : t('queue.first')}</span>
                    </th>
                    <td className={CELL}>{i.ownerLabel}</td>
                    <td className={CELL}>{t(`review.seal.${i.seal}`)}</td>
                    <td className={cn(CELL, DIM, 'text-xs')}>{i.submittedAt ? format.dateTime(new Date(i.submittedAt), { dateStyle: 'medium' }) : ''}</td>
                    <td className={CELL}>
                      <button type="button" onClick={() => setOpen(i)} className="text-xs font-semibold text-primary-800 underline dark:text-tuggi-blue">{t('offers.queue.review')}</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DenseTableScroller>
        </div>
      )}
      {open && <OfferVersionDialog item={open} gateway={gateway} onClose={() => setOpen(null)} onDone={(k) => done(open, k)} />}
    </section>
  )
}

function OfferVersionDialog({ item, gateway, onClose, onDone }: {
  item: OfferQueueItem
  gateway: TipsGateway
  onClose: () => void
  onDone: (key: 'queue.approved' | 'queue.rejected') => void
}) {
  const t = useTranslations('Pages.Tips')
  const format = useFormatter()
  const first = useRef<HTMLButtonElement | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<TipsError | null>(null)

  const decide = async (approve: boolean, reason: string | null) => {
    setBusy(true)
    setFailed(null)
    const res = await gateway.decideOffer(item.versionId, approve, reason)
    setBusy(false)
    if (res.ok) onDone(approve ? 'queue.approved' : 'queue.rejected')
    else setFailed(res.error)
  }

  return (
    <DialogShell open title={t('offers.queue.dialogTitle', { name: item.name })} busy={busy} onClose={onClose} initialFocusRef={first}>
      <div className="space-y-4">
        <p className="inline-flex items-center gap-1 rounded bg-gray-900 px-2 py-0.5 text-[11px] font-bold text-white">
          <Megaphone size={12} aria-hidden /> {t('review.advertising')} · {t(`review.seal.${item.seal}`)}
        </p>
        <p className="text-sm text-gray-800 dark:text-gray-200">{item.benefit}</p>
        <p className="text-xs text-gray-600 dark:text-gray-400">{t('review.offerOwner', { owner: item.ownerLabel })}</p>
        {item.instruction && <p className="text-xs text-gray-700 dark:text-gray-300">{item.instruction}</p>}
        {item.validUntil && <p className="text-xs text-gray-600 dark:text-gray-400">{t('offers.validUntil')}: {format.dateTime(new Date(item.validUntil), { dateStyle: 'medium' })}</p>}
        <div>
          <OfferContact contact={item.contact} />
          <p className="mt-1 text-[11px] text-gray-600 dark:text-gray-400">{t('review.offerContact.hint')}</p>
        </div>
        {failed && <p role="alert" className="text-sm text-red-800 dark:text-red-300">{failed === 'already_decided' ? t('review.alreadyDecided') : t('review.failed')}</p>}
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <button ref={first} type="button" disabled={busy} onClick={() => void decide(true, null)} className={SAVE_ACTION}>
              <CheckCircle className="h-4 w-4" aria-hidden="true" /> {t('offers.queue.approve')}
            </button>
          </div>
          <RejectForm
            busy={busy}
            onReject={(reason) => void decide(false, reason)}
            fieldId="offer-queue-reason"
            labels={{ label: t('offers.queue.reasonLabel'), placeholder: t('review.reasonPlaceholder'), submit: t('offers.queue.reject'), reason_required: t('review.reasonRequired') }}
          />
        </div>
      </div>
    </DialogShell>
  )
}
