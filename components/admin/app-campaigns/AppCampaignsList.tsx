'use client'

/**
 * The table of /admin/app-campaigns (#1192), in the order the app shows them (priority, then the
 * newest). The status column is `campaignStatus`, the CMS reading of
 * `drive.in_app_campaign_is_running`; the switch of each row is a PATCH with `is_active` only.
 *
 * Full-width frame (padrao-paginas-cms 1.1): the summary bar with the icon, the `h1`, the total,
 * the description and "New campaign"; the dense table of DS-COMPONENTE-081 in its panel. The row
 * opens the drawer; the name is a button, so the keyboard opens it too.
 */

import { Megaphone, Plus, Power, PowerOff, RefreshCw } from 'lucide-react'
import { useTranslations } from 'next-intl'
import {
  campaignStatus,
  destinationKey,
  parseActionPath,
  type AppCampaign,
  type CampaignStatus,
} from '@/lib/campaigns/app-campaigns'
import { formatCouponGrant } from '@/lib/coupons/grant'
import { UNKNOWN_VALUE } from '@/lib/format/unknown'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { CELL, DIM, DenseTableScroller, HEAD_SOLO, HEAD_SOLO_NUM, NUM, ROW_HEAD } from '@/components/ui/dense-table'
import {
  ERROR_PANEL,
  ICON_BOX,
  PANEL,
  PRIMARY_ACTION,
  SECONDARY_ACTION,
  SPINNER,
  STATE_PANEL,
  STATUS_PILL,
  TOOLBAR,
  TOOLBAR_COUNT,
  TOOLBAR_LABEL,
  TOOLBAR_ROW,
} from '@/components/ui/page-shell'

interface AppCampaignsListProps {
  campaigns: AppCampaign[]
  loading: boolean
  error: string | null
  togglingId: string | null
  onCreate: () => void
  onEdit: (campaign: AppCampaign) => void
  onToggle: (campaign: AppCampaign) => void
  onRetry: () => void
}

/** The state pill of padrao-paginas-cms §0: on, scheduled, out of its window (pending tone), off. */
const STATUS_TONE: Record<CampaignStatus, string> = {
  running: STATUS_PILL.on,
  scheduled: STATUS_PILL.scheduled,
  ended: STATUS_PILL.pending,
  off: STATUS_PILL.off,
}

const ROW = 'group cursor-pointer border-t border-gray-100 hover:bg-gray-50 dark:border-gray-800 dark:hover:bg-gray-800/50'

function formatDateTime(iso: string | null): string | null {
  return iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }) : null
}

