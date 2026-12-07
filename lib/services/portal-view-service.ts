/**
 * #996 — "Ver como o lojista": the server acts behind the CMS button and the portal's view of a
 * partner's `/status`. Contract: `docs/contracts/places-cms.md` §11.
 *
 *  1. `issuePortalView` (admin route): a 5-minute access bound to the submission and the admin,
 *     and the audit row of who asked. No row, no access.
 *  2. `openPortalView` (portal Worker, `PLACES_CMS_SECRET`): spends the access once and answers a
 *     30-minute session. Single use is `core.audit_logs`' primary key: the opening row is written
 *     with `id` = the access's jti, and a second opening collides and is refused. Any failure to
 *     write that row refuses too.
 *  3. `readPortalView` (portal Worker): one `core.portal_*` read for the viewed submission, from
 *     the closed list in `portal-view-token.ts`, run by `partner.portal_view_call` as the
 *     submission's owner. Nothing that writes is on the list.
 *
 * #1424 (contract §11.1): the same three acts for a person without a place, who has no submission.
 * `issuePartnerPortalView` binds the access to the `partner.clients` record; its session reads
 * `PARTNER_READS` through `partner.portal_view_partner_call`, and never the place list.
 *
 * #1430 (BR-B2B-062 item 4): the view saves what the partner saves. `writePortalView` runs one write
 * of `WRITES` or `PARTNER_WRITES` through `partner.portal_view_write` or
 * `partner.portal_view_partner_write`, with the admin of the session; the database writes the audit
 * row (`PORTAL_VIEW_WRITE`) in the same transaction, so the CMS writes none. `portalViewUploadUrl`
 * signs one upload of a proposed photo of the viewed place, which the write then proposes.
 *
 * #1431 (BR-B2B-062 item 4.b): the guide's bio and photo are the account's, written by two Edge Functions
 * that take the user from a JWT the view does not have. `callPortalViewFunction` calls them with our
 * server key and `x-tuggi-view-as: <owner>`, the owner resolved from the signed session and never from
 * the body, after the audit row (`PORTAL_VIEW_WRITE`, field names only) is written here: no row, no call.
 * `portalViewUploadUrl` also signs the upload of the owner's new photo, and `portalViewReadUrls` signs
 * short-lived reads of the private thumbnails of the viewed record (not the logo, item 4.c).
 *
 * #1433 (contract `places-cms.md` §11.2, BR-ROTA-006 item 1): Roteiros. The `drive.*` reads and writes of the route
 * editor ride the same lists and database functions, as the owner; a refusal of theirs keeps its code (`TGW*`), so the
 * Portal says what the owner would read. The photos a write releases (`deletable_storage_keys`) are deleted here, only
 * inside the owner's route-draft folder. `register-diary-photo` (a draft photo, audited) and `route-preview` (a path,
 * saves nothing, not audited) go through `callPortalViewFunction`; the photo uploads on a URL signed here.
 *
 * #1484 (contract `portal-roteiros.md` §13.11): `import-route-draft` too, audited (`route_import`), so the view starts
 * an import as the owner; the authorship, the burst and the daily cap stay the owner's, in the function and the claim.
 *
 * Logs carry ids and error codes, never a name, an e-mail or a document.
 */

import type { NextRequest } from 'next/server'
import { randomUUID } from 'node:crypto'
import { getSupabaseService } from '@/lib/core/supabase-client'
import { logAuditEvent } from '@/lib/services/audit-service'
import type { RpcError } from '@/lib/core/supabase-user-rpc'
import { rpcFailure } from '@/lib/services/portal-contract-service'
import { placesPortalOrigin } from '@/lib/partnerships/acceptance-link'
import { isAppPartnerType } from '@/lib/partnerships/partner-kind'
import {
  isPortalViewPhotoExtension,
  PORTAL_VIEW_ROUTE_FUNCTIONS,
  placeChangePhotoPath,
  releasedRouteDraftPhotos,
  releasesRoutePhotos,
  routeDraftPhotoPath,
  portalViewFunctionCall,
  portalViewReadPaths,
  PORTAL_VIEW_READ_URL_SECONDS,
  profilePhotoPath,
  PROFILE_PHOTOS_BUCKET,
  portalViewPartnerRead,
  portalViewPartnerWrite,
  portalViewRead,
  portalViewSecret,
  portalViewWrite,
  signPortalView,
  verifyPortalView,
  type PortalViewClaims,
} from '@/lib/partnerships/portal-view-token'
import { PLACE_SUBMISSION_PHOTOS_BUCKET } from '@/lib/services/place-submission-photos'
import { DIARY_PHOTO_BUCKET } from '@/lib/routes/route-revisions'

