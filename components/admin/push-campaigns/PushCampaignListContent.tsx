'use client'

/**
 * The list of push campaigns, `/admin/push-campaigns` (#1318, BR-COMUNICACAO-019 12 and 12.k;
 * spec-cms-reguas-de-push-2026-11 §2 and §10.2), full width (padrao-paginas-cms §1.1): a short
 * list in one read and no filter, so no rail.
 *
 * Summary bar with the icon, the `h1`, the total, the description, the audience base and "New
 * campaign"; the volume note and the report link right under it; the dense table in a panel, two
 * bands (scheduled then act), one row per campaign with its status, when it goes out and the sends
 * and opens of the last 7 days. A row opens the campaign in a drawer over the list
 * (`?editId=<id>`, `?mode=new`); keyboard and screen reader use the link of the name. No switch
 * here: on and off live in the drawer, beside the warning of the requested campaigns and the
 * audience volume.
 */

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { useLocale, useTranslations } from 'next-intl'
import { BellRing, Plus, RefreshCw } from 'lucide-react'
import { Link, useRouter } from '@/navigation'
import { cn } from '@/lib/utils'
import { CELL, DIM, DenseTableScroller, HEAD_SOLO, HEAD_SOLO_NUM, NUM, ROW_HEAD } from '@/components/ui/dense-table'
import {
  ERROR_PANEL,
  ICON_BOX,
  PAGE,
  PAGE_COLUMN,
  PANEL,
  PRIMARY_ACTION,
  SECONDARY_ACTION,
  SPINNER,
  STATE_PANEL,
  TAG,
  TOOLBAR,
  TOOLBAR_COUNT,
  TOOLBAR_LABEL,
  TOOLBAR_ROW,
} from '@/components/ui/page-shell'
import {
  OPEN_RATE_MIN_BASE,
  QUIET_FROM_HOUR,
  QUIET_UNTIL_HOUR,
  sortCampaigns,
  type PushCampaignRow,
} from '@/lib/notifications/push-campaigns'
import { campaignName, triggerText, type Translate } from './labels'
import { StatusCell } from './shared'
import { PushCampaignDrawer } from './PushCampaignDrawer'

interface ListAnswer {
  campaigns: PushCampaignRow[]
  base_count: number | null
}

type Load = { state: 'loading' } | { state: 'error'; code?: string } | { state: 'ready'; data: ListAnswer }

const COLUMNS = 5
const LIST_PATH = '/admin/push-campaigns'
/** The band row (spec 10.2): the card title of the report, larger and darker than a column head. */
const BAND =
  'bg-white/95 px-3 pb-2 pt-5 text-left text-xs font-black uppercase tracking-widest text-gray-700 dark:bg-gray-900/95 dark:text-gray-300'
