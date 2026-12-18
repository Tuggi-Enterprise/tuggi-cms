'use client'

/**
 * The review of one package of tips (#1612, spec `docs/design/spec-web-dicas-e-ofertas-1609-2026-12.md` §7, m02).
 * It reuses the drawer and the refusal form of the route review; a package has no line and no map. The curator reads
 * the tips in the author's order with what the approval does with each (BR-ROTA-015 items 3 and 5.b), the seal of
 * every offer (BR-B2B-079 item 4) and, for an event, the box to check the link and the WhatsApp before approving
 * (BR-EVENTO-010 item 2.d). Approving the package approves its events (item 5).
 */

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { CheckCircle, Megaphone, ShieldCheck } from 'lucide-react'
import { cn } from '@/lib/utils'
import { SAVE_ACTION, SECTION_CARD, SECTION_TITLE } from '@/components/ui/page-shell'
import { RejectForm } from '@/components/admin/route-review/RejectForm'
import { EventBox } from '@/components/admin/review/EventBox'
import { OfferContact } from './OfferContact'
import type { EventChoice } from '@/lib/tips/tips-gateway'
import {
  approvalSummary,
  canApprovePackage,
  destinationOf,
  DEFAULT_EVENT_DECISION,
  type EventDecision,
  type ReviewTip,
  type TipsQueueItem,
} from '@/lib/tips/tips'

const DESTINATION_CLASS = {
  already_poi: 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300',
  becomes_poi: 'bg-green-100 text-green-800',
  stays_marked: 'bg-amber-100 text-amber-900',
  event_new: 'bg-purple-100 text-purple-900',
  event_updates: 'bg-purple-100 text-purple-900',
  event_none: 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300',
  city_tip: 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300',
  offer_alone: 'bg-gray-900 text-white',
} as const

export interface TipsReviewProps {
  item: TipsQueueItem
  busy: boolean
  notice: string | null
  onApprove: (choices: EventChoice[]) => void
  onReject: (reason: string) => void
}

/** The offer, with the seal in dark ink and the megaphone, before anything else (BR-B2B-079 item 4). */
function OfferBox({ tip }: { tip: ReviewTip }) {
  const t = useTranslations('Pages.Tips')
  if (!tip.offer) return null
  return (
    <div className="mt-2 rounded-md border border-gray-300 p-2 text-sm dark:border-gray-700">
      <p className="inline-flex items-center gap-1 rounded bg-gray-900 px-2 py-0.5 text-[11px] font-bold text-white">
        <Megaphone size={12} aria-hidden /> {t('review.advertising')} · {t(`review.seal.${tip.offer.seal}`)}
      </p>
      <p className="mt-1 text-gray-800 dark:text-gray-200">{tip.offer.title}</p>
      <p className="text-xs text-gray-600 dark:text-gray-400">{t('review.offerOwner', { owner: tip.offer.owner })}</p>
      <OfferContact contact={tip.offer.contact} className="mt-2" />
      <p className="mt-1 text-[11px] text-gray-600 dark:text-gray-400">{t('review.offerContact.hint')}</p>
    </div>
  )
}