/** The portal route that receives the access (`tuggi-places` `src/app/api/portal/view/route.ts`). */
export const PORTAL_VIEW_OPEN_PATH = '/api/portal/view'

export type ViewError =
  | 'not_configured'
  | 'not_found'
  | 'audit_failed'
  | 'access_invalid'
  | 'view_ended'
  | 'read_only'
  | 'unavailable'
  | 'bad_request'
  | 'owner_only'
/**
 * `field` names the argument a write was refused for (`owner_only`, `invalid`); `detail` the state (`status`), or the
 * DETAIL of a refusal of Roteiros, whose database code goes in `code` (#1433).
 */
export type ViewOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; error: ViewError | string; field?: string; detail?: string; code?: string }

const nowSeconds = () => Math.floor(Date.now() / 1000)
const refuse = (status: number, error: ViewError) => ({ ok: false as const, status, error })

export async function issuePortalView(
  request: NextRequest,
  submissionId: string,
  admin: { id: string; email: string | null }
): Promise<ViewOutcome<{ url: string; expiresAt: number }>> {
  const secret = portalViewSecret()
  if (!secret) return refuse(503, 'not_configured')

  const { data, error } = await getSupabaseService()
    .schema('partner')
    .from('place_submissions')
    .select('id, status')
    .eq('id', submissionId)
    .maybeSingle()
  if (error) {
    console.error('[portal-view] submission read failed', error.code)
    return refuse(502, 'unavailable')
  }
  // A draft has no `/status` to show: the portal sends its owner back to the form.
  if (!data || (data as { status?: string }).status === 'draft') return refuse(404, 'not_found')

  const { token, claims } = signPortalView(secret, { kind: 'access', submissionId, adminId: admin.id, nowSeconds: nowSeconds() })
  const audited = await logAuditEvent({
    request,
    action: 'ISSUE_PORTAL_VIEW_ACCESS',
    entity: 'PARTNER_PROPOSAL',
    entityId: submissionId,
    userId: admin.id,
    userEmail: admin.email,
    description: `Portal submission ${submissionId}: read-only view access ${claims.jti} issued, valid until ${new Date(claims.expiresAt * 1000).toISOString()}`,
  })
  if (!audited) return refuse(503, 'audit_failed')

  return { ok: true, data: { url: portalViewUrl(token), expiresAt: claims.expiresAt } }
}

const portalViewUrl = (token: string) =>
  `${placesPortalOrigin(process.env.PLACES_PORTAL_ORIGIN)}${PORTAL_VIEW_OPEN_PATH}?t=${encodeURIComponent(token)}`

/**
 * #1424: the access to the panel of a person without a place. Only an approved record of a person
 * (`APP_PARTNER_TYPES`) with an account has a panel to show; anything else is `404`, the same answer
 * for an unknown id, a place, a pending request and a record nobody owns.
 */
export async function issuePartnerPortalView(
  request: NextRequest,
  clientId: string,
  admin: { id: string; email: string | null }
): Promise<ViewOutcome<{ url: string; expiresAt: number }>> {
  const secret = portalViewSecret()
  if (!secret) return refuse(503, 'not_configured')

  const { data, error } = await getSupabaseService()
    .schema('partner')
    .from('clients')
    .select('id, status, client_type, owner_user_id')
    .eq('id', clientId)
    .maybeSingle()
  if (error) {
    console.error('[portal-view] partner record read failed', error.code)
    return refuse(502, 'unavailable')
  }
  const record = data as { status?: string | null; client_type?: string | null; owner_user_id?: string | null } | null
  if (!record || record.status !== 'approved' || !isAppPartnerType(record.client_type) || !record.owner_user_id) {
    return refuse(404, 'not_found')
  }

  const { token, claims } = signPortalView(secret, { kind: 'access', clientId, adminId: admin.id, nowSeconds: nowSeconds() })
  const audited = await logAuditEvent({
    request,
    action: 'ISSUE_PORTAL_VIEW_ACCESS',
    entity: 'CLIENT',
    entityId: clientId,
    userId: admin.id,
    userEmail: admin.email,
    description: `Partner record ${clientId}: read-only view access ${claims.jti} issued, valid until ${new Date(claims.expiresAt * 1000).toISOString()}`,
  })
  if (!audited) return refuse(503, 'audit_failed')

  return { ok: true, data: { url: portalViewUrl(token), expiresAt: claims.expiresAt } }
}