const ROW = 'group cursor-pointer border-t border-gray-100 hover:bg-gray-50 dark:border-gray-800 dark:hover:bg-gray-800/50'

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
  const searchParams = useSearchParams()
  const [load, setLoad] = useState<Load>({ state: 'loading' })
  const [attempt, setAttempt] = useState(0)

  const editId = searchParams.get('editId')
  const drawerOpen = editId !== null || searchParams.get('mode') === 'new'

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
  const total = load.state === 'ready' ? load.data.campaigns.length : null

  const open = useCallback((id: string) => router.replace(`${LIST_PATH}?editId=${encodeURIComponent(id)}`, { scroll: false }), [router])
  const openNew = useCallback(() => router.replace(`${LIST_PATH}?mode=new`, { scroll: false }), [router])
  const close = useCallback(() => router.replace(LIST_PATH, { scroll: false }), [router])
  // The list reloads behind the drawer (status, name), and a new campaign trades mode=new for its id.
  const onSaved = useCallback(
    (id: string) => {
      setAttempt((n) => n + 1)
      if (editId !== id) open(id)
    },
    [editId, open]
  )

  const retry = () => {
    setLoad({ state: 'loading' })
    setAttempt((n) => n + 1)
  }

  const newButton = (extra?: string) => (
    <button type="button" onClick={openNew} className={cn(PRIMARY_ACTION, extra)}>
      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
      {t('list.new')}
    </button>
  )

  const row = (campaign: PushCampaignRow) => {
    const name = campaignName(t, campaign)
    return (
      <tr key={campaign.id} onClick={() => open(campaign.id)} className={ROW}>
        <th
          scope="row"
          className={`${ROW_HEAD} max-w-[170px] whitespace-normal font-normal sm:max-w-none group-hover:bg-gray-50 dark:group-hover:bg-gray-800/50`}
        >
          <span className="flex flex-col items-start gap-1 sm:flex-row sm:items-center sm:gap-2">
            <Link
              href={`${LIST_PATH}?editId=${encodeURIComponent(campaign.id)}`}
              replace
              scroll={false}
              className="text-sm font-bold text-gray-900 hover:text-tuggi-blue dark:text-white"
              onClick={(e) => e.stopPropagation()}
            >
              {name}
            </Link>
            {campaign.is_requested ? (
              <span className={cn(TAG, 'whitespace-nowrap')} title={t('status.requested_hint')}>
                {t('status.requested')}
              </span>
            ) : null}
          </span>
        </th>
        <td className={CELL}>
          <StatusCell row={campaign} t={t} locale={locale} />
        </td>
        <td className={`${CELL} whitespace-nowrap`}>{triggerText(t, locale, campaign)}</td>
        <td className={NUM}>
          <Count value={campaign.sent_7d} t={t} locale={locale} />
        </td>
        <td className={NUM}>
          <OpenedValue sent={campaign.sent_7d} opened={campaign.opened_7d} t={t} locale={locale} />
        </td>
      </tr>
    )
  }

  return (
    <div className={PAGE}>
      {/* Full width (padrao-paginas-cms 1.1): no filter here, so no rail. A div, not a main: the
          layout of the admin group already has the page's main. */}
      <div className={PAGE_COLUMN}>
        <div className={TOOLBAR}>
          <div className={TOOLBAR_ROW}>
            <div className="flex flex-wrap items-center gap-x-8 gap-y-3 pl-2">
              <div className="flex items-center gap-3">
                <div className={ICON_BOX}>
                  <BellRing className="h-5 w-5 text-tuggi-blue" aria-hidden="true" />
                </div>
                <div className="flex flex-col">
                  <h1 className={TOOLBAR_LABEL}>{t('list.title')}</h1>
                  <span className={TOOLBAR_COUNT}>{total ?? ' '}</span>
                </div>
              </div>
              <div className="hidden h-8 w-px bg-gray-200 dark:bg-gray-800 lg:block" aria-hidden="true" />
              <p className="max-w-md text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">{t('list.subtitle')}</p>
              <p className="text-[11px] text-gray-500 dark:text-gray-400" aria-live="polite">
                {base === undefined ? ' ' : base === null ? t('list.base_count_unknown') : t('list.base_count', { count: base })}
              </p>
            </div>
            <div className="pr-2">{newButton()}</div>
          </div>
        </div>

        {/* On top, by the operator's order (2026-11-29, "se quiser colocar algum dado, podemos
            colocar em cima"): the volume note and the report link sit between the bar and the
            table, where spec 10.2 had them under it. Shown with the table and the empty state. */}
        {load.state === 'ready' ? (
          <div className="mb-6 flex flex-col gap-2 px-2 lg:flex-row lg:items-baseline lg:justify-between lg:gap-8">
            <p className="max-w-3xl text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">
              {t('list.volume_note', { from: QUIET_FROM_HOUR, until: QUIET_UNTIL_HOUR })}
            </p>
            <Link
              href="/dashboard/reports/push"
              className="shrink-0 text-sm font-semibold text-primary-800 hover:underline dark:text-tuggi-blue"
            >
              {t('list.report_link')}
            </Link>
          </div>
        ) : null}

        {load.state === 'loading' ? (
          <div role="status" className={`${STATE_PANEL} flex flex-col items-center`}>
            <div className={SPINNER} />
            <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500">{t('page.loading')}</p>
          </div>
        ) : load.state === 'error' ? (
          <div role="alert" className={ERROR_PANEL}>
            <p className="text-sm text-red-800 dark:text-red-300">
              {load.code === 'forbidden' ? t('list.forbidden') : load.code === 'unavailable' ? t('page.unavailable') : t('list.load_failed')}
            </p>
            <button type="button" onClick={retry} className={`${SECONDARY_ACTION} mt-4 inline-flex items-center gap-2`}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              {t('report.retry')}
            </button>
          </div>
        ) : bands && bands.schedule.length + bands.event.length === 0 ? (
          <div className={STATE_PANEL}>
            <div className="mb-4 inline-flex rounded-2xl bg-gray-100 p-4 dark:bg-gray-800">
              <BellRing className="h-8 w-8 text-gray-400" aria-hidden="true" />
            </div>
            <p className="text-gray-500">{t('list.empty')}</p>
            {newButton('mt-6 inline-flex')}
          </div>
        ) : bands ? (
          <section className={`${PANEL} overflow-hidden`}>
            <DenseTableScroller label={t('list.caption')}>
              <table className="w-full border-collapse">
                <caption className="sr-only">{t('list.caption')}</caption>
                <thead>
                  <tr>
                    <th scope="col" className={cn(HEAD_SOLO, 'left-0 z-20')}>{t('list.col_name')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('list.col_status')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('list.col_trigger')}</th>
                    <th scope="col" className={HEAD_SOLO_NUM}>{t('list.col_sent')}</th>
                    <th scope="col" className={HEAD_SOLO_NUM}>{t('list.col_opened')}</th>
                  </tr>
                </thead>
                <tbody>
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
            </DenseTableScroller>
          </section>
        ) : null}
      </div>

      {drawerOpen ? <PushCampaignDrawer id={editId} onClose={close} onSaved={onSaved} /> : null}
    </div>
  )
}
