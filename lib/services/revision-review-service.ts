/**
 * Reads of a version for the curator that the review of a route and the review of a package share (#1612, #1623): the
 * document of `core.get_tips_revision_v1`, the signed diary photos, the event stops, and the mapping of a database
 * error to an HTTP answer. Neutral on purpose: neither review owns it (BR-ROTA-006 item 2.i, BR-ROTA-014).
 *
 * Nothing from a row goes to the log: ids and codes only.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { DIARY_PHOTO_BUCKET, REVIEW_PHOTO_URL_TTL_S } from '@/lib/routes/route-revisions'
import { isDoc, photoKeysOf, toReviewTip } from '@/lib/tips/tips-mapper'
import type { ReviewTip } from '@/lib/tips/tips'

export type Db = SupabaseClient

export type ReviewServiceError =
  | 'not_admin' | 'not_found' | 'already_decided' | 'invalid' | 'state_refused' | 'not_available' | 'failed'
export type Fail = { ok: false; status: number; error: ReviewServiceError; field?: string }
export type Result<T> = { ok: true; data: T } | Fail

export type PgError = { code?: string; details?: string | null } | null | undefined

/** The codes of the contract (42501, TGW08, TGW18, TGK03 to TGK06, 22023) to an HTTP answer. */
export function classifyReviewError(error: PgError): Fail {
  const code = error?.code
  const detail = typeof error?.details === 'string' ? error.details.replace(/^.*?:\s*/, '') : undefined
  switch (code) {
    case '42501': return { ok: false, status: 403, error: 'not_admin' }
    case 'TGW08':
    case 'TGK03': return { ok: false, status: 404, error: 'not_found' }
    case 'TGW18': return { ok: false, status: 409, error: 'already_decided' }
    case 'TGK04':
    case 'TGK05':
    case '22023': return { ok: false, status: 400, error: 'invalid', field: detail }
    case 'TGK06': return { ok: false, status: 409, error: 'state_refused' }
    case 'PGRST202': case '42883': case '42703': case 'PGRST205': case '42P01': return { ok: false, status: 503, error: 'not_available' }
    default: return { ok: false, status: 500, error: 'failed' }
  }
}

export const fail = (error: PgError, tag: string): Fail => {
  console.error(`[review] ${tag} refused:`, error?.code)
  return classifyReviewError(error)
}

/** Signs the diary photos of the versions for the review screen. A failed signature leaves the tip without the photo. */
export async function signPhotos(db: Db, keys: string[]): Promise<Map<string, string>> {
  const urls = new Map<string, string>()
  if (keys.length === 0) return urls
  const signed = await db.storage.from(DIARY_PHOTO_BUCKET).createSignedUrls(keys, REVIEW_PHOTO_URL_TTL_S)
  if (signed.error) console.error('[review] sign failed')
  for (const s of signed.data ?? []) if (s.path && s.signedUrl) urls.set(s.path, s.signedUrl)
  return urls
}

// ── the queue and the review ──────────────────────────────────────────────────────────────────

export async function readRevisionDoc(db: Db, revisionId: string): Promise<Result<Record<string, unknown>>> {
  const { data, error } = await db.schema('core').rpc('get_tips_revision_v1', { p_revision_id: revisionId })
  if (error) return fail(error, 'revision read')
  if (!isDoc(data)) return { ok: false, status: 404, error: 'not_found' }
  return { ok: true, data }
}

export const itemsOf = (doc: Record<string, unknown>): Array<Record<string, unknown>> => (Array.isArray(doc.items) ? doc.items.filter(isDoc) : [])

/** BR-EVENTO-010 item 2.d: the event stops of a version that the curator has not decided (the refs the approval body leaves out). */
export function eventsWithoutDecision(events: ReviewTip[], decisions: ReadonlyArray<{ itemRef: string }>): string[] {
  const decided = new Set(decisions.map((d) => d.itemRef.toLowerCase()))
  return events.filter((e) => !decided.has(e.id.toLowerCase())).map((e) => e.id)
}

export interface RouteEventsReview {
  /** The event stops of the version, as the curator reads an event tip (BR-ROTA-006 item 2.i, BR-EVENTO-010 items 2.d and 4.a). */
  events: ReviewTip[]
  /** The end the author asked for, or `null` (BR-ROTA-004 item 3.b). */
  authorValidUntil: string | null
}

/**
 * BR-ROTA-006 item 2.i: the event stops of a route version, from the same `core.get_tips_revision_v1` that serves the
 * packages. A version without event stops answers an empty list, and so does a database without the function
 * (`PGRST202`, before the migration of #1623). Any other failure is a failure, never "no events": the curator would
 * approve a version whose event stops he did not see, and the route would lose the extension of its end (BR-ROTA-004
 * item 3.b). The end the author asked for is read before the filter, so it shows on a route without events too.
 */
export async function readRouteEvents(db: Db, revisionId: string): Promise<Result<RouteEventsReview>> {
  const { data, error } = await db.schema('core').rpc('get_tips_revision_v1', { p_revision_id: revisionId })
  if (error?.code === 'PGRST202') return { ok: true, data: { events: [], authorValidUntil: null } }
  if (error) return fail(error, 'revision read')
  if (!isDoc(data)) return { ok: false, status: 404, error: 'not_found' }
  const until = data.author_valid_until
  const authorValidUntil = typeof until === 'string' ? until : null
  const items = itemsOf(data).filter((i) => i.kind === 'event')
  if (items.length === 0) return { ok: true, data: { events: [], authorValidUntil } }
  const urls = await signPhotos(db, photoKeysOf(items))
  return { ok: true, data: { events: items.map((i) => toReviewTip(i, urls, false)), authorValidUntil } }
}