export async function openPortalView(
  request: NextRequest,
  access: unknown
): Promise<ViewOutcome<{ session: string; expiresAt: number; submissionId: string | null; clientId: string | null }>> {
  const secret = portalViewSecret()
  if (!secret) return refuse(503, 'not_configured')
  const now = nowSeconds()
  const checked = verifyPortalView(secret, access, 'access', now)
  if (!checked.ok) return refuse(401, 'access_invalid')
  const { submissionId, clientId, adminId, jti } = checked.claims
  const subject = clientId !== null ? { clientId } : { submissionId: submissionId as string }

  // The spend. Same id twice is a primary-key violation, so only the first opening gets a session.
  const spent = await logAuditEvent({
    request,
    id: jti,
    action: 'OPEN_PORTAL_VIEW',
    ...(clientId !== null
      ? { entity: 'CLIENT' as const, entityId: clientId, description: `Partner record ${clientId}: read-only view opened with access ${jti}` }
      : {
          entity: 'PARTNER_PROPOSAL' as const,
          entityId: submissionId as string,
          description: `Portal submission ${submissionId}: read-only view opened with access ${jti}`,
        }),
    userId: adminId,
  })
  if (!spent) return refuse(401, 'access_invalid')

  const session = signPortalView(secret, { kind: 'session', adminId, nowSeconds: now, ...subject })
  return { ok: true, data: { session: session.token, expiresAt: session.claims.expiresAt, submissionId, clientId } }
}

/** The claims of a live session, or the refusal: no secret is `503`, any bad session `401` `view_ended`. */
function sessionOf(session: unknown): { ok: true; claims: PortalViewClaims } | { ok: false; refusal: ViewOutcome<never> } {
  const secret = portalViewSecret()
  if (!secret) return { ok: false, refusal: refuse(503, 'not_configured') }
  const checked = verifyPortalView(secret, session, 'session', nowSeconds())
  if (!checked.ok) return { ok: false, refusal: refuse(401, 'view_ended') }
  return { ok: true, claims: checked.claims }
}

export async function readPortalView(session: unknown, fn: unknown, args: unknown): Promise<ViewOutcome<unknown>> {
  const live = sessionOf(session)
  if (!live.ok) return live.refusal
  const { submissionId, clientId } = live.claims
  if (clientId !== null) return readPartnerView(clientId, fn, args)
  if (submissionId === null) return refuse(401, 'view_ended')
  const read = portalViewRead(fn, args, submissionId)
  if (!read) return refuse(403, 'read_only')

  const { data, error } = await getSupabaseService()
    .schema('partner')
    .rpc('portal_view_call', { p_submission_id: submissionId, p_fn: read.fn, p_args: read.args })
  if (error) return readFailure(read.fn, error)
  // The owner may have other submissions; the view shows only the one it was opened for.
  if (read.fn === 'portal_list_submissions') {
    const rows = Array.isArray(data) ? data : []
    return { ok: true, data: rows.filter((row) => (row as { submission_id?: unknown } | null)?.submission_id === submissionId) }
  }
  return { ok: true, data }
}

/** The codes of the `drive.*` route functions the Portal turns into a sentence (`routeProblem`, `portal-roteiros.md` §11). */
const ROUTE_CODE = /^(TGW\d{2}|22023)$/

/**
 * #1433: a refusal of Roteiros keeps its code and DETAIL, as `driveRpc` gives them to the owner's editor: `422`
 * `{ error: "route", code, detail }`. `null` for any other function or code, which maps as before.
 */
