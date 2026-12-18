/**
 * #996 — "Ver como o lojista": the CMS admin opens the partner's `/status` in the portal.
 * Contract: `docs/contracts/places-cms.md` §11 (workspace).
 *
 * Two signed tokens, one secret (`PORTAL_VIEW_SECRET`, Vercel only: the portal never holds it, it
 * forwards what it got and the CMS checks it):
 *  - `access`: minted by the admin's click, lives 5 minutes, opens ONE session. Single use is the
 *    audit row of the redemption, written with `id = jti` (`portal-view-service.ts`).
 *  - `session`: what the portal keeps in an httpOnly cookie for 30 minutes; every read of the
 *    partner's submission carries it back here.
 * Both name what is viewed and the admin who asked. The `kind` is signed, so an access cannot be
 * replayed as a session nor a session as an access.
 *
 * #1424, contract §11.1: what is viewed is exactly one subject, also signed. `s` is a portal
 * submission (the place view, `READS`); `c` is a `partner.clients` record of a person without a
 * place (creator, influencer, driver, tour guide), read through `PARTNER_READS`. A token without `c`
 * is the place token of #996 and still verifies. A session reads only the list of its own subject.
 *
 * #1430, BR-B2B-062 item 4: the view also saves what the partner saves, from `WRITES` (place) or
 * `PARTNER_WRITES` (person), and never a legal act of the person (item 4.c). The lists here are the
 * same as the database's (`partner.portal_view_write`, `partner.portal_view_partner_write`).
 *
 * Shape: `base64url(json).base64url(hmac-sha256)`. Pure and Node-only (`node:crypto`).
 */

import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { DIARY_PHOTO_BUCKET } from '../routes/route-revisions'

export const PORTAL_VIEW_ACCESS_SECONDS = 5 * 60
export const PORTAL_VIEW_SESSION_SECONDS = 30 * 60

/** A secret shorter than this is a mistake in the environment, and the feature stays off. */
const MIN_SECRET_LENGTH = 32
/** A token of ours is about 250 characters; anything far longer is not worth an HMAC. */
const MAX_TOKEN_LENGTH = 1024
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type PortalViewKind = 'access' | 'session'

/** What a token is about: a portal submission (`s`) or a person's partner record (`c`), never both. */
export type PortalViewSubject = { submissionId: string; clientId?: undefined } | { clientId: string; submissionId?: undefined }

export interface PortalViewClaims {
  kind: PortalViewKind
  /** The portal submission being viewed; `null` in the view of a person's record. */
  submissionId: string | null
  /** #1424: the `partner.clients` id of the person being viewed; `null` in the view of a submission. */
  clientId: string | null
  /** `auth.users.id` of the CMS admin who asked. */
  adminId: string
  /** One per token; the access's is the id of its redemption audit row. */
  jti: string
  /** Unix seconds. */
  expiresAt: number
}

export type VerifyFailure = 'malformed' | 'bad_signature' | 'wrong_kind' | 'expired'

/** The secret from the environment, or `null` when it is missing or too short (fails closed). */
export function portalViewSecret(env: Record<string, string | undefined> = process.env): string | null {
  const value = (env.PORTAL_VIEW_SECRET ?? '').trim()
  return value.length >= MIN_SECRET_LENGTH ? value : null
}

const mac = (secret: string, payload: string) => createHmac('sha256', secret).update(payload, 'utf8').digest('base64url')

export function signPortalView(
  secret: string,
  input: { kind: PortalViewKind; adminId: string; nowSeconds: number } & PortalViewSubject
): { token: string; claims: PortalViewClaims } {
  const lifetime = input.kind === 'access' ? PORTAL_VIEW_ACCESS_SECONDS : PORTAL_VIEW_SESSION_SECONDS
  const claims: PortalViewClaims = {
    kind: input.kind,
    submissionId: input.clientId === undefined ? input.submissionId : null,
    clientId: input.clientId ?? null,
    adminId: input.adminId,
    jti: randomUUID(),
    expiresAt: input.nowSeconds + lifetime,
  }
  const subject = claims.clientId !== null ? { c: claims.clientId } : { s: claims.submissionId }
  const payload = Buffer.from(
    JSON.stringify({ v: 1, k: claims.kind, ...subject, a: claims.adminId, j: claims.jti, e: claims.expiresAt }),
    'utf8'
  ).toString('base64url')
  return { token: `${payload}.${mac(secret, payload)}`, claims }
}

