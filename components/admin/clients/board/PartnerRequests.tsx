'use client'

/**
 * The queue of requests of partners without a place from the app, above the partners board
 * (#1139, BR-B2B-066 items 2 and 5, BR-USUARIO-052 items 4.a and 4.d; the content block since #1297;
 * since #1422 the nationality, the WhatsApp of any country and the languages the person speaks;
 * since #1423 the document of another country, its country and the representative's document).
 *
 * Only requests with the acceptance reach it (the database filters). The repeated document is
 * NOT refused (5.a): it arrives marked, and the curator sees the mark before deciding. The record
 * another account also points at arrives marked too (`record_shared`, contract §4.2): approving
 * it would hand that record's fiscal data to whoever asked, so the database refuses until a person
 * unlinks the other accounts. Approving
 * and refusing are the RPCs of the contract, through the admin routes; the rate the approval
 * writes is read back from the database and never declared here (BR-MONETIZACAO-039 item 6.c).
 *
 * Since #1426 the same band has a second table, the document changes of partner people waiting
 * for review (BR-B2B-066 item 6.e, contract §9.14.6): the document now and the new one, the
 * `document_in_use` mark (approving is disabled with it: the database would not write it), and the
 * three decisions. A table with no row does not render; both empty, the `empty` of the band.
 *
 * Two components, one module: `PartnerRequestsQueue` only draws (the bench mounts it with
 * fixtures), `PartnerRequestsBand` reads and decides.
 */

