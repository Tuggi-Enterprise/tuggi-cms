'use client'

/**
 * /admin/creator-activation (#1594, epic #1592): the shadow profile of a creator before the account. Spec
 * `docs/design/spec-ativacao-de-criadores-2026-12.md`, copy `docs/design/copy/ativacao-de-criadores.md`.
 *
 * Full-width list (padrao-paginas-cms 1.1): the bar with the total (removed ones left out), one primary action, and a
 * dense table, newest first. Create, pass to the creator's account and take off the air open a `DialogShell` that
 * never closes on an error. The next step of a new profile is the Portal "as" the creator (the view of #1430/#1484),
 * where the route import and the editor build the `link_only` route. Only the admin opens it (BR-ROTA-013 item 3: the
 * admin builds the route; the database write of the view asks for the admin role too), so an editor with the module
 * creates, transfers and removes but does not see the link. No screen says "private" (BR-ROTA-003 item 5).
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { useFormatter, useTranslations } from 'next-intl'
import { Link } from '@/navigation'
import { Check, ChevronDown, Copy, ExternalLink, Loader2, Plus, RefreshCw, Trash2, User, UserCheck, UserPlus } from 'lucide-react'
import { cn } from '@/lib/utils'
import { DialogShell } from '@/components/admin/credit/DialogShell'
import { CELL, DIM, DenseTableScroller, HEAD_SOLO, HEAD_SOLO_NUM, NUM, ROW_HEAD } from '@/components/ui/dense-table'
import {
  ERROR_PANEL,
  FIELD_ERROR,
  FIELD_HINT,
  FIELD_INPUT,
  FIELD_INPUT_INVALID,
  FIELD_LABEL,
  ICON_BOX,
  PAGE,
  PAGE_COLUMN,
  PANEL,
  PRIMARY_ACTION,
  SAVE_ACTION,
  SECONDARY_ACTION,
  SPINNER,
  STATE_PANEL,
  STATUS_PILL,
  TABLE_ROW,
  TOOLBAR,
  TOOLBAR_COUNT,
  TOOLBAR_LABEL,
  TOOLBAR_ROW,
} from '@/components/ui/page-shell'
import { useCmsUser } from '@/lib/hooks/useCmsUser'
import { MODULES } from '@/lib/modules'
import { screenError, type ActivationError, type ActivationRow, type ActivationState, type TransferCandidate } from '@/lib/creator-activation/creator-activation'

const API = '/api/admin/creator-activations'
const LINK_BUTTON = 'inline-flex min-h-[24px] items-center gap-1 text-sm font-medium text-primary-800 underline underline-offset-4 dark:text-tuggi-blue'
const GHOST = 'inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-800'
const DANGER = 'inline-flex items-center gap-2 px-5 py-2 text-sm font-semibold rounded-xl text-white bg-red-700 hover:bg-red-800 disabled:opacity-50'

const PILL: Record<ActivationState, keyof typeof STATUS_PILL> = {
  created: 'off',
  pending: 'pending',
  live: 'on',
  transferred: 'scheduled',
  removed: 'off',
}

/** The view of the Portal "as" the record's owner (`places-cms.md` §11.1), the same address `PartnershipDetail` uses. */
export const portalViewHref = (clientId: string, kind?: 'route' | 'tips') =>
  `/api/admin/partnerships/portal-view/partner/${clientId}${kind ? `?kind=${kind}` : ''}`

/** A new POI in the CMS (the form takes no name or point from the address; the curator types them). */
export const NEW_POI_HREF = '/pois?new=true'

type Dialog = { kind: 'create' } | { kind: 'transfer'; row: ActivationRow } | { kind: 'remove'; row: ActivationRow } | null

async function send(url: string, init: RequestInit): Promise<{ ok: boolean; body: Record<string, unknown> | null; status: number }> {
  try {
    const res = await fetch(url, { ...init, headers: { 'content-type': 'application/json' }, cache: 'no-store' })
    return { ok: res.ok, status: res.status, body: (await res.json().catch(() => null)) as Record<string, unknown> | null }
  } catch {
    return { ok: false, status: 0, body: null }
  }
}