export function verifyPortalView(
  secret: string,
  token: unknown,
  expected: PortalViewKind,
  nowSeconds: number
): { ok: true; claims: PortalViewClaims } | { ok: false; reason: VerifyFailure } {
  if (typeof token !== 'string' || token.length > MAX_TOKEN_LENGTH) return { ok: false, reason: 'malformed' }
  const parts = token.split('.')
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: 'malformed' }
  const [payload, signature] = parts
  const want = Buffer.from(mac(secret, payload))
  const got = Buffer.from(signature)
  if (want.length !== got.length || !timingSafeEqual(want, got)) return { ok: false, reason: 'bad_signature' }

  let raw: unknown
  try {
    raw = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
  } catch {
    return { ok: false, reason: 'malformed' }
  }
  const r = (raw ?? {}) as Record<string, unknown>
  if (r.v !== 1 || typeof r.e !== 'number' || !Number.isInteger(r.e)) return { ok: false, reason: 'malformed' }
  // Exactly one subject: a submission or (#1424) a person's record. Both, or neither, is not a token of ours.
  const hasSubmission = Object.prototype.hasOwnProperty.call(r, 's')
  if (hasSubmission === Object.prototype.hasOwnProperty.call(r, 'c')) return { ok: false, reason: 'malformed' }
  const subject = hasSubmission ? r.s : r.c
  if (typeof subject !== 'string' || !UUID.test(subject) || typeof r.a !== 'string' || !UUID.test(r.a)) return { ok: false, reason: 'malformed' }
  if (typeof r.j !== 'string' || !UUID.test(r.j)) return { ok: false, reason: 'malformed' }
  if (r.k !== expected) return { ok: false, reason: 'wrong_kind' }
  const lifetime = expected === 'access' ? PORTAL_VIEW_ACCESS_SECONDS : PORTAL_VIEW_SESSION_SECONDS
  // Past its end, or claiming to last longer than any token we mint: refused either way.
  if (r.e <= nowSeconds || r.e - nowSeconds > lifetime) return { ok: false, reason: 'expired' }
  return {
    ok: true,
    claims: {
      kind: expected,
      submissionId: hasSubmission ? subject : null,
      clientId: hasSubmission ? null : subject,
      adminId: r.a,
      jti: r.j,
      expiresAt: r.e,
    },
  }
}

// ── What the view may read and save (#996, #1424, #1430) ─────────────────────────────────

/**
 * The type of every argument a read or a write of the view takes, as the contract states it
 * (`places-cms.md` §11.1, block #1430; `parceiro-sem-local.md` §9.13). Which function takes which
 * argument is the list of each view, below. Keys inside `p_changes`, `p_answers` and `p_document`
 * are the function's own to check (the database keeps no second list).
 */
const ARG_KINDS = {
  p_submission_id: 'subject',
  p_billing_period: 'period',
  p_version: 'code',
  p_voucher_code: 'code',
  p_query: 'text',
  p_south: 'coordinate',
  p_west: 'coordinate',
  p_north: 'coordinate',
  p_east: 'coordinate',
  p_limit: 'limit',
  p_month: 'day',
  p_document: 'document',
  p_changes: 'object',
  p_answers: 'object',
  p_kind: 'text',
  p_photo_path: 'text',
  p_text: 'text',
  p_body: 'text',
  p_name: 'text',
  p_note: 'text',
  p_slot: 'integer',
  p_latitude: 'number',
  p_longitude: 'number',
  p_request_id: 'uuid',
  p_attraction_id: 'uuid',
  p_suggestion_id: 'uuid',
  p_attraction_ids: 'uuids',
  // #1433 Roteiros (contract `places-cms.md` §11.2): the ids, the version, the text of a draft, the measures of its
  // path (any integer of the database: a car route passes 1000 km), the stops (any JSON, judged by
  // `save_route_draft` with TGW17 as for the Portal) and the audiences (a list of texts).
  p_draft_id: 'uuid',
  p_route_id: 'uuid',
  p_photo_id: 'uuid',
  p_revision_no: 'integer',
  p_description: 'text',
  p_visibility: 'text',
  p_travel_mode: 'text',
  p_polyline: 'text',
  p_cover_photo_key: 'text',
  p_text_language: 'text',
  p_distance_m: 'int4',
  p_duration_s: 'int4',
  p_stops: 'json',
  p_good_for: 'texts',
  // #1602 (contract `portal-roteiros.md` §3.4): where the route is, as one object or null; the function judges its six keys.
  p_place: 'json',
  // #1479 the route import (contract `portal-roteiros.md` §13.8, `places-cms.md` §11.3).
  p_import_id: 'uuid',
} as const

type ArgName = keyof typeof ARG_KINDS
type FnList = Record<string, readonly ArgName[]>

/**
 * #1433 (contract `places-cms.md` §11.2, BR-ROTA-006 item 1): the `drive.*` reads of Roteiros, the same in both views.
 * Their names do not start with `portal_`: the lists decide, never a prefix. The database runs each one as the
 * owner, so the view sees the owner's routes and its `can_publish_routes`, nothing more.
 */
