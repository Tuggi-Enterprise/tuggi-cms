/**
 * Publication of a route in the CMS (#945, epic #942): visibility, validity, slug, state and the
 * review queue of routes that app users publish from a trip.
 *
 * The database is the owner of every decision here (migration 20261019110000 of db-tuggiApp):
 * `core.upsert_custom_route` writes, `core.custom_route_availability` answers "can this route be
 * followed now", `core.custom_route_slug_history` keeps the old links alive. This module only reads
 * the row the CMS already has and shapes the call; it does not decide anything the database decides.
 *
 * Kept free of server imports on purpose: the editor and the list import it, and `route-service.ts`
 * pulls the OSRM client into the browser bundle.
 *
 * While the migration is not applied the columns do not exist. `hasPublicationColumns` is the one
 * question every caller asks before showing or sending any of this: absent means hidden, never error.
 */

/** BR-ROTA-003. `link_only` is "only with the link", never "private": anyone with the link opens it. */
export const ROUTE_VISIBILITIES = ['public', 'link_only'] as const
export type RouteVisibility = typeof ROUTE_VISIBILITIES[number]

/**
 * `core.custom_routes.status`, CHECK in the database. Expired is not a status (BR-ROTA-004).
 * `paused` since 20261208100000 (#1494, BR-ROTA-006 item 5.a): the owner took it off the air and
 * can put it back; `removed_by_author` is the delete, which the owner restores in the portal for 30 days (item 5.c,
 * #1497) and past them stays in the database, seen only in the CMS.
 */
export const ROUTE_STATUSES = ['active', 'pending_review', 'paused', 'removed_by_author', 'removed_by_moderation'] as const
export type RouteStatus = typeof ROUTE_STATUSES[number]

/**
 * The statuses in which a route is still the route of its source and still serves someone: the
 * set of the database's "one live route per source" indexes (20261208100000). A paused route is
 * off the air for the public but still opens for its owner and whoever saved it (BR-ROTA-007
 * item 3.a), so the moderation still decides it and can remove it (BR-ROTA-006 item 6).
 */
export const LIVE_ROUTE_STATUSES: readonly RouteStatus[] = ['active', 'pending_review', 'paused']

export function isLiveRouteStatus(status: string | null | undefined): boolean {
  return (LIVE_ROUTE_STATUSES as readonly (string | null | undefined)[]).includes(status)
}

/** What `core.custom_route_availability` answers. Closed list: it never says `paused` (BR-ROTA-007 item 3). */
export type RouteAvailability =
  | 'ok' | 'expired' | 'not_yet_valid' | 'pending_review' | 'removed_by_author' | 'removed_by_moderation'

/** The badge of the list and the editor: the public availability, plus the owner's pause. */
export type RouteBadgeState = RouteAvailability | 'paused'

/** BR-ROTA-005: the public link of a route. The site resolves it, old slugs included. */
export const ROUTE_LINK_BASE = 'https://tuggi.app/r/'

export function routeLink(slug: string): string {
  return `${ROUTE_LINK_BASE}${slug}`
}

/** Same pattern and length as `custom_routes_slug_format_check` and the trigger `custom_routes_slug`. */
export const ROUTE_SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/
export const ROUTE_SLUG_MAX_LENGTH = 80

export function isValidRouteSlug(value: string): boolean {
  return value.length <= ROUTE_SLUG_MAX_LENGTH && ROUTE_SLUG_PATTERN.test(value)
}

export interface PublicationFields {
  slug?: string | null
  visibility?: string | null
  status?: string | null
  valid_from?: string | null
  valid_until?: string | null
  owner_user_id?: string | null
  moderation_reason?: string | null
  moderation_reviewed_at?: string | null
  is_active?: boolean | null
  metadata?: { source?: unknown; [key: string]: unknown } | null
}

/** The migration landed when the row carries `status`. Before it, every new control stays hidden. */
export function hasPublicationColumns(route: object | null | undefined): boolean {
  return Boolean(route) && 'status' in (route as object)
}

/**
 * A route published by an app user. `owner_user_id` is what the database uses; `metadata.source`
 * survives the account being deleted (`owner_user_id` goes NULL then).
 */
export function isUserRoute(route: PublicationFields): boolean {
  return Boolean(route.owner_user_id) || route.metadata?.source === 'user_trip'
}

/**
 * Display mirror of `core.custom_route_availability` (20261019110000, `paused` since 20261208100000),
 * what the public gets. The CMS has the row, not a call per row; the database stays the owner and
 * every reader outside the CMS calls the function. Change both or neither.
 *
 * BR-ROTA-006 item 5.a: for whoever did not save it, a paused route is unavailable exactly like one
 * its author removed. The owner and whoever saved it read the validity instead; that reading is the
 * database's, not this one.
 */
