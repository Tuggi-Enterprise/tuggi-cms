/**
 * #1594 (epic #1592): the creator activation, the pure part. The Tuggi builds the route of a creator from a public
 * post before the creator has an account (a shadow profile, `partner.clients.unclaimed = true`), sends the link, and
 * on acceptance passes the profile and the routes to the account the creator made. Decisions in #1592; database
 * interface in #1593 (`core.create_activation_creator_as`, `core.transfer_activation_creator_as`,
 * `core.remove_activation_creator_as`).
 *
 * No Supabase, no React, no `next/*`: the service and the screen both read from here, and `tests/api` proves it
 * without a database.
 */
import { routeAvailability, routeLink, type PublicationFields } from '@/lib/routes/route-publication'
import type { RevisionStop } from '@/lib/routes/route-revisions'

export type ActivationPlatform = 'instagram' | 'tiktok'

/** `auth.users.raw_user_meta_data.signup_origin` of the shadow account: `handle_new_user` skips the tourist effects. */
export const ACTIVATION_SIGNUP_ORIGIN = 'creator_activation'

/** Instagram and TikTok accept letters, digits, dot and underscore, up to 30; stored lower case. */
export const ACTIVATION_HANDLE = /^[a-z0-9._]{1,30}$/

/** The e-mail of the shadow account (#1592 flow item 1). One per @: a second activation of the same @ is refused. */
export function activationEmail(handle: string): string {
  return `ativacao+${handle.toLowerCase()}@tuggi.app`
}

export function normalizeHandle(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const h = value.trim().replace(/^@/, '').toLowerCase()
  return ACTIVATION_HANDLE.test(h) ? h : null
}

export function isActivationPlatform(value: unknown): value is ActivationPlatform {
  return value === 'instagram' || value === 'tiktok'
}

/** What the admin pasted: a link, trimmed, up to 2048. The Edge Function decides whether it is a post or a profile. */
export const ACTIVATION_LINK_MAX = 2048

export function parseActivationLink(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const link = value.trim()
  if (!link || link.length > ACTIVATION_LINK_MAX || !/^https?:\/\//i.test(link)) return null
  return link
}

/** The account the creator made, as the admin typed it: an e-mail or the public @ of the app. */
export type TransferTarget = { kind: 'email'; email: string } | { kind: 'handle'; handle: string }

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function parseTransferTarget(value: unknown): TransferTarget | null {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (!raw || raw.length > 320) return null
  if (EMAIL.test(raw)) return { kind: 'email', email: raw.toLowerCase() }
  const handle = normalizeHandle(raw)
  return handle ? { kind: 'handle', handle } : null
}

/**
 * An e-mail the list and the transfer show without giving it away: two letters of the name and of the domain, the
 * rest of the domain kept (`fulano@gmail.com` → `fu***@gm***.com`). The admin recognises it with the creator; the
 * screen never carries the address in full.
 */
export function maskEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const at = value.lastIndexOf('@')
  if (at < 1 || at === value.length - 1) return null
  const local = value.slice(0, at)
  const domain = value.slice(at + 1)
  const dot = domain.indexOf('.')
  const label = dot > 0 ? domain.slice(0, dot) : domain
  const rest = dot > 0 ? domain.slice(dot) : ''
  return `${local.slice(0, 2)}***@${label.slice(0, 2)}***${rest}`
}

/** The account found for the transfer, shown to the admin before anything moves (two steps, #1594). */
export interface TransferCandidate {
  userId: string
  nickname: string | null
  email: string | null
  createdAt: string | null
  instagram: string | null
  tiktok: string | null
  /** `false` when the account's network @ is not the activation's: the screen warns, the audit records it. */
  handleMatches: boolean
}

/**
 * Does the target account carry the activation's @ on the same network? An activation with no known network
 * accepts either field. A field the account left empty is no match.
 */
export function handleMatches(
  activation: { handle: string | null; platform: ActivationPlatform | null },
  target: { instagram: string | null; tiktok: string | null }
): boolean {
  if (!activation.handle) return false
  const fields = activation.platform === 'instagram' ? [target.instagram] : activation.platform === 'tiktok' ? [target.tiktok] : [target.instagram, target.tiktok]
  return fields.some((f) => normalizeHandle(f) === activation.handle)
}

/**
 * Hosts the photo of a profile is downloaded from: the CDNs of Instagram and TikTok, what the Apify actors return.
 * The CMS server fetches the address the scraper answered, so anything else is refused (no request to an internal
 * or arbitrary host).
 */
const PHOTO_HOST_SUFFIXES = ['.cdninstagram.com', '.fbcdn.net', '.tiktokcdn.com', '.tiktokcdn-us.com', '.tiktokcdn-eu.com']