const ROUTE_READS = {
  can_publish_routes: [],
  get_my_route_list: [],
  get_my_route_draft: ['p_draft_id'],
  get_my_route_revision: ['p_route_id', 'p_revision_no'],
  search_route_stop_pois: ['p_south', 'p_west', 'p_north', 'p_east', 'p_query', 'p_limit'],
  // #1479 (places-cms.md §11.3): the import the partner started, read as the owner. Starting one is the Edge Function.
  get_my_route_import: ['p_import_id'],
  // #1479 (places-cms.md §11.3, portal-roteiros.md §13.8): the owner's imports, no argument.
  get_my_route_imports: [],
  // #1497 (BR-ROTA-006 item 5.c.i): the owner's deleted routes still inside the 30 days, no argument.
  get_my_removed_routes: [],
  // #1497: the closed list of POI categories (`core.poi_category_vocabulary`, BR-ROTA-009 item 7.a). It lives in
  // `core`, not `drive`; the CMS never picks the schema: `partner.portal_view_call` runs each name by its own CASE.
  poi_category_vocabulary: [],
} as const satisfies FnList

/**
 * #1433: the `drive.*` writes of Roteiros, the same in both views, with the 13 arguments of `save_route_draft` as the
 * Portal sends them (`saveArgs`). The send goes to review as the owner's does (BR-ROTA-006 item 3); none is a legal act.
 */
const ROUTE_WRITES = {
  save_route_draft: [
    'p_draft_id',
    'p_name',
    'p_description',
    'p_visibility',
    'p_travel_mode',
    'p_stops',
    'p_polyline',
    'p_distance_m',
    'p_duration_s',
    'p_cover_photo_key',
    'p_good_for',
    'p_text_language',
    'p_place',
  ],
  submit_route_draft: ['p_draft_id'],
  delete_route_draft: ['p_draft_id'],
  delete_route_draft_photo: ['p_photo_id'],
  remove_my_route: ['p_route_id'],
  cancel_my_route_revision: ['p_route_id'],
  // #1479 (places-cms.md §11.3): ties a ready import to the draft the view just saved from it.
  mark_route_import_used: ['p_import_id', 'p_draft_id'],
  // #1497 (BR-ROTA-006 items 5.a, 5.b, 5.c.iii): pause, resume and restore a route of the owner. The database
  // checks the route is the owner's and in the state each one asks; none is a legal act (BR-B2B-062 item 4.c).
  restore_my_route: ['p_route_id'],
  pause_my_route: ['p_route_id'],
  resume_my_route: ['p_route_id'],
} as const satisfies FnList

/** #1433: the names of Roteiros, so a refusal of theirs travels with its code (`TGW*`) for the Portal's sentence. */
export const PORTAL_VIEW_ROUTE_FUNCTIONS: readonly string[] = [...Object.keys(ROUTE_READS), ...Object.keys(ROUTE_WRITES)]

/**
 * The `core.portal_*` reads of the place panel, and the arguments each one takes. The ONLY list:
 * the portal forwards any name and this decides. `partner.portal_view_call` keeps the same one.
 * #1430: the brand and the guide profile join, so the view shows every section the partner sees
 * (BR-B2B-062 item 4.a). `p_submission_id`, when the function takes it, must be the viewed submission.
 */
const READS = {
  portal_list_submissions: [],
  portal_get_submission: ['p_submission_id'],
  portal_list_messages: ['p_submission_id'],
  portal_get_contract: ['p_submission_id'],
  portal_get_accepted_terms: ['p_submission_id'],
  portal_get_subscription: ['p_submission_id'],
  portal_get_payout_pix_key: ['p_submission_id'],
  portal_list_place_charges: ['p_submission_id'],
  portal_get_place_media: ['p_submission_id'],
  portal_get_place_profile: ['p_submission_id'],
  portal_get_partner_brand: ['p_submission_id'],
  portal_get_guide_profile: ['p_submission_id'],
  portal_get_partner_picks: ['p_submission_id'],
  portal_get_partner_messages: ['p_submission_id'],
  portal_search_partner_pick_candidates: ['p_south', 'p_west', 'p_north', 'p_east', 'p_query', 'p_limit', 'p_submission_id'],
  portal_get_terms: ['p_submission_id', 'p_version'],
  portal_quote: ['p_billing_period', 'p_voucher_code'],
  ...ROUTE_READS,
} as const satisfies FnList

/**
 * Contract `places-cms.md` §11.1 item 4 and `parceiro-sem-local.md` §9.13: the reads of the panel of
 * a person without a place. The ONLY list for a session of a record; `partner.portal_view_partner_call`
 * keeps the same one. #1430: the brand and the history join (BR-B2B-062 item 4.a, BR-B2B-066 item
 * 12.e). The document leaves only as `portal_my_partner_data_v1` masks it (BR-B2B-066 item 5.b), and
 * `portal_my_document_change_terms_v1` reads the term only: the change itself is a legal act, off every list.
 */
