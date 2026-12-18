/**
 * #1612 (W4 of #1607): the server side of the CMS screens of the tips packages. Every decision is the database's
 * (contract `docs/contracts/portal-roteiros.md` section 17.8); this module shapes the calls and the answers.
 *
 * IDENTITY. The queue, the review and the decisions check `core.is_caller_platform_admin()` from the caller's JWT, so
 * they run on the curator's cookie client (`db`), never on the service role. The service role (`store`) does two things
 * only, both without personal data: write the poster of an event into the public image bucket, and read the nickname of
 * the author of a package (the CMS JWT has no grant on `drive.profiles`).
 *
 * Nothing from a row goes to the log: ids and codes only. The author's text, the link and the numbers never do.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { getSupabaseService } from '@/lib/core/supabase-client'
import {
  DIARY_PHOTO_BUCKET,
  POI_IMAGE_BUCKET,
  REVIEW_PHOTO_URL_TTL_S,
  isUuid,
  photoContentType,
} from '@/lib/routes/route-revisions'
import { approveRevision, rejectRevision, type ApprovalOutcome } from '@/lib/services/route-revision-service'
import {
  isDoc,
  photoKeysOf,
  toOfferQueueItem,
  toPackageRow,
  toQueueItem,
  toReviewTip,
  toTuggiOffer,
} from '@/lib/tips/tips-mapper'
import {
  eventPosterPath,
  TUGGI_OFFER_SEALS,
  tuggiOfferProblem,
  type OfferProblem,
  type RedeemWay,
  type EventDecision,
  type NewTuggiOffer,
  type OfferQueueItem,
  type PackageState,
  type ReviewTip,
  type TipsPackageRow,
  type TipsQueueItem,
  type TuggiOffer,
} from '@/lib/tips/tips'

type Db = SupabaseClient

export type TipsServiceError =
  | 'not_admin' | 'not_found' | 'already_decided' | 'invalid' | 'state_refused' | 'not_available' | 'failed'
export type Fail = { ok: false; status: number; error: TipsServiceError; field?: string }
export type Result<T> = { ok: true; data: T } | Fail

type PgError = { code?: string; details?: string | null } | null | undefined

/** The codes of the contract (42501, TGW08, TGW18, TGK03 to TGK06, 22023) to an HTTP answer. */
export function classifyTipsError(error: PgError): Fail {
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

const fail = (error: PgError, tag: string): Fail => {
  console.error(`[tips] ${tag} refused:`, error?.code)
  return classifyTipsError(error)
}

/** Signs the diary photos of the versions for the review screen. A failed signature leaves the tip without the photo. */
async function signPhotos(db: Db, keys: string[]): Promise<Map<string, string>> {
  const urls = new Map<string, string>()
  if (keys.length === 0) return urls
  const signed = await db.storage.from(DIARY_PHOTO_BUCKET).createSignedUrls(keys, REVIEW_PHOTO_URL_TTL_S)
  if (signed.error) console.error('[tips] sign failed')
  for (const s of signed.data ?? []) if (s.path && s.signedUrl) urls.set(s.path, s.signedUrl)
  return urls
}

// ── the queue and the review ──────────────────────────────────────────────────────────────────

async function readRevisionDoc(db: Db, revisionId: string): Promise<Result<Record<string, unknown>>> {
  const { data, error } = await db.schema('core').rpc('get_tips_revision_v1', { p_revision_id: revisionId })
  if (error) return fail(error, 'revision read')
  if (!isDoc(data)) return { ok: false, status: 404, error: 'not_found' }
  return { ok: true, data }
}

/** `core.list_pending_tips_revisions` and, per version, `core.get_tips_revision_v1`: the outcome of each item and the offers with their contact. */
export async function listTipsQueue(db: Db): Promise<Result<TipsQueueItem[]>> {
  const { data, error } = await db.schema('core').rpc('list_pending_tips_revisions')
  if (error) return fail(error, 'queue')
  const rows = (Array.isArray(data) ? data : []).filter(isDoc)
  const docs = await Promise.all(rows.map((r) => readRevisionDoc(db, String(r.revision_id))))
  const bad = docs.find((d): d is Fail => !d.ok)
  if (bad) return bad
  const revisions = docs.map((d) => (d as { ok: true; data: Record<string, unknown> }).data)
  const urls = await signPhotos(db, photoKeysOf(revisions.flatMap((r) => (Array.isArray(r.items) ? r.items.filter(isDoc) : []))))
  return { ok: true, data: rows.map((r, i) => toQueueItem(r, revisions[i], urls)) }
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

export interface TipsApproval {
  approval: ApprovalOutcome
  /** What happened to the posters of the events the approval made (BR-EVENTO-010 item 4). */
  posters: 'none' | 'copied' | 'failed'
}

export interface ParsedDecision extends EventDecision {
  itemRef: string
}

/** The body of the approval: the curator's choice per event tip. Out of shape is `null`. */
export function parseDecisions(value: unknown): ParsedDecision[] | null {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 50) return null
  const out: ParsedDecision[] = []
  for (const d of value) {
    if (!isDoc(d) || !isUuid(d.itemRef) || typeof d.linkVenue !== 'boolean') return null
    if (d.existingEventId !== null && d.existingEventId !== undefined && !isUuid(d.existingEventId)) return null
    out.push({ itemRef: d.itemRef.toLowerCase(), linkVenue: d.linkVenue, existingEventId: d.existingEventId ? String(d.existingEventId).toLowerCase() : null })
  }
  return out
}

/**
 * BR-ROTA-014 item 5, BR-EVENTO-010 items 4, 5 and 10: records the decision of each event tip, approves the version with
 * the only approval of a route version (`core.approve_route_revision`, then translation and the push to the author), and
 * copies the poster of each event the approval made to the public bucket: the key of the diary stops opening when the
 * package leaves the air, and the event stays (contract 17.8).
 */
export async function approveTipsRevision(
  db: Db,
  revisionId: string,
  decisions: ParsedDecision[],
  accessToken: string | null,
  store: Db = getSupabaseService(),
): Promise<Result<TipsApproval>> {
  const before = await readRevisionDoc(db, revisionId)
  if (!before.ok) return before
  const eventRefs = new Set(itemsOf(before.data).filter((i) => i.kind === 'event').map((i) => String(i.ref)))
  for (const d of decisions) {
    if (!eventRefs.has(d.itemRef)) continue
    const { error } = await db.schema('core').rpc('set_tip_event_decision', {
      p_revision_id: revisionId, p_item_ref: d.itemRef, p_link_venue: d.linkVenue, p_existing_event_id: d.existingEventId,
    })
    if (error) return fail(error, 'event decision')
  }
  // The decisions are read again, so the poster goes only to an event the tip made (not to one it was tied to).
  const decided = decisions.length > 0 ? await readRevisionDoc(db, revisionId) : before
  const approved = await approveRevision(db, revisionId, accessToken)
  if (!approved.ok) {
    const e = approved.error
    return { ok: false, status: approved.status, error: e === 'not_admin' ? 'not_admin' : e === 'already_decided' ? 'already_decided' : e === 'revision_not_found' ? 'not_found' : 'failed' }
  }
  const after = await readRevisionDoc(db, revisionId)
  const posters = decided.ok && after.ok ? await copyEventPosters(db, store, decided.data, after.data) : 'failed'
  return { ok: true, data: { approval: approved.data, posters } }
}

const itemsOf = (doc: Record<string, unknown>): Array<Record<string, unknown>> => (Array.isArray(doc.items) ? doc.items.filter(isDoc) : [])

/** The poster of the event the tip made: the first photo of the tip, copied to the public bucket, set as the image when there is none. */
async function copyEventPosters(db: Db, store: Db, before: Record<string, unknown>, after: Record<string, unknown>): Promise<TipsApproval['posters']> {
  const eventOf = new Map(itemsOf(after).map((i) => [String(i.ref), typeof i.event_id === 'string' ? i.event_id : null]))
  let result: TipsApproval['posters'] = 'none'
  for (const item of itemsOf(before)) {
    const tied = isDoc(item.decision) && typeof item.decision.existing_event_id === 'string'
    const eventId = eventOf.get(String(item.ref))
    const key = Array.isArray(item.photo_keys) ? item.photo_keys.find((k): k is string => typeof k === 'string') : undefined
    if (item.kind !== 'event' || tied || !eventId || !key) continue
    const done = await copyPoster(db, store, eventId, key)
    if (done === 'failed') result = 'failed'
    else if (done === 'copied' && result === 'none') result = 'copied'
  }
  return result
}

async function copyPoster(db: Db, store: Db, eventId: string, photoKey: string): Promise<'copied' | 'kept' | 'failed'> {
  const target = eventPosterPath(eventId, photoKey)
  if (!target) return 'failed'
  const current = await db.schema('core').from('attractions').select('image_url').eq('id', eventId).maybeSingle()
  if (current.error) {
    console.error('[tips] poster read refused:', current.error.code)
    return 'failed'
  }
  if ((current.data as { image_url?: string | null } | null)?.image_url) return 'kept'
  const file = await db.storage.from(DIARY_PHOTO_BUCKET).download(photoKey)
  if (file.error || !file.data) {
    console.error('[tips] poster download failed:', eventId)
    return 'failed'
  }
  const up = await store.storage.from(POI_IMAGE_BUCKET).upload(target, file.data, { upsert: true, contentType: photoContentType(target) })
  if (up.error) {
    console.error('[tips] poster publish failed:', eventId)
    return 'failed'
  }
  const publicUrl = store.storage.from(POI_IMAGE_BUCKET).getPublicUrl(target).data.publicUrl
  // Only when the event has no image: a repeated approval never overwrites a curator's later choice.
  const set = await db.schema('core').from('attractions').update({ image_url: publicUrl }).eq('id', eventId).is('image_url', null)
  if (set.error) {
    console.error('[tips] poster image refused:', set.error.code)
    return 'failed'
  }
  return 'copied'
}

/** BR-ROTA-006 item 3: the refusal with the reason the author reads; the same call as the route. */
export async function rejectTipsRevision(db: Db, revisionId: string, reason: string, accessToken: string | null): Promise<Result<null>> {
  const done = await rejectRevision(db, revisionId, reason, accessToken)
  if (done.ok) return { ok: true, data: null }
  const e = done.error
  return { ok: false, status: done.status, error: e === 'not_admin' ? 'not_admin' : e === 'already_decided' ? 'already_decided' : e === 'revision_not_found' ? 'not_found' : e === 'invalid_text' ? 'invalid' : 'failed' }
}

// ── the packages ──────────────────────────────────────────────────────────────────────────────

const STATUS_OF_STATE: Record<PackageState, string[]> = {
  draft: [], in_review: ['pending_review'], live: ['active'], paused: ['paused'], rejected: [], removed: ['removed_by_author', 'removed_by_moderation'],
}
const PACKAGES_READ_LIMIT = 300

export interface PackagesQuery {
  search: string
  state: PackageState | 'all'
  withOffer: boolean
}

/** The packs of tips (`core.custom_routes.kind = 'tips'`), newest first, with the counts of the version that counts. */
export async function listTipsPackages(db: Db, query: PackagesQuery, catalog: Db = getSupabaseService()): Promise<Result<TipsPackageRow[]>> {
  let q = db.schema('core').from('custom_routes')
    .select('id, name, slug, status, owner_user_id, live_revision_id, created_at')
    .eq('kind', 'tips').order('created_at', { ascending: false }).limit(PACKAGES_READ_LIMIT)
  if (query.state !== 'all') {
    const statuses = STATUS_OF_STATE[query.state]
    if (statuses.length === 0) return { ok: true, data: [] }
    q = q.in('status', statuses)
  }
  const routesRead = await q
  if (routesRead.error) return fail(routesRead.error, 'packages')
  const routes = (routesRead.data ?? []) as Array<Record<string, unknown>>
  const ids = routes.map((r) => String(r.id))
  if (ids.length === 0) return { ok: true, data: [] }

  const live = routes.map((r) => r.live_revision_id).filter((v): v is string => typeof v === 'string')
  const [liveRead, pendingRead] = await Promise.all([
    live.length ? db.schema('core').from('custom_route_revisions').select('id, route_id, stops').in('id', live) : Promise.resolve({ data: [], error: null }),
    db.schema('core').from('custom_route_revisions').select('id, route_id, stops').in('route_id', ids).eq('state', 'pending'),
  ])
  if (liveRead.error) return fail(liveRead.error, 'live versions')
  if (pendingRead.error) return fail(pendingRead.error, 'pending versions')
  const stopsOf = new Map<string, Array<Record<string, unknown>>>()
  for (const rev of [...(pendingRead.data ?? []), ...(liveRead.data ?? [])] as Array<{ route_id: string; stops: unknown }>) {
    stopsOf.set(rev.route_id, Array.isArray(rev.stops) ? rev.stops.filter(isDoc) : [])
  }

  const owners = [...new Set(routes.map((r) => r.owner_user_id).filter((v): v is string => typeof v === 'string'))]
  const nick = new Map<string, string>()
  if (owners.length) {
    const profiles = await catalog.schema('drive').from('profiles').select('id, nickname').in('id', owners)
    if (profiles.error) console.error('[tips] nicknames read refused:', profiles.error.code)
    for (const p of (profiles.data ?? []) as Array<{ id: string; nickname: string | null }>) if (p.nickname) nick.set(p.id, p.nickname)
  }

  const needle = query.search.trim().toLowerCase()
  const rows = routes
    .map((r) => toPackageRow(r, stopsOf.get(String(r.id)) ?? null, nick.get(String(r.owner_user_id)) ?? null))
    .filter((r) => (!query.withOffer || r.offerCount > 0) && (!needle || r.name.toLowerCase().includes(needle) || r.authorHandle.toLowerCase().includes(needle)))
  return { ok: true, data: rows }
}

// ── the offers of the Tuggi and the queue of offers ───────────────────────────────────────────

export async function listTuggiOffers(db: Db): Promise<Result<TuggiOffer[]>> {
  const { data, error } = await db.schema('core').rpc('cms_list_offers_v1', { p_owner_kind: 'tuggi' })
  if (error) return fail(error, 'offers')
  const rows = (Array.isArray(data) ? data : []).filter(isDoc)
  return { ok: true, data: rows.flatMap((o) => { const t = toTuggiOffer(o); return t ? [t] : [] }) }
}

/** The text language of what the curator types: the CMS is written in Brazilian Portuguese, and the pipeline translates from it. */
export const TUGGI_OFFER_LANGUAGE = 'pt-br'

/** The end of the validity day in Brazil, an absolute instant (BR-B2B-079 item 9). */
export function validUntilInstant(day: string | null): string | null {
  return day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? `${day}T23:59:59-03:00` : null
}

/** `core.cms_save_tuggi_offer_v1`: the offer of the Tuggi is born approved, with the seal the curator chose (BR-B2B-079 items 2.c, 4.b and 8). */
export async function createTuggiOffer(db: Db, offer: NewTuggiOffer, id: string): Promise<Result<TuggiOffer>> {
  const way = offer.redeem
  const { data, error } = await db.schema('core').rpc('cms_save_tuggi_offer_v1', {
    p_offer_id: id,
    p_offer: {
      name: offer.name.trim(),
      benefit: offer.benefit.trim(),
      seal: offer.seal,
      redeem_methods: [way],
      code: way === 'spoken_code' ? offer.code.trim() : null,
      link_url: way === 'link' ? offer.link.trim() : null,
      phone: way === 'call' ? offer.phone : null,
      whatsapp: way === 'whatsapp' ? offer.whatsapp : null,
      instruction: offer.instruction.trim() || null,
      valid_until: validUntilInstant(offer.validUntil),
      text_language: TUGGI_OFFER_LANGUAGE,
    },
  })
  if (error) return fail(error, 'offer save')
  const made = isDoc(data) ? toTuggiOffer(data) : null
  return made ? { ok: true, data: made } : { ok: false, status: 500, error: 'failed' }
}

/** BR-B2B-079 item 9: takes an offer of the Tuggi off the air; nothing is deleted. */
export async function retireTuggiOffer(db: Db, offerId: string): Promise<Result<null>> {
  const { error } = await db.schema('core').rpc('cms_set_tuggi_offer_state_v1', { p_offer_id: offerId, p_action: 'remove' })
  return error ? fail(error, 'offer state') : { ok: true, data: null }
}

/** BR-B2B-079 item 8: the versions of offers of creators and places waiting for a person, with the link, the numbers and the code. */
export async function listOfferQueue(db: Db): Promise<Result<OfferQueueItem[]>> {
  const { data, error } = await db.schema('core').rpc('list_pending_offer_versions')
  if (error) return fail(error, 'offer queue')
  const rows = (Array.isArray(data) ? data : []).filter(isDoc)
  return { ok: true, data: rows.flatMap((o) => { const t = toOfferQueueItem(o); return t ? [t] : [] }) }
}

/** `core.decide_offer_version`: approves, or refuses with the reason of up to 1,000 characters. */
export async function decideOfferVersion(db: Db, versionId: string, approve: boolean, reason: string | null): Promise<Result<null>> {
  const { error } = await db.schema('core').rpc('decide_offer_version', { p_version_id: versionId, p_approve: approve, p_reason: reason })
  return error ? fail(error, 'offer decision') : { ok: true, data: null }
}

const WAYS: readonly RedeemWay[] = ['spoken_code', 'link', 'call', 'whatsapp']

/** The body of a new offer of the Tuggi: the shape, then the rules of `core.offer_input` that the form also applies. */
export function parseNewOffer(body: unknown): { ok: true; offer: NewTuggiOffer } | { ok: false; problem: OfferProblem | null } {
  if (!isDoc(body)) return { ok: false, problem: null }
  const str = (v: unknown) => (typeof v === 'string' ? v : '')
  const seal = TUGGI_OFFER_SEALS.find((s) => s === body.seal) ?? null
  const redeem = WAYS.find((w) => w === body.redeem)
  const validUntil = typeof body.validUntil === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.validUntil) ? body.validUntil : null
  if (!redeem || (body.validUntil != null && validUntil === null)) return { ok: false, problem: null }
  const offer: NewTuggiOffer = {
    name: str(body.name), benefit: str(body.benefit), seal, redeem, code: str(body.code), link: str(body.link),
    phone: str(body.phone), whatsapp: str(body.whatsapp), instruction: str(body.instruction), validUntil,
  }
  const problem = tuggiOfferProblem(offer)
  return problem ? { ok: false, problem } : { ok: true, offer }
}