function routeFailure(fn: string, error: RpcError): ViewOutcome<never> | null {
  const code = typeof error.code === 'string' ? error.code : ''
  if (!PORTAL_VIEW_ROUTE_FUNCTIONS.includes(fn) || !ROUTE_CODE.test(code)) return null
  const detail = (error.details ?? '').trim().slice(0, 64)
  return { ok: false, status: 422, error: 'route', code, ...(detail ? { detail } : {}) }
}

/** The view has no portal session of its own to renew: a 401 from the database is not "log in again". */
function readFailure(fn: string, error: RpcError): ViewOutcome<never> {
  console.error('[portal-view] read failed', fn, error.code)
  const route = routeFailure(fn, error)
  if (route) return route
  const failure = rpcFailure(error)
  return failure.status === 401 ? refuse(502, 'unavailable') : { ok: false, status: failure.status, error: failure.body.error }
}

/**
 * #1424: one read of a person's panel, from `PARTNER_READS` only, run as the record's owner by
 * `partner.portal_view_partner_call`. The answer goes as it came: the database already answers `[]`
 * to `portal_list_submissions`, and the document only masked (BR-B2B-066 item 5.b).
 */
async function readPartnerView(clientId: string, fn: unknown, args: unknown): Promise<ViewOutcome<unknown>> {
  const read = portalViewPartnerRead(fn, args)
  if (!read) return refuse(403, 'read_only')
  const { data, error } = await getSupabaseService()
    .schema('partner')
    .rpc('portal_view_partner_call', { p_client_id: clientId, p_fn: read.fn, p_args: read.args })
  if (error) return readFailure(read.fn, error)
  return { ok: true, data }
}

// ── #1430: the view saves what the partner saves (BR-B2B-062 item 4.b) ──────────────────

type WriteError = RpcError & { hint?: string | null }

/**
 * One write of the panel, run as the owner by the database with the admin of the session
 * (`p_admin_id` = the session's `a`). The list is the subject's own: `WRITES` for a place,
 * `PARTNER_WRITES` for a person; anything else, a legal act of the person included (item 4.c),
 * is `403` `read_only` and never reaches the database. The answer goes as it came.
 */
export async function writePortalView(session: unknown, fn: unknown, args: unknown): Promise<ViewOutcome<unknown>> {
  const live = sessionOf(session)
  if (!live.ok) return live.refusal
  const { submissionId, clientId, adminId } = live.claims
  const db = getSupabaseService().schema('partner')

  if (clientId !== null) {
    const write = portalViewPartnerWrite(fn, args)
    if (!write) return refuse(403, 'read_only')
    const { data, error } = await db.rpc('portal_view_partner_write', { p_client_id: clientId, p_admin_id: adminId, p_fn: write.fn, p_args: write.args })
    if (error) return writeFailure(write.fn, error)
    await deleteReleasedPhotos(live.claims, write.fn, data)
    return { ok: true, data }
  }
  if (submissionId === null) return refuse(401, 'view_ended')
  const write = portalViewWrite(fn, args, submissionId)
  if (!write) return refuse(403, 'read_only')
  const { data, error } = await db.rpc('portal_view_write', { p_submission_id: submissionId, p_admin_id: adminId, p_fn: write.fn, p_args: write.args })
  if (error) return writeFailure(write.fn, error)
  await deleteReleasedPhotos(live.claims, write.fn, data)
  return { ok: true, data }
}

/**
 * #1433 (contract `places-cms.md` §11.2): the photos a route write released (`deletable_storage_keys`), which the
 * Portal deletes with the owner's session and the view has none to delete with. Deleted here with `service_role`, so
 * only keys of the owner's own route-draft folder (`releasedRouteDraftPhotos`), resolved from the session and never
 * from the body. The write already stands: a failure is logged by count and left to the orphan sweep.
 */
async function deleteReleasedPhotos(claims: PortalViewClaims, fn: string, data: unknown): Promise<void> {
  if (!releasesRoutePhotos(fn, data)) return
  const owner = await viewOwner(claims)
  if (!owner.ok) {
    console.error('[portal-view] released photos kept, owner unknown', fn)
    return
  }
  const { keys, dropped } = releasedRouteDraftPhotos(fn, data, owner.ownerId)
  if (dropped) console.error('[portal-view] released photos outside the owner folder kept', fn, dropped)
  if (!keys.length) return
  const { error } = await getSupabaseService().storage.from(DIARY_PHOTO_BUCKET).remove(keys)
  if (error) console.error('[portal-view] released photos delete failed', fn, keys.length)
}