export function TipsReview({ item, busy, notice, onApprove, onReject }: TipsReviewProps) {
  const t = useTranslations('Pages.Tips')
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set())
  // BR-EVENTO-010 items 4.a and 5.a: what the curator chose per event, from what was decided before
  const [decisions, setDecisions] = useState<Record<string, EventDecision>>(() =>
    Object.fromEntries(item.tips.filter((tip) => tip.event).map((tip) => [tip.id, tip.event!.decision])),
  )
  const choices: EventChoice[] = item.tips.filter((tip) => tip.event).map((tip) => ({ itemRef: tip.id, ...(decisions[tip.id] ?? DEFAULT_EVENT_DECISION) }))
  const summary = approvalSummary(item.tips)
  const ready = canApprovePackage(item.tips, checked)
  const toggle = (id: string) =>
    setChecked((prev) => {
      const next = new Set(prev)
      if (!next.delete(id)) next.add(id)
      return next
    })

  return (
    <div className="space-y-6">
      <header className={SECTION_CARD}>
        <p className="text-xs text-gray-600 dark:text-gray-400">
          @{item.authorHandle} · {item.isEdit ? t('queue.edit') : t('queue.first')} · {t('queue.tipCount', { count: item.tipCount })}
        </p>
        <p className="mt-2 text-sm font-semibold text-gray-800 dark:text-gray-200">
          {t('review.summary', { pois: summary.pois, events: summary.events, cityTips: summary.cityTips, offers: summary.offers })}
        </p>
        <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">{t('review.noLine')}</p>
      </header>

      <section aria-labelledby="tr-tips" className={SECTION_CARD}>
        <h3 id="tr-tips" className={SECTION_TITLE}>{t('review.tipsTitle')}</h3>
        <ul className="divide-y divide-gray-100 dark:divide-gray-800">
          {item.tips.map((tip) => {
            const dest = destinationOf(tip)
            return (
              <li key={tip.id} className="p-3">
                <p className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400">{t(`review.category.${tip.category}`)}</span>
                  <span className="font-semibold text-gray-900 dark:text-white">{tip.name ?? t('review.offerAlone')}</span>
                  <span className={cn('rounded px-1.5 text-[10px] font-bold', DESTINATION_CLASS[dest])}>{t(`review.destination.${dest}`)}</span>
                  {tip.photoFlagged && <span className="rounded bg-red-100 px-1.5 text-[10px] font-bold text-red-800">{t('review.photoFlagged')}</span>}
                </p>
                {tip.text && <p className="mt-1 whitespace-pre-line text-sm text-gray-700 dark:text-gray-300">{tip.text}</p>}
                {tip.photoUrls.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {tip.photoUrls.map((url, n) => (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img key={url} src={url} alt={t('review.photoAlt', { name: tip.name ?? '', n: n + 1 })} className="h-24 w-24 rounded object-cover" />
                    ))}
                  </div>
                )}
                {dest === 'becomes_poi' && <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">{t('review.newPlaceNote')}</p>}
                {tip.event && <EventBox tip={tip} event={tip.event} checked={checked.has(tip.id)} onCheck={() => toggle(tip.id)} decision={decisions[tip.id] ?? DEFAULT_EVENT_DECISION} onDecide={(d) => setDecisions((prev) => ({ ...prev, [tip.id]: d }))} />}
                <OfferBox tip={tip} />
              </li>
            )
          })}
        </ul>
      </section>

      {notice && <p role="status" className="rounded-lg border border-gray-200 px-4 py-3 text-sm dark:border-gray-800">{notice}</p>}

      <section aria-labelledby="tr-decision" className={cn(SECTION_CARD, 'grid gap-4 lg:grid-cols-2')}>
        <h3 id="tr-decision" className="sr-only">{t('review.decision')}</h3>
        <div className="space-y-2">
          <button type="button" onClick={() => onApprove(choices)} disabled={busy || !ready} className={SAVE_ACTION}>
            <CheckCircle className="h-4 w-4" aria-hidden="true" /> {t('review.approve')}
          </button>
          {!ready && <p className="flex items-center gap-1 text-xs text-amber-900 dark:text-amber-300"><ShieldCheck size={12} aria-hidden /> {t('review.event.checkFirst')}</p>}
          {summary.events > 0 && <p className="text-xs text-gray-600 dark:text-gray-400">{t('review.event.approveNote')}</p>}
        </div>
        <RejectForm
          busy={busy}
          onReject={onReject}
          fieldId="tips-review-reason"
          labels={{ label: t('review.reasonLabel'), placeholder: t('review.reasonPlaceholder'), submit: t('review.reject'), reason_required: t('review.reasonRequired') }}
        />
      </section>
    </div>
  )
}
