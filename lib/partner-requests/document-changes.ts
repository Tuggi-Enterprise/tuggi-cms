/**
 * The document change of a partner person (#1426, BR-B2B-066 item 6.e): the queue the team reviews,
 * the three decisions and the history of the record. Contract `docs/contracts/parceiro-sem-local.md`
 * §9.14.6.
 *
 * The database decides everything: which changes are in review, whether the new document is already
 * another record's (`document_in_use`, 6.e.iii, a mark of the CMS only), what the approval writes
 * (the document, the party, the rate only when it is null, never the commission mark: 6.e.v) and
 * what the history keeps (6.e.vi). This module only reads the answers and formats what the curator
 * sees. The whole number is for admin screens only (5.b), never a log.
 *
 * Pure: the routes, the screens and the tests read it alike.
 */

import {
  isForeignPersonDocumentType,
  isPartnerDocumentType,
  type ForeignPersonDocumentType,
  type PartnerDocumentType,
} from '@/lib/partner-requests/queue'

/** A document as the database stores it: type, number (normalized) and the country of another one. */
export interface PartnerDocument {
  type: PartnerDocumentType
  number: string
  /** ISO 3166-1 alpha-2, only on the four documents of another country. */
  country: string | null
}

/** The new document of a change and the people the terms name (contract §9.14.3). */
export interface ChangeParty {
  fullName: string | null
  legalName: string | null
  representativeCpf: string | null
  representativeDocumentType: ForeignPersonDocumentType | null
  representativeDocument: string | null
  representativeDocumentCountry: string | null
}

/** One row of `partner.list_document_changes_as()`. Personal data: admin screens only. */
export interface DocumentChangeRow extends ChangeParty {
  changeId: number
  clientId: string
  clientType: string
  ownerUserId: string | null
  displayName: string | null
  requestedAt: string
  termsVersion: string | null
  /** The document of the record now; `null` when the record has none. */
  current: PartnerDocument | null
  currentPartyName: string | null
  currentLegalRepresentativeName: string | null
  next: PartnerDocument
  /** BR-B2B-066 item 6.e.iii: the new document is another record's. The approval does not write it. */
  documentInUse: boolean
}

export const DOCUMENT_CHANGE_STATUSES = ['in_review', 'approved', 'refused', 'canceled'] as const
export type DocumentChangeStatus = (typeof DOCUMENT_CHANGE_STATUSES)[number]
const isStatus = (value: unknown): value is DocumentChangeStatus =>
  typeof value === 'string' && (DOCUMENT_CHANGE_STATUSES as readonly string[]).includes(value)