/**
 * The refusal of a write: the legal act inside it (`TGP10` `owner_only`, item 4.c) is `409` with the
 * key the database names in `HINT`; the rest maps as a read does, with the field or the state the
 * portal shows beside it.
 */
function writeFailure(fn: string, error: WriteError): ViewOutcome<never> {
  console.error('[portal-view] write failed', fn, error.code)
  const route = routeFailure(fn, error)
  if (route) return route
  const detail = (error.details ?? '').trim()
  if (error.code === 'TGP10' && detail === 'owner_only') {
    const hint = (error.hint ?? '').trim()
    return { ok: false, status: 409, error: 'owner_only', ...(hint ? { field: hint } : {}) }
  }
  const failure = rpcFailure(error)
  if (failure.status === 401) return refuse(502, 'unavailable')
  const body = failure.body as { error: string; field?: string; detail?: string }
  return {
    ok: false,
    status: failure.status,
    error: body.error,
    ...(body.field ? { field: body.field } : {}),
    ...(body.detail ? { detail: body.detail } : {}),
  }
}

/**
 * The upload of a proposed photo of the viewed place (contract §11.1, block #1430): a signed URL
 * to `place-submission-photos`, at `<submission_id>/changes/<uuid>.<ext>`, made with `service_role`
 * because the view has no session of the owner to upload with. The portal sends the file there and
 * then proposes it with the write `portal_propose_place_change`, which checks the object is in the
 * bucket and is of this submission. A person view has no place, so no photo: `403`.
 */
export async function portalViewUploadUrl(
  session: unknown,
  ext: unknown,
  target?: unknown,
  draftId?: unknown
): Promise<ViewOutcome<{ path: string; token: string; signedUrl: string }>> {
  const live = sessionOf(session)
  if (!live.ok) return live.refusal
  if (target === 'profile_photo') return profilePhotoUploadUrl(live.claims, ext)
  if (target === 'route_draft_photo') return routeDraftPhotoUploadUrl(live.claims, ext, draftId)
  if (target !== undefined && target !== null) return refuse(400, 'bad_request')
  const { submissionId } = live.claims
  if (submissionId === null) return refuse(403, 'read_only')
  if (!isPortalViewPhotoExtension(ext)) return refuse(400, 'bad_request')
  return signedUpload(PLACE_SUBMISSION_PHOTOS_BUCKET, placeChangePhotoPath(submissionId, ext, randomUUID()))
}

/**
 * #1431: the upload of the owner's new profile photo, `<owner>/<uuid>.jpg` in `profile-photos` (a JPEG only,
 * the bucket's one type), which the portal then registers through `register-profile-photo`. Either view:
 * a guide may be a place's or a person's. Nothing is set until the function screened it.
 */
async function profilePhotoUploadUrl(claims: PortalViewClaims, ext: unknown): Promise<ViewOutcome<{ path: string; token: string; signedUrl: string }>> {
  if (ext !== 'jpg') return refuse(400, 'bad_request')
  const owner = await viewOwner(claims)
  if (!owner.ok) return owner.refusal
  return signedUpload(PROFILE_PHOTOS_BUCKET, profilePhotoPath(owner.ownerId, randomUUID()))
}

const DRAFT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * #1433: the upload of one photo of the owner's route draft, `<owner>/route-drafts/<draft>/<uuid>.jpg` in
 * `travel-diary-photos` (the Portal shrinks every photo to JPEG), which the Portal then registers through
 * `register-diary-photo`; the uuid is the photo id. Either view: a route belongs to the account. Nothing is
 * registered until the function screened it, and the function refuses a draft of another account (TGW19).
 */
async function routeDraftPhotoUploadUrl(
  claims: PortalViewClaims,
  ext: unknown,
  draftId: unknown
): Promise<ViewOutcome<{ path: string; token: string; signedUrl: string }>> {
  if (ext !== 'jpg' || typeof draftId !== 'string' || !DRAFT_ID.test(draftId)) return refuse(400, 'bad_request')
  const owner = await viewOwner(claims)
  if (!owner.ok) return owner.refusal
  return signedUpload(DIARY_PHOTO_BUCKET, routeDraftPhotoPath(owner.ownerId, draftId, randomUUID()))
}

