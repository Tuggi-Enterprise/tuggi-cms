'use client'

/**
 * The grants and the usage of one app user, and the two doors that write them — spec §3, §4, §7.
 *
 * Since #977 the panel prints no summary of its own: state, balance and period are the hours row of
 * `AppUserDrawer`, read from `core.dashboard_user_detail`, and that row is the only place the tab
 * says them. What stays here is what only this read has: the ledgers and the grant and revoke.
 *
 * It replaced the *Subscription* block of the user modal, which edited `tier` + date and
 * wrote `drive.profiles` straight through a service-role route. Three things it does
 * that the old block could not:
 *
 * - **Nothing is computed here.** `state`, `balance_minutes` and `ends_at` arrive from
 *   `drive.get_entitlement` through `drive.get_time_credit_ledger`, and the CMS neither
 *   re-implements the `unlimited` → `metered` → `free` order nor re-adds the ledger
 *   (BR-MONETIZACAO-046). A failed read prints "balance not loaded", never `0 min`:
 *   measured zero and unknown zero are different facts (`DS-COMPONENTE-007`).
 * - **During `unlimited` the balance stays on screen, with the label that names why it
 *   is idle** (`DS-COMPONENTE-015`, BR-MONETIZACAO-051), on the drawer's hours row. This
 *   diverges from the app on purpose: there the balance disappears, because the tourist
 *   cannot act on the period. The operator can. One rule, two audiences, opposite results.
 * - **403 is a state, not a failure.** A `viewer` does not pass
 *   `core.is_caller_platform_admin()`, so the read answers 403 and that is expected: it
 *   gets its own sentence, not a red box. For a non-admin the grant and revoke buttons
 *   are absent from the DOM — a disabled control with no explanation is worse than an
 *   absent one in a tool somebody uses all day.
 *
 * The consumption tab is a sequence of sessions and never a trail: no coordinate, no POI,
 * no city, no country, no map. `Quando` is always `consumed_at`, the server's stamp —
 * `client_reported_at` is not on screen, because a device clock is not a source of truth
 * (BR-MONETIZACAO-049) and showing it invites somebody to read it as one.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { History, Hourglass } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import {
  FIELD_HINT, FIELD_INPUT, FIELD_LABEL, SAVE_ACTION, SECONDARY_ACTION, SECTION_CARD, SECTION_TITLE, TABLE_ROW,
} from '@/components/ui/page-shell'
import { CELL, DIM, DenseTableScroller, HEAD_SOLO, ICON_CELL } from '@/components/ui/dense-table'
import { formatDuration } from '@/lib/format/duration'
import { GRANT_SOURCES, missionOf } from '@/lib/credit/entitlement'
import { DialogShell } from './DialogShell'
import { PendingGrantsSection } from './PendingGrantsSection'
import { GrantCreditDialog } from './GrantCreditDialog'
import { creditFailureText, readFailure, type CreditFailure } from './errorText'
import type { LedgerEnvelope, LedgerGrant, LedgerSession } from './types'

const PAGE_SIZE = 50

interface Props {
  userId: string
  /** BR-USUARIO-042: the tourist is a `nickname` here too. The full name never arrives. */
  nickname: string | null
  email: string | null
  isAdmin: boolean
  onChanged?: () => void
}

