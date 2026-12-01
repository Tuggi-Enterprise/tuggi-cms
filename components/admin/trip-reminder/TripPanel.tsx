'use client'

/**
 * Painel tab of `/admin/trip-reminder` (#1233): `drive.cms_get_planned_trips_panel()`, through
 * `normalizePlannedTripsPanel` on the route. BR-USUARIO-055 item 6.c. The read has no phone number,
 * email nor id, and this block prints nothing that is not a count, a month, a destination, a length
 * band, a channel or, since #1375 (operator orders of 2026-12-01), the nickname of who goes or wants
 * to go. The two tables read who, when, where and how long, one line per nickname (`onePerNickname`).
 * #1238: an account may have many trips, each counted, and
 * every row and total is split by the band the person picked (BR-MONETIZACAO-091 2.a).
 * #1275/#1276: the wished destinations (BR-USUARIO-055 item 11) are a block of their own, never mixed
 * with the trips: a wish is not a trip. #1281: by place and month (item 11.e). #1284: the wish of any
 * permanent account, with any answer or none, with a trip or none (item 11.a).
 *
 * The last block, `TripNowCredits` (#1281, BR-MONETIZACAO-091 item 8.2), is who got the hours of
 * "estou viajando agora", by the email of the account. It has its own route and read, so the counts
 * and the list load and fail apart.
 */

