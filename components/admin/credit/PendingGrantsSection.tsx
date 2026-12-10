'use client'

/**
 * The passes by days and the premium day of one account — the section under the hour grants
 * (#1385; BR-MONETIZACAO-094, BR-MONETIZACAO-095).
 *
 * It reads its own route, apart from the hour ledger, so a failure of one never hides the other:
 * the ledger is hours, this is days, and the two models live side by side. Nothing is computed
 * here (BR-MONETIZACAO-046): the status of each row and whether the premium day is still on offer
 * come from `drive.cms_get_user_pending_grants`, printed as they arrived. A pass bought and not
 * yet used reads `pending` until the first use of the guide starts its count, and the operator
 * needs to see that state to answer "I paid and have no access".
 */

import { useCallback, useEffect, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { CalendarClock } from 'lucide-react'
import { cn } from '@/lib/utils'
import { SECONDARY_ACTION, SECTION_CARD, SECTION_TITLE, TABLE_ROW } from '@/components/ui/page-shell'
import { CELL, DIM, DenseTableScroller, HEAD_SOLO } from '@/components/ui/dense-table'
import { readPendingGrants, type PendingGrant, type PendingGrantsEnvelope } from '@/lib/credit/pending-grants'

export function PendingGrantsSection({ userId }: { userId: string }) {
  const t = useTranslations('Pages.AppUsers.credit.pending')
  const locale = useLocale()
  const [envelope, setEnvelope] = useState<PendingGrantsEnvelope | null>(null)
  const [loading, setLoading] = useState(true)
  const [failure, setFailure] = useState<'forbidden' | 'error' | null>(null)
  // Read once per mount: the "released on" line is about the day, not the second.
  const [now] = useState(() => Date.now())

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const response = await fetch(`/api/admin/users/${userId}/pending-grants`)
      if (!response.ok) {
        setEnvelope(null)
        setFailure(response.status === 403 ? 'forbidden' : 'error')
        return
      }
      const parsed = readPendingGrants(await response.json())
      setEnvelope(parsed)
      setFailure(parsed ? null : 'error')
    } catch {
      setEnvelope(null)
      setFailure('error')
    } finally {
      setLoading(false)
    }
  }, [userId])

  useEffect(() => {
    void load()
  }, [load])

  const when = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' })
  const stamp = (iso: string) => when.format(new Date(iso))

  const premiumDay = envelope?.grants.find((grant) => grant.source === 'premium_day') ?? null
  const passes = (envelope?.grants ?? []).filter((grant) => grant.source === 'day_pass')

  const premiumDayLine = (): string => {
    if (premiumDay?.status === 'revoked') return t('premium_day_revoked')
    if (premiumDay?.activated_at) return t('premium_day_received', { date: stamp(premiumDay.activated_at) })
    if (premiumDay) return t('premium_day_received_no_date')
    return envelope?.premium_day_available ? t('premium_day_available') : t('premium_day_unavailable')
  }

  const statusText = (grant: PendingGrant): string => {
    if (grant.status === 'revoked') return t('status_revoked')
    if (grant.status === 'active') {
      return grant.activated_at ? t('status_active', { date: stamp(grant.activated_at) }) : t('status_active_no_date')
    }
    return t('status_pending')
  }

  return (
    <section className={SECTION_CARD} aria-labelledby="credit-pending-title">
      <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h3 id="credit-pending-title" className={cn(SECTION_TITLE, 'mb-0')}>
          <CalendarClock className="h-4 w-4" aria-hidden="true" />
          {t('title')}
        </h3>
      </header>

      {loading && !envelope && !failure ? (
        <div className="h-6 w-full animate-pulse rounded bg-gray-200 dark:bg-gray-700" />
      ) : failure === 'forbidden' ? (
        <p className="text-sm text-gray-700 dark:text-gray-300">{t('forbidden')}</p>
      ) : failure || !envelope ? (
        <div role="alert" className="space-y-3 text-sm">
          <p className="text-gray-900 dark:text-white">{t('error')}</p>
          <button type="button" onClick={() => void load()} className={SECONDARY_ACTION}>
            {t('retry')}
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-gray-900 dark:text-white">
            <span className="font-semibold">{t('premium_day_label')}</span> · {premiumDayLine()}
          </p>
          {passes.length === 0 ? (
            <p className="py-3 text-sm text-gray-700 dark:text-gray-400">{t('empty')}</p>
          ) : (
            <DenseTableScroller label={t('table_label')} maxHeightClassName="max-h-72">
              <table className="w-full">
                <thead>
                  <tr>
                    <th scope="col" className={HEAD_SOLO}>{t('col_bought')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('col_product')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('col_duration')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('col_status')}</th>
                  </tr>
                </thead>
                <tbody>
                  {passes.map((grant) => (
                    <tr key={grant.id} className={TABLE_ROW}>
                      <td className={cn(CELL, 'whitespace-nowrap')}>{stamp(grant.created_at)}</td>
                      <td className={cn(CELL, 'font-mono text-xs')}>{grant.product_id}</td>
                      <td className={cn(CELL, 'whitespace-nowrap')}>
                        {t('duration_days', { count: grant.duration_days })}
                      </td>
                      <td className={CELL}>
                        <span className="block">{statusText(grant)}</span>
                        {grant.status === 'pending' && new Date(grant.available_from).getTime() > now ? (
                          <span className={cn('block text-xs', DIM)}>
                            {t('available_from', { date: stamp(grant.available_from) })}
                          </span>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DenseTableScroller>
          )}
        </div>
      )}
    </section>
  )
}