import { useCallback, useEffect, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { formatDate } from '@/components/admin/partner-proposals/format'
import {
  REFUSAL_REASON_MAX,
  approvalKeepsRequest,
  channelHref,
  countryName,
  formatDocument,
  isCompanyRequest,
  isContentRequest,
  isContentTopic,
  isSocialNetwork,
  languageName,
  publishesHref,
  refusalReasonOf,
  spokenLanguagesOf,
  whatsappDisplay,
  whatsappHref,
  type ApprovalOutcome,
  type PartnerRequestRow,
  type RefusalOutcome,
} from '@/lib/partner-requests/queue'
import {
  DOCUMENT_CHANGE_REASON_MAX,
  documentChangeReasonOf,
  isCompanyDocument,
  partyShift,
  type ChangeParty,
  type DocumentChangeDecision,
  type DocumentChangeOutcome,
  type DocumentChangeRow,
  type PartnerDocument,
} from '@/lib/partner-requests/document-changes'
import { PILOT_MONTHS_MISSING } from '@/lib/partnerships/no-place-pilot'

export interface QueueNotice {
  tone: 'ok' | 'error'
  text: string
}

export interface PartnerRequestsQueueProps {
  requests: PartnerRequestRow[]
  status: 'loading' | 'failed' | 'ready'
  /** The request whose decision is in flight; its buttons wait. */
  busyId: number | null
  notice: QueueNotice | null
  onApprove: (requestId: number) => void
  onRefuse: (requestId: number, reason: string) => void
  /** #1426: the document changes in review. Absent = none (the bench of the requests). */
  changes?: DocumentChangeRow[]
  changesStatus?: 'loading' | 'failed' | 'ready'
  /** The change whose decision is in flight. */
  changeBusyId?: number | null
  onDecideChange?: (changeId: number, decision: DocumentChangeDecision, reason: string | null) => void
}

const CELL = 'px-3 py-2 align-top'
const LINK = 'text-primary-800 underline-offset-4 hover:underline dark:text-tuggi-blue'

export function PartnerRequestsQueue({
  requests,
  status,
  busyId,
  notice,
  onApprove,
  onRefuse,
  changes = [],
  changesStatus = 'ready',
  changeBusyId = null,
  onDecideChange = () => {},
}: PartnerRequestsQueueProps) {
  const t = useTranslations('Clients.board.requests')
  const [refusing, setRefusing] = useState<number | null>(null)
  const [reason, setReason] = useState('')

  const openRefusal = (requestId: number) => {
    setRefusing(requestId)
    setReason('')
  }

  return (
    <section
      aria-labelledby="partner-requests-title"
      className="mb-6 rounded-3xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-gray-900"
    >
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h2 id="partner-requests-title" className="text-sm font-semibold text-gray-900 dark:text-white">
          {t('title')}
        </h2>
        {status === 'ready' && (
          <span className="text-xs text-gray-700 dark:text-gray-300">{t('count', { count: requests.length })}</span>
        )}
      </div>
      <p className="mt-1 text-xs text-gray-800 dark:text-gray-300">{t('body')}</p>

      {notice && (
        <p
          role="status"
          className={`mt-3 rounded-xl px-3 py-2 text-sm ${
            notice.tone === 'ok'
              ? 'bg-green-50 text-green-900 dark:bg-green-950 dark:text-green-100'
              : 'bg-red-50 text-red-900 dark:bg-red-950 dark:text-red-100'
          }`}
        >
          {notice.text}
        </p>
      )}

      {status === 'loading' && <p className="mt-3 text-sm text-gray-700 dark:text-gray-300">{t('loading')}</p>}
      {status === 'failed' && (
        <p role="alert" className="mt-3 text-sm text-red-800 dark:text-red-300">
          {t('failed')}
        </p>
      )}
      {status === 'ready' && requests.length === 0 && !(changesStatus === 'ready' && changes.length > 0) && (
        <p className="mt-3 text-sm text-gray-700 dark:text-gray-300">{t('empty')}</p>
      )}

      {status === 'ready' && requests.length > 0 && (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[1100px] text-left text-sm text-gray-900 dark:text-gray-100">
            <thead className="text-[11px] uppercase tracking-wide text-gray-600 dark:text-gray-400">
              <tr>
                <th scope="col" className={CELL}>{t('columns.type')}</th>
                <th scope="col" className={CELL}>{t('columns.person')}</th>
                <th scope="col" className={CELL}>{t('columns.document')}</th>
                <th scope="col" className={CELL}>{t('columns.contact')}</th>
                <th scope="col" className={CELL}>{t('columns.publishes')}</th>
                <th scope="col" className={CELL}>{t('columns.acceptance')}</th>
                <th scope="col" className={CELL}>{t('columns.decision')}</th>
              </tr>
            </thead>
            <tbody>
              {requests.map((request) => {
                const busy = busyId === request.requestId
                const wa = whatsappHref(request.whatsapp)
                const spoken = spokenLanguagesOf(request)
                const link = publishesHref(request.publishesAt)
                const company = isCompanyRequest(request)
                const foreignCompany = request.documentType === 'company_number'
                const issuedIn = request.documentCountry
                return (
                  <RequestRows
                    key={request.requestId}
                    request={request}
                    busy={busy}
                    refusing={refusing === request.requestId}
                    reason={reason}
                    onReason={setReason}
                    onApprove={() => onApprove(request.requestId)}
                    onOpenRefusal={() => openRefusal(request.requestId)}
                    onCancelRefusal={() => setRefusing(null)}
                    onConfirmRefusal={() => {
                      const valid = refusalReasonOf(reason)
                      if (valid) onRefuse(request.requestId, valid)
                    }}
                    cells={
                      <>
                        <td className={CELL}>{t(`types.${request.partnerType}`)}</td>
                        <td className={CELL}>
                          <p className="font-semibold">{company ? (request.legalName ?? request.fullName) : request.fullName}</p>
                          {foreignCompany && (
                            <p className="max-w-[16rem] text-xs text-gray-700 dark:text-gray-300">
                              {t('representativeForeign', {
                                name: request.fullName,
                                type: request.representativeDocumentType ? t(`documentTypes.${request.representativeDocumentType}`) : '—',
                                number: request.representativeDocument ?? '—',
                                country: request.representativeDocumentCountry ? countryName(request.representativeDocumentCountry) : '—',
                              })}
                            </p>
                          )}
                          {request.documentType === 'cnpj' && (
                            <p className="text-xs text-gray-700 dark:text-gray-300">
                              {t('representative', {
                                name: request.fullName,
                                cpf: request.representativeCpf ? formatDocument('cpf', request.representativeCpf) : '—',
                              })}
                            </p>
                          )}
                          {request.nickname && (
                            <p className="text-xs text-gray-700 dark:text-gray-300">{t('account', { nickname: request.nickname })}</p>
                          )}
                          {spoken.length > 0 && (
                            <p className="max-w-[16rem] text-xs text-gray-700 dark:text-gray-300">
                              {t('content.languages', { list: spoken.map(languageName).join(', ') })}
                            </p>
                          )}
                        </td>
                        <td className={CELL}>
                          {request.nationality && (
                            <p className="text-xs text-gray-700 dark:text-gray-300">
                              {t('nationality', { country: countryName(request.nationality) })}
                            </p>
                          )}
                          <p className="whitespace-nowrap font-mono text-xs">
                            {t(`documentTypes.${request.documentType}`)} {formatDocument(request.documentType, request.document)}
                          </p>
                          {/* #1423: always, even when equal to the nationality; the country is part of the document. */}
                          {issuedIn && (
                            <p className="text-xs text-gray-700 dark:text-gray-300">
                              {t(foreignCompany ? 'companyCountry' : 'documentCountry', { country: countryName(issuedIn) })}
                            </p>
                          )}
                          {request.documentInUse && (
                            <p className="mt-1 inline-block rounded-lg bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900 dark:bg-amber-900 dark:text-amber-100">
                              {t('documentInUse')}
                            </p>
                          )}
                          {request.documentInUse && (
                            <p className="mt-1 max-w-[16rem] text-xs text-gray-700 dark:text-gray-300">{t('documentInUseHint')}</p>
                          )}
                          {request.existingClientId && (
                            <p className="mt-1 text-xs text-gray-700 dark:text-gray-300">{t('completes')}</p>
                          )}
                          {request.recordShared && (
                            <p className="mt-1 inline-block rounded-lg bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900 dark:bg-amber-900 dark:text-amber-100">
                              {t('recordShared')}
                            </p>
                          )}
                          {request.recordShared && (
                            <p className="mt-1 max-w-[16rem] text-xs text-gray-700 dark:text-gray-300">{t('recordSharedHint')}</p>
                          )}
                        </td>
                        <td className={CELL}>
                          {wa ? (
                            <a href={wa} target="_blank" rel="noopener noreferrer" className={`block whitespace-nowrap ${LINK}`}>
                              {whatsappDisplay(request.whatsapp)}
                            </a>
                          ) : (
                            <p>{request.whatsapp || '—'}</p>
                          )}
                          <a href={`mailto:${request.contactEmail}`} className="block break-all text-xs text-primary-800 underline-offset-4 hover:underline dark:text-tuggi-blue">
                            {request.contactEmail}
                          </a>
                        </td>
                        <td className={CELL}>
                          {isContentRequest(request) ? (
                            <ContentCell request={request} />
                          ) : (
                            <>
                              {link ? (
                                <a href={link} target="_blank" rel="noopener noreferrer" className={`block max-w-[14rem] truncate ${LINK}`}>
                                  {request.publishesAt}
                                </a>
                              ) : (
                                <p>{request.publishesAt ?? '—'}</p>
                              )}
                              <p className="text-xs text-gray-700 dark:text-gray-300">{request.region}</p>
                            </>
                          )}
                        </td>
                        <td className={CELL}>
                          <p className="whitespace-nowrap">{formatDate(request.acceptedAt)}</p>
                          <p className="text-xs text-gray-700 dark:text-gray-300">{request.termsVersion ?? '—'}</p>
                        </td>
                      </>
                    }
                  />
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {(changesStatus === 'failed' || (changesStatus === 'ready' && changes.length > 0)) && (
        <DocumentChangesTable changes={changes} failed={changesStatus === 'failed'} busyId={changeBusyId} onDecide={onDecideChange} />
      )}
    </section>
  )
}

/** The type of a record as the queue names it; a type the list does not know is shown as it came. */
const RECORD_TYPES = ['creator', 'influencer', 'driver', 'tour_guide', 'transfer']

/**
 * #1426: the second table of the band (spec §3.1). Oldest acceptance first, as the database orders.
 */
function DocumentChangesTable({
  changes,
  failed,
  busyId,
  onDecide,
}: {
  changes: DocumentChangeRow[]
  failed: boolean
  busyId: number | null
  onDecide: (changeId: number, decision: DocumentChangeDecision, reason: string | null) => void
}) {
  const t = useTranslations('Clients.board.documentChanges')
  const [open, setOpen] = useState<{ changeId: number; mode: 'refuse' | 'cancel' } | null>(null)
  const [reason, setReason] = useState('')

  const openPanel = (changeId: number, mode: 'refuse' | 'cancel') => {
    setOpen({ changeId, mode })
    setReason('')
  }

  return (
    <div className="mt-6">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h3 className="text-sm font-semibold text-gray-900 dark:text-white">{t('title')}</h3>
        {!failed && <span className="text-xs text-gray-700 dark:text-gray-300">{t('count', { count: changes.length })}</span>}
      </div>
      {failed ? (
        <p role="alert" className="mt-2 text-sm text-red-800 dark:text-red-300">
          {t('failed')}
        </p>
      ) : (
        <>
          <p className="mt-1 text-xs text-gray-800 dark:text-gray-300">{t('body')}</p>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[960px] text-left text-sm text-gray-900 dark:text-gray-100">
              <thead className="text-[11px] uppercase tracking-wide text-gray-600 dark:text-gray-400">
                <tr>
                  <th scope="col" className={CELL}>{t('columns.partner')}</th>
                  <th scope="col" className={CELL}>{t('columns.current')}</th>
                  <th scope="col" className={CELL}>{t('columns.next')}</th>
                  <th scope="col" className={CELL}>{t('columns.acceptance')}</th>
                  <th scope="col" className={CELL}>{t('columns.commission')}</th>
                  <th scope="col" className={CELL}>{t('columns.decision')}</th>
                </tr>
              </thead>
              <tbody>
                {changes.map((change) => (
                  <DocumentChangeRows
                    key={change.changeId}
                    change={change}
                    busy={busyId === change.changeId}
                    mode={open?.changeId === change.changeId ? open.mode : null}
                    reason={reason}
                    onReason={setReason}
                    onApprove={() => onDecide(change.changeId, 'approve', null)}
                    onOpen={(mode) => openPanel(change.changeId, mode)}
                    onClose={() => setOpen(null)}
                    onConfirm={(mode) => {
                      const valid = documentChangeReasonOf(mode === 'refuse' ? reason : null, mode === 'refuse')
                      if (valid) onDecide(change.changeId, mode, valid.reason)
                    }}
                  />
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  )
}

/** The document cell: `{type} {number}` in mono and the country of a document of another country. */
function DocumentLines({ document }: { document: PartnerDocument | null }) {
  const t = useTranslations('Clients.board.requests')
  if (!document) return <p>—</p>
  return (
    <>
      <p className="whitespace-nowrap font-mono text-xs">
        {t(`documentTypes.${document.type}`)} {formatDocument(document.type, document.number)}
      </p>
      {document.country && (
        <p className="text-xs text-gray-700 dark:text-gray-300">
          {t(document.type === 'company_number' ? 'companyCountry' : 'documentCountry', { country: countryName(document.country) })}
        </p>
      )}
    </>
  )
}

/** The legal name and the representative of a new company document, as the person cell of the requests shows them. */
function PartyLines({ party, type }: { party: ChangeParty; type: PartnerDocument['type'] }) {
  const t = useTranslations('Clients.board.requests')
  if (!isCompanyDocument(type)) return party.fullName ? <p className="text-xs text-gray-700 dark:text-gray-300">{party.fullName}</p> : null
  return (
    <>
      {party.legalName && <p className="text-xs font-semibold">{party.legalName}</p>}
      {type === 'cnpj' ? (
        <p className="text-xs text-gray-700 dark:text-gray-300">
          {t('representative', {
            name: party.fullName ?? '—',
            cpf: party.representativeCpf ? formatDocument('cpf', party.representativeCpf) : '—',
          })}
        </p>
      ) : (
        <p className="max-w-[16rem] text-xs text-gray-700 dark:text-gray-300">
          {t('representativeForeign', {
            name: party.fullName ?? '—',
            type: party.representativeDocumentType ? t(`documentTypes.${party.representativeDocumentType}`) : '—',
            number: party.representativeDocument ?? '—',
            country: party.representativeDocumentCountry ? countryName(party.representativeDocumentCountry) : '—',
          })}
        </p>
      )}
    </>
  )
}

export interface DocumentChangeRowsProps {
  change: DocumentChangeRow
  busy: boolean
  /** The open line under the row: the refusal reason, the cancellation confirmation, or none. */
  mode: 'refuse' | 'cancel' | null
  reason: string
  onReason: (value: string) => void
  onApprove: () => void
  onOpen: (mode: 'refuse' | 'cancel') => void
  onClose: () => void
  onConfirm: (mode: 'refuse' | 'cancel') => void
}

/**
 * One change and its open line (spec §3.2). Approving is disabled with `document_in_use` (6.e.iii):
 * the database would answer the same and write nothing, so the screen does not offer the try.
 */
export function DocumentChangeRows({ change, busy, mode, reason, onReason, onApprove, onOpen, onClose, onConfirm }: DocumentChangeRowsProps) {
  const t = useTranslations('Clients.board.documentChanges')
  const tr = useTranslations('Clients.board.requests')
  const locale = useLocale()
  const panelId = `document-change-${change.changeId}`
  const hintId = `document-change-hint-${change.changeId}`
  const shift = partyShift(change.current, change.next)
  const typeLabel = RECORD_TYPES.includes(change.clientType) ? tr(`types.${change.clientType}`) : change.clientType
  const recordHref = `/${locale}/admin/clients?${new URLSearchParams({ clientId: change.clientId, tab: 'partnership' }).toString()}`
  return (
    <>
      <tr className="border-t border-gray-200 dark:border-gray-800">
        <td className={CELL}>
          <Link href={recordHref} className={`font-semibold ${LINK}`}>
            {change.currentPartyName ?? change.displayName ?? change.clientId}
          </Link>
          <p className="text-xs text-gray-700 dark:text-gray-300">{typeLabel}</p>
          {change.displayName && <p className="text-xs text-gray-700 dark:text-gray-300">{tr('account', { nickname: change.displayName })}</p>}
        </td>
        <td className={CELL}>
          <DocumentLines document={change.current} />
        </td>
        <td className={CELL}>
          <DocumentLines document={change.next} />
          <PartyLines party={change} type={change.next.type} />
          {shift && <p className="mt-1 text-xs font-semibold text-gray-800 dark:text-gray-200">{t(shift)}</p>}
          {change.documentInUse && (
            <>
              <p className="mt-1 inline-block rounded-lg bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900 dark:bg-amber-900 dark:text-amber-100">
                {t('documentInUse')}
              </p>
              <p id={hintId} className="mt-1 max-w-[16rem] text-xs text-gray-700 dark:text-gray-300">
                {t('documentInUseHint')}
              </p>
            </>
          )}
        </td>
        <td className={CELL}>
          <p className="max-w-[12rem] text-xs">{t('accepted', { date: formatDate(change.requestedAt), version: change.termsVersion ?? '—' })}</p>
        </td>
        <td className={CELL}>
          <p className="whitespace-nowrap text-xs">{t('paused', { date: formatDate(change.requestedAt) })}</p>
        </td>
        <td className={CELL}>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="cta"
              size="sm"
              disabled={busy || change.documentInUse}
              aria-describedby={change.documentInUse ? hintId : undefined}
              onClick={onApprove}
            >
              {t('approve')}
            </Button>
            <Button type="button" variant="outline" size="sm" disabled={busy} aria-expanded={mode === 'refuse'} aria-controls={panelId} onClick={() => onOpen('refuse')}>
              {t('refuse')}
            </Button>
            <Button type="button" variant="ghost" size="sm" disabled={busy} aria-expanded={mode === 'cancel'} aria-controls={panelId} onClick={() => onOpen('cancel')}>
              {t('cancelChange')}
            </Button>
          </div>
        </td>
      </tr>
      {mode === 'refuse' && (
        <tr>
          <td id={panelId} colSpan={6} className="px-3 pb-3">
            <label htmlFor={`${panelId}-reason`} className="block text-xs font-semibold text-gray-800 dark:text-gray-200">
              {t('reasonLabel')}
            </label>
            <textarea
              id={`${panelId}-reason`}
              value={reason}
              placeholder={t('reasonPlaceholder')}
              maxLength={DOCUMENT_CHANGE_REASON_MAX}
              onChange={(event) => onReason(event.target.value)}
              rows={2}
              className="mt-1 w-full rounded-xl border border-gray-300 bg-gray-50 p-2 text-sm dark:border-gray-700 dark:bg-gray-800"
            />
            <div className="mt-2 flex items-center gap-2">
              <Button type="button" variant="destructive" size="sm" disabled={busy || documentChangeReasonOf(reason, true) === null} onClick={() => onConfirm('refuse')}>
                {t('refuseConfirm')}
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={onClose}>
                {t('back')}
              </Button>
              <span className="text-xs text-gray-700 dark:text-gray-300">
                {tr('reasonCount', { count: reason.trim().length, max: DOCUMENT_CHANGE_REASON_MAX })}
              </span>
            </div>
          </td>
        </tr>
      )}
      {mode === 'cancel' && (
        <tr>
          <td id={panelId} colSpan={6} className="px-3 pb-3">
            <p className="text-sm text-gray-800 dark:text-gray-200">{t('cancelConfirmBody')}</p>
            <div className="mt-2 flex items-center gap-2">
              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => onConfirm('cancel')}>
                {t('cancelConfirm')}
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={onClose}>
                {t('cancelBack')}
              </Button>
            </div>
          </td>
        </tr>
      )}
    </>
  )
}

/**
 * The request of the new builds (#1297, BR-USUARIO-052 item 4.a.i): country and region, then the
 * content block. The languages left it for the person cell in #1422: they are the ones the person
 * speaks, for every type. The 4 networks link to the profile with the band beside it (declared, nobody
 * checks it, only the curator sees it); `site` opens apart without the opener; `other` is free text
 * and stays text.
 */
function ContentCell({ request }: { request: PartnerRequestRow }) {
  const t = useTranslations('Clients.board.requests.content')
  const channels = request.channels ?? []
  const topics = request.contentTopics ?? []
  const contentOptional = request.partnerType === 'driver' || request.partnerType === 'tour_guide'
  return (
    <div className="max-w-[18rem] space-y-1">
      <p>{t('place', { country: countryName(request.country ?? ''), region: request.region })}</p>
      {request.createsContent === false ? (
        <p className="text-xs text-gray-700 dark:text-gray-300">{t('noContent')}</p>
      ) : (
        <>
          {contentOptional && <p className="text-xs text-gray-700 dark:text-gray-300">{t('createsContent')}</p>}
          {channels.length > 0 && (
            <ul className="space-y-0.5">
              {channels.map((channel) => {
                const href = channelHref(channel)
                const shown = isSocialNetwork(channel.network) ? t('handle', { handle: channel.value }) : channel.value
                return (
                  <li key={channel.network} className="text-xs">
                    <span className="font-semibold">{t(`networks.${channel.network}`)}</span>{' '}
                    {href ? (
                      <a href={href} target="_blank" rel="noopener noreferrer" className={`break-all ${LINK}`}>
                        {shown}
                      </a>
                    ) : (
                      <span className="break-all">{shown}</span>
                    )}
                    {channel.audience && (
                      <span className="text-gray-700 dark:text-gray-300"> · {t(`audiences.${channel.audience}`)}</span>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
          {topics.length > 0 && (
            <p className="text-xs text-gray-700 dark:text-gray-300">
              {t('topicsLine', { list: topics.map((topic) => (isContentTopic(topic) ? t(`topics.${topic}`) : topic)).join(', ') })}
            </p>
          )}
        </>
      )}
    </div>
  )
}

interface RequestRowsProps {
  request: PartnerRequestRow
  cells: React.ReactNode
  busy: boolean
  refusing: boolean
  reason: string
  onReason: (value: string) => void
  onApprove: () => void
  onOpenRefusal: () => void
  onCancelRefusal: () => void
  onConfirmRefusal: () => void
}

function RequestRows({
  request,
  cells,
  busy,
  refusing,
  reason,
  onReason,
  onApprove,
  onOpenRefusal,
  onCancelRefusal,
  onConfirmRefusal,
}: RequestRowsProps) {
  const t = useTranslations('Clients.board.requests')
  const reasonId = `partner-request-reason-${request.requestId}`
  return (
    <>
      <tr className="border-t border-gray-200 dark:border-gray-800">
        {cells}
        <td className={CELL}>
          <div className="flex flex-nowrap gap-2">
            <Button type="button" variant="cta" size="sm" disabled={busy} onClick={onApprove}>
              {t('approve')}
            </Button>
            <Button type="button" variant="outline" size="sm" disabled={busy} aria-expanded={refusing} aria-controls={reasonId} onClick={onOpenRefusal}>
              {t('refuse')}
            </Button>
          </div>
        </td>
      </tr>
      {refusing && (
        <tr>
          <td colSpan={7} className="px-3 pb-3">
            <label htmlFor={reasonId} className="block text-xs font-semibold text-gray-800 dark:text-gray-200">
              {t('reasonLabel')}
            </label>
            <textarea
              id={reasonId}
              value={reason}
              maxLength={REFUSAL_REASON_MAX}
              onChange={(event) => onReason(event.target.value)}
              rows={2}
              className="mt-1 w-full rounded-xl border border-gray-300 bg-gray-50 p-2 text-sm dark:border-gray-700 dark:bg-gray-800"
            />
            <div className="mt-2 flex items-center gap-2">
              <Button type="button" variant="destructive" size="sm" disabled={busy || refusalReasonOf(reason) === null} onClick={onConfirmRefusal}>
                {t('refuseConfirm')}
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={onCancelRefusal}>
                {t('cancel')}
              </Button>
              <span className="text-xs text-gray-700 dark:text-gray-300">
                {t('reasonCount', { count: reason.trim().length, max: REFUSAL_REASON_MAX })}
              </span>
            </div>
          </td>
        </tr>
      )}
    </>
  )
}

/** The rate the database wrote, as the curator reads it: a percentage with at most one decimal. */
function percentOf(rate: number): string {
  return `${(rate * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`
}

/**
 * The band: reads the queue, decides, and tells the board to read again after an approval (the
 * new partner record lands in `Publicado`).
 */
export function PartnerRequestsBand({ onDecided }: { onDecided?: () => void }) {
  const t = useTranslations('Clients.board.requests')
  const tc = useTranslations('Clients.board.documentChanges')
  const [requests, setRequests] = useState<PartnerRequestRow[]>([])
  const [status, setStatus] = useState<'loading' | 'failed' | 'ready'>('loading')
  const [busyId, setBusyId] = useState<number | null>(null)
  const [notice, setNotice] = useState<QueueNotice | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/partner-requests', { cache: 'no-store' })
      if (!res.ok) throw new Error(String(res.status))
      const body = (await res.json()) as { requests?: PartnerRequestRow[] }
      setRequests(body.requests ?? [])
      setStatus('ready')
    } catch {
      setStatus('failed')
    }
  }, [])

  // #1426: the document changes, read apart: one failed read never hides the other table.
  const [changes, setChanges] = useState<DocumentChangeRow[]>([])
  const [changesStatus, setChangesStatus] = useState<'loading' | 'failed' | 'ready'>('loading')
  const [changeBusyId, setChangeBusyId] = useState<number | null>(null)

  const loadChanges = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/document-changes', { cache: 'no-store' })
      if (!res.ok) throw new Error(String(res.status))
      const body = (await res.json()) as { changes?: DocumentChangeRow[] }
      setChanges(body.changes ?? [])
      setChangesStatus('ready')
    } catch {
      setChangesStatus('failed')
    }
  }, [])

  useEffect(() => {
    void load()
    void loadChanges()
  }, [load, loadChanges])

  const decideChange = useCallback(
    async (changeId: number, decision: DocumentChangeDecision, reason: string | null) => {
      setChangeBusyId(changeId)
      setNotice(null)
      try {
        const res = await fetch(`/api/admin/document-changes/${changeId}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(decision === 'approve' ? { decision } : { decision, reason }),
        })
        const body = (await res.json().catch(() => ({}))) as { outcome?: DocumentChangeOutcome; error?: string }
        if (!res.ok || !body.outcome) {
          const key =
            body.error === 'not_found' || body.error === 'invalid_reason' || body.error === PILOT_MONTHS_MISSING ? body.error : 'failed'
          setNotice({ tone: 'error', text: tc(`outcomes.${key}`) })
          if (key === 'not_found') await loadChanges()
          return
        }
        const kind = body.outcome.kind
        if (kind === 'approved' || kind === 'refused' || kind === 'canceled') {
          setNotice({ tone: 'ok', text: tc(`outcomes.${kind === 'canceled' ? 'cancelled' : kind}`) })
          if (kind === 'approved') onDecided?.()
        } else {
          setNotice({ tone: 'error', text: tc(`outcomes.${kind === 'not_in_review' ? 'not_pending' : kind}`) })
        }
        // `document_in_use` keeps the change in review; every other answer left the queue.
        if (kind !== 'document_in_use') await loadChanges()
      } catch {
        setNotice({ tone: 'error', text: tc('outcomes.failed') })
      } finally {
        setChangeBusyId(null)
      }
    },
    [loadChanges, onDecided, tc]
  )

  const decide = useCallback(
    async (requestId: number, path: 'approve' | 'refuse', reason?: string) => {
      setBusyId(requestId)
      setNotice(null)
      try {
        const res = await fetch(`/api/admin/partner-requests/${requestId}/${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(path === 'refuse' ? { reason } : {}),
        })
        const body = (await res.json().catch(() => ({}))) as {
          outcome?: ApprovalOutcome | RefusalOutcome
          error?: string
        }
        if (!res.ok || !body.outcome) {
          const key = body.error === 'not_found' || body.error === 'invalid_reason' ? body.error : 'failed'
          setNotice({ tone: 'error', text: t(`outcomes.${key}`) })
          if (key === 'not_found') await load()
          return
        }
        const outcome = body.outcome
        if (outcome.kind === 'approved') {
          setNotice({
            tone: 'ok',
            text:
              outcome.commissionRate === null
                ? t('outcomes.approvedNoRate', { code: outcome.partnerCode ?? '—' })
                : t('outcomes.approved', { code: outcome.partnerCode ?? '—', rate: percentOf(outcome.commissionRate) }),
          })
          onDecided?.()
        } else if (outcome.kind === 'refused') {
          setNotice({ tone: 'ok', text: t('outcomes.refused') })
        } else {
          setNotice({ tone: 'error', text: t(`outcomes.${outcome.kind}`) })
        }
        // `document_in_use` and `record_shared` keep the request in the queue; everything else left it.
        if (outcome.kind === 'refused' || !approvalKeepsRequest(outcome)) await load()
      } catch {
        setNotice({ tone: 'error', text: t('outcomes.failed') })
      } finally {
        setBusyId(null)
      }
    },
    [load, onDecided, t]
  )

  return (
    <PartnerRequestsQueue
      requests={requests}
      status={status}
      busyId={busyId}
      notice={notice}
      onApprove={(id) => void decide(id, 'approve')}
      onRefuse={(id, reason) => void decide(id, 'refuse', reason)}
      changes={changes}
      changesStatus={changesStatus}
      changeBusyId={changeBusyId}
      onDecideChange={(id, decision, reason) => void decideChange(id, decision, reason)}
    />
  )
}
