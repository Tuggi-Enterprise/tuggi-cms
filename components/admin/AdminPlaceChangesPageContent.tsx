'use client'

/**
 * Client-side content of /admin/clients/changes (#922, BR-B2B-061 item 2; contract
 * `docs/contracts/portal-fotos-e-texto.md` §5): the photo and text changes partners sent through
 * the portal, each with what is on the air and the proposal side by side, Approve, and Refuse with
 * a short reason the partner reads. A queue (padrao-paginas-cms 1.1, line 7): full width, the
 * total of the bar is the pending changes, one card per change with its decision.
 *
 * A decided card leaves the list only after the server answered; a failed approval keeps the card
 * and its button, because approving again is how every step of the approval is retried.
 */

import { Suspense, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { Images } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { cn } from '@/lib/utils'
import {
  CARD,
  ERROR_PANEL,
  FIELD_ERROR,
  FIELD_INPUT,
  FIELD_INPUT_INVALID,
  FIELD_LABEL,
  ICON_BOX,
  PAGE,
  PAGE_COLUMN,
  SECONDARY_ACTION,
  SPINNER,
  STATE_PANEL,
  TAG,
  TOOLBAR,
  TOOLBAR_COUNT,
  TOOLBAR_LABEL,
  TOOLBAR_ROW,
} from '@/components/ui/page-shell'
import { useCmsUser } from '@/lib/hooks/useCmsUser'
import { formatDate } from '@/lib/contract/snapshot'
import { PLACE_CHANGE_NOTE_MAX, type PlaceChange } from '@/lib/partnerships/place-changes'

type Decision = { decision: 'approved' } | { decision: 'rejected'; note: string }

/** What the card shows after the server answered: done (the card goes), or the error, kept. */
type CardState = { busy: boolean; error: string | null }

export interface PlaceChangesViewProps {
  rows: PlaceChange[]
  loading: boolean
  error: string | null
  unavailable: boolean
  notice: string | null
  cards: Record<string, CardState>
  onDecide: (row: PlaceChange, d: Decision) => void
}

/** The queue, without fetching or routing. */
export function PlaceChangesView({ rows, loading, error, unavailable, notice, cards, onDecide }: PlaceChangesViewProps) {
  const t = useTranslations('Clients.placeChanges')
  return (
    <>
      {error && (
        <div role="alert" className={cn(ERROR_PANEL, 'mb-6')}>
          <p className="text-sm text-red-800 dark:text-red-300">{error}</p>
        </div>
      )}
      {notice && (
        <p
          role="status"
          className="mb-6 rounded-xl border border-green-200 bg-green-50 p-3 text-sm text-green-800 dark:border-green-800 dark:bg-green-900/20 dark:text-green-300"
        >
          {notice}
        </p>
      )}
      {loading ? (
        <div role="status" className={`${STATE_PANEL} flex flex-col items-center`}>
          <div className={SPINNER} />
          <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500">{t('loading')}</p>
        </div>
      ) : rows.length === 0 ? (
        error ? null : (
          <div className={STATE_PANEL}>
            <div className="mb-4 inline-flex rounded-2xl bg-gray-100 p-4 dark:bg-gray-800">
              <Images className="h-8 w-8 text-gray-500 dark:text-gray-400" aria-hidden="true" />
            </div>
            <p className="text-gray-500 dark:text-gray-400">{unavailable ? t('unavailable') : t('empty')}</p>
          </div>
        )
      ) : (
        <ul className="m-0 flex list-none flex-col gap-4 p-0">
          {rows.map((r) => (
            <ChangeCard key={r.requestId} row={r} state={cards[r.requestId] ?? { busy: false, error: null }} onDecide={onDecide} />
          ))}
        </ul>
      )}
    </>
  )
}

function ChangeCard({ row, state, onDecide }: { row: PlaceChange; state: CardState; onDecide: (row: PlaceChange, d: Decision) => void }) {
  const t = useTranslations('Clients.placeChanges')
  const [refusing, setRefusing] = useState(false)
  const [note, setNote] = useState('')
  const [noteMissing, setNoteMissing] = useState(false)
  const label = row.kind === 'text' ? t('text') : row.slot === 0 ? t('facade') : t('photo', { n: (row.slot ?? 0) + 1 })
  const noteId = `note-${row.requestId}`

  const refuse = () => {
    if (!note.trim()) return setNoteMissing(true)
    onDecide(row, { decision: 'rejected', note: note.trim() })
  }

  return (
    <li data-change={row.requestId} className={cn(CARD, 'p-5')}>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-2">
          <h2 className="text-base font-bold text-gray-900 dark:text-white">{row.placeName ?? '—'}</h2>
          {row.city && <span className="text-sm text-gray-500 dark:text-gray-400">{row.city}</span>}
          <span className={TAG}>{label}</span>
        </div>
        {row.requestedAt && <span className="text-xs text-gray-500 dark:text-gray-400">{t('requestedAt', { date: formatDate(row.requestedAt) })}</span>}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Side title={t('live')}>
          {row.kind === 'photo' ? <Photo src={row.currentValue} alt={`${label}, ${t('live')}`} empty={t('nothingLive')} /> : <Text value={row.currentValue} empty={t('nothingLive')} />}
        </Side>
        <Side title={t('proposed')} accent>
          {row.kind === 'photo' ? <Photo src={row.photoUrl} alt={`${label}, ${t('proposed')}`} empty="—" /> : <Text value={row.proposedText} empty="—" />}
        </Side>
      </div>
      {row.kind === 'text' && <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">{t('textNote')}</p>}

      {refusing && (
        <div className="mt-4 flex flex-col gap-1.5">
          <label htmlFor={noteId} className={FIELD_LABEL}>
            {t('noteLabel')}
          </label>
          <textarea
            id={noteId}
            autoFocus
            rows={2}
            maxLength={PLACE_CHANGE_NOTE_MAX}
            value={note}
            placeholder={t('notePlaceholder')}
            aria-invalid={noteMissing || undefined}
            aria-describedby={noteMissing ? `${noteId}-error` : undefined}
            onChange={(e) => {
              setNote(e.target.value)
              setNoteMissing(false)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setRefusing(false)
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) refuse()
            }}
            className={cn(FIELD_INPUT, 'resize-none text-sm', noteMissing && FIELD_INPUT_INVALID)}
          />
          {noteMissing && (
            <span id={`${noteId}-error`} className={FIELD_ERROR}>
              {t('errors.note_required')}
            </span>
          )}
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {refusing ? (
          <>
            <button
              type="button"
              disabled={state.busy}
              onClick={refuse}
              className="rounded-xl bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50"
            >
              {t('refuseConfirm')}
            </button>
            <button
              type="button"
              disabled={state.busy}
              onClick={() => setRefusing(false)}
              className="rounded-xl px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-800"
            >
              {t('cancel')}
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              disabled={state.busy}
              aria-busy={state.busy || undefined}
              onClick={() => onDecide(row, { decision: 'approved' })}
              className="rounded-xl bg-green-700 px-4 py-2 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-50"
            >
              {state.busy ? t('approving') : t('approve')}
            </button>
            <button
              type="button"
              disabled={state.busy}
              onClick={() => setRefusing(true)}
              className={cn(SECONDARY_ACTION, 'disabled:opacity-50')}
            >
              {t('refuse')}
            </button>
          </>
        )}
        {state.error && (
          <span role="alert" className="text-sm text-red-700 dark:text-red-400">
            {state.error}
          </span>
        )}
      </div>
    </li>
  )
}

function Side({ title, accent, children }: { title: string; accent?: boolean; children: React.ReactNode }) {
  return (
    <section
      className={cn(
        'flex flex-col gap-2 rounded-2xl p-3',
        accent ? 'bg-tuggi-blue/5 ring-1 ring-tuggi-blue/20 dark:bg-tuggi-blue/10' : 'bg-gray-50 dark:bg-gray-800/50'
      )}
    >
      <h3 className="text-[10px] font-bold uppercase tracking-widest text-gray-600 dark:text-gray-400">{title}</h3>
      {children}
    </section>
  )
}

function Photo({ src, alt, empty }: { src: string | null; alt: string; empty: string }) {
  if (!src) return <span className="flex aspect-[4/3] w-full max-w-[320px] items-center justify-center rounded-xl bg-gray-100 text-sm text-gray-500 dark:bg-gray-800 dark:text-gray-400">{empty}</span>
  // URL pública do app (ou hotlink antigo) e URL assinada do bucket privado: o otimizador não serve nenhuma.
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={alt} className="aspect-[4/3] w-full max-w-[320px] rounded-xl object-cover" />
}

function Text({ value, empty }: { value: string | null; empty: string }) {
  return value ? (
    <p className="whitespace-pre-line text-sm leading-relaxed text-gray-800 dark:text-gray-200">{value}</p>
  ) : (
    <p className="text-sm text-gray-500 dark:text-gray-400">{empty}</p>
  )
}

async function fetchQueue(): Promise<{ kind: 'ok'; rows: PlaceChange[] } | { kind: 'unavailable' } | { kind: 'failed' }> {
  try {
    const res = await fetch('/api/admin/clients/changes')
    const data = await res.json()
    if (res.ok) return { kind: 'ok', rows: data.changes || [] }
    return data.code === 'not_available' ? { kind: 'unavailable' } : { kind: 'failed' }
  } catch {
    return { kind: 'failed' }
  }
}

function AdminPlaceChangesContent() {
  const t = useTranslations('Clients.placeChanges')
  const router = useRouter()
  // The page is the admin area (`resolveAccess`); the routes accept admin and editor.
  const { isAdmin, isLoading: authChecking } = useCmsUser()
  const isAuthorized = !authChecking && isAdmin

  const [rows, setRows] = useState<PlaceChange[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [unavailable, setUnavailable] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [cards, setCards] = useState<Record<string, CardState>>({})

  useEffect(() => {
    if (!authChecking && !isAdmin) router.push('/unauthorized')
  }, [authChecking, isAdmin, router])

  useEffect(() => {
    if (!isAuthorized) return
    let gone = false
    void fetchQueue().then((r) => {
      if (gone) return
      setLoading(false)
      setRows(r.kind === 'ok' ? r.rows : [])
      setUnavailable(r.kind === 'unavailable')
      setError(r.kind === 'failed' ? t('loadFailed') : null)
    })
    return () => {
      gone = true
    }
  }, [isAuthorized, t])

  const decide = async (row: PlaceChange, d: Decision) => {
    const id = row.requestId
    setNotice(null)
    setCards((c) => ({ ...c, [id]: { busy: true, error: null } }))
    let msg: string | null = null
    try {
      const res = await fetch(`/api/admin/clients/changes/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(d) })
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        setRows((rs) => rs.filter((r) => r.requestId !== id))
        setNotice(d.decision === 'approved' ? t('approved') : t('refused'))
        return
      }
      const known = ['not_found', 'not_pending', 'not_live', 'note_required', 'publish_failed', 'audio_cleanup_failed']
      msg = t(`errors.${known.indexOf(data.error) >= 0 ? data.error : 'failed'}`)
    } catch {
      msg = t('errors.failed')
    } finally {
      setCards((c) => ({ ...c, [id]: { busy: false, error: msg } }))
    }
  }

  if (authChecking) return <PageWait />
  if (!isAuthorized) return null

  return (
    <div className={PAGE}>
      {/* A div, not a main: the layout of the admin group already has the page's main. */}
      <div className={PAGE_COLUMN}>
        <div className={TOOLBAR}>
          <div className={TOOLBAR_ROW}>
            <div className="flex flex-wrap items-center gap-x-8 gap-y-3 pl-2">
              <div className="flex items-center gap-3">
                <div className={ICON_BOX}>
                  <Images className="h-5 w-5 text-tuggi-blue" aria-hidden="true" />
                </div>
                <div className="flex flex-col">
                  <h1 className={TOOLBAR_LABEL}>{t('title')}</h1>
                  {/* A queue: the total is what still waits for a decision. */}
                  <span className={TOOLBAR_COUNT}>{loading ? ' ' : rows.length}</span>
                </div>
              </div>
              <div className="hidden h-8 w-px bg-gray-200 dark:bg-gray-800 lg:block" aria-hidden="true" />
              <p className="max-w-md text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">{t('subtitle')}</p>
            </div>
            <div className="flex flex-wrap items-center gap-4 pr-2">
              <Link href="/admin/clients" className="text-sm font-semibold text-primary-800 hover:underline dark:text-tuggi-blue">
                {t('backToClients')}
              </Link>
            </div>
          </div>
        </div>
        <PlaceChangesView rows={rows} loading={loading} error={error} unavailable={unavailable} notice={notice} cards={cards} onDecide={(r, d) => void decide(r, d)} />
      </div>
    </div>
  )
}

/** The wait of the session check and of the Suspense, in the page frame. */
function PageWait() {
  const t = useTranslations('Clients.placeChanges')
  return (
    <div className={PAGE}>
      <div role="status" className={`${STATE_PANEL} mt-6 flex flex-col items-center`}>
        <div className={SPINNER} />
        <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500">{t('loading')}</p>
      </div>
    </div>
  )
}

export function AdminPlaceChangesPageContent() {
  return (
    <Suspense fallback={<PageWait />}>
      <AdminPlaceChangesContent />
    </Suspense>
  )
}