const errorOf = (status: number, body: Record<string, unknown> | null): ActivationError =>
  status === 429 ? 'rate_limit' : screenError(body?.error)

export function CreatorActivationPageContent() {
  const t = useTranslations('Pages.CreatorActivation')
  const { hasModule, isAdmin, isLoading: userLoading } = useCmsUser()
  const allowed = hasModule(MODULES.CREATOR_ACTIVATION)
  const [rows, setRows] = useState<ActivationRow[]>([])
  const [loading, setLoading] = useState(true)
  const [reloading, setReloading] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [notice, setNotice] = useState('')
  const [dialog, setDialog] = useState<Dialog>(null)
  const [focusId, setFocusId] = useState<string | null>(null)

  const load = useCallback(async (first: boolean) => {
    // the first read starts with `loading` already on; a reload only turns the small spinner on
    if (!first) setReloading(true)
    const res = await send(API, { method: 'GET' })
    if (res.ok && Array.isArray(res.body?.activations)) {
      setRows(res.body!.activations as ActivationRow[])
      setLoadError(false)
    } else setLoadError(true)
    setLoading(false)
    setReloading(false)
  }, [])

  useEffect(() => {
    if (allowed) void load(true)
  }, [allowed, load])

  if (!userLoading && !allowed) {
    return (
      <div className={PAGE}>
        <div className={cn(STATE_PANEL, 'mt-6 flex flex-col items-center gap-4')}>
          <p className="text-sm text-gray-700 dark:text-gray-300">{t('no_access')}</p>
          <Link href="/dashboard" className={SECONDARY_ACTION}>{t('to_dashboard')}</Link>
        </div>
      </div>
    )
  }

  return (
    <>
      <CreatorActivationView
        rows={rows}
        loading={loading || userLoading}
        reloading={reloading}
        error={loadError}
        notice={notice}
        focusId={focusId}
        canOpenPortal={isAdmin}
        onReload={() => void load(false)}
        onNew={() => setDialog({ kind: 'create' })}
        onTransfer={(row) => setDialog({ kind: 'transfer', row })}
        onRemove={(row) => setDialog({ kind: 'remove', row })}
      />
      {dialog?.kind === 'create' && (
        <CreateDialog
          onClose={() => setDialog(null)}
          onCreated={async (created) => {
            setDialog(null)
            // the profile exists either way; a photo that did not come is said, not hidden (copy `error.photo`)
            setNotice(created.photo ? t('create.done', { handle: created.handle }) : t('error.photo'))
            await load(false)
            setFocusId(created.clientId)
          }}
        />
      )}
      {dialog?.kind === 'transfer' && (
        <TransferDialog
          row={dialog.row}
          onClose={() => setDialog(null)}
          onDone={async (account) => {
            setDialog(null)
            setNotice(t('transfer.done', { handle: dialog.row.handle ?? '', account }))
            await load(false)
          }}
        />
      )}
      {dialog?.kind === 'remove' && (
        <RemoveDialog
          row={dialog.row}
          onClose={() => setDialog(null)}
          onDone={async () => {
            setDialog(null)
            setNotice(t('remove.done', { handle: dialog.row.handle ?? '' }))
            await load(false)
          }}
        />
      )}
    </>
  )
}

export interface ViewProps {
  rows: ActivationRow[]
  loading: boolean
  reloading: boolean
  error: boolean
  notice: string
  focusId: string | null
  /** The view "as" the creator is the admin's alone (`places-cms.md` §11.5). */
  canOpenPortal: boolean
  onReload: () => void
  onNew: () => void
  onTransfer: (row: ActivationRow) => void
  onRemove: (row: ActivationRow) => void
}

