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
  placeChangePhotoPath,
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
/** `field` names the argument a write was refused for (`owner_only`, `invalid`); `detail` the state (`status`). */
export type ViewOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; error: ViewError | string; field?: string; detail?: string }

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

/** The view has no portal session of its own to renew: a 401 from the database is not "log in again". */
function readFailure(fn: string, error: RpcError): ViewOutcome<never> {
  console.error('[portal-view] read failed', fn, error.code)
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
    return error ? writeFailure(write.fn, error) : { ok: true, data }
  }
  if (submissionId === null) return refuse(401, 'view_ended')
  const write = portalViewWrite(fn, args, submissionId)
  if (!write) return refuse(403, 'read_only')
  const { data, error } = await db.rpc('portal_view_write', { p_submission_id: submissionId, p_admin_id: adminId, p_fn: write.fn, p_args: write.args })
  return error ? writeFailure(write.fn, error) : { ok: true, data }
}

/**
 * The refusal of a write: the legal act inside it (`TGP10` `owner_only`, item 4.c) is `409` with the
 * key the database names in `HINT`; the rest maps as a read does, with the field or the state the
 * portal shows beside it.
 */
function writeFailure(fn: string, error: WriteError): ViewOutcome<never> {
  console.error('[portal-view] write failed', fn, error.code)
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
  ext: unknown
): Promise<ViewOutcome<{ path: string; token: string; signedUrl: string }>> {
  const live = sessionOf(session)
  if (!live.ok) return live.refusal
  const { submissionId } = live.claims
  if (submissionId === null) return refuse(403, 'read_only')
  if (!isPortalViewPhotoExtension(ext)) return refuse(400, 'bad_request')

  const path = placeChangePhotoPath(submissionId, ext, randomUUID())
  const { data, error } = await getSupabaseService().storage.from(PLACE_SUBMISSION_PHOTOS_BUCKET).createSignedUploadUrl(path)
  if (error || !data) {
    console.error('[portal-view] upload url failed', submissionId, (error as { statusCode?: string } | null)?.statusCode ?? 'no data')
    return refuse(502, 'unavailable')
  }
  return { ok: true, data: { path: data.path, token: data.token, signedUrl: data.signedUrl } }
}