const PARTNER_READS = {
  portal_list_submissions: [],
  portal_my_partner_v1: [],
  portal_my_partner_data_v1: [],
  portal_my_contract_v1: [],
  portal_my_accepted_terms_v1: [],
  portal_my_measures_v1: ['p_month'],
  portal_my_creations_v1: [],
  portal_my_guide_profile_v1: [],
  portal_my_partner_brand_v1: [],
  portal_my_history_v1: [],
  portal_my_document_change_terms_v1: ['p_document'],
  portal_get_partner_picks: ['p_submission_id'],
  portal_get_partner_messages: ['p_submission_id'],
  portal_search_partner_pick_candidates: ['p_south', 'p_west', 'p_north', 'p_east', 'p_query', 'p_limit', 'p_submission_id'],
  portal_quote: ['p_billing_period', 'p_voucher_code'],
  ...ROUTE_READS,
} as const satisfies FnList

/**
 * #1430, BR-B2B-062 item 4.b: what the admin saves in the place view, the same writes the partner
 * makes, run by `partner.portal_view_write` as the owner. Same names and keys as its `c_writes`.
 * Off on purpose, because they are legal acts of the person (item 4.c): `portal_submit` (it always
 * carries the acceptance), every acceptance, every payment and every account link.
 */
const WRITES = {
  portal_update_place_profile: ['p_submission_id', 'p_changes'],
  portal_update_guide_profile: ['p_submission_id', 'p_changes'],
  portal_update_partner_brand: ['p_submission_id', 'p_changes'],
  portal_propose_place_change: ['p_submission_id', 'p_kind', 'p_slot', 'p_photo_path', 'p_text'],
  portal_withdraw_place_change: ['p_submission_id', 'p_request_id'],
  portal_answer_changes_request: ['p_submission_id', 'p_body'],
  portal_save_draft: ['p_submission_id', 'p_answers'],
  portal_consume_generation: ['p_submission_id', 'p_kind'],
  portal_create_draft: [],
  portal_add_partner_pick: ['p_attraction_id', 'p_submission_id'],
  portal_remove_partner_pick: ['p_attraction_id', 'p_submission_id'],
  portal_reorder_partner_picks: ['p_attraction_ids', 'p_submission_id'],
  portal_suggest_partner_pick: ['p_name', 'p_latitude', 'p_longitude', 'p_note', 'p_submission_id'],
  portal_cancel_partner_pick_suggestion: ['p_suggestion_id', 'p_submission_id'],
  ...ROUTE_WRITES,
} as const satisfies FnList

/**
 * #1430: the writes of the person view, run by `partner.portal_view_partner_write`. Same names and
 * keys as its `c_writes`. The document change, every acceptance, payment and link stay off (item 4.c).
 */
const PARTNER_WRITES = {
  portal_update_my_partner_data_v1: ['p_changes'],
  portal_update_my_guide_profile_v1: ['p_changes'],
  portal_update_my_partner_brand_v1: ['p_changes'],
  portal_create_draft: [],
  portal_add_partner_pick: ['p_attraction_id', 'p_submission_id'],
  portal_remove_partner_pick: ['p_attraction_id', 'p_submission_id'],
  portal_reorder_partner_picks: ['p_attraction_ids', 'p_submission_id'],
  portal_suggest_partner_pick: ['p_name', 'p_latitude', 'p_longitude', 'p_note', 'p_submission_id'],
  portal_cancel_partner_pick_suggestion: ['p_suggestion_id', 'p_submission_id'],
  ...ROUTE_WRITES,
} as const satisfies FnList

export type PortalViewRead = keyof typeof READS
export type PortalViewPartnerRead = keyof typeof PARTNER_READS
export type PortalViewWrite = keyof typeof WRITES
export type PortalViewPartnerWrite = keyof typeof PARTNER_WRITES
export const PORTAL_VIEW_READS = Object.keys(READS) as PortalViewRead[]
export const PORTAL_VIEW_PARTNER_READS = Object.keys(PARTNER_READS) as PortalViewPartnerRead[]
export const PORTAL_VIEW_WRITES = Object.keys(WRITES) as PortalViewWrite[]
export const PORTAL_VIEW_PARTNER_WRITES = Object.keys(PARTNER_WRITES) as PortalViewPartnerWrite[]

const SHORT_TEXT = /^[\p{L}\p{N} ._-]{1,40}$/u
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/
const MAX_IDS = 1000