/** One row of `partner.list_document_history_as(p_client_id)`. */
export interface DocumentHistoryRow extends ChangeParty {
  changeId: number
  status: DocumentChangeStatus
  requestedAt: string
  decidedAt: string | null
  decidedBy: string | null
  /** Refusal or cancellation reason. CMS only: it never goes to the Portal through here. */
  reason: string | null
  termsVersion: string | null
  next: PartnerDocument
  /** Only on `approved`: the document the change replaced (6.e.vi). */
  previous: PartnerDocument | null
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

function documentOf(type: unknown, number: unknown, country: unknown): PartnerDocument | null {
  const value = text(number)
  if (!isPartnerDocumentType(type) || !value) return null
  return { type, number: value, country: text(country)?.toUpperCase() ?? null }
}

function partyOf(r: Record<string, unknown>): ChangeParty {
  return {
    fullName: text(r.full_name),
    legalName: text(r.legal_name),
    representativeCpf: text(r.representative_cpf),
    representativeDocumentType: isForeignPersonDocumentType(r.representative_document_type) ? r.representative_document_type : null,
    representativeDocument: text(r.representative_document),
    representativeDocumentCountry: text(r.representative_document_country)?.toUpperCase() ?? null,
  }
}

function idOf(value: unknown): number | null {
  const id = Number(value)
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

/**
 * The rows of the queue, or `null` when the answer is not a list. A row without id, record, date or
 * a new document it can read is dropped: inventing the missing field would ask the curator to
 * decide a change that does not exist.
 */
export function parseDocumentChangeRows(data: unknown): DocumentChangeRow[] | null {
  if (!Array.isArray(data)) return null
  const rows: DocumentChangeRow[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as Record<string, unknown>
    const changeId = idOf(r.change_id)
    const clientId = text(r.client_id)
    const requestedAt = text(r.requested_at)
    const next = documentOf(r.document_type, r.document, r.document_country)
    if (!changeId || !clientId || !requestedAt || !next) continue
    rows.push({
      ...partyOf(r),
      changeId,
      clientId,
      clientType: text(r.client_type) ?? '',
      ownerUserId: text(r.owner_user_id),
      displayName: text(r.display_name),
      requestedAt,
      termsVersion: text(r.terms_version),
      current: documentOf(r.current_document_type, r.current_document, r.current_document_country),
      currentPartyName: text(r.current_party_name),
      currentLegalRepresentativeName: text(r.current_legal_representative_name),
      next,
      documentInUse: r.document_in_use === true,
    })
  }
  return rows
}

/** The history of one record, newest first as the database orders it, or `null` when not a list. */
export function parseDocumentHistoryRows(data: unknown): DocumentHistoryRow[] | null {
  if (!Array.isArray(data)) return null
  const rows: DocumentHistoryRow[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as Record<string, unknown>
    const changeId = idOf(r.change_id)
    const requestedAt = text(r.requested_at)
    const next = documentOf(r.document_type, r.document, r.document_country)
    if (!changeId || !requestedAt || !next || !isStatus(r.status)) continue
    rows.push({
      ...partyOf(r),
      changeId,
      status: r.status,
      requestedAt,
      decidedAt: text(r.decided_at),
      decidedBy: text(r.decided_by),
      reason: text(r.reason),
      termsVersion: text(r.terms_version),
      next,
      previous: r.status === 'approved' ? documentOf(r.previous_document_type, r.previous_document, r.previous_document_country) : null,
    })
  }
  return rows
}

/** A company's document: CNPJ, or the registration number of another country. */
export function isCompanyDocument(type: PartnerDocumentType): boolean {
  return type === 'cnpj' || type === 'company_number'
}

/**
 * The party changes with the form (6.e.i): `toCompany` from a person's document to a company's,
 * `toPerson` the other way, `null` when the form stays. The curator checks the legal name and the
 * representative on a change of party.
 */
export function partyShift(current: PartnerDocument | null, next: PartnerDocument): 'toCompany' | 'toPerson' | null {
  if (!current) return null
  const from = isCompanyDocument(current.type)
  const to = isCompanyDocument(next.type)
  if (from === to) return null
  return to ? 'toCompany' : 'toPerson'
}

/**
 * The number as the history shows it before "Mostrar": the mask of the Portal (contract §9.12),
 * CPF `***.456.789-**`, CNPJ `**.***.678/0001-**`, with `•`. A document of another country, or a
 * number that is not the expected length, is masked whole: a malformed one must not leak by failing
 * the format.
 */
export function maskDocument(document: Pick<PartnerDocument, 'type' | 'number'>): string {
  const value = document.number.replace(/[^0-9A-Za-z]/g, '').toUpperCase()
  if (document.type === 'cpf' && /^\d{11}$/.test(value)) return `•••.${value.slice(3, 6)}.${value.slice(6, 9)}-••`
  if (document.type === 'cnpj' && /^[0-9A-Z]{12}\d{2}$/.test(value)) return `••.•••.${value.slice(5, 8)}/${value.slice(8, 12)}-••`
  return '••••••'
}

/** What a decision answered (contract §9.14.6). */
export type DocumentChangeOutcome =
  | { kind: 'approved'; clientId: string | null }
  | { kind: 'refused' }
  | { kind: 'canceled' }
  | { kind: 'document_in_use' }
  | { kind: 'not_in_review' }

export type DocumentChangeDecision = 'approve' | 'refuse' | 'cancel'

/**
 * The answer `{change_id, status, changed, reason, ...}` of the three functions, or `null` when it
 * has another shape. `changed = false` is an answer, not a failure: the screen says what to do.
 */
export function readDocumentChangeOutcome(data: unknown): DocumentChangeOutcome | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  const r = data as Record<string, unknown>
  if (r.changed === true) {
    if (r.status === 'approved') return { kind: 'approved', clientId: text(r.client_id) }
    if (r.status === 'refused') return { kind: 'refused' }
    if (r.status === 'canceled') return { kind: 'canceled' }
    return null
  }
  if (r.changed === false) {
    if (r.reason === 'document_in_use') return { kind: 'document_in_use' }
    if (r.reason === 'not_in_review') return { kind: 'not_in_review' }
  }
  return null
}

/** The bounds the database enforces on a refusal or a cancellation reason (`22023` outside them). */
export const DOCUMENT_CHANGE_REASON_MAX = 500

/**
 * The reason as the database stores it, or `null` when it would be refused. Refusing needs 1 to 500;
 * cancelling takes none (`''` → `null` reason, accepted) or up to 500.
 */
export function documentChangeReasonOf(value: unknown, required: boolean): { reason: string | null } | null {
  if (value === undefined || value === null) return required ? null : { reason: null }
  if (typeof value !== 'string') return null
  const reason = value.trim()
  if (reason.length > DOCUMENT_CHANGE_REASON_MAX) return null
  if (reason.length === 0) return required ? null : { reason: null }
  return { reason }
}

/** The id of a change in a route path: a positive bigint, nothing else reaches the RPC. */
export function changeIdOf(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d{1,15}$/.test(value)) return null
  const id = Number(value)
  return id > 0 ? id : null
}
