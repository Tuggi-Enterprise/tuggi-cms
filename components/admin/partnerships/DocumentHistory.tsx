'use client'

/**
 * #1426, BR-B2B-066 item 6.e.vi: the document changes of a partner person in the Histórico of the
 * Parceria tab (block 13 of `PartnershipDetail`, spec §3.3). Only the CMS sees the document a change
 * replaced; the panel shows only the record's, masked.
 *
 * One entry per fact, dated: the change asked (the document in force and the new one, masked, with
 * "Mostrar" that reads the two numbers on demand, the `revealCpf` pattern: the route writes the audit
 * row before the numbers leave), and its decision with the reason. "Decidir na fila" while it is open.
 */

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useTranslations } from 'next-intl'
import { Eye, EyeOff } from 'lucide-react'
import { formatDate } from '@/components/admin/partner-proposals/format'
import type { HistoryEntry } from '@/components/admin/clients/shared/PortalSubmission'
import type { DocumentChangeStatus } from '@/lib/partner-requests/document-changes'
import type { PartnerDocumentType } from '@/lib/partner-requests/queue'

/** A document of the history as the route sends it before "Mostrar": the number is the mask. */
export interface MaskedDocument {
  type: PartnerDocumentType
  country: string | null
  number: string
}

/** One change of `GET .../document-history`. */
export interface DocumentHistoryItem {
  changeId: number
  status: DocumentChangeStatus
  requestedAt: string
  decidedAt: string | null
  reason: string | null
  termsVersion: string | null
  from: MaskedDocument | null
  to: MaskedDocument
}

/** The masked history of the record, or `[]` while it loads, when it fails, or when it is not a person. */
export function useDocumentHistory(clientId: string | null, enabled: boolean): { items: DocumentHistoryItem[]; failed: boolean } {
  const [items, setItems] = useState<DocumentHistoryItem[]>([])
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!clientId || !enabled) return
    let live = true
    void (async () => {
      try {
        const response = await fetch(`/api/admin/partnerships/clients/${clientId}/document-history`, { cache: 'no-store' })
        if (!response.ok) throw new Error(String(response.status))
        const body = (await response.json()) as { entries?: DocumentHistoryItem[] }
        if (live) {
          setItems(body.entries ?? [])
          setFailed(false)
        }
      } catch {
        if (live) setFailed(true)
      }
    })()
    return () => {
      live = false
    }
  }, [clientId, enabled])
  return { items, failed }
}

const STATE_KEY: Record<DocumentChangeStatus, 'pending' | 'approved' | 'refused' | 'cancelled'> = {
  in_review: 'pending',
  approved: 'approved',
  refused: 'refused',
  canceled: 'cancelled',
}

/** The entries of the merged Histórico: the request at its date, the decision at its own. */
export function documentHistoryEntries(items: DocumentHistoryItem[], clientId: string, locale: string): HistoryEntry[] {
  return items.flatMap((item) => {
    const entries: HistoryEntry[] = [
      {
        at: item.requestedAt,
        key: `document-change-${item.changeId}`,
        node: <DocumentChangeAsked item={item} clientId={clientId} locale={locale} />,
      },
    ]
    if (item.decidedAt && item.status !== 'in_review') {
      entries.push({
        at: item.decidedAt,
        key: `document-change-${item.changeId}-decided`,
        node: <DocumentChangeDecided item={item} />,
      })
    }
    return entries
  })
}

function DocumentChangeAsked({ item, clientId, locale }: { item: DocumentHistoryItem; clientId: string; locale: string }) {
  const t = useTranslations('Clients.fiscal.documentHistory')
  const tDoc = useTranslations('Clients.board.requests')
  const [whole, setWhole] = useState<{ from: string | null; to: string | null } | null>(null)
  const [error, setError] = useState(false)

  const label = (document: MaskedDocument | null, number: string | null | undefined) => {
    if (!document) return '—'
    const country = document.country ? ` (${document.country})` : ''
    return `${tDoc(`documentTypes.${document.type}`)} ${number ?? document.number}${country}`
  }

  async function reveal() {
    if (whole) return setWhole(null)
    setError(false)
    try {
      const response = await fetch(`/api/admin/partnerships/clients/${clientId}/document-history?reveal=${item.changeId}`, { cache: 'no-store' })
      if (!response.ok) throw new Error(String(response.status))
      setWhole((await response.json()) as { from: string | null; to: string | null })
    } catch {
      setError(true)
    }
  }

  return (
    <span className="flex flex-col gap-1">
      <span className="flex flex-wrap items-center gap-3">
        <span className="font-mono">{t('change', { from: label(item.from, whole?.from), to: label(item.to, whole?.to) })}</span>
        <button
          type="button"
          aria-pressed={whole !== null}
          onClick={() => void reveal()}
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-bold text-primary-800 hover:bg-tuggi-blue/5 dark:text-tuggi-blue"
        >
          {whole ? <EyeOff className="h-3.5 w-3.5" aria-hidden="true" /> : <Eye className="h-3.5 w-3.5" aria-hidden="true" />}
          {whole ? t('hide') : t('show')}
        </button>
        {error ? (
          <span role="alert" className="text-xs text-destructive">
            {t('revealFailed')}
          </span>
        ) : null}
      </span>
      <span className="text-xs font-normal text-gray-700 dark:text-gray-300">
        {t('accepted', { date: formatDate(item.requestedAt), version: item.termsVersion ?? '—' })}
        {item.status === 'in_review' ? (
          <>
            {' · '}
            {t('states.pending')}{' '}
            <Link href={`/${locale}/admin/clients`} className="text-primary-800 underline-offset-4 hover:underline dark:text-tuggi-blue">
              {t('decideInQueue')}
            </Link>
          </>
        ) : null}
      </span>
    </span>
  )
}

function DocumentChangeDecided({ item }: { item: DocumentHistoryItem }) {
  const t = useTranslations('Clients.fiscal.documentHistory')
  return (
    <span className="flex flex-col gap-1">
      <span>{t('decided', { state: t(`states.${STATE_KEY[item.status]}`), date: formatDate(item.decidedAt) })}</span>
      {item.reason ? <span className="text-xs font-normal text-gray-700 dark:text-gray-300">{t('reason', { reason: item.reason })}</span> : null}
    </span>
  )
}