export function routeAvailability(route: PublicationFields, now: Date = new Date()): RouteAvailability {
  if (route.status === 'removed_by_moderation') return 'removed_by_moderation'
  if (route.status === 'removed_by_author' || route.status === 'paused' || route.is_active !== true) return 'removed_by_author'
  if (route.status === 'pending_review') return 'pending_review'
  if (route.valid_until && new Date(route.valid_until).getTime() < now.getTime()) return 'expired'
  if (route.valid_from && new Date(route.valid_from).getTime() > now.getTime()) return 'not_yet_valid'
  return 'ok'
}

/**
 * What the curator sees on the badge: the public availability, except that a route its owner
 * paused says so (#1494), because it can still come back and still serves whoever saved it.
 */
export function routeBadgeState(route: PublicationFields, now: Date = new Date()): RouteBadgeState {
  if (route.status === 'paused' && route.is_active === true) return 'paused'
  return routeAvailability(route, now)
}

/** Named parameters that `core.upsert_custom_route` gained in #943. Absent key = keep the value. */
export interface PublicationParams {
  p_visibility?: RouteVisibility
  p_slug?: string
  p_set_validity?: true
  p_valid_from?: string | null
  p_valid_until?: string | null
}

export type PublicationErrorCode =
  | 'visibility_invalid' | 'slug_invalid' | 'slug_taken' | 'validity_invalid' | 'route_removed_by_author'

function parseInstant(value: unknown): string | null | 'invalid' {
  if (value === null || value === '') return null
  if (typeof value !== 'string') return 'invalid'
  const time = Date.parse(value)
  return Number.isNaN(time) ? 'invalid' : new Date(time).toISOString()
}

/**
 * Reads `visibility`, `slug`, `valid_from` and `valid_until` from a PUT body. A key that is absent
 * stays out (the column keeps its value); a key that is present and malformed is an error, never a
 * silent default. `p_set_validity` writes both ends in the database (NULL clears), so a body that carries one
 * end leaves the other key out here and `completeValidity` fills it with what the row already has.
 */
export function parseRoutePublication(
  body: Record<string, unknown>,
): { params: PublicationParams } | { error: PublicationErrorCode } {
  const params: PublicationParams = {}

  if (body.visibility !== undefined) {
    if (!(ROUTE_VISIBILITIES as readonly unknown[]).includes(body.visibility)) return { error: 'visibility_invalid' }
    params.p_visibility = body.visibility as RouteVisibility
  }

  if (body.slug !== undefined) {
    const slug = typeof body.slug === 'string' ? body.slug.trim() : ''
    if (!isValidRouteSlug(slug)) return { error: 'slug_invalid' }
    params.p_slug = slug
  }

  if (body.valid_from !== undefined || body.valid_until !== undefined) {
    const from = parseInstant(body.valid_from ?? null)
    const until = parseInstant(body.valid_until ?? null)
    if (from === 'invalid' || until === 'invalid') return { error: 'validity_invalid' }
    if (from && until && Date.parse(until) <= Date.parse(from)) return { error: 'validity_invalid' }
    params.p_set_validity = true
    if (body.valid_from !== undefined) params.p_valid_from = from
    if (body.valid_until !== undefined) params.p_valid_until = until
  }

  return { params }
}

/**
 * BR-ROTA-004 item 3.b (#1623): the trigger reads any `valid_until` that differs from the stored one as the curator
 * editing the end, and that end becomes a ceiling an event no longer extends. Writing the start alone must then send
 * the end the row already has (writing the same value is not an edit, contract 18.6), and writing the end alone must
 * keep the start. The ends the body did not carry come from the row, untouched. The end is the curator's
 * (`cms_valid_until`, contract 18.6); `valid_until` is only the effective end and serves while the curator's is null.
 */
export function completeValidity(
  params: PublicationParams,
  current: { valid_from: string | null; valid_until: string | null; cms_valid_until?: string | null },
): PublicationParams {
  if (!params.p_set_validity) return params
  return {
    ...params,
    p_valid_from: 'p_valid_from' in params ? params.p_valid_from : current.valid_from,
    p_valid_until: 'p_valid_until' in params ? params.p_valid_until : (current.cms_valid_until ?? current.valid_until),
  }
}

/**
 * The validity keys of the PUT body: each end travels only when its own field changed (BR-ROTA-004 item 3.b, #1623).
 * `initial` and `now` are the `YYYY-MM-DD` values of the date inputs, empty for no date.
 */
export function validityBody(
  initial: { from: string; until: string },
  now: { from: string; until: string },
): { valid_from?: string | null; valid_until?: string | null } {
  const body: { valid_from?: string | null; valid_until?: string | null } = {}
  if (now.from !== initial.from) body.valid_from = dateInputToInstant(now.from, 'start')
  if (now.until !== initial.until) body.valid_until = dateInputToInstant(now.until, 'end')
  return body
}

/** True when a validity write carries one end only, so the caller must read the row before `completeValidity`. */
export function needsCurrentValidity(params: PublicationParams): boolean {
  return Boolean(params.p_set_validity) && !('p_valid_from' in params && 'p_valid_until' in params)
}

