'use client'

/**
 * The review of one package of tips (#1612, spec `docs/design/spec-web-dicas-e-ofertas-1609-2026-12.md` §7, m02).
 * It reuses the drawer and the refusal form of the route review; a package has no line and no map. The curator reads
 * the tips in the author's order with what the approval does with each (BR-ROTA-015 items 3 and 5.b), the seal of
 * every offer (BR-B2B-079 item 4) and, for an event, the box to check the link and the WhatsApp before approving
 * (BR-EVENTO-010 item 2.d). Approving the package approves its events (item 5).
 */

import { useState } from 'react'
import { useFormatter, useTranslations } from 'next-intl'
import { CalendarDays, CheckCircle, ExternalLink, Info, Megaphone, MapPin, MessageCircle, ShieldCheck } from 'lucide-react'
import { cn } from '@/lib/utils'
import { SAVE_ACTION, SECTION_CARD, SECTION_TITLE, SECONDARY_ACTION } from '@/components/ui/page-shell'
import { RejectForm } from '@/components/admin/route-review/RejectForm'
import { OfferContact } from './OfferContact'
import type { EventChoice } from '@/lib/tips/tips-gateway'
import {
  approvalSummary,
  canApprovePackage,
  categoryOf,
  destinationOf,
  eventEndProblem,
  DEFAULT_EVENT_DECISION,
  type EventDecision,
  whatsappHref,
  type CreatorEvent,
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

export function EventBox({ tip, event, checked, onCheck, decision, onDecide }: { tip: ReviewTip; event: CreatorEvent; checked: boolean; onCheck: () => void; decision: EventDecision; onDecide: (d: EventDecision) => void }) {
  const t = useTranslations('Pages.Tips')
  const format = useFormatter()
  const when = (iso: string) => format.dateTime(new Date(iso), { dateStyle: 'medium', timeStyle: 'short' })
  const problem = eventEndProblem(event, new Date())
  const wa = event.whatsapp ? whatsappHref(event.whatsapp) : null
  const money = (n: number) => format.number(n, { style: 'currency', currency: event.currency ?? 'BRL' })
  const price = event.isFree
    ? t('review.event.free')
    : [event.priceMin, event.priceMax].filter((n): n is number => n !== null).map(money).join(' – ') || t('review.event.noPrice')
  return (
    <section aria-label={t('review.event.title')} className="mt-2 rounded-md border border-purple-200 bg-purple-50 p-3 text-sm dark:border-purple-900 dark:bg-purple-950/30">
      <h4 className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-purple-900 dark:text-purple-200">
        <CalendarDays size={14} aria-hidden /> {t('review.event.title')}
      </h4>
      <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1">
        <dt className="text-xs text-gray-600 dark:text-gray-400">{t('review.event.name')}</dt>
        <dd className="font-semibold">{event.name}</dd>
        <dt className="text-xs text-gray-600 dark:text-gray-400">{t('review.event.photo')}</dt>
        <dd>
          {event.photoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={event.photoUrl} alt={t('review.event.photoAlt', { name: event.name })} className="h-20 w-32 rounded object-cover" />
          ) : (
            <span className="text-xs text-gray-500">{t('review.event.noPhoto')}</span>
          )}
        </dd>
        <dt className="text-xs text-gray-600 dark:text-gray-400">{t('review.event.when')}</dt>
        <dd>
          {when(event.startsAt)} → {when(event.endsAt)}
          {problem && <span className="ml-2 font-bold text-red-800">{problem === 'past' ? t('review.event.pastEnd') : t('review.event.beforeStart')}</span>}
        </dd>
        <dt className="text-xs text-gray-600 dark:text-gray-400">{t('review.event.price')}</dt>
        <dd>{price}</dd>
        <dt className="text-xs text-gray-600 dark:text-gray-400">{t('review.event.host')}</dt>
        <dd className="flex items-center gap-1">
          <MapPin size={12} aria-hidden />
          {event.host.kind === 'catalog' ? event.host.name : t('review.event.hostNew')}
        </dd>
        <dt className="text-xs text-gray-600 dark:text-gray-400">{t('review.event.ticketLink')}</dt>
        <dd>
          {event.ticketUrl ? (
            <a href={event.ticketUrl} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 break-all text-tuggi-blue underline">
              {event.ticketUrl} <ExternalLink size={12} aria-hidden />
              <span className="sr-only">{t('review.event.openLink')}</span>
            </a>
          ) : (
            <span className="text-xs text-gray-500">{t('review.event.none')}</span>
          )}
        </dd>
        <dt className="text-xs text-gray-600 dark:text-gray-400">{t('review.event.whatsapp')}</dt>
        <dd>
          {event.whatsapp ? (
            <span className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 text-base font-bold tabular-nums"><MessageCircle size={14} aria-hidden /> {event.whatsapp}</span>
              {wa && (
                <a href={wa} target="_blank" rel="noopener noreferrer" className={cn(SECONDARY_ACTION, 'inline-flex items-center gap-1 !py-1 text-xs')}>
                  {t('review.event.checkWhatsapp')} <ExternalLink size={12} aria-hidden />
                </a>
              )}
              <label className="inline-flex items-center gap-1 text-xs font-semibold">
                <input type="checkbox" checked={checked} onChange={onCheck} />
                {t('review.event.whatsappChecked')}
              </label>
            </span>
          ) : (
            <span className="text-xs text-gray-500">{t('review.event.none')}</span>
          )}
        </dd>
        {event.similarEvents.length > 0 && (
          <>
            <dt className="text-xs text-gray-600 dark:text-gray-400">{t('review.event.similar')}</dt>
            <dd className="text-amber-900 dark:text-amber-300">
              <select
                aria-label={t('review.event.sameAs')}
                value={decision.existingEventId ?? ''}
                onChange={(e) => onDecide({ ...decision, existingEventId: e.target.value || null })}
                className="rounded-lg border border-gray-300 px-2 py-1 text-sm dark:border-gray-700 dark:bg-gray-900"
              >
                <option value="">{t('review.event.sameAsNone')}</option>
                {event.similarEvents.map((s) => <option key={s.id} value={s.id}>{t('review.event.sameAsOption', { name: s.name })}</option>)}
              </select>
            </dd>
          </>
        )}
        {event.host.kind === 'catalog' && !decision.existingEventId && (
          <>
            <dt className="text-xs text-gray-600 dark:text-gray-400">{t('review.event.hostChoice')}</dt>
            <dd>
              <label className="inline-flex items-center gap-1 text-xs font-semibold">
                <input type="checkbox" checked={decision.linkVenue} onChange={() => onDecide({ ...decision, linkVenue: !decision.linkVenue })} />
                {t('review.event.linkVenue', { name: event.host.name })}
              </label>
            </dd>
          </>
        )}
      </dl>
      {tip.offer && <p className="mt-2 flex items-start gap-1 text-xs text-gray-700 dark:text-gray-300"><Info size={12} className="mt-0.5 shrink-0" aria-hidden /> {t('review.event.earnNote')}</p>}
    </section>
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
                  <span className="text-[10px] font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400">{t(`review.category.${categoryOf(tip)}`)}</span>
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