/** The page without its data: the bar, the states and the table. The capture of the spec mounts this alone. */
export function CreatorActivationView({ rows, loading, reloading, error, notice, focusId, canOpenPortal, onReload, onNew, onTransfer, onRemove }: ViewProps) {
  const t = useTranslations('Pages.CreatorActivation')
  const visible = rows.filter((r) => r.state !== 'removed').length
  const live = rows.filter((r) => r.state === 'live').length
  const pending = rows.filter((r) => r.state === 'pending').length

  return (
    <div className={PAGE}>
      <div className={PAGE_COLUMN}>
        <div className={cn(TOOLBAR, 'mb-4')}>
          <div className={TOOLBAR_ROW}>
            <div className="flex flex-wrap items-center gap-x-8 gap-y-3 pl-2">
              <div className="flex items-center gap-3">
                <div className={ICON_BOX}>
                  <UserPlus className="h-5 w-5 text-tuggi-blue" aria-hidden="true" />
                </div>
                <div className="flex flex-col">
                  <h1 className={TOOLBAR_LABEL}>{t('title')}</h1>
                  <span className={cn(TOOLBAR_COUNT, 'flex items-center gap-2')}>
                    {loading || error ? ' ' : visible}
                    {reloading && <Loader2 className="h-4 w-4 animate-spin text-tuggi-blue" aria-hidden="true" />}
                  </span>
                </div>
              </div>
              <div className="hidden h-8 w-px bg-gray-200 dark:bg-gray-800 lg:block" aria-hidden="true" />
              <p className="max-w-md text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">{t('intro')}</p>
              {!loading && !error && rows.length > 0 && (
                <p className="text-[11px] text-gray-600 dark:text-gray-400">{t('facts', { live, pending })}</p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3 pr-2">
              <button type="button" onClick={onReload} className={cn(SECONDARY_ACTION, 'inline-flex items-center gap-2')}>
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                {t('reload')}
              </button>
              <button type="button" onClick={onNew} className={PRIMARY_ACTION}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                {t('new')}
              </button>
            </div>
          </div>
        </div>

        <p aria-live="polite" className="sr-only">{notice}</p>
        {notice && <p className="mb-3 text-sm text-gray-700 dark:text-gray-300">{notice}</p>}
        <p className="mb-3 text-xs text-gray-600 dark:text-gray-400">{t('tips_note')}</p>

        {loading ? (
          <div role="status" className={cn(STATE_PANEL, 'flex flex-col items-center')}>
            <div className={SPINNER} />
            <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500">{t('loading')}</p>
          </div>
        ) : error ? (
          <div role="alert" className={cn(ERROR_PANEL, 'flex flex-wrap items-center justify-between gap-3')}>
            <p className="text-sm text-red-800 dark:text-red-300">{t('load_error')}</p>
            <button type="button" onClick={onReload} className={cn(SECONDARY_ACTION, 'inline-flex items-center gap-2')}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              {t('retry')}
            </button>
          </div>
        ) : rows.length === 0 ? (
          <div className={cn(STATE_PANEL, 'flex flex-col items-center gap-4')}>
            <div className="rounded-2xl bg-gray-100 p-4 dark:bg-gray-800">
              <UserPlus className="h-6 w-6 text-gray-500 dark:text-gray-400" aria-hidden="true" />
            </div>
            <p className="text-sm text-gray-700 dark:text-gray-300">{t('empty')}</p>
            <button type="button" onClick={onNew} className={PRIMARY_ACTION}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t('new')}
            </button>
          </div>
        ) : (
          <div className={cn(PANEL, 'overflow-hidden')}>
            <DenseTableScroller>
              <table className="w-full border-collapse">
                <thead>
                  <tr>
                    <th scope="col" className={cn(HEAD_SOLO, 'left-0 z-20')}>{t('columns.creator')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('columns.state')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('columns.link')}</th>
                    <th scope="col" className={HEAD_SOLO_NUM}>{t('columns.opens')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('columns.coverage')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('columns.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <ActivationTableRow key={row.clientId} row={row} focused={row.clientId === focusId} canOpenPortal={canOpenPortal} onTransfer={onTransfer} onRemove={onRemove} />
                  ))}
                </tbody>
              </table>
            </DenseTableScroller>
          </div>
        )}
      </div>
    </div>
  )
}

