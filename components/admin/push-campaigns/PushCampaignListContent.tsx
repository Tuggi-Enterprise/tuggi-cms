'use client'

/**
 * The list of push campaigns, `/admin/push-campaigns` (#1318, BR-COMUNICACAO-019 12 and 12.k;
 * spec-cms-reguas-de-push-2026-11 §2).
 *
 * Two bands, scheduled then act, one row per campaign with its status, when it goes out and the
 * sends and opens of the last 7 days. The whole row opens the campaign; keyboard and screen reader
 * use the link of the name. No switch here: turning on and off lives on the page, where the warning
 * of the requested campaigns and the audience volume are.
 */

import { Fragment, useEffect, useMemo, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { AlertCircle, BellRing, Loader2, Plus } from 'lucide-react'
import { Link, useRouter } from '@/navigation'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Container } from '@/components/ui/Container'
import { DIM } from '@/components/ui/dense-table'
import { PageHeader } from '@/components/ui/PageHeader'
import {
  LIST_ROW_LINK,
  LIST_TABLE,
  LIST_TBODY,
  LIST_TD,
  LIST_TD_NUM,
  LIST_TH,
  LIST_TH_NUM,
  LIST_THEAD,
  LIST_WRAP,
} from '@/components/ui/list-table'
import {
  OPEN_RATE_MIN_BASE,
  QUIET_FROM_HOUR,
  QUIET_UNTIL_HOUR,
  campaignStatus,
  sortCampaigns,
  todayInSaoPaulo,
  type PushCampaignRow,
} from '@/lib/notifications/push-campaigns'
import { campaignName, shortDay, triggerText, type Translate } from './labels'

interface ListAnswer {
  campaigns: PushCampaignRow[]
  base_count: number | null
}

type Load = { state: 'loading' } | { state: 'error'; code?: string } | { state: 'ready'; data: ListAnswer }

const COLUMNS = 5
/**
 * The band row (spec 9.5): white and in sentence case, so it never reads as a second row of
 * column heads, which sit on `bg-gray-50` in capitals.
 */
const BAND = 'bg-white px-4 pb-2 pt-5 text-left text-sm font-semibold text-gray-900 dark:bg-gray-900 dark:text-white'
/**
 * The name column stays stuck to the left at 390 px, on an opaque background so the cells that
 * scroll under it never show through. No vertical rule after it: in a list it marks no group.
 */
const NAME_CELL = `${LIST_TD} sticky left-0 z-10 bg-white text-left group-hover:bg-gray-50 dark:bg-gray-900 dark:group-hover:bg-gray-800/50`
const NAME_HEAD = `${LIST_TH} sticky left-0 z-10 bg-gray-50 dark:bg-gray-800`

export function StatusCell({ row, t, locale }: { row: Pick<PushCampaignRow, 'is_active' | 'starts_on' | 'ends_on'>; t: Translate; locale: string }) {
  const status = campaignStatus(row, todayInSaoPaulo())
  const dot =
    status.kind === 'on' ? 'bg-green-600' : status.kind === 'starts' ? 'bg-tuggi-blue' : 'bg-gray-400'
  const text =
    status.kind === 'on'
      ? t('status.on')
      : status.kind === 'off'
        ? t('status.off')
        : status.kind === 'starts'
          ? t('status.starts_on', { date: shortDay(locale, status.date) })
          : t('status.ended_on', { date: shortDay(locale, status.date) })
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap ${status.kind === 'on' || status.kind === 'starts' ? 'text-gray-900 dark:text-white' : 'text-gray-600 dark:text-gray-400'}`}>
      <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${dot}`} />
      {text}
    </span>
  )
}

/** Opens with the rate beside it only from the base of 30 sends (DS-COMPONENTE-100); null is "no data". */
export function OpenedValue({ sent, opened, t, locale }: { sent: number | null; opened: number | null; t: Translate; locale: string }) {
  const number = new Intl.NumberFormat(locale)
  if (opened === null || opened === undefined) return <span className={DIM}>{t('list.no_data')}</span>
  const base = sent !== null && sent !== undefined ? t('list.rate_base', { opened: number.format(opened), sent: number.format(sent) }) : undefined
  if (sent !== null && sent !== undefined && sent >= OPEN_RATE_MIN_BASE) {
    return (
      <span title={base}>
        {number.format(opened)} <span className={DIM}>· {Math.round((opened / sent) * 100)} %</span>
      </span>
    )
  }
  return (
    <span title={base} className={opened === 0 ? DIM : undefined}>
      {number.format(opened)}
    </span>
  )
}

function Count({ value, t, locale }: { value: number | null; t: Translate; locale: string }) {
  if (value === null || value === undefined) return <span className={DIM}>{t('list.no_data')}</span>
  return <span className={value === 0 ? DIM : undefined}>{new Intl.NumberFormat(locale).format(value)}</span>
}