/** `AAAA-MM-DD` that names a real day; `2026-02-30` is not one. */
function isIsoDay(value: string): boolean {
  if (!ISO_DAY.test(value)) return false
  const day = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === value
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isUuid = (v: unknown) => typeof v === 'string' && UUID.test(v)
const isWithin = (v: unknown, bound: number) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= bound
const isIntegerWithin = (v: unknown, bound: number) => Number.isInteger(v) && Math.abs(v as number) < bound
/** The largest `integer` of the database (int4). */
const INT4_MAX = 2_147_483_647
/** The most audiences one draft carries, as the database caps the list. */
const MAX_TEXTS = 100

/** One argument against its type. `p_submission_id` is checked by the caller, against the session. */
function argFits(name: ArgName, value: unknown): boolean {
  switch (ARG_KINDS[name]) {
    case 'subject':
      return true
    case 'period':
      return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 12
    case 'code':
      return value === null || (typeof value === 'string' && SHORT_TEXT.test(value))
    case 'text':
      return value === null || typeof value === 'string'
    case 'coordinate':
      return value === null || isWithin(value, 1000)
    case 'limit':
      return value === null || isIntegerWithin(value, 1000)
    case 'day':
      return value === null || (typeof value === 'string' && isIsoDay(value))
    case 'document':
      return value === null || isObject(value)
    case 'object':
      return isObject(value)
    case 'integer':
      return value === null || isIntegerWithin(value, 1_000_000)
    case 'number':
      return value === null || isWithin(value, 1_000_000)
    case 'uuid':
      return value === null || isUuid(value)
    case 'uuids':
      return Array.isArray(value) && value.length <= MAX_IDS && value.every(isUuid)
    case 'int4':
      return value === null || (Number.isInteger(value) && Math.abs(value as number) <= INT4_MAX)
    case 'json':
      return value !== undefined
    case 'texts':
      return value === null || (Array.isArray(value) && value.length <= MAX_TEXTS && value.every((v) => typeof v === 'string'))
  }
}

/**
 * The call, when `fn` is on `list` and every argument is one it takes, of its type; `null`
 * otherwise. `submissionId` is the viewed submission of a place view: `p_submission_id` is then
 * required where the function takes it and must be that one, so the caller cannot drop it to
 * reach some other overload. A person view passes `null`: `p_submission_id` is then only `null`
 * or absent (a person is found by its account, never by a submission).
 */
function checkedCall<L extends FnList>(
  list: L,
  fn: unknown,
  args: unknown,
  submissionId: string | null
): { fn: keyof L & string; args: Record<string, unknown> } | null {
  if (typeof fn !== 'string' || !Object.prototype.hasOwnProperty.call(list, fn)) return null
  const given = args === undefined || args === null ? {} : args
  if (!isObject(given)) return null
  const allowed: readonly string[] = list[fn]
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(given)) {
    if (!allowed.includes(key) || !argFits(key as ArgName, value)) return null
    out[key] = value
  }
  if (submissionId === null) {
    if (out.p_submission_id !== undefined && out.p_submission_id !== null) return null
  } else if (allowed.includes('p_submission_id') && out.p_submission_id !== submissionId) {
    return null
  }
  return { fn, args: out }
}

/** A read of the place panel for THIS submission (`READS`); `null` otherwise. */
export function portalViewRead(fn: unknown, args: unknown, submissionId: string) {
  return checkedCall(READS, fn, args, submissionId) as { fn: PortalViewRead; args: Record<string, unknown> } | null
}

/** A read of a person's panel (`PARTNER_READS`); `null` otherwise. */
export function portalViewPartnerRead(fn: unknown, args: unknown) {
  return checkedCall(PARTNER_READS, fn, args, null) as { fn: PortalViewPartnerRead; args: Record<string, unknown> } | null
}

/** #1430: a write of the place panel for THIS submission (`WRITES`); `null` otherwise. */
export function portalViewWrite(fn: unknown, args: unknown, submissionId: string) {
  return checkedCall(WRITES, fn, args, submissionId) as { fn: PortalViewWrite; args: Record<string, unknown> } | null
}

/** #1430: a write of a person's panel (`PARTNER_WRITES`); `null` otherwise. */
export function portalViewPartnerWrite(fn: unknown, args: unknown) {
  return checkedCall(PARTNER_WRITES, fn, args, null) as { fn: PortalViewPartnerWrite; args: Record<string, unknown> } | null
}

// ── The photo of a place change (#1430) ─────────────────────────────────────────────────

/** The extensions the bucket and `partner.place_change_photo_path` accept. */
export const PORTAL_VIEW_PHOTO_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp'] as const
export type PortalViewPhotoExtension = (typeof PORTAL_VIEW_PHOTO_EXTENSIONS)[number]

export const isPortalViewPhotoExtension = (v: unknown): v is PortalViewPhotoExtension =>
  typeof v === 'string' && (PORTAL_VIEW_PHOTO_EXTENSIONS as readonly string[]).includes(v)

