/**
 * The queue of suggestions for a POI that already exists (#1336, epic #1322 phase 2b). BR-ROTA-010:
 * every suggestion is decided by a person (item 3); approved, a text replaces the current one, a
 * photo enters the POI and the attributes replace the keys they brought (item 4); refused, nothing
 * changes and the author reads the reason (items 3 and 5). Contract: `docs/contracts/banco-para-cms.md`
 * Parte 34. Spec: `docs/design/spec-sugerir-melhoria-poi-2026-11.md` §3.
 *
 * Pure: shapes, checks and the reading of the RPC errors. The calls are in
 * `lib/services/poi-suggestion-service.ts`.
 */

import type { AuthorPartner } from '@/lib/routes/route-revisions'

/**
 * `core.poi_suggestions.kind`: one thing per suggestion (BR-ROTA-010 item 2). `category` since
 * db-tuggiApp 20261208120000 (#1495, item 2.d): 1 to 3 categories of one route stop, of which the
 * curator approves at most one. `name` since 20261208160000 (#1496, item 2.e): the new name of a
 * place, only from the list of places of the portal.
 */
export type PoiSuggestionKind = 'text' | 'photo' | 'attributes' | 'category' | 'name'

/** The chips of the queue. "O que tem no local" is `facts` in the URL and in the copy. */
export const KIND_FILTERS = ['all', 'name', 'text', 'photo', 'category', 'facts'] as const
export type KindFilter = (typeof KIND_FILTERS)[number]

export function parseKindFilter(value: unknown): KindFilter {
  return typeof value === 'string' && (KIND_FILTERS as readonly string[]).includes(value) ? (value as KindFilter) : 'all'
}

export function kindOfFilter(filter: KindFilter): PoiSuggestionKind | null {
  if (filter === 'all') return null
  return filter === 'facts' ? 'attributes' : filter
}

export function filterOfKind(kind: PoiSuggestionKind): Exclude<KindFilter, 'all'> {
  return kind === 'attributes' ? 'facts' : kind
}

/**
 * Size of a suggested text, and of the curator's correction: 1 to 500 after trimming (BR-ROTA-010
 * item 2.a, which takes it from BR-ROTA-008 item 4). The database checks the same (`TGQ04`).
 */
export const SUGGESTION_TEXT_MAX = 500

/** Size of a suggested name, and of the curator's correction: 1 to 60 (BR-ROTA-010 item 2.e, `TGQ04` DETAIL `name`). */
export const SUGGESTION_NAME_MAX = 60

/** The most characters the curator may write for a suggestion of this kind. */
export function correctionMax(kind: PoiSuggestionKind): number {
  return kind === 'name' ? SUGGESTION_NAME_MAX : SUGGESTION_TEXT_MAX
}

/** Reason of a refusal: 1 to 1,000 (BR-ROTA-010 item 3), the same as the route version. */
export { REJECT_REASON_MAX, parseRejectReason } from '@/lib/routes/route-revisions'

/** One photo of the POI on the air (`core.get_attraction_photos`): no handle is the curation's. */
export interface CurrentPhoto {
  full_url: string
  thumb_url: string | null
  credit_handle: string | null
}

/**
 * Where a suggestion came from (`core.poi_suggestions.origin`): the suggestion sheet of the app, the
 * creator's content on a POI stop of an approved route version (#1495, BR-ROTA-010 item 10), or the
 * edit of a discovered place in the list "Lugares com o seu nome" of the portal (#1496, item 11).
 */
export type SuggestionOrigin = 'app' | 'route' | 'places'

/** #1496: the suggestions of the portal's list of places, read in groups by `edit_id`. */
export function isFromPlacesList(row: Pick<PendingSuggestionRow, 'origin'>): boolean {
  return row.origin === 'places'
}

/**
 * BR-ROTA-010 item 10.c: a route suggestion that is not promoted closes without a reason and without
 * a notice. A row read before the migration has no origin and is the app's.
 */
export function closesWithoutReason(row: Pick<PendingSuggestionRow, 'origin'>): boolean {
  return row.origin === 'route'
}