async function signedUpload(bucket: string, path: string): Promise<ViewOutcome<{ path: string; token: string; signedUrl: string }>> {
  const { data, error } = await getSupabaseService().storage.from(bucket).createSignedUploadUrl(path)
  if (error || !data) {
    console.error('[portal-view] upload url failed', bucket, (error as { statusCode?: string } | null)?.statusCode ?? 'no data')
    return refuse(502, 'unavailable')
  }
  return { ok: true, data: { path: data.path, token: data.token, signedUrl: data.signedUrl } }
}

// ── #1431: the owner, the account functions and the private thumbnails ──────────────────

/**
 * The account behind the session's subject, read here and never taken from the body: a person view's
 * `partner.clients.owner_user_id` (an approved person record, as `portal_view_partner_write` checks), a
 * place view's `partner.place_submissions.account_id` (as `portal_view_write`). None is `404`.
 */
async function viewOwner(claims: PortalViewClaims): Promise<{ ok: true; ownerId: string } | { ok: false; refusal: ViewOutcome<never> }> {
  const db = getSupabaseService().schema('partner')
  const read =
    claims.clientId !== null
      ? db.from('clients').select('owner_user_id, status, client_type').eq('id', claims.clientId).maybeSingle()
      : db.from('place_submissions').select('account_id').eq('id', claims.submissionId as string).maybeSingle()
  const { data, error } = await read
  if (error) {
    console.error('[portal-view] owner read failed', (error as RpcError).code)
    return { ok: false, refusal: refuse(502, 'unavailable') }
  }
  const row = (data ?? null) as { owner_user_id?: string | null; status?: string | null; client_type?: string | null; account_id?: string | null } | null
  const ownerId =
    claims.clientId !== null
      ? row && row.status === 'approved' && isAppPartnerType(row.client_type ?? null)
        ? row.owner_user_id
        : null
      : row?.account_id
  return typeof ownerId === 'string' && ownerId ? { ok: true, ownerId: ownerId.toLowerCase() } : { ok: false, refusal: refuse(404, 'not_found') }
}

/**
 * The admin of the session is still an active CMS admin (`drive.assert_cms_admin` does the same for the
 * database writes of the view): the same match by e-mail as the CMS gate. A lapsed admin ends the view.
 */
async function adminStillActive(adminId: string): Promise<'yes' | 'no' | 'unknown'> {
  const db = getSupabaseService()
  const { data, error } = await db.auth.admin.getUserById(adminId)
  if (error) return 'unknown'
  const email = data?.user?.email
  if (!email) return 'no'
  const { data: row, error: rowError } = await db.schema('core').from('cms_users').select('id').eq('email', email).eq('is_active', true).eq('role', 'admin').maybeSingle()
  if (rowError) return 'unknown'
  return row ? 'yes' : 'no'
}

/** How long the CMS waits for an account function (the moderation inside it takes up to 5 s per field). */
const VIEW_FUNCTION_TIMEOUT_MS = 20_000
/** The header that names the account on the server-key entry (`public-identity-save/caller.ts`, `register-profile-photo`). */
export const VIEW_AS_HEADER = 'x-tuggi-view-as'

/**
 * #1431, BR-B2B-062 items 4.b and 4.d: one call of `public-identity-save` (a `save`) or
 * `register-profile-photo` as the owner of the viewed record. Order: the session, the shape, the owner,
 * the admin, then the audit row (`PORTAL_VIEW_WRITE`: admin, partner, function, field names, the hour of
 * the row; no value), and only then the call. Marking the public consent is the person's (item 4.c.iii):
 * `409` `owner_only`, before the row. The function's own answer comes back as it came (`status`, `body`),
 * except a `401`, which from our own key is a configuration failure and never "log in again".
 */