export function PushCampaignListContent() {
  const t = useTranslations('Pages.PushCampaigns')
  const locale = useLocale()
  const router = useRouter()
  const [load, setLoad] = useState<Load>({ state: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let alive = true
    fetch('/api/admin/push-campaigns', { cache: 'no-store' })
      .then(async (response) => {
        const body = await response.json().catch(() => null)
        if (!alive) return
        if (!response.ok) setLoad({ state: 'error', code: body?.error?.code })
        else setLoad({ state: 'ready', data: body as ListAnswer })
      })
      .catch(() => alive && setLoad({ state: 'error' }))
    return () => {
      alive = false
    }
  }, [attempt])

  const bands = useMemo(() => {
    if (load.state !== 'ready') return null
    return sortCampaigns(load.data.campaigns, (row) => campaignName(t, row), locale)
  }, [load, t, locale])

  const base = load.state === 'ready' ? load.data.base_count : undefined

  const row = (campaign: PushCampaignRow) => {
    const name = campaignName(t, campaign)
    const href = `/admin/push-campaigns/${campaign.id}`
    return (
      <tr
        key={campaign.id}
        onClick={() => router.push(href)}
        className={`group ${LIST_ROW_LINK}`}
      >
        <th scope="row" className={`${NAME_CELL} max-w-[170px] whitespace-normal font-normal sm:max-w-none`}>
          <span className="flex flex-col items-start gap-1 sm:flex-row sm:items-center sm:gap-2">
            <Link href={href} className="text-sm font-semibold text-gray-900 hover:underline dark:text-white" onClick={(e) => e.stopPropagation()}>
              {name}
            </Link>
            {campaign.is_requested ? (
              <Badge variant="outline" className="whitespace-nowrap font-medium" title={t('status.requested_hint')}>
                {t('status.requested')}
              </Badge>
            ) : null}
          </span>
        </th>
        <td className={LIST_TD}>
          <StatusCell row={campaign} t={t} locale={locale} />
        </td>
        <td className={`${LIST_TD} whitespace-nowrap`}>{triggerText(t, locale, campaign)}</td>
        <td className={LIST_TD_NUM}>
          <Count value={campaign.sent_7d} t={t} locale={locale} />
        </td>
        <td className={LIST_TD_NUM}>
          <OpenedValue sent={campaign.sent_7d} opened={campaign.opened_7d} t={t} locale={locale} />
        </td>
      </tr>
    )
  }

  return (
    <div className="cms-width">
      <Container className="py-8">
        <PageHeader
          icon={BellRing}
          title={t('list.title')}
          description={t('list.subtitle')}
          actions={
            <Button onClick={() => router.push('/admin/push-campaigns/new')} className="w-full sm:w-auto">
              <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
              {t('list.new')}
            </Button>
          }
        >
          <p className={`mt-1 text-xs ${DIM}`} aria-live="polite">
            {base === undefined ? ' ' : base === null ? t('list.base_count_unknown') : t('list.base_count', { count: base })}
          </p>
          <p className={`mt-1 text-xs ${DIM}`}>{t('list.volume_note', { from: QUIET_FROM_HOUR, until: QUIET_UNTIL_HOUR })}</p>
        </PageHeader>

        <div>
          {load.state === 'loading' ? (
            <p className={`flex items-center text-sm ${DIM}`}>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
              {t('page.loading')}
            </p>
          ) : load.state === 'error' ? (
            <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
              <AlertCircle size={16} className="shrink-0" aria-hidden="true" />
              <span>{load.code === 'forbidden' ? t('list.forbidden') : load.code === 'unavailable' ? t('page.unavailable') : t('list.load_failed')}</span>
              <Button variant="outline" size="sm" onClick={() => { setLoad({ state: 'loading' }); setAttempt((n) => n + 1) }}>
                {t('report.retry')}
              </Button>
            </div>
          ) : bands && bands.schedule.length + bands.event.length === 0 ? (
            <p className={`text-sm ${DIM}`}>{t('list.empty')}</p>
          ) : bands ? (
            <div className={LIST_WRAP}>
                <table className={LIST_TABLE}>
                  <caption className="sr-only">{t('list.caption')}</caption>
                  <thead className={LIST_THEAD}>
                    <tr>
                      <th scope="col" className={NAME_HEAD}>{t('list.col_name')}</th>
                      <th scope="col" className={LIST_TH}>{t('list.col_status')}</th>
                      <th scope="col" className={LIST_TH}>{t('list.col_trigger')}</th>
                      <th scope="col" className={LIST_TH_NUM}>{t('list.col_sent')}</th>
                      <th scope="col" className={LIST_TH_NUM}>{t('list.col_opened')}</th>
                    </tr>
                  </thead>
                  <tbody className={LIST_TBODY}>
                    {([['schedule', bands.schedule], ['event', bands.event]] as const).map(([band, rows]) =>
                      rows.length === 0 ? null : (
                        <Fragment key={band}>
                          <tr>
                            <th scope="colgroup" colSpan={COLUMNS} className={BAND}>
                              {band === 'schedule' ? t('list.group_schedule') : t('list.group_event')}
                            </th>
                          </tr>
                          {rows.map(row)}
                        </Fragment>
                      )
                    )}
                  </tbody>
                </table>
            </div>
          ) : null}
        </div>

        <p className="mt-4">
          <Link href="/dashboard/reports/push" className="text-sm font-semibold text-primary-800 hover:underline dark:text-tuggi-blue">
            {t('list.report_link')}
          </Link>
        </p>
      </Container>
    </div>
  )
}