/** A row of `core.list_pending_poi_suggestions()`. */
export interface PendingSuggestionRow {
  suggestion_id: string
  kind: PoiSuggestionKind
  attraction_id: string
  poi_name: string | null
  city: string | null
  state: string | null
  country: string | null
  /** `null` on the air; `not_live` off the air; `partner` or `event` refuse the approval (`TGQ03`). */
  poi_block: 'not_live' | 'partner' | 'event' | null
  author_user_id: string | null
  author_nickname: string | null
  language: string | null
  proposed_text: string | null
  current_text: string | null
  current_text_language: string | null
  proposed_attributes: Record<string, unknown> | null
  current_attributes: Record<string, unknown> | null
  /** The object in the private bucket `travel-diary-photos` (photo only). */
  storage_key: string | null
  created_at: string
  other_text_suggestion_ids: string[] | null
  current_photos: CurrentPhoto[] | null
  filter_verdict: string | null
  /** #1495: absent before db-tuggiApp 20261208120000, read as the app's. */
  origin?: SuggestionOrigin | null
  /** The route of a route suggestion; `route_name` is its name now, `null` when the route is gone. */
  route_id?: string | null
  route_name?: string | null
  /** The 1 to 3 suggested categories of a `category` suggestion, in the author's order. */
  categories?: string[] | null
  /** The POI's `primary_category` now, for a `category` suggestion. */
  current_category?: string | null
  /**
   * #1496: the one edit of the portal a `places` suggestion belongs to (the "envio" of BR-ROTA-010
   * items 4.d and 11.c); `null` in the origins `app` and `route`, absent before 20261208160000.
   */
  edit_id?: string | null
}

/** One card group of the queue: the suggestions of one edit of the portal, or one suggestion alone. */
export interface SubmissionGroup<T> {
  key: string
  editId: string | null
  items: T[]
}

/**
 * BR-ROTA-010 items 4.d and 11.c (#1496): the suggestions of one edit (`edit_id`) are read together,
 * as one "envio". The queue keeps its order (oldest first, item 3): a group stands where its first
 * suggestion stood. A suggestion without an edit is a group of one.
 */
export function groupByEdit<T extends Pick<PendingSuggestionRow, 'suggestion_id' | 'edit_id'>>(items: T[]): SubmissionGroup<T>[] {
  const groups: SubmissionGroup<T>[] = []
  const byEdit = new Map<string, SubmissionGroup<T>>()
  for (const item of items) {
    const editId = item.edit_id ?? null
    if (!editId) {
      groups.push({ key: item.suggestion_id, editId: null, items: [item] })
      continue
    }
    const group = byEdit.get(editId)
    if (group) {
      group.items.push(item)
      continue
    }
    const fresh = { key: `edit-${editId}`, editId, items: [item] }
    byEdit.set(editId, fresh)
    groups.push(fresh)
  }
  return groups
}

/** "Quem conta hoje" (`core.get_attraction_credit_lines`, BR-ROTA-009 item 4), without the "@". */
export interface CreditLine {
  role: 'discovered' | 'told'
  handle: string
  handle_kind: 'account' | 'partner'
}

/** What the page gets for one suggestion. */
export interface QueueItem extends PendingSuggestionRow {
  author_partner: AuthorPartner | null
  /** Signed URL of the suggested photo, for the curator only; `null` when it could not be signed. */
  photo_url: string | null
  /** The credit lines of the POI now, discovered first. */
  credits: CreditLine[]
}

/** The total of each chip, from the pending rows (the total of the bar is `all`). */
export function countByFilter(items: Pick<PendingSuggestionRow, 'kind'>[]): Record<KindFilter, number> {
  const out: Record<KindFilter, number> = { all: items.length, name: 0, text: 0, photo: 0, category: 0, facts: 0 }
  for (const item of items) out[filterOfKind(item.kind)] += 1
  return out
}

/**
 * The curator's correction before approving (BR-ROTA-009 item 2: spelling, grammar, a wrong fact).
 * `null`, absent or the text as sent approves as sent; otherwise 1 to `max` after trimming: 500 for a
 * text, 60 for a name (`correctionMax`, BR-ROTA-010 item 2.e).
 */
export function parseCorrectedText(
  value: unknown,
  proposed: string | null,
  max: number = SUGGESTION_TEXT_MAX
): { ok: true; text: string | null } | { ok: false; error: 'text_invalid' } {
  if (value === null || value === undefined) return { ok: true, text: null }
  if (typeof value !== 'string') return { ok: false, error: 'text_invalid' }
  const text = value.trim()
  if (text.length === 0 || [...text].length > max) return { ok: false, error: 'text_invalid' }
  return { ok: true, text: proposed !== null && text === proposed.trim() ? null : text }
}