export function AppCampaignsList({
  campaigns,
  loading,
  error,
  togglingId,
  onCreate,
  onEdit,
  onToggle,
  onRetry,
}: AppCampaignsListProps) {
  const t = useTranslations('AppCampaigns')
  const tCommon = useTranslations('Common.error')

  const actionText = (c: AppCampaign): string => {
    if (c.action_type === 'partner_gift') return t('actionPartnerGift')
    if (c.action_type === 'redeem_coupon') {
      const coupon = c.coupon
      const label = coupon ? `${coupon.code} · ${formatCouponGrant(coupon, t('form.days'))}` : UNKNOWN_VALUE
      return t('actionGift', { coupon: label })
    }
    const parsed = parseActionPath(c.action_path)
    if (!parsed) return t('destinations.other', { path: c.action_path ?? UNKNOWN_VALUE })
    return t(`destinations.${destinationKey(parsed.destination)}`)
  }

  const newButton = (extra?: string) => (
    <button type="button" onClick={onCreate} className={cn(PRIMARY_ACTION, extra)}>
      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
      {t('newCampaign')}
    </button>
  )

  return (
    <>
      <div className={TOOLBAR}>
        <div className={TOOLBAR_ROW}>
          <div className="flex flex-wrap items-center gap-x-8 gap-y-3 pl-2">
            <div className="flex items-center gap-3">
              <div className={ICON_BOX}>
                <Megaphone className="h-5 w-5 text-tuggi-blue" aria-hidden="true" />
              </div>
              <div className="flex flex-col">
                <h1 className={TOOLBAR_LABEL}>{t('title')}</h1>
                <span className={TOOLBAR_COUNT}>{loading && campaigns.length === 0 ? ' ' : campaigns.length}</span>
              </div>
            </div>
            <div className="hidden h-8 w-px bg-gray-200 dark:bg-gray-800 lg:block" aria-hidden="true" />
            <p className="max-w-md text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">{t('subtitle')}</p>
          </div>
          <div className="pr-2">{newButton()}</div>
        </div>
      </div>

      {/* A failed read or a failed switch; the table stays under it when it has rows. */}
      {error && (
        <div role="alert" className={cn(ERROR_PANEL, 'mb-6')}>
          <p className="text-sm text-red-800 dark:text-red-300">{error}</p>
          <button type="button" onClick={onRetry} className={`${SECONDARY_ACTION} mt-4 inline-flex items-center gap-2`}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            {tCommon('retry')}
          </button>
        </div>
      )}

      {loading && campaigns.length === 0 ? (
        <div role="status" className={`${STATE_PANEL} flex flex-col items-center`}>
          <div className={SPINNER} />
          <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500">{t('loading')}</p>
        </div>
      ) : campaigns.length === 0 ? (
        error ? null : (
          <div className={STATE_PANEL}>
            <div className="mb-4 inline-flex rounded-2xl bg-gray-100 p-4 dark:bg-gray-800">
              <Megaphone className="h-8 w-8 text-gray-500 dark:text-gray-400" aria-hidden="true" />
            </div>
            <p className="text-gray-500 dark:text-gray-400">{t('empty')}</p>
            {newButton('mt-6 inline-flex')}
          </div>
        )
      ) : (
        <section className={`${PANEL} overflow-hidden`}>
          <DenseTableScroller>
            <table className="w-full border-collapse">
              <caption className="sr-only">{t('title')}</caption>
              <thead>
                <tr>
                  <th scope="col" className={cn(HEAD_SOLO, 'left-0 z-20')}>{t('headers.name')}</th>
                  <th scope="col" className={HEAD_SOLO}>{t('headers.format')}</th>
                  <th scope="col" className={HEAD_SOLO}>{t('headers.status')}</th>
                  <th scope="col" className={HEAD_SOLO}>{t('headers.window')}</th>
                  <th scope="col" className={HEAD_SOLO}>{t('headers.countries')}</th>
                  <th scope="col" className={HEAD_SOLO}>{t('headers.action')}</th>
                  <th scope="col" className={HEAD_SOLO_NUM}>{t('headers.priority')}</th>
                  <th scope="col" className={HEAD_SOLO} />
                </tr>
              </thead>
              <tbody>
                {campaigns.map((c) => {
                  const status = campaignStatus(c)
                  return (
                    <tr key={c.id} className={ROW} onClick={() => onEdit(c)} title={t('clickToEdit')}>
                      <th
                        scope="row"
                        className={cn(ROW_HEAD, 'max-w-[200px] whitespace-normal font-normal sm:max-w-none group-hover:bg-gray-50 dark:group-hover:bg-gray-800/50')}
                      >
                        {/* stopPropagation: the row already opens the drawer; one open, not two. */}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            onEdit(c)
                          }}
                          className="text-left text-sm font-bold text-gray-900 hover:text-tuggi-blue dark:text-white"
                        >
                          {c.internal_name}
                        </button>
                        {c.audience === 'partner_referred' ? (
                          <span className={cn('mt-0.5 block text-xs', DIM)}>{t('audiences.partner_referred')}</span>
                        ) : null}
                      </th>
                      <td className={cn(CELL, 'whitespace-nowrap')}>{t(`formats.${c.format}`)}</td>
                      <td className={CELL}>
                        <span className={cn(STATUS_PILL.base, 'whitespace-nowrap', STATUS_TONE[status])}>{t(`status.${status}`)}</span>
                      </td>
                      <td className={cn(CELL, 'whitespace-nowrap text-xs')}>
                        {formatDateTime(c.starts_at) ?? t('noDate')} → {formatDateTime(c.ends_at) ?? t('noDate')}
                      </td>
                      <td className={cn(CELL, 'text-xs')}>{c.countries.length === 0 ? t('allCountries') : c.countries.join(', ')}</td>
                      <td className={CELL}>{actionText(c)}</td>
                      <td className={NUM}>{c.priority}</td>
                      <td className={cn(CELL, 'text-right')}>
                        {/* stopPropagation: the switch must not open the drawer of the row. */}
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation()
                            onToggle(c)
                          }}
                          disabled={togglingId === c.id}
                          className="gap-1 whitespace-nowrap"
                        >
                          {c.is_active ? (
                            <>
                              <PowerOff size={14} aria-hidden="true" /> {t('deactivate')}
                            </>
                          ) : (
                            <>
                              <Power size={14} aria-hidden="true" /> {t('activate')}
                            </>
                          )}
                        </Button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </DenseTableScroller>
        </section>
      )}
    </>
  )
}