function ActivationTableRow({ row, focused, canOpenPortal, onTransfer, onRemove }: {
  row: ActivationRow
  focused: boolean
  canOpenPortal: boolean
  onTransfer: (row: ActivationRow) => void
  onRemove: (row: ActivationRow) => void
}) {
  const t = useTranslations('Pages.CreatorActivation')
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const ref = useRef<HTMLTableRowElement | null>(null)
  const handle = row.handle ?? ''

  useEffect(() => {
    if (focused) {
      ref.current?.scrollIntoView({ block: 'center' })
      ref.current?.focus()
    }
  }, [focused])

  const copy = async () => {
    if (!row.link) return
    try {
      await navigator.clipboard.writeText(row.link)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch { /* the link stays visible to copy by hand */ }
  }

  const coverage = row.coverage
  const actionable = row.state !== 'transferred' && row.state !== 'removed'
  const detailId = `missing-${row.clientId}`

  return (
    <>
      <tr ref={ref} tabIndex={focused ? -1 : undefined} className={cn(TABLE_ROW, focused && 'bg-tuggi-blue/5')}>
        <th scope="row" className={ROW_HEAD}>
          <div className="flex items-center gap-3">
            {row.photoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={row.photoUrl} alt="" className="h-10 w-10 rounded-full object-cover" />
            ) : (
              <span className="flex h-10 w-10 items-center justify-center rounded-full bg-gray-100 dark:bg-gray-800">
                <User className="h-5 w-5 text-gray-500 dark:text-gray-400" aria-hidden="true" />
              </span>
            )}
            <span className="flex flex-col text-left">
              <span className="font-bold text-gray-900 dark:text-white">@{handle}</span>
              {row.platform && <span className={cn(DIM, 'text-xs font-normal')}>{t(`row.platform.${row.platform}`)}</span>}
            </span>
          </div>
        </th>
        <td className={CELL}>
          <span className={cn(STATUS_PILL.base, STATUS_PILL[PILL[row.state]], 'whitespace-nowrap')}>{t(`state.${row.state}`)}</span>
        </td>
        <td className={cn(CELL, 'max-w-[18rem]')}>
          {row.state === 'removed' ? null : row.state === 'transferred' ? (
            <span className={cn(DIM, 'text-xs')}>{row.account ?? t('no_data')}</span>
          ) : row.link ? (
            <span className="flex items-center gap-2">
              <span className={cn(DIM, 'truncate text-xs')}>{row.link.replace(/^https:\/\//, '')}</span>
              <button type="button" onClick={() => void copy()} aria-label={t('row.copy_link')} className={GHOST}>
                {copied ? <Check className="h-4 w-4 text-green-700" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
              </button>
              <span aria-live="polite" className="sr-only">{copied ? t('row.link_copied') : ''}</span>
            </span>
          ) : (
            <span className={cn(DIM, 'text-xs')}>{t('row.no_link')}</span>
          )}
        </td>
        <td className={NUM}>
          {row.opens === null ? <span className={cn(DIM, 'text-xs')}>{t('no_data')}</span> : row.opens}
        </td>
        <td className={cn(CELL, 'min-w-[14rem]')}>
          {row.state === 'removed' ? null : !row.routeId ? (
            <span className={cn(DIM, 'text-xs')}>{t('row.no_route')}</span>
          ) : !coverage ? (
            <span className={cn(DIM, 'text-xs')}>{t('no_data')}</span>
          ) : coverage.total === 0 ? (
            <span className={cn(DIM, 'text-xs')}>{t('row.coverage_none')}</span>
          ) : coverage.covered === coverage.total ? (
            <span className="text-xs">{t('row.coverage_complete')}</span>
          ) : (
            <button type="button" aria-expanded={open} aria-controls={detailId} onClick={() => setOpen(!open)} className="flex w-full flex-col gap-1 text-left">
              <span className="flex items-center gap-1 text-xs">
                {t('row.coverage', { covered: coverage.covered, total: coverage.total })}
                <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', open && 'rotate-180')} aria-hidden="true" />
              </span>
              <span className="h-1.5 w-full rounded-full bg-gray-50 dark:bg-gray-800" aria-hidden="true">
                <span className="block h-1.5 rounded-full bg-tuggi-blue" style={{ width: `${Math.round((coverage.covered / coverage.total) * 100)}%` }} />
              </span>
            </button>
          )}
        </td>
        <td className={CELL}>
          {actionable && (
            <div className="flex flex-wrap items-center gap-2">
              {canOpenPortal && (
                <>
                  {/* #1612, spec 1609 decision 20: the two builds in sight. The kind marks the question of the Portal
                      ("dicas ou roteiro?") and is ignored until the Portal reads it. W5: ligar ao Portal. */}
                  <a href={portalViewHref(row.clientId, 'route')} target="_blank" rel="noopener" className={row.state === 'created' ? cn(SECONDARY_ACTION, 'inline-flex items-center gap-1') : GHOST} aria-label={t('row.build_route_for', { handle })}>
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    {t('row.build_route')}
                  </a>
                  <a href={portalViewHref(row.clientId, 'tips')} target="_blank" rel="noopener" className={row.state === 'created' ? cn(SECONDARY_ACTION, 'inline-flex items-center gap-1') : GHOST} aria-label={t('row.build_tips_for', { handle })}>
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    {t('row.build_tips')}
                  </a>
                </>
              )}
              {(row.state === 'live' || row.state === 'pending') && (
                <button type="button" onClick={() => onTransfer(row)} className={GHOST}>
                  <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  {t('transfer.action')}
                </button>
              )}
              <button type="button" onClick={() => onRemove(row)} className={cn(GHOST, 'text-red-700 dark:text-red-400')}>
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                {t('remove.action')}
              </button>
            </div>
          )}
        </td>
      </tr>
      {open && coverage && coverage.missing.length > 0 && (
        <tr id={detailId} className="bg-gray-50/60 dark:bg-gray-900/60">
          <td colSpan={6} className="px-6 py-3">
            <p className="mb-2 text-[10px] font-bold uppercase tracking-widest text-gray-500 dark:text-gray-400">{t('row.missing_title')}</p>
            <ul className="space-y-1">
              {coverage.missing.map((stop) => (
                <li key={stop.order} className="flex items-center gap-3 text-sm text-gray-800 dark:text-gray-200">
                  <span className={cn(DIM, 'w-6 text-right tabular-nums')}>{stop.order}</span>
                  <span className="min-w-0 flex-1 truncate">{stop.title ?? t('no_data')}</span>
                  <a href={NEW_POI_HREF} target="_blank" rel="noopener" className={LINK_BUTTON}>
                    {t('row.create_poi')}
                  </a>
                </li>
              ))}
            </ul>
          </td>
        </tr>
      )}
    </>
  )
}

function DialogError({ message }: { message: string }) {
  return (
    <div role="alert" className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
      {message}
    </div>
  )
}

interface Created {
  clientId: string
  handle: string
  photo: boolean
}

function CreateDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (created: Created) => Promise<void> }) {
  const t = useTranslations('Pages.CreatorActivation')
  const [link, setLink] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ActivationError | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const submit = async () => {
    setBusy(true)
    setError(null)
    const res = await send(API, { method: 'POST', body: JSON.stringify({ link }) })
    setBusy(false)
    if (!res.ok) {
      setError(errorOf(res.status, res.body))
      return
    }
    const created = res.body?.activation as Partial<Created> | undefined
    await onCreated({ clientId: String(created?.clientId ?? ''), handle: String(created?.handle ?? ''), photo: created?.photo !== false })
  }

  return (
    <DialogShell
      open
      title={t('create.title')}
      busy={busy}
      onClose={onClose}
      initialFocusRef={inputRef}
      footer={
        <div className="flex justify-end gap-3">
          <button type="button" onClick={onClose} disabled={busy} className={SECONDARY_ACTION}>{t('cancel')}</button>
          <button type="button" onClick={() => void submit()} disabled={busy || !link.trim()} className={SAVE_ACTION}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {busy ? t('create.submitting') : error ? t('create.retry') : t('create.submit')}
          </button>
        </div>
      }
    >
      {error && <DialogError message={t(`error.${error}`)} />}
      <label htmlFor="activation-link" className={FIELD_LABEL}>{t('create.label')}</label>
      <input
        id="activation-link"
        ref={inputRef}
        type="url"
        value={link}
        onChange={(e) => setLink(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && link.trim() && !busy) void submit() }}
        placeholder={t('create.placeholder')}
        aria-invalid={error === 'invalid_link' || undefined}
        aria-describedby="activation-link-hint"
        className={cn(FIELD_INPUT, error === 'invalid_link' && FIELD_INPUT_INVALID)}
        disabled={busy}
      />
      <p id="activation-link-hint" className={FIELD_HINT}>{t('create.hint')}</p>
    </DialogShell>
  )
}