/**
 * The category the curator approves (BR-ROTA-010 item 4.d, contract `banco-para-cms.md`, "Sugestão que
 * nasce do roteiro"): required for a `category` suggestion and one of its own categories; nothing for
 * any other kind. The database checks the same (`TGQ04` DETAIL `category`).
 */
export function parseApprovedCategory(
  value: unknown,
  row: Pick<PendingSuggestionRow, 'kind' | 'categories'>
): { ok: true; category: string | null } | { ok: false; error: 'category_invalid' } {
  if (row.kind !== 'category') return value === null || value === undefined ? { ok: true, category: null } : { ok: false, error: 'category_invalid' }
  if (typeof value !== 'string' || !(row.categories ?? []).includes(value)) return { ok: false, error: 'category_invalid' }
  return { ok: true, category: value }
}

/**
 * Where the approved photo goes in the public bucket: `suggestions/<attraction_id>/<suggestion_id>.<ext>`,
 * the extension of the private key, which is the path `core.approve_poi_suggestion` checks (`TGQ09`).
 * The author's id never enters the public name. `null` for a key that is not a suggestion photo.
 */
export function publicPhotoPath(attractionId: string, suggestionId: string, storageKey: string | null): string | null {
  const ext = /\.(jpg|jpeg|webp)$/i.exec(storageKey ?? '')?.[1]?.toLowerCase()
  return ext ? `suggestions/${attractionId}/${suggestionId}.${ext}` : null
}

export function photoFormatOf(path: string): 'jpeg' | 'webp' {
  return /\.webp$/i.test(path) ? 'webp' : 'jpeg'
}

/** One line of the table of fields: only the keys the suggestion brought (BR-ROTA-010 item 4.c). */
export interface AttributeChange {
  key: string
  before: unknown
  after: unknown
  changed: boolean
}

export function attributeChanges(
  proposed: Record<string, unknown> | null,
  current: Record<string, unknown> | null
): AttributeChange[] {
  return Object.entries(proposed ?? {}).map(([key, after]) => {
    const before = current?.[key] ?? null
    return { key, before, after, changed: JSON.stringify(before) !== JSON.stringify(after) }
  })
}

export type SuggestionActionError =
  | 'not_admin'
  | 'not_found'
  | 'already_decided'
  | 'cancelled'
  | 'poi_blocked'
  | 'reason_invalid'
  | 'text_invalid'
  | 'name_invalid'
  | 'category_invalid'
  | 'photo_missing'
  | 'photo_publish_failed'
  | 'not_available'
  | 'failed'

/** The errors of the three RPCs (contract, Parte 34, "Erros"). `details` is the SQLSTATE DETAIL. */
export function classifySuggestionError(
  code: string | undefined,
  details?: string | null
): { status: number; error: SuggestionActionError } {
  switch (code) {
    case '42501': return { status: 403, error: 'not_admin' }
    case 'TGQ01': return { status: 404, error: 'not_found' }
    // Decided another way while the curator looked: cancelled or replaced by the author, or decided.
    case 'TGQ07': return { status: 409, error: /cancelled|superseded/.test(details ?? '') ? 'cancelled' : 'already_decided' }
    case 'TGQ03': return { status: 409, error: 'poi_blocked' }
    case 'TGQ08': return { status: 400, error: 'reason_invalid' }
    case 'TGQ04': {
      if (/category/.test(details ?? '')) return { status: 400, error: 'category_invalid' }
      // #1496: the approved name out of 1 to 60 (BR-ROTA-010 item 2.e)
      return { status: 400, error: details === 'name' ? 'name_invalid' : 'text_invalid' }
    }
    case 'TGQ09': return { status: 409, error: 'photo_missing' }
    // the migration is not applied: the function does not exist
    case 'PGRST202': case '42883': return { status: 503, error: 'not_available' }
    default: return { status: 500, error: 'failed' }
  }
}

/**
 * A decision that answered: `approved`/`rejected`, `closed` for a route suggestion not promoted
 * (#1495), or `unchanged` when it was already so.
 */
export interface DecisionOutcome {
  outcome: string
  kind: PoiSuggestionKind
}