export function CreditPanel({
  userId,
  nickname,
  email,
  isAdmin,
  onChanged,
}: Props) {
  const t = useTranslations('Pages.AppUsers.credit')

  const [envelope, setEnvelope] = useState<LedgerEnvelope | null>(null)
  const [loading, setLoading] = useState(true)
  const [failure, setFailure] = useState<CreditFailure | null>(null)
  const [grantOpen, setGrantOpen] = useState(false)
  const [revoking, setRevoking] = useState<LedgerGrant | null>(null)
  const [updated, setUpdated] = useState(false)

  const load = useCallback(
    async (limit: number = PAGE_SIZE) => {
      setLoading(true)
      try {
        const response = await fetch(
          `/api/admin/users/${userId}/credit?session_limit=${limit}`
        )
        if (!response.ok) {
          setEnvelope(null)
          setFailure(await readFailure(response))
          return
        }
        setEnvelope(await response.json())
        setFailure(null)
      } catch {
        setEnvelope(null)
        setFailure({ code: 'network' })
      } finally {
        setLoading(false)
      }
    },
    [userId]
  )

  useEffect(() => {
    void load()
  }, [load])

  const markUpdated = () => {
    setUpdated(true)
    window.setTimeout(() => setUpdated(false), 3000)
    void load()
    onChanged?.()
  }

  const sourceLabel = (source: string): string =>
    (GRANT_SOURCES as readonly string[]).includes(source)
      ? t(`grants.source_${source}`)
      : source

  const usageLabel = (session: LedgerSession): string => {
    if (session.blocks_offline === 0) return t('usage.origin_online')
    if (session.blocks_offline_pending > 0) return t('usage.origin_offline')
    return t('usage.origin_reconciled')
  }

  if (loading && !envelope) {
    return (
      <section className={cn(SECTION_CARD, 'space-y-3')}>
        {[0, 1, 2].map((row) => (
          <div key={row} className="h-6 w-full animate-pulse rounded bg-gray-200 dark:bg-gray-700" />
        ))}
      </section>
    )
  }

  if (failure?.code === 'forbidden') {
    return (
      <section className={cn(SECTION_CARD, 'text-sm text-gray-700 dark:text-gray-300')}>
        {t('panel.forbidden')}
      </section>
    )
  }

  return (
    <div className="space-y-6">
      {/* Two sections, one under the other (#1323). They were a second, hand-written tab bar inside
          a record that already has `RecordTabs`; stacked, the grants and the usage read in one
          scroll and the record keeps one set of tabs. */}
      <section className={SECTION_CARD} aria-labelledby="credit-grants-title">
        <header className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <h3 id="credit-grants-title" className={cn(SECTION_TITLE, 'mb-0')}>
            <History className="h-4 w-4" aria-hidden="true" />
            {t('panel.title')}
          </h3>
          <div className="flex items-center gap-3">
            {updated ? (
              <span role="status" className="text-xs font-semibold text-gray-700 dark:text-gray-300">
                {t('panel.updated')}
              </span>
            ) : null}
            {isAdmin ? (
              <button type="button" onClick={() => setGrantOpen(true)} className={SAVE_ACTION}>
                {t('panel.grant_cta')}
              </button>
            ) : null}
          </div>
        </header>

        {!envelope ? (
          <div role="alert" className="space-y-3 text-sm">
            <p className="text-gray-900 dark:text-white">
              {failure ? creditFailureText(t, failure) : t('panel.error')}
            </p>
            <button type="button" onClick={() => void load()} className={SECONDARY_ACTION}>
              {t('panel.retry')}
            </button>
          </div>
        ) : (
          <>
            <GrantSums grants={envelope.grants} sourceLabel={sourceLabel} />
            <GrantsTable
              grants={envelope.grants}
              isAdmin={isAdmin}
              sourceLabel={sourceLabel}
              onRevoke={setRevoking}
            />
          </>
        )}
      </section>

      <PendingGrantsSection userId={userId} />

      {envelope ? (
        <section className={SECTION_CARD} aria-labelledby="credit-usage-title">
          <h3 id="credit-usage-title" className={SECTION_TITLE}>
            <Hourglass className="h-4 w-4" aria-hidden="true" />
            {t('tabs.consumption')}
          </h3>
          <ConsumptionTable
            sessions={envelope.consumption}
            total={envelope.consumption_sessions_total}
            usageLabel={usageLabel}
            onLoadMore={() => void load(envelope.session_limit + PAGE_SIZE)}
          />
        </section>
      ) : null}

      {grantOpen ? (
        <GrantCreditDialog
          targets={[{ userId, nickname, email }]}
          onClose={() => setGrantOpen(false)}
          onGranted={markUpdated}
        />
      ) : null}

      {revoking ? (
        <RevokeDialog
          grant={revoking}
          userId={userId}
          sourceLabel={sourceLabel}
          onClose={() => setRevoking(null)}
          onRevoked={() => {
            setRevoking(null)
            markUpdated()
          }}
        />
      ) : null}
    </div>
  )
}

/**
 * The valid hours granted, summed by `time_credit_grants.source` (#1323): how much of the
 * tourist's hours came from a purchase, the welcome, a mission, the CMS. Read from the ledger this
 * panel already holds, which carries every grant (no page, `docs/contracts/entitlement.md`). It is
 * NOT the balance, which only `drive.get_entitlement` resolves (BR-MONETIZACAO-046): a revoked
 * grant is out of the sum, and a period grant has no hours to add.
 */
function GrantSums({
  grants,
  sourceLabel,
}: {
  grants: LedgerGrant[]
  sourceLabel: (source: string) => string
}) {
  const t = useTranslations('Pages.AppUsers.credit')
  const sums = new Map<string, number>()
  for (const grant of grants) {
    if (grant.grant_type !== 'minutes' || grant.invalidated_at) continue
    sums.set(grant.source, (sums.get(grant.source) ?? 0) + (grant.minutes_granted ?? 0))
  }
  if (sums.size === 0) return null

  return (
    <div className="mb-5">
      <p className={FIELD_LABEL}>{t('grants.sums_title')}</p>
      <ul className="flex flex-wrap gap-2">
        {[...sums.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([source, minutes]) => (
            <li
              key={source}
              className="rounded-xl border border-gray-100 bg-gray-50 px-3 py-2 text-sm dark:border-gray-700/50 dark:bg-gray-900/50"
            >
              <span className="text-gray-700 dark:text-gray-400">{sourceLabel(source)}</span>{' '}
              <strong className="text-gray-900 dark:text-white">{formatDuration(minutes)}</strong>
            </li>
          ))}
      </ul>
    </div>
  )
}