export async function callPortalViewFunction(
  request: NextRequest,
  session: unknown,
  fn: unknown,
  body: unknown
): Promise<ViewOutcome<{ status: number; body: unknown }>> {
  const live = sessionOf(session)
  if (!live.ok) return live.refusal
  const { submissionId, clientId, adminId } = live.claims
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
  const key = process.env.SUPABASE_SECRET_KEY ?? ''
  if (!url || !key) return refuse(503, 'not_configured')

  const owner = await viewOwner(live.claims)
  if (!owner.ok) return owner.refusal
  const call = portalViewFunctionCall(fn, body, owner.ownerId)
  if (!call) return refuse(400, 'bad_request')
  // The database reads lower(btrim(value)) as the consent, so the refusal does too.
  const consent = call.fn === 'public-identity-save'
    ? (call.body.fields as Record<string, unknown> | undefined)?.display_consent
    : undefined
  if (call.fn === 'public-identity-save' && typeof consent === 'string' && consent.trim().toLowerCase() === 'true') {
    return { ok: false, status: 409, error: 'owner_only', field: 'public_contact_consent' }
  }

  // #1433: `route-preview` saves nothing (`fields` null): like a read, no admin check and no audit row.
  if (call.fields !== null) {
    const active = await adminStillActive(adminId)
    if (active === 'unknown') return refuse(502, 'unavailable')
    if (active === 'no') return refuse(401, 'view_ended')

    const subject = clientId !== null ? { entity: 'CLIENT' as const, id: clientId, label: 'partner record' } : { entity: 'PARTNER_PROPOSAL' as const, id: submissionId as string, label: 'portal submission' }
    const audited = await logAuditEvent({
      request,
      action: 'PORTAL_VIEW_WRITE',
      entity: subject.entity,
      entityId: subject.id,
      userId: adminId,
      description: `Portal view: ${call.fn} saved by the CMS admin for ${subject.label} ${subject.id}; fields: ${call.fields.join(', ')}`,
    })
    if (!audited) return refuse(503, 'audit_failed')
  }

  let res: Response
  try {
    res = await fetch(`${url.replace(/\/+$/, '')}/functions/v1/${call.fn}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey: key, authorization: `Bearer ${key}`, [VIEW_AS_HEADER]: owner.ownerId },
      body: JSON.stringify(call.body),
      cache: 'no-store',
      signal: AbortSignal.timeout(VIEW_FUNCTION_TIMEOUT_MS),
    })
  } catch {
    console.error('[portal-view] function unreachable', call.fn)
    return refuse(502, 'unavailable')
  }
  const answer = await res.json().catch(() => null)
  if (res.status === 401) {
    console.error('[portal-view] function refused the server key', call.fn)
    return refuse(502, 'unavailable')
  }
  return { ok: true, data: { status: res.status, body: answer } }
}

/**
 * #1431, BR-B2B-062 item 4.a: short-lived reads (10 minutes) of the private thumbnails the partner's own
 * session would sign: the owner's profile photo, and a place view's submission photos (the proposed ones
 * included). Every path must belong to the viewed record (`portalViewReadPaths`); one that does not refuses
 * the whole call. Answers `{ urls: { <path>: <signed url> } }`, a path the bucket did not sign left out.
 */
export async function portalViewReadUrls(session: unknown, bucket: unknown, paths: unknown): Promise<ViewOutcome<{ urls: Record<string, string> }>> {
  const live = sessionOf(session)
  if (!live.ok) return live.refusal
  if (!Array.isArray(paths)) return refuse(400, 'bad_request')
  const owner = await viewOwner(live.claims)
  if (!owner.ok) return owner.refusal
  const wanted = portalViewReadPaths(bucket, paths, { ownerId: owner.ownerId, submissionId: live.claims.submissionId })
  if (!wanted) return refuse(403, 'read_only')
  const { data, error } = await getSupabaseService().storage.from(wanted.bucket).createSignedUrls(wanted.paths, PORTAL_VIEW_READ_URL_SECONDS)
  if (error) {
    console.error('[portal-view] read urls failed', wanted.bucket, (error as { statusCode?: string }).statusCode ?? 'error')
    return refuse(502, 'unavailable')
  }
  const urls: Record<string, string> = {}
  for (const row of (data ?? []) as { path?: string | null; signedUrl?: string | null }[]) {
    if (row.path && row.signedUrl && wanted.paths.includes(row.path)) urls[row.path] = row.signedUrl
  }
  return { ok: true, data: { urls } }
}