export function isProfilePhotoUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  let u: URL
  try {
    u = new URL(value)
  } catch {
    return false
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return false
  const host = u.hostname.toLowerCase()
  return PHOTO_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))
}

/** The stop of a route that is not a POI yet: the curator creates the POI with the Tuggi's text (#1592 item 6). */
export interface MissingStop {
  /** 1-based order in the route. */
  order: number
  title: string | null
  lat: number | null
  lng: number | null
}

export interface Coverage {
  covered: number
  total: number
  missing: MissingStop[]
}

/**
 * "N de M paradas já são POI": a POI stop is covered, and so is an establishment linked to a place already on the
 * air (it is approved as that place, not as a new one). Every other annotation is a point the curator still creates.
 */
export function coverageOf(stops: RevisionStop[]): Coverage {
  const missing: MissingStop[] = []
  stops.forEach((s, i) => {
    if (s.kind === 'poi' || s.linked) return
    missing.push({ order: i + 1, title: s.title, lat: s.lat, lng: s.lng })
  })
  return { covered: stops.length - missing.length, total: stops.length, missing }
}

/**
 * The state of one activation, as the list shows it (spec `docs/design/spec-ativacao-de-criadores-2026-12.md`):
 * `removed` when the record is no longer approved; `transferred` once it left the shadow account; else by its route:
 * none yet, waiting for the approval, or on the air (by link; past the validity it still opens by link, BR-ROTA-004).
 */
export type ActivationState = 'created' | 'pending' | 'live' | 'transferred' | 'removed'

export interface RouteSummary extends PublicationFields {
  id: string
  slug?: string | null
  created_at?: string | null
}

export function pickRoute<R extends RouteSummary>(routes: R[], now: Date = new Date()): R | null {
  const removed = (r: R) => r.status === 'removed_by_author' || r.status === 'removed_by_moderation'
  const byNewest = [...routes].sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')))
  const live = byNewest.find((r) => ['ok', 'expired', 'not_yet_valid'].includes(routeAvailability(r, now)))
  return live ?? byNewest.find((r) => !removed(r)) ?? byNewest[0] ?? null
}

export function activationState(input: {
  recordStatus: string | null
  unclaimed: boolean
  route: RouteSummary | null
  hasPendingRevision: boolean
  now?: Date
}): ActivationState {
  if (input.recordStatus !== 'approved') return 'removed'
  if (!input.unclaimed) return 'transferred'
  if (!input.route) return input.hasPendingRevision ? 'pending' : 'created'
  const availability = routeAvailability(input.route, input.now)
  if (availability === 'ok' || availability === 'expired' || availability === 'not_yet_valid') return 'live'
  if (availability === 'pending_review' || input.hasPendingRevision) return 'pending'
  return 'created'
}

/** The link to send: only for a route the app opens (the spec never shows a link that does not open). */
export function activationLink(state: ActivationState, route: RouteSummary | null): string | null {
  return state === 'live' && route?.slug ? routeLink(route.slug) : null
}

/** One row of the list, as the API answers it. `opens` is `null` while the database gives the CMS no count. */
export interface ActivationRow {
  clientId: string
  handle: string | null
  platform: ActivationPlatform | null
  photoUrl: string | null
  state: ActivationState
  link: string | null
  routeId: string | null
  opens: number | null
  coverage: Coverage | null
  /** The e-mail of the account it passed to, masked (`maskEmail`), only when `transferred`. */
  account: string | null
  createdAt: string | null
}

/** The order of the list: newest first. */
export function sortActivations(rows: ActivationRow[]): ActivationRow[] {
  return [...rows].sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')))
}

/** Errors of the API the screen turns into the copy of `Pages.CreatorActivation.error.*`. */
export type ActivationError =
  | 'invalid_link'
  | 'no_profile'
  | 'profile_not_found'
  | 'already_activated'
  | 'handle_in_use'
  | 'account_not_found'
  | 'account_has_creator'
  | 'account_unconfirmed'
  | 'handle_mismatch'
  | 'not_unclaimed'
  | 'not_found'
  | 'rate_limit'
  | 'not_configured'
  | 'not_migrated'
  | 'generic'

/** The error the screen shows for an API answer; anything unknown is `generic`. */
export const SCREEN_ERRORS: readonly ActivationError[] = [
  'invalid_link',
  'no_profile',
  'profile_not_found',
  'already_activated',
  'handle_in_use',
  'account_not_found',
  'account_has_creator',
  'account_unconfirmed',
  'rate_limit',
]

export function screenError(code: unknown): ActivationError {
  return typeof code === 'string' && (SCREEN_ERRORS as readonly string[]).includes(code) ? (code as ActivationError) : 'generic'
}
