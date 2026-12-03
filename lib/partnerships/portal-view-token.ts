/**
 * #996 — "Ver como o lojista": the CMS admin opens the partner's `/status` in the portal, read-only.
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
 * Shape: `base64url(json).base64url(hmac-sha256)`. Pure and Node-only (`node:crypto`).
 */

import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'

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

// ── What the view may read ──────────────────────────────────────────────────────────────

/**
 * The `core.portal_*` reads the partner's `/status` makes, and the arguments each one takes. The
 * ONLY list: the portal forwards any name and this decides. Every function here is STABLE in the
 * database (no write); `portal_get_guide_profile` is not (it locks the row) and stays out.
 * `p_submission_id`, when the function takes it, must be the viewed submission.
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
  portal_get_partner_picks: ['p_submission_id'],
  portal_get_partner_messages: ['p_submission_id'],
  portal_search_partner_pick_candidates: ['p_south', 'p_west', 'p_north', 'p_east', 'p_query', 'p_limit', 'p_submission_id'],
  portal_get_terms: ['p_submission_id', 'p_version'],
  portal_quote: ['p_billing_period', 'p_voucher_code'],
} as const satisfies Record<string, readonly string[]>

export type PortalViewRead = keyof typeof READS
export const PORTAL_VIEW_READS = Object.keys(READS) as PortalViewRead[]

const SHORT_TEXT = /^[\p{L}\p{N} ._-]{1,40}$/u

/**
 * The read, when it is one of the list and its arguments are the expected ones for THIS
 * submission; `null` otherwise. `p_submission_id` is required where the function takes it, so the
 * caller cannot drop it to reach some other overload.
 */
export function portalViewRead(
  fn: unknown,
  args: unknown,
  submissionId: string
): { fn: PortalViewRead; args: Record<string, unknown> } | null {
  if (typeof fn !== 'string' || !Object.prototype.hasOwnProperty.call(READS, fn)) return null
  const name = fn as PortalViewRead
  const given = args === undefined || args === null ? {} : args
  if (typeof given !== 'object' || Array.isArray(given)) return null
  const entries = Object.entries(given as Record<string, unknown>)
  const allowed: readonly string[] = READS[name]
  if (entries.some(([key]) => !allowed.includes(key))) return null
  const out: Record<string, unknown> = {}
  for (const [key, value] of entries) {
    if (key === 'p_submission_id') {
      // Checked once, below, together with its absence.
    } else if (key === 'p_billing_period') {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 12) return null
    } else if (value !== null && (typeof value !== 'string' || !SHORT_TEXT.test(value))) {
      return null
    }
    out[key] = value
  }
  if (allowed.includes('p_submission_id') && out.p_submission_id !== submissionId) return null
  return { fn: name, args: out }
}

// ── What the view of a person may read (#1424) ──────────────────────────────────────────

/**
 * Contract `places-cms.md` §11.1 item 4 and `parceiro-sem-local.md` §9.13: the `portal_my_*` reads
 * of the panel of a person without a place, and the arguments each takes. The ONLY list for a
 * session of a record; `partner.portal_view_partner_call` keeps the same one. Out on purpose:
 * `portal_my_history_v1` (BR-B2B-066 item 12.e), `portal_my_partner_brand_v1` and every write.
 * The document leaves only as `portal_my_partner_data_v1` masks it (BR-B2B-066 item 5.b).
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
} as const satisfies Record<string, readonly string[]>

export type PortalViewPartnerRead = keyof typeof PARTNER_READS
export const PORTAL_VIEW_PARTNER_READS = Object.keys(PARTNER_READS) as PortalViewPartnerRead[]

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/

/** `AAAA-MM-DD` that names a real day; `2026-02-30` is not one. */
function isIsoDay(value: string): boolean {
  if (!ISO_DAY.test(value)) return false
  const day = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === value
}

/** The read of a person's panel, when it is on `PARTNER_READS` with only its own arguments; `null` otherwise. */
export function portalViewPartnerRead(
  fn: unknown,
  args: unknown
): { fn: PortalViewPartnerRead; args: Record<string, unknown> } | null {
  if (typeof fn !== 'string' || !Object.prototype.hasOwnProperty.call(PARTNER_READS, fn)) return null
  const name = fn as PortalViewPartnerRead
  const given = args === undefined || args === null ? {} : args
  if (typeof given !== 'object' || Array.isArray(given)) return null
  const entries = Object.entries(given as Record<string, unknown>)
  const allowed: readonly string[] = PARTNER_READS[name]
  if (entries.some(([key]) => !allowed.includes(key))) return null
  const out: Record<string, unknown> = {}
  for (const [key, value] of entries) {
    if (key === 'p_month' && value !== null && (typeof value !== 'string' || !isIsoDay(value))) return null
    out[key] = value
  }
  return { fn: name, args: out }
}