function GrantsTable({
  grants,
  isAdmin,
  sourceLabel,
  onRevoke,
}: {
  grants: LedgerGrant[]
  isAdmin: boolean
  sourceLabel: (source: string) => string
  onRevoke: (grant: LedgerGrant) => void
}) {
  const t = useTranslations('Pages.AppUsers.credit')
  const locale = useLocale()
  // No seconds: a grant is read by the day and the minute (#977).
  const when = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' })

  if (grants.length === 0) {
    return <p className="py-6 text-center text-sm text-gray-700 dark:text-gray-400">{t('grants.empty')}</p>
  }

  const day = (iso: string) => new Date(iso).toLocaleDateString(locale)

  // The dense table of the Value tab (DS-COMPONENTE-081, #1320), with its own scroll at 390 px
  // instead of the whole record's (#1323).
  return (
    <DenseTableScroller label={t('tabs.grants')} maxHeightClassName="max-h-96">
      <table className="w-full">
        <thead>
          <tr>
            <th scope="col" className={HEAD_SOLO}>{t('grants.col_when')}</th>
            <th scope="col" className={HEAD_SOLO}>{t('grants.col_type')}</th>
            <th scope="col" className={HEAD_SOLO}>{t('grants.col_amount')}</th>
            <th scope="col" className={HEAD_SOLO}>{t('grants.col_source')}</th>
            <th scope="col" className={HEAD_SOLO}>{t('grants.col_status')}</th>
            <th scope="col" className={HEAD_SOLO}><span className="sr-only">{t('grants.revoke_cta')}</span></th>
          </tr>
        </thead>
        <tbody>
          {grants.map((grant) => (
            <tr key={grant.id} className={TABLE_ROW}>
              <td className={cn(CELL, 'whitespace-nowrap')}>{when.format(new Date(grant.granted_at))}</td>
              <td className={cn(CELL, 'whitespace-nowrap')}>
                {grant.grant_type === 'minutes' ? t('grants.type_minutes') : t('grants.type_until')}
              </td>
              <td className={cn(CELL, 'whitespace-nowrap')}>
                {grant.grant_type === 'minutes'
                  ? formatDuration(grant.minutes_granted ?? 0)
                  : t('grants.until_value', {
                      date: grant.ends_at ? day(grant.ends_at) : '',
                    })}
              </td>
              {/* Source and who granted it, one column (#977). A self-service port stores NULL
                  on purpose; the line says so in words, never blank, never a dash that reads as
                  missing data. */}
              <td className={cn(CELL, 'min-w-48')}>
                <span className="block">{sourceLabel(grant.source)}</span>
                {/* Which mission paid it: same-instant mission grants read as duplicates without it (#978). */}
                {grant.source === 'mission' && missionOf(grant.source_ref) ? (
                  <span className={cn('block text-xs', DIM)}>{missionOf(grant.source_ref)}</span>
                ) : null}
                <span className={cn('block text-xs', DIM)}>
                  {grant.granted_by_email || t('grants.by_system')}
                </span>
              </td>
              <td className={CELL}>
                {grant.invalidated_at ? (
                  <span title={grant.invalidation_reason ?? undefined}>
                    {t('grants.status_revoked')}
                    {grant.invalidation_reason ? ` · ${grant.invalidation_reason}` : ''}
                  </span>
                ) : (
                  t('grants.status_valid')
                )}
              </td>
              <td className={cn(ICON_CELL, 'text-right')}>
                {isAdmin && !grant.invalidated_at ? (
                  <button type="button" onClick={() => onRevoke(grant)} className={cn(SECONDARY_ACTION, 'whitespace-nowrap')}>
                    {t('grants.revoke_cta')}
                  </button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </DenseTableScroller>
  )
}

function ConsumptionTable({
  sessions,
  total,
  usageLabel,
  onLoadMore,
}: {
  sessions: LedgerSession[]
  total: number
  usageLabel: (session: LedgerSession) => string
  onLoadMore: () => void
}) {
  const t = useTranslations('Pages.AppUsers.credit')
  const locale = useLocale()

  if (sessions.length === 0) {
    return <p className="py-6 text-center text-sm text-gray-700 dark:text-gray-400">{t('usage.empty')}</p>
  }

  return (
    <div className="space-y-3">
      <DenseTableScroller label={t('tabs.consumption')} maxHeightClassName="max-h-96">
        <table className="w-full">
          <thead>
            <tr>
              <th scope="col" className={HEAD_SOLO}>{t('grants.col_when')}</th>
              <th scope="col" className={HEAD_SOLO}>{t('usage.col_session')}</th>
              <th scope="col" className={HEAD_SOLO}>{t('usage.col_blocks')}</th>
              <th scope="col" className={HEAD_SOLO}>{t('usage.col_minutes')}</th>
              <th scope="col" className={HEAD_SOLO}>{t('usage.col_origin')}</th>
            </tr>
          </thead>
          <tbody>
            {sessions.map((session) => (
              <tr key={session.session_id} className={TABLE_ROW}>
                <td className={cn(CELL, 'whitespace-nowrap')}>
                  {new Date(session.first_consumed_at).toLocaleString(locale)} –{' '}
                  {new Date(session.last_consumed_at).toLocaleTimeString(locale)}
                </td>
                {/* Six characters, so two sessions of the same day can be told apart. */}
                <td className={cn(CELL, 'font-mono text-xs')}>…{session.session_id.slice(-6)}</td>
                <td className={CELL}>{session.blocks}</td>
                <td className={cn(CELL, 'whitespace-nowrap')}>{formatDuration(session.minutes)}</td>
                <td className={CELL}>{usageLabel(session)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </DenseTableScroller>
      {sessions.length < total ? (
        <button type="button" onClick={onLoadMore} className={SECONDARY_ACTION}>
          {t('usage.load_more')}
        </button>
      ) : null}
    </div>
  )
}

function RevokeDialog({
  grant,
  userId,
  sourceLabel,
  onClose,
  onRevoked,
}: {
  grant: LedgerGrant
  userId: string
  sourceLabel: (source: string) => string
  onClose: () => void
  onRevoked: () => void
}) {
  const t = useTranslations('Pages.AppUsers.credit')
  const locale = useLocale()
  const cancelRef = useRef<HTMLButtonElement | null>(null)
  const [reason, setReason] = useState('')
  const [failure, setFailure] = useState<CreditFailure | null>(null)
  const [sending, setSending] = useState(false)

  const amount =
    grant.grant_type === 'minutes'
      ? formatDuration(grant.minutes_granted ?? 0)
      : t('grants.until_value', {
          date: grant.ends_at ? new Date(grant.ends_at).toLocaleDateString(locale) : '',
        })

  const submit = async () => {
    if (!reason.trim()) {
      setFailure({ code: 'reason_required' })
      return
    }
    setSending(true)
    try {
      const response = await fetch(`/api/admin/users/${userId}/credit/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grant_id: grant.id, reason: reason.trim() }),
      })
      if (!response.ok) {
        setFailure(await readFailure(response))
        return
      }
      onRevoked()
    } catch {
      setFailure({ code: 'network' })
    } finally {
      setSending(false)
    }
  }

  return (
    <DialogShell
      open
      title={t('revoke.title')}
      onClose={onClose}
      initialFocusRef={cancelRef}
      footer={
        <>
          <button ref={cancelRef} type="button" onClick={onClose} className={SECONDARY_ACTION}>
            {t('form.cancel')}
          </button>
          <Button variant="destructive" disabled={sending} onClick={() => void submit()}>
            {t('revoke.cta')}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-sm text-gray-900 dark:text-white">
        {failure ? (
          <p className="rounded-md border border-destructive/40 bg-destructive/5 p-3">
            {creditFailureText(t, failure)}
          </p>
        ) : null}
        <p>
          {t('revoke.summary', {
            amount,
            source: sourceLabel(grant.source),
            date: new Date(grant.granted_at).toLocaleDateString(locale),
          })}
        </p>
        {/* `minutes_consumed` comes from the RPC, per grant. Without it the operator
            revokes without knowing the size of the effect. */}
        <p>{t('revoke.consumed', { duration: formatDuration(grant.minutes_consumed) })}</p>
        <p className="text-gray-700 dark:text-gray-300">{t('revoke.effect')}</p>
        {grant.grant_type === 'until' ? (
          // Said BEFORE the click instead of arriving as `warning` in the envelope after.
          <p className="text-gray-700 dark:text-gray-300">{t('revoke.until_warning')}</p>
        ) : null}
        <div>
          <label htmlFor="revoke-reason" className={FIELD_LABEL}>
            {t('revoke.reason')}
          </label>
          <textarea
            id="revoke-reason"
            rows={3}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            aria-describedby="revoke-reason-help"
            className={cn(FIELD_INPUT, 'resize-none')}
          />
          <p id="revoke-reason-help" className={FIELD_HINT}>
            {t('revoke.reason_help')}
          </p>
        </div>
      </div>
    </DialogShell>
  )
}