/**
 * `<submission_id>/changes/<uuid>.<ext>`, the path the portal uploads a proposed photo to
 * (`tuggi-places` `changePhotoPath`) and the only one `portal_propose_place_change` accepts
 * (`partner.place_change_photo_path`). Lower case: the database compares the text.
 */
export function placeChangePhotoPath(submissionId: string, ext: PortalViewPhotoExtension, id: string = randomUUID()): string {
  return `${submissionId.toLowerCase()}/changes/${id.toLowerCase()}.${ext}`
}

// ── #1431: the account functions and the private thumbnails of the view ────────────────

/** The bucket of the account's own photo (`register-profile-photo`, contract `foto-de-perfil.md`). */
export const PROFILE_PHOTOS_BUCKET = 'profile-photos'
/** The bucket of a portal submission's photos (`place-submission-photos`). */
const SUBMISSION_PHOTOS_BUCKET = 'place-submission-photos'

/** `<owner>/<uuid>.jpg`, lower case: the only key `register-profile-photo` and `drive.set_profile_photo_as` accept. */
export function profilePhotoPath(ownerId: string, id: string = randomUUID()): string {
  return `${ownerId.toLowerCase()}/${id.toLowerCase()}.jpg`
}

const UUID_TEXT = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const PROFILE_FILE = new RegExp(`^${UUID_TEXT}\\.jpg$`)
const SUBMISSION_FILE = new RegExp(`^(facade|gallery|changes)/${UUID_TEXT}\\.(jpg|jpeg|png|webp)$`)

/** A key of the owner's own folder in `profile-photos`, the shape the function screens. */
export function isOwnersProfilePhoto(path: unknown, ownerId: string): path is string {
  if (typeof path !== 'string') return false
  const prefix = `${ownerId.toLowerCase()}/`
  return path.startsWith(prefix) && PROFILE_FILE.test(path.slice(prefix.length))
}

/** A photo of the viewed submission's folder (`facade/`, `gallery/`, `changes/`), never another. */
export function isSubmissionPhoto(path: unknown, submissionId: string): path is string {
  if (typeof path !== 'string') return false
  const prefix = `${submissionId.toLowerCase()}/`
  return path.startsWith(prefix) && SUBMISSION_FILE.test(path.slice(prefix.length))
}

/**
 * #1433: `<owner>/route-drafts/<draft>/<uuid>.jpg` in `travel-diary-photos`, the one key `register-diary-photo` takes for a
 * route draft's photo (contract `portal-roteiros.md` §8.1), lower case. The CMS picks the file's uuid; it is the photo id.
 */
export function routeDraftPhotoPath(ownerId: string, draftId: string, id: string = randomUUID()): string {
  return `${ownerId.toLowerCase()}/route-drafts/${draftId.toLowerCase()}/${id.toLowerCase()}.jpg`
}

const ROUTE_DRAFT_FILE = new RegExp(`^route-drafts/${UUID_TEXT}/${UUID_TEXT}\\.jpg$`)

/**
 * #1433: a route draft's photo of the owner's own folder, never another account's. It fences the reads the view signs
 * and the keys the CMS deletes with `service_role`, which would take any object it is given.
 */
export function isOwnersRouteDraftPhoto(path: unknown, ownerId: string): path is string {
  if (typeof path !== 'string') return false
  const prefix = `${ownerId.toLowerCase()}/`
  return path.startsWith(prefix) && ROUTE_DRAFT_FILE.test(path.slice(prefix.length))
}

/**
 * #1433 (contract `places-cms.md` §11.2): the writes of Roteiros that answer `deletable_storage_keys`, the photos that
 * left the draft. The Portal deletes them with the owner's session; in the view the CMS deletes them, and only these.
 */
const ROUTE_PHOTO_RELEASING_WRITES: readonly string[] = ['save_route_draft', 'delete_route_draft', 'delete_route_draft_photo']

/** Every `deletable_storage_keys` entry of one answer of a releasing write: the save's object, or the rows of a delete. */
function releasedKeys(fn: string, data: unknown): unknown[] {
  if (!ROUTE_PHOTO_RELEASING_WRITES.includes(fn)) return []
  const rows = Array.isArray(data) ? data : [data]
  return rows.flatMap((row) => (isObject(row) && Array.isArray(row.deletable_storage_keys) ? row.deletable_storage_keys : []))
}

/** Whether one write of the view released a photo, so the CMS reads the owner before deleting. */
export const releasesRoutePhotos = (fn: string, data: unknown): boolean => releasedKeys(fn, data).length > 0

/**
 * The keys one write of the view released that the CMS may delete, each in the owner's own route-draft folder (the
 * reservation of the `security-reviewer` on #1431). Anything else is dropped and counted, never deleted.
 */