/**
 * Two steps (#1594): the admin types the e-mail or @, the CMS shows whose account it is (nickname, e-mail masked,
 * creation date, the networks of its profile), and only the confirmation moves anything, by the id the find
 * answered. An account whose network @ is not the activation's shows the warning and the button says so.
 */
function TransferDialog({ row, onClose, onDone }: { row: ActivationRow; onClose: () => void; onDone: (account: string) => Promise<void> }) {
  const t = useTranslations('Pages.CreatorActivation')
  const format = useFormatter()
  const [account, setAccount] = useState('')
  const [candidate, setCandidate] = useState<TransferCandidate | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ActivationError | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const fieldError = error === 'account_not_found' || error === 'account_has_creator' || error === 'account_unconfirmed'
  const url = `${API}/${row.clientId}/transfer`
  const label = candidate ? candidate.email ?? (candidate.nickname ? `@${candidate.nickname}` : '') : ''

  const find = async () => {
    setBusy(true)
    setError(null)
    const res = await send(url, { method: 'POST', body: JSON.stringify({ account }) })
    setBusy(false)
    const found = res.body?.candidate as TransferCandidate | undefined
    if (!res.ok || !found) {
      setError(errorOf(res.status, res.body))
      return
    }
    setCandidate(found)
  }

  const confirm = async () => {
    if (!candidate) return
    setBusy(true)
    setError(null)
    const res = await send(url, { method: 'POST', body: JSON.stringify({ userId: candidate.userId, acknowledgeMismatch: !candidate.handleMatches }) })
    setBusy(false)
    if (!res.ok) {
      setError(errorOf(res.status, res.body))
      return
    }
    await onDone(typeof res.body?.account === 'string' ? res.body.account : label)
  }

  const primary = candidate
    ? { run: confirm, text: busy ? t('transfer.working') : error ? t('retry') : candidate.handleMatches ? t('transfer.confirm') : t('transfer.confirm_anyway') }
    : { run: find, text: busy ? t('transfer.finding') : error && !fieldError ? t('retry') : t('transfer.find') }

  return (
    <DialogShell
      open
      title={t('transfer.title', { handle: row.handle ?? '' })}
      busy={busy}
      onClose={onClose}
      initialFocusRef={inputRef}
      footer={
        <div className="flex justify-end gap-3">
          <button type="button" onClick={onClose} disabled={busy} className={SECONDARY_ACTION}>{t('cancel')}</button>
          <button type="button" onClick={() => void primary.run()} disabled={busy || (!candidate && !account.trim())} className={SAVE_ACTION}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {primary.text}
          </button>
        </div>
      }
    >
      {error && (!fieldError || candidate) && <DialogError message={t(`error.${error}`)} />}
      {!candidate ? (
        <>
          <label htmlFor="activation-account" className={FIELD_LABEL}>{t('transfer.label')}</label>
          <input
            id="activation-account"
            ref={inputRef}
            value={account}
            onChange={(e) => setAccount(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && account.trim() && !busy) void find() }}
            placeholder={t('transfer.placeholder')}
            aria-invalid={fieldError || undefined}
            aria-describedby="activation-account-hint activation-account-error"
            className={cn(FIELD_INPUT, fieldError && FIELD_INPUT_INVALID)}
            disabled={busy}
          />
          {fieldError && <p id="activation-account-error" className={FIELD_ERROR}>{t(`error.${error}`)}</p>}
          <p id="activation-account-hint" className={FIELD_HINT}>{t('transfer.hint')}</p>
        </>
      ) : (
        <>
          <p className={FIELD_LABEL}>{t('transfer.found_title')}</p>
          <dl className="mt-2 space-y-1 rounded-xl border border-gray-200 px-4 py-3 text-sm text-gray-800 dark:border-gray-800 dark:text-gray-200">
            {candidate.nickname && <div className="font-semibold">@{candidate.nickname}</div>}
            {candidate.email && <div>{candidate.email}</div>}
            {candidate.createdAt && (
              <div className={DIM}>{t('transfer.created_at', { date: format.dateTime(new Date(candidate.createdAt), { dateStyle: 'medium' }) })}</div>
            )}
            {candidate.instagram || candidate.tiktok ? (
              <div className={DIM}>
                {[candidate.instagram && `${t('row.platform.instagram')} @${candidate.instagram.replace(/^@/, '')}`, candidate.tiktok && `${t('row.platform.tiktok')} @${candidate.tiktok.replace(/^@/, '')}`].filter(Boolean).join(' · ')}
              </div>
            ) : (
              <div className={DIM}>{t('transfer.no_networks')}</div>
            )}
          </dl>
          {!candidate.handleMatches && (
            <p role="alert" className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
              {t('transfer.mismatch', { handle: row.handle ?? '' })}
            </p>
          )}
          <p className="mt-4 text-sm text-gray-700 dark:text-gray-300">{t('transfer.confirm_body', { account: label })}</p>
          <button type="button" onClick={() => { setCandidate(null); setError(null) }} disabled={busy} className={cn(LINK_BUTTON, 'mt-3')}>
            {t('transfer.other')}
          </button>
        </>
      )}
    </DialogShell>
  )
}

