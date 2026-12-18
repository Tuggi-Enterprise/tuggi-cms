'use client'

/**
 * The event the curator checks before an approval, shared by the review of a package of tips and the review of a route
 * with event stops (BR-EVENTO-010 items 2.d, 4.a and 5.a; BR-ROTA-006 item 2.i). It belongs to neither: both import it.
 */

import { useFormatter, useTranslations } from 'next-intl'
import { CalendarDays, ExternalLink, Info, MapPin, MessageCircle } from 'lucide-react'
import { cn } from '@/lib/utils'
import { SECONDARY_ACTION } from '@/components/ui/page-shell'
import { eventEndProblem, whatsappHref, type CreatorEvent, type EventDecision, type ReviewTip } from '@/lib/tips/tips'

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