export function releasedRouteDraftPhotos(fn: string, data: unknown, ownerId: string): { keys: string[]; dropped: number } {
  const keys: string[] = []
  let dropped = 0
  for (const key of releasedKeys(fn, data)) {
    if (!isOwnersRouteDraftPhoto(key, ownerId)) dropped += 1
    else if (!keys.includes(key)) keys.push(key)
  }
  return { keys, dropped }
}

/** How many thumbnails one `read_urls` signs: the panel shows at most a dozen photos at once. */
export const PORTAL_VIEW_READ_URLS_MAX = 20
/** How long a signed thumbnail lives in the view, in seconds (10 minutes). */
export const PORTAL_VIEW_READ_URL_SECONDS = 10 * 60

export type PortalViewReadBucket = typeof PROFILE_PHOTOS_BUCKET | typeof SUBMISSION_PHOTOS_BUCKET | typeof DIARY_PHOTO_BUCKET

/**
 * The paths of one `read_urls`, when every one of them belongs to what the session views; `null` otherwise
 * (one stranger refuses all). `profile-photos`: the owner's folder, in either view. `place-submission-photos`:
 * the viewed submission's folder, so only a place view. #1433 `travel-diary-photos`: the owner's route-draft photos, in
 * either view. The logo bucket is not here (BR-B2B-062 item 4.c).
 */
export function portalViewReadPaths(
  bucket: unknown,
  paths: unknown,
  scope: { ownerId: string; submissionId: string | null }
): { bucket: PortalViewReadBucket; paths: string[] } | null {
  if (!Array.isArray(paths) || paths.length < 1 || paths.length > PORTAL_VIEW_READ_URLS_MAX) return null
  if (bucket === PROFILE_PHOTOS_BUCKET) {
    return paths.every((p) => isOwnersProfilePhoto(p, scope.ownerId)) ? { bucket, paths: [...new Set(paths as string[])] } : null
  }
  if (bucket === SUBMISSION_PHOTOS_BUCKET && scope.submissionId !== null) {
    const id = scope.submissionId
    return paths.every((p) => isSubmissionPhoto(p, id)) ? { bucket, paths: [...new Set(paths as string[])] } : null
  }
  if (bucket === DIARY_PHOTO_BUCKET) {
    return paths.every((p) => isOwnersRouteDraftPhoto(p, scope.ownerId)) ? { bucket, paths: [...new Set(paths as string[])] } : null
  }
  return null
}

/**
 * The Edge Functions the view calls through the CMS, with our server key and `x-tuggi-view-as`: the account's (#1431),
 * #1433 the two of the route editor and #1484 the import of a route (`portal-roteiros.md` §13.11).
 */
export const PORTAL_VIEW_FUNCTIONS = ['public-identity-save', 'register-profile-photo', 'register-diary-photo', 'route-preview', 'import-route-draft'] as const
export type PortalViewFunction = (typeof PORTAL_VIEW_FUNCTIONS)[number]

/** The fields `public-identity-save` takes (`IDENTITY_FIELDS` of tuggi-drive-v2 `public-identity-save/save.ts`). */
const IDENTITY_FIELDS = ['display_name', 'nickname', 'bio', 'display_consent'] as const
/** The function's own cap on one value (`MAX_VALUE_LENGTH`). */
const IDENTITY_VALUE_MAX = 1000

/** `route-preview`'s own modes and its ceiling of points (`TRAVEL_MODES`, `MAX_WAYPOINTS`). */
const PREVIEW_MODES = ['walk', 'bike', 'drive'] as const
const PREVIEW_POINTS_MAX = 50
/**
 * #1484: the ceiling of an import body, `IMPORT_BODY_MAX_BYTES` of `supabase/functions/_shared/route-import.ts` (the
 * base64 of a 4 MB PDF plus the JSON around it). A Deno module the Next build does not compile, so the number is
 * repeated here and `tests/api/portal-view-as.test.ts` loads the function's own to prove they are equal.
 */
export const IMPORT_VIEW_BODY_MAX_BYTES = Math.ceil((4 * 1024 * 1024 * 4) / 3) + 16 * 1024
/** `import-route-draft`'s three sources and the one field each carries (`parseImportRequest`). */
const IMPORT_SOURCE_FIELD = { url: 'url', text: 'text', pdf: 'pdfBase64' } as const

/** An ISO instant, as `register-diary-photo` reads `takenAt`. */
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})$/

/** One `{ lat, lng }` of the preview, rebuilt; `null` out of range. */
function previewPoint(v: unknown): { lat: number; lng: number } | null {
  if (!isObject(v) || Object.keys(v).some((k) => k !== 'lat' && k !== 'lng')) return null
  return isWithin(v.lat, 90) && isWithin(v.lng, 180) ? { lat: v.lat as number, lng: v.lng as number } : null
}