/**
 * Turns a refusal of `upsert_custom_route` into the field error the editor shows. `TGW09` is the
 * slug trigger (format, or a slug another route had); `23505` is the unique index on the current
 * slug; `TGW10` is a route its author removed (BR-ROTA-007).
 */
export function classifyPublicationError(error: { code?: string; message?: string } | null | undefined): PublicationErrorCode | null {
  if (!error) return null
  if (error.code === '23505' && /slug/i.test(error.message ?? '')) return 'slug_taken'
  if (error.code === 'TGW09') return /already belongs/i.test(error.message ?? '') ? 'slug_taken' : 'slug_invalid'
  if (error.code === 'TGW05') return 'visibility_invalid'
  if (error.code === 'TGW10') return 'route_removed_by_author'
  if (error.code === '23514' && /validity/i.test(error.message ?? '')) return 'validity_invalid'
  return null
}

/**
 * BR-ROTA-006: what the CMS admin does from the queue or the editor. Remove never DELETEs; it marks
 * `removed_by_moderation`. Approve and restore both write `active`; on a reported route that is
 * already active, approving stamps `moderation_reviewed_at`, which is what closes its reports.
 * The moderation never resumes a pause (item 6, #1494): on a paused route `core.upsert_custom_route`
 * keeps `paused` when it is sent `active`, and remove still removes it.
 */
export const MODERATION_ACTIONS = ['approve', 'remove', 'restore'] as const
export type ModerationAction = typeof MODERATION_ACTIONS[number]

export function isModerationAction(value: unknown): value is ModerationAction {
  return typeof value === 'string' && (MODERATION_ACTIONS as readonly string[]).includes(value)
}

export function moderationStatus(action: ModerationAction): 'active' | 'removed_by_moderation' {
  return action === 'remove' ? 'removed_by_moderation' : 'active'
}

export interface RouteReport {
  route_id: string
  reason: string | null
  created_at: string
}

export interface ReportSummary {
  count: number
  reasons: string[]
}

/**
 * Open reports of a route: the ones filed after an admin last decided it by hand
 * (`moderation_reviewed_at`). `core.custom_route_reports` has no "closed" column; the decision
 * stamp is the close. Reasons are the most frequent first, three at most.
 */
export function openReports(reports: RouteReport[], reviewedAt: string | null | undefined): ReportSummary {
  const since = reviewedAt ? Date.parse(reviewedAt) : Number.NEGATIVE_INFINITY
  const open = reports.filter((r) => Date.parse(r.created_at) > since)
  const tally = new Map<string, number>()
  for (const r of open) {
    const reason = r.reason?.trim()
    if (reason) tally.set(reason, (tally.get(reason) ?? 0) + 1)
  }
  const reasons = [...tally.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([reason]) => (reason.length > 60 ? `${reason.slice(0, 59)}…` : reason))
  return { count: open.length, reasons }
}

export interface QueueCandidate {
  id: string
  status: string | null
  moderation_reviewed_at: string | null
}

/**
 * The review queue (spec 8.1): routes in `pending_review`, plus live routes with open reports, a
 * paused one included (it still opens for whoever saved it). A removed route is decided and leaves
 * the queue whatever its reports say.
 */
export function reviewQueueIds(
  pending: QueueCandidate[],
  reported: QueueCandidate[],
  reports: RouteReport[],
): string[] {
  const ids = new Set(pending.filter((r) => r.status === 'pending_review').map((r) => r.id))
  for (const route of reported) {
    if (!isLiveRouteStatus(route.status)) continue
    const own = reports.filter((r) => r.route_id === route.id)
    if (openReports(own, route.moderation_reviewed_at).count > 0) ids.add(route.id)
  }
  return [...ids]
}

/** `<input type="date">` value of an instant, in the browser's zone. */
export function instantToDateInput(value: string | null | undefined): string {
  if (!value) return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** "From" starts at the first instant of the day, "Until" ends at the last one, in the browser's zone. */
export function dateInputToInstant(value: string, edge: 'start' | 'end'): string | null {
  if (!value) return null
  const d = new Date(`${value}T${edge === 'start' ? '00:00:00.000' : '23:59:59.999'}`)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/** PostgREST answer for a column the database does not have yet. */
export function isMissingColumn(error: { code?: string } | null | undefined): boolean {
  return error?.code === '42703' || error?.code === 'PGRST204'
}

/** PostgREST answer for a function the database does not have yet. */
export function isMissingFunction(error: { code?: string } | null | undefined): boolean {
  return error?.code === 'PGRST202' || error?.code === '42883'
}

/** PostgREST answer for a table the database does not have yet. */
export function isMissingRelation(error: { code?: string } | null | undefined): boolean {
  return error?.code === '42P01' || error?.code === 'PGRST205'
}