import { useCallback, useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { CalendarClock, CalendarDays, Heart, Hourglass, MailX, MapPin, Users } from 'lucide-react'
import { CountryFlag } from '@/components/ui/CountryFlag'
import { StatCard, StatCardRow } from '@/components/ui/StatCard'
import { CELL, DIM, HEAD_SOLO, HEAD_SOLO_NUM, NUM } from '@/components/ui/dense-table'
import { UNKNOWN_VALUE } from '@/lib/format/unknown'
import { DURATION_BANDS, type PlannedTripsPanel, type TripAdminError } from '@/lib/trip-reminder/settings'
import { bandName as nameOfBand, countFormat, formatMonth } from './format'
import { ReadFailure } from './ReadFailure'
import { TripNowCredits } from './TripNowCredits'

type Load =
  | { state: 'loading' }
  | { state: 'error'; error: TripAdminError | null }
  | { state: 'ready'; data: PlannedTripsPanel }

const ANSWERS = ['planned', 'now', 'unsure'] as const
const BAND_TOTALS = [...DURATION_BANDS, 'none'] as const
const KNOWN_STATES = ['pending', 'confirmed', 'no_channel', 'undeliverable']

const nicknameOrder = new Intl.Collator('pt-BR', { sensitivity: 'base' })

/**
 * #1375, operator order of 2026-12-01: "cada quem uma linha". A row of the read becomes one line per
 * nickname, or one line with no one when the row has none. Lines go by month, the ones without a
 * month last, then by nickname, the line with no one last within its month.
 */
function onePerNickname<T extends { month: string | null; nicknames: string[] }>(rows: T[]): (T & { who: string | null })[] {
  type Line = T & { who: string | null }
  const month = (row: T) => (formatMonth(row.month) === null ? null : row.month)
  return rows
    .flatMap((row): Line[] => (row.nicknames.length ? row.nicknames.map((who) => ({ ...row, who })) : [{ ...row, who: null }]))
    .sort((a, b) => {
      const ma = month(a)
      const mb = month(b)
      if (ma !== mb) return ma === null ? 1 : mb === null ? -1 : ma < mb ? -1 : 1
      if (a.who === null || b.who === null) return a.who === b.who ? 0 : a.who === null ? 1 : -1
      return nicknameOrder.compare(a.who, b.who)
    })
}

function Who({ who }: { who: string | null }) {
  return <td className={CELL}>{who ?? <span className={DIM}>{UNKNOWN_VALUE}</span>}</td>
}

function Where({ country, city, none }: { country: string | null; city: string | null; none: string }) {
  return (
    <td className={CELL}>
      {country ? (
        <span className="inline-flex flex-wrap items-center gap-x-2">
          <CountryFlag code={country} withName />
          {city ? <span>· {city}</span> : null}
        </span>
      ) : (
        <span className={DIM}>{none}</span>
      )}
    </td>
  )
}

export function TripPanel() {
  return (
    <div className="space-y-8">
      <PlannedTripsCounts />
      <TripNowCredits />
    </div>
  )
}

function PlannedTripsCounts() {
  const t = useTranslations('TripReminder')
  const [load, setLoad] = useState<Load>({ state: 'loading' })

  const fetchPanel = useCallback(async () => {
    try {
      const response = await fetch('/api/admin/trip-reminder/panel', { cache: 'no-store' })
      const envelope = await response.json().catch(() => null)
      if (!response.ok) {
        setLoad({ state: 'error', error: envelope?.error ?? null })
        return
      }
      setLoad({ state: 'ready', data: envelope as PlannedTripsPanel })
    } catch {
      setLoad({ state: 'error', error: null })
    }
  }, [])

  useEffect(() => {
    void fetchPanel()
  }, [fetchPanel])

  if (load.state === 'loading') return <p className={`text-sm ${DIM}`}>{t('loading')}</p>
  if (load.state === 'error') {
    return (
      <ReadFailure
        error={load.error}
        onRetry={() => {
          setLoad({ state: 'loading' })
          void fetchPanel()
        }}
      />
    )
  }

  const { totals, answers, contacts_by_channel: contacts } = load.data
  const trips = onePerNickname(load.data.by_destination_month ?? [])
  const wishes = onePerNickname(load.data.wishes_by_destination ?? [])
  const n = (value: number | undefined) => countFormat.format(Number(value ?? 0))
  const bandName = (band: string | null) => nameOfBand(t, band)

  return (
    <div className="space-y-8">
      <StatCardRow columns={6}>
        <StatCard icon={CalendarClock} label={t('panel.trips')} value={n(totals?.trips)} size="compact" />
        <StatCard icon={CalendarDays} label={t('panel.with_date')} value={n(totals?.with_date)} size="compact" />
        <StatCard icon={MapPin} label={t('panel.with_destination')} value={n(totals?.with_destination)} size="compact" />
        <StatCard icon={Users} label={t('panel.accounts')} value={n(totals?.accounts)} size="compact" />
        <StatCard
          icon={Hourglass}
          label={t('panel.trip_hours_credited')}
          value={n(totals?.trip_hours_credited)}
          subtitle={t('panel.trip_hours_hint')}
          size="compact"
        />
        <StatCard icon={MailX} label={t('panel.email_stopped')} value={n(load.data.email_reminders_stopped)} size="compact" />
      </StatCardRow>

      <section aria-labelledby="trip-answers">
        <h2 id="trip-answers" className="mb-2 text-lg font-bold text-gray-900 dark:text-gray-100">
          {t('panel.answers_heading')}
        </h2>
        <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {ANSWERS.map((answer) => (
            <div key={answer} className="rounded-lg border border-gray-200 bg-white px-3 py-2 dark:border-gray-800 dark:bg-gray-900">
              <dt className={`text-xs ${DIM}`}>{t(`panel.answers.${answer}`)}</dt>
              <dd className="text-xl font-bold tabular-nums text-gray-900 dark:text-gray-100">{n(answers?.[answer])}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-labelledby="trip-bands">
        <h2 id="trip-bands" className="mb-2 text-lg font-bold text-gray-900 dark:text-gray-100">
          {t('panel.by_duration_heading')}
        </h2>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {BAND_TOTALS.map((band) => (
            <div key={band} className="rounded-lg border border-gray-200 bg-white px-3 py-2 dark:border-gray-800 dark:bg-gray-900">
              <dt className={`text-xs ${DIM}`}>{bandName(band)}</dt>
              <dd className="text-xl font-bold tabular-nums text-gray-900 dark:text-gray-100">{n(totals?.by_duration_band?.[band])}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-labelledby="trip-destinations">
        <h2 id="trip-destinations" className="text-lg font-bold text-gray-900 dark:text-gray-100">
          {t('panel.by_destination_heading')}
        </h2>
        <p className={`mb-2 text-sm ${DIM}`}>{t('panel.by_destination_intro')}</p>
        {trips.length ? (
          <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white dark:border-gray-800 dark:bg-gray-900">
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  <th className={HEAD_SOLO}>{t('panel.who')}</th>
                  <th className={HEAD_SOLO}>{t('panel.when')}</th>
                  <th className={HEAD_SOLO}>{t('panel.where')}</th>
                  <th className={HEAD_SOLO}>{t('panel.how_long')}</th>
                </tr>
              </thead>
              <tbody>
                {trips.map((row, index) => (
                  <tr key={`${row.month}-${row.country_code}-${row.city}-${row.duration_band}-${row.who}-${index}`} className="border-t border-gray-100 dark:border-gray-800">
                    <Who who={row.who} />
                    <td className={`${CELL} whitespace-nowrap`}>{formatMonth(row.month) ?? <span className={DIM}>{t('panel.no_date')}</span>}</td>
                    <Where country={row.country_code} city={row.city} none={t('panel.no_destination')} />
                    <td className={CELL}>
                      {row.duration_band === null ? <span className={DIM}>{bandName(null)}</span> : bandName(row.duration_band)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className={`text-sm ${DIM}`}>{t('panel.empty')}</p>
        )}
      </section>

      <section aria-labelledby="trip-wishes">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="trip-wishes" className="text-lg font-bold text-gray-900 dark:text-gray-100">
            {t('panel.wishes_heading')}
          </h2>
          <span className="inline-flex items-center gap-1 text-sm font-semibold tabular-nums text-gray-900 dark:text-gray-100">
            <Heart className="h-4 w-4" aria-hidden="true" />
            {t('panel.wishes')}: {n(totals?.wishes)}
          </span>
        </div>
        <p className={`mb-2 text-sm ${DIM}`}>{t('panel.wishes_intro')}</p>
        {wishes.length ? (
          <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white dark:border-gray-800 dark:bg-gray-900">
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  <th className={HEAD_SOLO}>{t('panel.who')}</th>
                  <th className={HEAD_SOLO}>{t('panel.wishes_month')}</th>
                  <th className={HEAD_SOLO}>{t('panel.where')}</th>
                </tr>
              </thead>
              <tbody>
                {wishes.map((row, index) => (
                  <tr key={`${row.month}-${row.country_code}-${row.city}-${row.who}-${index}`} className="border-t border-gray-100 dark:border-gray-800">
                    <Who who={row.who} />
                    <td className={`${CELL} whitespace-nowrap`}>
                      {formatMonth(row.month) ?? <span className={DIM}>{t('panel.wishes_no_month')}</span>}
                    </td>
                    <Where country={row.country_code} city={row.city} none={t('panel.no_destination')} />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className={`text-sm ${DIM}`}>{t('panel.wishes_empty')}</p>
        )}
      </section>

      <section aria-labelledby="trip-contacts">
        <h2 id="trip-contacts" className="text-lg font-bold text-gray-900 dark:text-gray-100">
          {t('panel.contacts_heading')}
        </h2>
        <p className={`mb-2 text-sm ${DIM}`}>{t('panel.contacts_intro')}</p>
        {contacts?.length ? (
          <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white dark:border-gray-800 dark:bg-gray-900">
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  <th className={HEAD_SOLO}>{t('panel.channel')}</th>
                  <th className={HEAD_SOLO}>{t('panel.state')}</th>
                  <th className={HEAD_SOLO}>{t('panel.stopped')}</th>
                  <th className={HEAD_SOLO_NUM}>{t('panel.contacts')}</th>
                </tr>
              </thead>
              <tbody>
                {contacts.map((row, index) => (
                  <tr key={`${row.channel}-${row.delivery_state}-${row.stopped}-${index}`} className="border-t border-gray-100 dark:border-gray-800">
                    <td className={CELL}>
                      {row.channel ? (t.has(`channels.${row.channel}`) ? t(`channels.${row.channel}`) : row.channel) : t('panel.no_channel_yet')}
                    </td>
                    <td className={CELL}>
                      {KNOWN_STATES.includes(row.delivery_state) ? t(`panel.states.${row.delivery_state}`) : row.delivery_state}
                    </td>
                    <td className={CELL}>{row.stopped ? t('panel.yes') : t('panel.no')}</td>
                    <td className={NUM}>{n(row.contacts)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className={`text-sm ${DIM}`}>{countFormat.format(0)}</p>
        )}
      </section>
    </div>
  )
}