/**
 * One call of an Edge Function for the view, rebuilt from what it may carry, with the names of the
 * fields it changes (for the audit row, never the values); `null` out of shape. `public-identity-save`:
 * a `save` only. `register-profile-photo`: a key of the owner's own folder. #1433 `register-diary-photo`: a route
 * draft's photo only, at the key `routeDraftPhotoPath` signed (the owner's folder, that draft, the photo id as the
 * file). `route-preview`: the points and the mode; it computes and saves nothing, so `fields` is `null` (no audit row:
 * the path is saved, and audited, by `save_route_draft`'s `p_polyline`). #1484 `import-route-draft`: `importId`,
 * `ownContent` true and one source of its kind, up to the function's body ceiling; it starts a paid reading, so it is
 * audited (`route_import`).
 */
export function portalViewFunctionCall(
  fn: unknown,
  body: unknown,
  ownerId: string
): { fn: PortalViewFunction; body: Record<string, unknown>; fields: string[] | null } | null {
  if (!isObject(body)) return null
  if (fn === 'route-preview') {
    if (Object.keys(body).some((k) => k !== 'waypoints' && k !== 'travel_mode')) return null
    const mode = PREVIEW_MODES.find((m) => m === body.travel_mode)
    if (!mode || !Array.isArray(body.waypoints) || body.waypoints.length < 2 || body.waypoints.length > PREVIEW_POINTS_MAX) return null
    const waypoints = body.waypoints.map(previewPoint)
    if (waypoints.some((p) => p === null)) return null
    return { fn, body: { waypoints, travel_mode: mode }, fields: null }
  }
  if (fn === 'import-route-draft') {
    // #1484: the shape of §13.11, rebuilt; what the source says (empty, too long, which link) is the function's to judge.
    if (Object.keys(body).some((k) => k !== 'importId' && k !== 'ownContent' && k !== 'source' && k !== 'intent')) return null
    // #1612: the optional intent of the import (route, tips or auto); the function judges the rest
    if (body.intent !== undefined && body.intent !== 'route' && body.intent !== 'tips' && body.intent !== 'auto') return null
    if (!isUuid(body.importId) || body.ownContent !== true || !isObject(body.source)) return null
    const kind = body.source.kind
    const field = kind === 'url' || kind === 'text' || kind === 'pdf' ? IMPORT_SOURCE_FIELD[kind] : null
    if (!field || Object.keys(body.source).some((k) => k !== 'kind' && k !== field) || typeof body.source[field] !== 'string') return null
    const rebuilt = { importId: (body.importId as string).toLowerCase(), ownContent: true, source: { kind, [field]: body.source[field] }, ...(body.intent ? { intent: body.intent } : {}) }
    if (new TextEncoder().encode(JSON.stringify(rebuilt)).length > IMPORT_VIEW_BODY_MAX_BYTES) return null
    return { fn, body: rebuilt, fields: ['route_import'] }
  }
  if (fn === 'register-diary-photo') {
    const allowed = ['photoId', 'draftId', 'pointId', 'storageKey', 'takenAt']
    if (Object.keys(body).some((k) => !allowed.includes(k))) return null
    const { photoId, draftId, takenAt } = body
    const pointId = body.pointId ?? null
    if (!isUuid(photoId) || !isUuid(draftId) || (pointId !== null && !isUuid(pointId))) return null
    if (typeof takenAt !== 'string' || !ISO_INSTANT.test(takenAt) || Number.isNaN(Date.parse(takenAt))) return null
    const key = routeDraftPhotoPath(ownerId, draftId as string, photoId as string)
    if (body.storageKey !== key) return null
    const ids = { photoId: (photoId as string).toLowerCase(), draftId: (draftId as string).toLowerCase(), pointId: pointId === null ? null : (pointId as string).toLowerCase() }
    return { fn, body: { ...ids, storageKey: key, takenAt }, fields: ['route_draft_photo'] }
  }
  if (fn === 'public-identity-save') {
    if (body.mode !== 'save' || !isObject(body.fields) || Object.keys(body).some((k) => k !== 'mode' && k !== 'fields')) return null
    const entries = Object.entries(body.fields)
    if (!entries.length) return null
    const fields: Record<string, string> = {}
    for (const [key, value] of entries) {
      if (!(IDENTITY_FIELDS as readonly string[]).includes(key) || typeof value !== 'string' || value.length > IDENTITY_VALUE_MAX) return null
      fields[key] = value
    }
    return { fn, body: { mode: 'save', fields }, fields: Object.keys(fields).sort() }
  }
  if (fn === 'register-profile-photo') {
    if (Object.keys(body).some((k) => k !== 'storageKey') || !isOwnersProfilePhoto(body.storageKey, ownerId)) return null
    return { fn, body: { storageKey: body.storageKey }, fields: ['profile_photo'] }
  }
  return null
}