function RemoveDialog({ row, onClose, onDone }: { row: ActivationRow; onClose: () => void; onDone: () => Promise<void> }) {
  const t = useTranslations('Pages.CreatorActivation')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ActivationError | null>(null)
  const cancelRef = useRef<HTMLButtonElement | null>(null)

  const submit = async () => {
    setBusy(true)
    setError(null)
    const res = await send(`${API}/${row.clientId}`, { method: 'DELETE' })
    setBusy(false)
    if (!res.ok) {
      setError(errorOf(res.status, res.body))
      return
    }
    await onDone()
  }

  return (
    <DialogShell
      open
      title={t('remove.confirm_title', { handle: row.handle ?? '' })}
      busy={busy}
      onClose={onClose}
      initialFocusRef={cancelRef}
      footer={
        <div className="flex justify-end gap-3">
          <button ref={cancelRef} type="button" onClick={onClose} disabled={busy} className={SECONDARY_ACTION}>{t('cancel')}</button>
          <button type="button" onClick={() => void submit()} disabled={busy} className={DANGER}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {busy ? t('remove.working') : error ? t('retry') : t('remove.confirm')}
          </button>
        </div>
      }
    >
      {error && <DialogError message={t(`error.${error}`)} />}
      <p className="text-sm text-gray-700 dark:text-gray-300">{t('remove.confirm_body')}</p>
    </DialogShell>
  )
}
