'use client'

/**
 * THE USAGE, VALUE AND CONTENT TABS of the tourist's record (#1323, item 10): what the person does
 * in the app and what that brings to Tuggi. Each tab reads its own RPC the first time it opens and
 * keeps the answer while the operator walks the other tabs, as the Passaporte does; the drawer holds
 * the three hooks. The keys are `docs/contracts/banco-para-cms.md` Part 33, typed in
 * `lib/services/app-user-insights.ts`.
 *
 * Every tab has the same four states before its data: loading, the 42501 of a non-admin (the
 * sentence the record already uses for the admin-only Passaporte), an error with a retry, and an
 * empty answer said in a sentence instead of a page of zeros.
 *
 * The person is identified by the `nickname` chain of `appUserLabel` (BR-USUARIO-042); the partner,
 * a commercial counterparty, by its handle and name (item 4). The only free text, the vote comment,
 * is rendered as a React text node, so a `<script>` typed in the app prints as characters
 * (BR-CONTEUDO-009 item 7: shown only in the CMS).
 */

import { useEffect, useState, type ReactNode } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import {
  Activity, BookOpen, CalendarClock, Clock, Coins, Compass, Eye, Headphones, Loader2, MapPin, MessageSquare,
  RefreshCw, RotateCcw, ShoppingBag, ThumbsDown, ThumbsUp, UserPlus, Users,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { StatCard, StatCardRow } from '@/components/ui/StatCard'
import { ERROR_PANEL, SECONDARY_ACTION, SECTION_CARD, SECTION_TITLE, STATUS_PILL, TAG } from '@/components/ui/page-shell'
import { CELL, DIM, DenseTableScroller, HEAD_SOLO, HEAD_SOLO_NUM, NUM } from '@/components/ui/dense-table'
import { getSupabaseClient } from '@/lib/core/supabase-client'
import { formatMoney } from '@/lib/finance/money'
import { UNKNOWN_VALUE } from '@/lib/format/unknown'
import { appUserLabel } from '@/lib/format/user-identity'
import {
  isContentEmpty, isUsageEmpty, isValueEmpty, readAppUserInsight,
  type AppUserContent, type AppUserInsightAnswer, type AppUserInsightKind, type InsightAnswer, type AppUserUsage, type AppUserValue,
} from '@/lib/services/app-user-insights'

export interface AppUserInsightState<K extends AppUserInsightKind> {
  answer: AppUserInsightAnswer<K> | null
  retry: () => void
}

/** The RPC of one tab, read the first time `enabled` turns true and kept after. */
export function useAppUserInsight<K extends AppUserInsightKind>(
  kind: K,
  userId: string,
  enabled: boolean
): AppUserInsightState<K> {
  const [attempt, setAttempt] = useState(0)
  const [answer, setAnswer] = useState<{ key: string; result: AppUserInsightAnswer<K> } | null>(null)
  const key = `${userId}:${attempt}`
  const loaded = answer?.key === key

  useEffect(() => {
    if (!enabled || loaded) return
    let cancelled = false
    void readAppUserInsight(getSupabaseClient(), kind, userId).then((result) => {
      if (!cancelled) setAnswer({ key, result })
    })
    return () => {
      cancelled = true
    }
  }, [enabled, loaded, key, kind, userId])

  return {
    answer: loaded ? answer.result : null,
    retry: () => setAttempt((n) => n + 1),
  }
}

/** The four states every tab shares, and the data once it is there. */
function InsightFrame<D>({
  state,
  isEmpty,
  emptyText,
  children,
}: {
  state: { answer: InsightAnswer<D> | null; retry: () => void }
  isEmpty: (data: D) => boolean
  emptyText: string
  children: (data: D) => ReactNode
}) {
  const t = useTranslations('Pages.AppUsers')
  const { answer } = state

  if (!answer) {
    return (
      <div className="flex items-center justify-center py-24">
        <Loader2 className="h-8 w-8 animate-spin text-tuggi-blue" aria-hidden="true" />
        <span className="sr-only">{t('drawer.loading')}</span>
      </div>
    )
  }
  if (answer.status === 'forbidden' || answer.status === 'not_found') {
    return (
      <div className="flex items-center justify-center p-12 text-center text-gray-500 dark:text-gray-400">
        <p>{answer.status === 'forbidden' ? t('drawer.tabs.admin_only') : t('modal.not_found')}</p>
      </div>
    )
  }
  if (answer.status === 'failed') {
    return (
      <div role="alert" className={ERROR_PANEL}>
        <p className="text-sm text-red-800 dark:text-red-300">{t('insights.load_error')}</p>
        <button type="button" onClick={state.retry} className={`${SECONDARY_ACTION} mt-4 inline-flex items-center gap-2`}>
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          {t('credit.panel.retry')}
        </button>
      </div>
    )
  }
  if (isEmpty(answer.data)) {
    return (
      <div className="flex items-center justify-center rounded-3xl border border-dashed border-gray-200 p-12 text-center text-sm text-gray-500 dark:border-gray-800 dark:text-gray-400">
        {emptyText}
      </div>
    )
  }
  return <div className="space-y-6">{children(answer.data)}</div>
}

/** Label on top, value under it: the overview's `Field`, with an optional hint line. */
function Fact({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-gray-600 dark:text-gray-400">{label}</p>
      <p className="font-medium text-gray-900 dark:text-white break-words">{children}</p>
      {hint ? <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">{hint}</p> : null}
    </div>
  )
}

function Section({ icon: Icon, title, children }: { icon: typeof Activity; title: string; children: ReactNode }) {
  return (
    <section className={SECTION_CARD}>
      <h3 className={SECTION_TITLE}>
        <Icon className="h-4 w-4 text-tuggi-blue" aria-hidden="true" />
        {title}
      </h3>
      {children}
    </section>
  )
}

const STAT = { size: 'compact', glow: false } as const

function useDates() {
  const locale = useLocale()
  const day = new Intl.DateTimeFormat(locale, { dateStyle: 'short' })
  const moment = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' })
  return {
    locale,
    day: (iso: string | null) => (iso ? day.format(new Date(iso)) : UNKNOWN_VALUE),
    moment: (iso: string | null) => (iso ? moment.format(new Date(iso)) : UNKNOWN_VALUE),
    count: (n: number) => new Intl.NumberFormat(locale).format(n),
  }
}

/** A word for a code the contract lists, the code itself for one it does not. */
function useVocabulary(namespace: string) {
  const t = useTranslations(namespace)
  return (code: string | null | undefined, empty: string = UNKNOWN_VALUE) =>
    !code ? empty : t.has(code) ? t(code) : code
}

// ---------------------------------------------------------------------------------------------
// Usage

function ageLabel(range: string, t: ReturnType<typeof useTranslations>): string {
  if (range === 'under_18') return t('age_between', { from: 14, to: 17 })
  const between = /^(\d+)-(\d+)$/.exec(range)
  if (between) return t('age_between', { from: Number(between[1]), to: Number(between[2]) })
  const from = /^(\d+)\+$/.exec(range)
  return from ? t('age_from', { from: Number(from[1]) }) : range
}

function UsageBody({ usage }: { usage: AppUserUsage }) {
  const t = useTranslations('Pages.AppUsers.insights.usage')
  const party = useVocabulary('Pages.AppUsers.insights.usage.party')
  const mode = useVocabulary('Pages.AppUsers.insights.usage.mode')
  const frequency = useVocabulary('Pages.AppUsers.insights.usage.frequency')
  const { day, moment } = useDates()
  const notAnswered = t('not_answered')

  // BR-COMUNICACAO-022 item 4: a window that starts before the kept history is a floor, and says so.
  const windows = [
    { key: '7d', label: t('active_days_7d'), value: usage.active_days_7d, complete: usage.active_days_7d_complete },
    { key: '30d', label: t('active_days_30d'), value: usage.active_days_30d, complete: usage.active_days_30d_complete },
    { key: '90d', label: t('active_days_90d'), value: usage.active_days_90d, complete: usage.active_days_90d_complete },
  ]
  const traveler = usage.traveler

  return (
    <>
      {/* Three cards, no date card: a full date does not fit half of a 390 px row (it is in the section below). */}
      <StatCardRow columns={3} className="gap-3">
        {windows.map((w) => (
          <StatCard
            key={w.key}
            {...STAT}
            icon={CalendarClock}
            label={w.label}
            value={w.value}
            subtitle={w.complete ? undefined : t('partial', { date: day(usage.opens_since) })}
          />
        ))}
      </StatCardRow>

      <Section icon={Clock} title={t('activity_title')}>
        <div className="grid grid-cols-1 gap-x-6 gap-y-4 text-sm md:grid-cols-3">
          <Fact label={t('last_open')}>{moment(usage.last_open_at)}</Fact>
          <Fact label={t('last_used')}>{moment(usage.last_used_at)}</Fact>
          <Fact label={t('earliest_open_kept')} hint={t('earliest_open_hint')}>
            {moment(usage.earliest_open_kept_at)}
          </Fact>
          <Fact label={t('time_zone')}>{usage.time_zone}</Fact>
        </div>
      </Section>

      <Section icon={Compass} title={t('traveler_title')}>
        <div className="grid grid-cols-1 gap-x-6 gap-y-4 text-sm md:grid-cols-4">
          <Fact label={t('travel_party')}>{party(traveler.travel_party, notAnswered)}</Fact>
          <Fact label={t('travel_modes')}>
            {traveler.travel_modes?.length ? traveler.travel_modes.map((m) => mode(m)).join(', ') : notAnswered}
          </Fact>
          <Fact label={t('travel_frequency')}>{frequency(traveler.travel_frequency, notAnswered)}</Fact>
          <Fact label={t('age_range')}>{traveler.age_range ? ageLabel(traveler.age_range, t) : notAnswered}</Fact>
        </div>
      </Section>
    </>
  )
}

export function AppUserUsageTab({ state }: { state: AppUserInsightState<'usage'> }) {
  const t = useTranslations('Pages.AppUsers.insights.usage')
  return (
    <InsightFrame state={state} isEmpty={isUsageEmpty} emptyText={t('empty')}>
      {(usage) => <UsageBody usage={usage} />}
    </InsightFrame>
  )
}

// ---------------------------------------------------------------------------------------------
// Value

function PartnerName({ partner }: { partner: { handle: string | null; name: string | null } }) {
  const t = useTranslations('Pages.AppUsers.insights.value')
  if (!partner.handle && !partner.name) return <>{t('partner_gone')}</>
  return (
    <>
      <span className="block">{partner.handle ? `@${partner.handle}` : partner.name}</span>
      {partner.handle && partner.name ? <span className={cn('block text-xs', DIM)}>{partner.name}</span> : null}
    </>
  )
}

function ValueBody({ value }: { value: AppUserValue }) {
  const t = useTranslations('Pages.AppUsers.insights.value')
  const clientType = useVocabulary('Clients.profile.clientTypes')
  const source = useVocabulary('Pages.AppUsers.insights.value.source_values')
  const { locale, day, moment } = useDates()
  const usd = (amount: number) => formatMoney(Math.round(amount * 100), 'USD', locale)
  const { purchases, refunds, referrals, attribution } = value
  const broughtBy = referrals.brought_by
  const event = attribution.first_event
  const utm = event ? [event.utm_source, event.utm_medium, event.utm_campaign].filter(Boolean).join(' / ') : ''

  return (
    <>
      <StatCardRow columns={4} className="gap-3">
        <StatCard {...STAT} icon={ShoppingBag} label={t('purchases_count')} value={purchases.count} />
        <StatCard {...STAT} icon={Coins} label={t('paid_usd')} value={usd(purchases.paid_usd)} subtitle={t('paid_usd_hint')} />
        <StatCard {...STAT} icon={RotateCcw} label={t('refunded_usd')} value={usd(refunds.refunded_usd)} subtitle={t('refunds', { count: refunds.count })} />
        <StatCard {...STAT} icon={UserPlus} label={t('brought')} value={referrals.brought} subtitle={t('activated', { count: referrals.activated })} />
      </StatCardRow>

      <Section icon={ShoppingBag} title={t('purchases_title')}>
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-x-6 gap-y-4 text-sm md:grid-cols-3">
            <Fact label={t('first_purchase')} hint={t('first_purchase_hint')}>{day(value.first_purchase_at)}</Fact>
            <Fact label={t('store_first')}>{day(purchases.first_at)}</Fact>
            <Fact label={t('store_last')}>{day(purchases.last_at)}</Fact>
          </div>
          {purchases.count === 0 ? (
            <p className="text-sm text-gray-500 dark:text-gray-400">{t('no_purchases')}</p>
          ) : (
            <>
            {purchases.paid_by_currency.length > 0 ? (
              <DenseTableScroller label={t('by_currency_title')} maxHeightClassName="max-h-72">
                <table className="w-full">
                  <caption className="sr-only">{t('by_currency_title')}</caption>
                  <thead>
                    <tr>
                      <th scope="col" className={HEAD_SOLO}>{t('col_currency')}</th>
                      <th scope="col" className={HEAD_SOLO_NUM}>{t('col_amount')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                    {purchases.paid_by_currency.map((row) => (
                      <tr key={row.currency}>
                        <td className={CELL}>{row.currency}</td>
                        <td className={NUM}>{formatMoney(Math.round(row.amount * 100), row.currency, locale)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DenseTableScroller>
            ) : null}
            </>
          )}
          {refunds.count > 0 ? <p className={cn('text-xs', DIM)}>{t('refunds_hint')}</p> : null}
        </div>
      </Section>

      <Section icon={UserPlus} title={t('referrals_title')}>
        <div className="grid grid-cols-1 gap-x-6 gap-y-4 text-sm md:grid-cols-3">
          <Fact label={t('brought_by')}>
            {broughtBy
              ? broughtBy.user_id || broughtBy.nickname
                ? appUserLabel({ user_id: broughtBy.user_id, nickname: broughtBy.nickname })
                : t('deleted_account')
              : t('brought_by_none')}
          </Fact>
          {broughtBy ? (
            <>
              <Fact label={t('redeemed_at')}>
                {t('redeemed', { date: day(broughtBy.redeemed_at), via: t.has(`via.${broughtBy.redeemed_via}`) ? t(`via.${broughtBy.redeemed_via}`) : broughtBy.redeemed_via })}
              </Fact>
              <Fact label={t('referral_status_label')}>
                {t.has(`referral_status.${broughtBy.status}`) ? t(`referral_status.${broughtBy.status}`) : broughtBy.status}
                {broughtBy.activated_at ? ` · ${t('activated_on', { date: day(broughtBy.activated_at) })}` : ''}
              </Fact>
            </>
          ) : null}
        </div>
      </Section>

      <Section icon={MapPin} title={t('attribution_title')}>
        {!attribution.source && !attribution.partner && !event ? (
          <p className="text-sm text-gray-500 dark:text-gray-400">{t('attribution_none')}</p>
        ) : (
          <div className="grid grid-cols-1 gap-x-6 gap-y-4 text-sm md:grid-cols-4">
            <Fact label={t('partner')}>
              {attribution.partner ? <PartnerName partner={attribution.partner} /> : UNKNOWN_VALUE}
            </Fact>
            <Fact label={t('partner_type')}>{clientType(attribution.partner?.client_type)}</Fact>
            <Fact label={t('source')}>{source(attribution.source)}</Fact>
            <Fact label={t('tier')}>{attribution.tier ?? UNKNOWN_VALUE}</Fact>
            <Fact label={t('attributed_at')}>{moment(attribution.attributed_at)}</Fact>
            {event ? (
              <>
                <Fact label={t('first_event')}>{moment(event.occurred_at ?? event.recorded_at)}</Fact>
                <Fact label={t('outcome_label')}>
                  {t.has(`outcome.${event.outcome}`) ? t(`outcome.${event.outcome}`) : event.outcome}
                  {' · '}
                  {t.has(`matched_by.${event.matched_by}`) ? t(`matched_by.${event.matched_by}`) : event.matched_by}
                </Fact>
                <Fact label={t('mechanism')}>{event.mechanism ?? UNKNOWN_VALUE}</Fact>
                <Fact label={t('utm')}>{utm || UNKNOWN_VALUE}</Fact>
              </>
            ) : null}
          </div>
        )}
      </Section>

      <Section icon={Users} title={t('audience_title')}>
        {value.partner_audience.length === 0 ? (
          <p className="text-sm text-gray-500 dark:text-gray-400">{t('audience_empty')}</p>
        ) : (
          <DenseTableScroller label={t('audience_title')} maxHeightClassName="max-h-96">
            <table className="w-full">
              <caption className="sr-only">{t('audience_title')}</caption>
              <thead>
                <tr>
                  <th scope="col" className={HEAD_SOLO}>{t('partner')}</th>
                  <th scope="col" className={HEAD_SOLO}>{t('partner_type')}</th>
                  <th scope="col" className={HEAD_SOLO}>{t('col_origin')}</th>
                  <th scope="col" className={HEAD_SOLO}>{t('col_joined')}</th>
                  <th scope="col" className={HEAD_SOLO}>{t('col_consent')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                {value.partner_audience.map((row) => (
                  <tr key={row.client_id}>
                    <td className={cn(CELL, 'min-w-40')}><PartnerName partner={row} /></td>
                    <td className={cn(CELL, 'whitespace-nowrap')}>{clientType(row.client_type)}</td>
                    <td className={cn(CELL, 'whitespace-nowrap')}>
                      {t.has(`origin.${row.origin}`) ? t(`origin.${row.origin}`) : row.origin}
                    </td>
                    <td className={cn(CELL, 'whitespace-nowrap')}>{day(row.joined_at)}</td>
                    {/* `null` is "did not answer", never a refusal (contract Part 33). */}
                    <td className={cn(CELL, 'whitespace-nowrap')}>
                      {row.contact_consent === null
                        ? t('consent.unknown')
                        : row.contact_consent ? t('consent.yes') : t('consent.no')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DenseTableScroller>
        )}
      </Section>
    </>
  )
}

export function AppUserValueTab({ state }: { state: AppUserInsightState<'value'> }) {
  const t = useTranslations('Pages.AppUsers.insights.value')
  return (
    <InsightFrame state={state} isEmpty={isValueEmpty} emptyText={t('empty')}>
      {(value) => <ValueBody value={value} />}
    </InsightFrame>
  )
}

// ---------------------------------------------------------------------------------------------
// Content

function ContentBody({ content }: { content: AppUserContent }) {
  const t = useTranslations('Pages.AppUsers.insights.content')
  const tCommon = useTranslations('Common.labels')
  const kind = useVocabulary('Pages.AppUsers.insights.content.kind')
  const reason = useVocabulary('Pages.AppUsers.insights.content.reason')
  const { day, moment, count } = useDates()
  const { discovered_pois: pois, story_feedback: feedback, diaries } = content

  return (
    <>
      <StatCardRow columns={6} className="gap-3">
        <StatCard {...STAT} icon={MapPin} label={t('discovered_total')} value={pois.total} />
        <StatCard {...STAT} icon={Eye} label={t('discovered_live')} value={pois.live} />
        <StatCard {...STAT} icon={Headphones} label={t('listeners')} value={pois.listeners} subtitle={t('listeners_hint')} />
        <StatCard {...STAT} icon={ThumbsUp} label={t('up')} value={feedback.up} />
        <StatCard {...STAT} icon={ThumbsDown} label={t('down')} value={feedback.down} />
        <StatCard {...STAT} icon={BookOpen} label={t('diaries')} value={diaries.diaries} />
      </StatCardRow>

      <Section icon={MapPin} title={t('discovered_title')}>
        {pois.items.length === 0 ? (
          <p className="text-sm text-gray-500 dark:text-gray-400">{t('discovered_empty')}</p>
        ) : (
          <div className="space-y-3">
            {pois.total > pois.items.length ? (
              <p className={cn('text-xs', DIM)}>{t('discovered_more', { shown: count(pois.items.length), total: count(pois.total) })}</p>
            ) : null}
            <DenseTableScroller label={t('discovered_title')} maxHeightClassName="max-h-96">
              <table className="w-full">
                <caption className="sr-only">{t('discovered_title')}</caption>
                <thead>
                  <tr>
                    <th scope="col" className={HEAD_SOLO}>{t('col_name')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('col_kind')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('col_state')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('col_created')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('col_approved')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                  {pois.items.map((poi) => (
                    <tr key={poi.id}>
                      <td className={cn(CELL, 'min-w-48')}>{poi.name}</td>
                      <td className={cn(CELL, 'whitespace-nowrap')}>{kind(poi.entity_kind)}</td>
                      <td className={cn(CELL, 'whitespace-nowrap')}>
                        <span className={cn(STATUS_PILL.base, poi.live ? STATUS_PILL.on : STATUS_PILL.off)}>
                          {poi.live ? t('state_live') : t('state_off')}
                        </span>
                      </td>
                      <td className={cn(CELL, 'whitespace-nowrap')}>{day(poi.created_at)}</td>
                      <td className={cn(CELL, 'whitespace-nowrap')}>{day(poi.approved_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DenseTableScroller>
          </div>
        )}
      </Section>

      <Section icon={MessageSquare} title={t('feedback_title')}>
        <div className="space-y-4">
          <p className="text-sm text-gray-700 dark:text-gray-300">
            {t('down_reasons', {
              disliked: count(feedback.down_by_reason.disliked),
              wrong_info: count(feedback.down_by_reason.wrong_info),
              no_reason: count(feedback.down_by_reason.no_reason),
            })}
          </p>
          {feedback.latest_comments.length === 0 ? (
            <p className="text-sm text-gray-500 dark:text-gray-400">{t('comments_empty')}</p>
          ) : (
            <>
              <p className={cn('text-xs', DIM)}>
                {t('comments_more', { shown: count(feedback.latest_comments.length), total: count(feedback.comments_total) })}
              </p>
              <DenseTableScroller label={t('comments_title')} maxHeightClassName="max-h-96">
                <table className="w-full">
                  <caption className="sr-only">{t('comments_title')}</caption>
                  <thead>
                    <tr>
                      <th scope="col" className={HEAD_SOLO}>{t('col_when')}</th>
                      <th scope="col" className={HEAD_SOLO}>{t('col_item')}</th>
                      <th scope="col" className={HEAD_SOLO}>{t('col_reason')}</th>
                      <th scope="col" className={HEAD_SOLO}>{t('col_comment')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                    {feedback.latest_comments.map((c) => (
                      <tr key={c.id}>
                        <td className={cn(CELL, 'whitespace-nowrap')}>{moment(c.created_at)}</td>
                        <td className={cn(CELL, 'min-w-40')}>
                          <span className="block">{c.item_name ?? UNKNOWN_VALUE}</span>
                          <span className={cn('block text-xs', DIM)}>
                            {kind(c.target_kind)} · <span className={TAG}>{c.language ?? t('base_text')}</span>
                          </span>
                        </td>
                        <td className={cn(CELL, 'whitespace-nowrap')}>{reason(c.reason, t('reason.none'))}</td>
                        {/* A text node, never `dangerouslySetInnerHTML`: the tourist typed this. */}
                        <td className={cn(CELL, 'min-w-64 whitespace-pre-wrap break-words')}>{c.comment}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DenseTableScroller>
            </>
          )}
        </div>
      </Section>

      <Section icon={BookOpen} title={t('diaries_title')}>
        <div className="grid grid-cols-2 gap-x-6 gap-y-4 text-sm md:grid-cols-4">
          <Fact label={t('diaries')}>{count(diaries.diaries)}</Fact>
          <Fact label={t('diary_open')}>{diaries.open ? tCommon('yes') : tCommon('no')}</Fact>
          <Fact label={t('last_opened')}>{day(diaries.last_opened_at)}</Fact>
          <Fact label={t('annotations')}>{count(diaries.annotations)}</Fact>
          <Fact label={t('photos')}>{count(diaries.photos)}</Fact>
        </div>
      </Section>
    </>
  )
}

export function AppUserContentTab({ state }: { state: AppUserInsightState<'content'> }) {
  const t = useTranslations('Pages.AppUsers.insights.content')
  return (
    <InsightFrame state={state} isEmpty={isContentEmpty} emptyText={t('empty')}>
      {(content) => <ContentBody content={content} />}
    </InsightFrame>
  )
}
