/**
 * #1594 (epic #1592): the creator activation, the server part. Creates the shadow profile from a public post,
 * lists the activations with their route, link and coverage, passes one to the account the creator made, and
 * takes one off the air. Every write is the database's (`core.*_activation_creator_as`, card #1593, `service_role`
 * only); this file reads, orchestrates the account and the photo, and writes the audit row.
 *
 * - The profile comes from the Edge Function `creator-profile` (Apify, `APIFY_TOKEN` lives only there), called with
 *   our server key, like the view calls of `portal-view-service.ts`.
 * - The photo is downloaded at once (the network signs the link and it expires), only from the CDNs of Instagram
 *   and TikTok, decoded and encoded again as JPEG without metadata, and stored at `profile-photos/<account>/<uuid>.jpg`,
 *   the only key the bucket and `drive.profiles` accept (`foto-de-perfil.md`).
 * - The shadow account is `ativacao+<handle>@tuggi.app`, confirmed, with no password (nobody signs in to it) and
 *   `signup_origin = 'creator_activation'`. One per @: a second activation of the same @ is `already_activated`.
 *
 * Logs carry ids and error codes, never the @, a name, an e-mail or a photo address.
 */
import type { NextRequest } from 'next/server'
import { getSupabaseService } from '@/lib/core/supabase-client'
import { logAuditEvent } from '@/lib/services/audit-service'
import { reencodeWithoutMetadata } from '@/lib/poi-suggestions/photo-reencode'
import { PROFILE_PHOTOS_BUCKET, profilePhotoPath } from '@/lib/partnerships/portal-view-token'
import { normalizeStops } from '@/lib/routes/route-revisions'
import {
  ACTIVATION_SIGNUP_ORIGIN,
  activationEmail,
  activationLink,
  activationState,
  coverageOf,
  isActivationPlatform,
  isProfilePhotoUrl,
  normalizeHandle,
  pickRoute,
  sortActivations,
  type ActivationError,
  type ActivationPlatform,
  type ActivationRow,
  type RouteSummary,
  type TransferTarget,
} from '@/lib/creator-activation/creator-activation'

export type Outcome<T> = { ok: true; data: T } | { ok: false; status: number; error: ActivationError }

const refuse = (status: number, error: ActivationError): { ok: false; status: number; error: ActivationError } => ({ ok: false, status, error })

/** The Edge Function that reads the profile; two Apify runs for Instagram, each waits up to 120 s. */
export const CREATOR_PROFILE_FUNCTION = 'creator-profile'
const PROFILE_TIMEOUT_MS = 280_000
/** The bucket's own ceiling (`profile-photos`, 10 MB). A profile photo is far below it. */
export const PROFILE_PHOTO_MAX_BYTES = 10 * 1024 * 1024
const PHOTO_TIMEOUT_MS = 15_000
/** How long the list's photo links live. */
const PHOTO_URL_SECONDS = 600

/** The audit actions of this flow, also how a transferred activation is found again (it is no longer `unclaimed`). */
export const AUDIT = {
  create: 'CREATE_CREATOR_ACTIVATION',
  transfer: 'TRANSFER_CREATOR_ACTIVATION',
  remove: 'REMOVE_CREATOR_ACTIVATION',
} as const

export interface CreatorProfile {
  platform: ActivationPlatform
  handle: string
  fullName: string
  photoUrl: string | null
}

type Admin = { id: string; email: string | null }

const isUndefinedColumn = (code: unknown) => code === '42703' || code === 'PGRST204'
const isMissingFunction = (code: unknown) => code === 'PGRST202' || code === '42883'

// ── the profile ─────────────────────────────────────────────────────────────────────────────

export async function fetchCreatorProfile(link: string): Promise<Outcome<CreatorProfile>> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
  const key = process.env.SUPABASE_SECRET_KEY ?? ''
  if (!url || !key) return refuse(503, 'not_configured')
  let res: Response
  try {
    res = await fetch(`${url.replace(/\/+$/, '')}/functions/v1/${CREATOR_PROFILE_FUNCTION}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey: key, authorization: `Bearer ${key}` },
      body: JSON.stringify({ url: link }),
      cache: 'no-store',
      signal: AbortSignal.timeout(PROFILE_TIMEOUT_MS),
    })
  } catch {
    console.error('[creator-activation] profile function unreachable')
    return refuse(502, 'generic')
  }
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
  if (res.status === 200) {
    const handle = normalizeHandle(body?.handle)
    if (!handle || !isActivationPlatform(body?.platform)) return refuse(502, 'generic')
    return {
      ok: true,
      data: {
        platform: body!.platform as ActivationPlatform,
        handle,
        fullName: typeof body?.fullName === 'string' ? body.fullName : '',
        photoUrl: typeof body?.photoUrl === 'string' ? body.photoUrl : null,
      },
    }
  }
  const error = body?.error
  if (res.status === 400 && error === 'invalid_link') return refuse(400, 'invalid_link')
  if (res.status === 422 && error === 'no_profile') return refuse(422, 'no_profile')
  if (res.status === 422) return refuse(422, 'profile_not_found')
  console.error('[creator-activation] profile function failed', res.status, typeof error === 'string' ? error : '')
  return refuse(502, 'generic')
}

/**
 * The photo as JPEG bytes without metadata, or `null` when it cannot be had (no photo, a host that is not the
 * network's CDN, a failed download, a file too big or not an image). A missing photo never stops the activation.
 */
export async function downloadProfilePhoto(photoUrl: string | null): Promise<Buffer | null> {
  if (!isProfilePhotoUrl(photoUrl)) return null
  try {
    const res = await fetch(photoUrl, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(PHOTO_TIMEOUT_MS) })
    if (!res.ok) return null
    if (Number(res.headers.get('content-length') ?? 0) > PROFILE_PHOTO_MAX_BYTES) return null
    const bytes = new Uint8Array(await res.arrayBuffer())
    if (bytes.byteLength === 0 || bytes.byteLength > PROFILE_PHOTO_MAX_BYTES) return null
    const { body } = await reencodeWithoutMetadata(bytes, 'jpeg')
    return body
  } catch {
    return null
  }
}

// ── create ──────────────────────────────────────────────────────────────────────────────────

export interface CreatedActivation {
  clientId: string
  handle: string
  platform: ActivationPlatform
  /** `false` when the profile was created without its photo (copy `error.photo`). */
  photo: boolean
}

/**
 * #1592 flow item 1: link → profile → shadow account → photo → `core.create_activation_creator_as`. The photo is
 * downloaded before the account exists, so a dead link costs nothing. If the photo upload or the database refuses,
 * what this call created is undone (the object, then the account it made a moment before), so a retry starts clean.
 */
export async function createActivation(request: NextRequest, link: string, admin: Admin): Promise<Outcome<CreatedActivation>> {
  const profile = await fetchCreatorProfile(link)
  if (!profile.ok) return profile
  const { handle, platform } = profile.data
  const db = getSupabaseService()

  // One activation per @: its shadow account answers to a fixed e-mail.
  const existing = await db.schema('core').rpc('get_user_by_email', { user_email: activationEmail(handle) })
  if (existing.error) {
    console.error('[creator-activation] shadow lookup failed', existing.error.code)
    return refuse(502, 'generic')
  }
  if (Array.isArray(existing.data) && existing.data.length > 0) return refuse(409, 'already_activated')

  // The public @ of the app is unique: a creator who already has an account is talked to by the usual path.
  const taken = await db.schema('drive').from('profiles').select('id').ilike('nickname', handle.replace(/[\\%_]/g, '\\$&')).limit(1)
  if (taken.error) {
    console.error('[creator-activation] nickname check failed', taken.error.code)
    return refuse(502, 'generic')
  }
  if ((taken.data ?? []).length > 0) return refuse(409, 'handle_in_use')

  const photo = await downloadProfilePhoto(profile.data.photoUrl)

  const created = await db.auth.admin.createUser({
    email: activationEmail(handle),
    email_confirm: true,
    user_metadata: { signup_origin: ACTIVATION_SIGNUP_ORIGIN },
  })
  if (created.error || !created.data?.user) {
    const status = (created.error as { status?: number } | null)?.status
    const code = (created.error as { code?: string } | null)?.code
    if (status === 422 || code === 'email_exists' || /already/i.test(created.error?.message ?? '')) return refuse(409, 'already_activated')
    console.error('[creator-activation] account not created', status ?? '', code ?? '')
    return refuse(502, 'generic')
  }
  const userId = created.data.user.id

  const undo = async (photoKey: string | null) => {
    if (photoKey) await db.storage.from(PROFILE_PHOTOS_BUCKET).remove([photoKey]).catch(() => null)
    const gone = await db.auth.admin.deleteUser(userId).catch(() => ({ error: { message: 'threw' } }))
    if (gone?.error) console.error('[creator-activation] shadow account left behind', userId)
  }

  let photoKey: string | null = null
  if (photo) {
    const key = profilePhotoPath(userId)
    const up = await db.storage.from(PROFILE_PHOTOS_BUCKET).upload(key, photo, { contentType: 'image/jpeg', upsert: false })
    if (up.error) console.error('[creator-activation] photo upload failed', userId)
    else photoKey = key
  }

  const rpc = await db.schema('core').rpc('create_activation_creator_as', {
    p_user_id: userId,
    p_handle: handle,
    p_platform: platform,
    p_photo_key: photoKey,
  })
  if (rpc.error || typeof rpc.data !== 'string') {
    console.error('[creator-activation] create refused', rpc.error?.code ?? 'no id')
    await undo(photoKey)
    return refuse(isMissingFunction(rpc.error?.code) ? 503 : rpc.error?.code === '23505' ? 409 : 502,
      isMissingFunction(rpc.error?.code) ? 'not_migrated' : rpc.error?.code === '23505' ? 'handle_in_use' : 'generic')
  }
  const clientId = rpc.data

  await logAuditEvent({
    request,
    action: AUDIT.create,
    entity: 'CLIENT',
    entityId: clientId,
    userId: admin.id,
    userEmail: admin.email,
    description: `Creator activation: shadow profile created from a public ${platform} post (record ${clientId})`,
  })
  return { ok: true, data: { clientId, handle, platform, photo: photoKey !== null } }
}

// ── list ────────────────────────────────────────────────────────────────────────────────────

interface RecordRow {
  id: string
  status: string | null
  owner_user_id: string | null
  unclaimed: boolean | null
  created_at: string | null
}

interface ProfileRow {
  id: string
  nickname: string | null
  instagram: string | null
  tiktok: string | null
  photo_key: string | null
}

interface RouteRow extends RouteSummary {
  owner_user_id: string | null
}

/**
 * Every activation: the records still `unclaimed` (on the air or removed) and the ones this CMS transferred (found
 * by their audit row, because after the transfer the record is an ordinary creator's). Newest first. A row whose
 * route or coverage did not load keeps the rest (spec: one bad row does not take the list down). `opens` is `null`:
 * `core.route_link_openings` is closed to `service_role` and no function gives the count to the CMS yet.
 */
export async function listActivations(): Promise<Outcome<ActivationRow[]>> {
  const db = getSupabaseService()
  const clientCols = 'id, status, owner_user_id, unclaimed, created_at'

  const shadow = await db.schema('partner').from('clients').select(clientCols).eq('unclaimed', true)
  if (shadow.error) {
    if (isUndefinedColumn(shadow.error.code)) return refuse(503, 'not_migrated')
    console.error('[creator-activation] list failed', shadow.error.code)
    return refuse(502, 'generic')
  }
  const transferredIds = await auditedIds(AUDIT.transfer)
  const records = new Map<string, RecordRow>()
  for (const r of (shadow.data ?? []) as RecordRow[]) records.set(r.id, r)
  const missing = transferredIds.filter((id) => !records.has(id))
  if (missing.length > 0) {
    const moved = await db.schema('partner').from('clients').select(clientCols).in('id', missing)
    if (!moved.error) for (const r of (moved.data ?? []) as RecordRow[]) records.set(r.id, r)
  }
  if (records.size === 0) return { ok: true, data: [] }

  const owners = [...new Set([...records.values()].map((r) => r.owner_user_id).filter((id): id is string => !!id))]
  const [profiles, routes] = await Promise.all([
    owners.length
      ? db.schema('drive').from('profiles').select('id, nickname, instagram, tiktok, photo_key').in('id', owners)
      : Promise.resolve({ data: [], error: null }),
    owners.length
      ? db.schema('core').from('custom_routes')
        .select('id, slug, status, valid_from, valid_until, is_active, owner_user_id, created_at')
        .in('owner_user_id', owners)
      : Promise.resolve({ data: [], error: null }),
  ])
  if (profiles.error) console.error('[creator-activation] profiles read failed', profiles.error.code)
  if (routes.error) console.error('[creator-activation] routes read failed', routes.error.code)
  const profileOf = new Map(((profiles.data ?? []) as ProfileRow[]).map((p) => [p.id, p]))
  const routesOf = new Map<string, RouteRow[]>()
  for (const r of (routes.data ?? []) as RouteRow[]) {
    if (!r.owner_user_id) continue
    routesOf.set(r.owner_user_id, [...(routesOf.get(r.owner_user_id) ?? []), r])
  }

  const chosen = new Map<string, RouteRow | null>()
  for (const owner of owners) chosen.set(owner, pickRoute(routesOf.get(owner) ?? []))
  const routeIds = [...chosen.values()].filter((r): r is RouteRow => !!r).map((r) => r.id)
  const revisions = routeIds.length && !routes.error
    ? await db.schema('core').from('custom_route_revisions').select('route_id, revision_no, state, stops').in('route_id', routeIds)
    : { data: [], error: null }
  if (revisions.error) console.error('[creator-activation] revisions read failed', revisions.error.code)
  const latest = new Map<string, { revision_no: number; state: string; stops: unknown }>()
  const pending = new Set<string>()
  for (const rev of (revisions.data ?? []) as Array<{ route_id: string; revision_no: number; state: string; stops: unknown }>) {
    if (rev.state === 'pending') pending.add(rev.route_id)
    if (rev.state === 'rejected' || rev.state === 'cancelled') continue
    const seen = latest.get(rev.route_id)
    if (!seen || rev.revision_no > seen.revision_no) latest.set(rev.route_id, rev)
  }

  const photoKeys = [...profileOf.values()].map((p) => p.photo_key).filter((k): k is string => !!k)
  const photoUrls = new Map<string, string>()
  if (photoKeys.length) {
    const signed = await db.storage.from(PROFILE_PHOTOS_BUCKET).createSignedUrls(photoKeys, PHOTO_URL_SECONDS)
    for (const s of signed.data ?? []) if (s.path && s.signedUrl) photoUrls.set(s.path, s.signedUrl)
  }

  const rows: ActivationRow[] = []
  for (const record of records.values()) {
    const owner = record.owner_user_id
    const profile = owner ? profileOf.get(owner) ?? null : null
    const route = owner ? chosen.get(owner) ?? null : null
    const state = activationState({
      recordStatus: record.status,
      unclaimed: record.unclaimed === true,
      route,
      hasPendingRevision: route ? pending.has(route.id) : false,
    })
    const revision = route ? latest.get(route.id) : undefined
    const platform: ActivationPlatform | null = profile?.tiktok && !profile?.instagram ? 'tiktok' : profile?.instagram ? 'instagram' : null
    rows.push({
      clientId: record.id,
      handle: normalizeHandle(profile?.instagram ?? profile?.tiktok ?? profile?.nickname),
      platform,
      photoUrl: profile?.photo_key ? photoUrls.get(profile.photo_key) ?? null : null,
      state,
      link: activationLink(state, route),
      routeId: route?.id ?? null,
      opens: null,
      coverage: route && revision && !revisions.error ? coverageOf(normalizeStops(revision.stops)) : null,
      account: state === 'transferred' && owner ? await accountEmail(owner) : null,
      createdAt: record.created_at,
    })
  }
  return { ok: true, data: sortActivations(rows) }
}

async function auditedIds(action: string): Promise<string[]> {
  const { data, error } = await getSupabaseService().schema('core').from('audit_logs').select('entity_id').eq('action', action).eq('entity', 'CLIENT')
  if (error) {
    console.error('[creator-activation] audit read failed', error.code)
    return []
  }
  return [...new Set(((data ?? []) as Array<{ entity_id: string | null }>).map((r) => r.entity_id).filter((id): id is string => !!id))]
}

async function accountEmail(userId: string): Promise<string | null> {
  const { data, error } = await getSupabaseService().auth.admin.getUserById(userId)
  return error ? null : data?.user?.email ?? null
}

// ── transfer and remove ─────────────────────────────────────────────────────────────────────

/** The shadow record, refused unless it exists and is still `unclaimed`. */
async function shadowRecord(clientId: string): Promise<Outcome<{ ownerId: string; photoKey: string | null }>> {
  const db = getSupabaseService()
  const { data, error } = await db.schema('partner').from('clients').select('id, owner_user_id, unclaimed').eq('id', clientId).maybeSingle()
  if (error) {
    if (isUndefinedColumn(error.code)) return refuse(503, 'not_migrated')
    console.error('[creator-activation] record read failed', error.code)
    return refuse(502, 'generic')
  }
  const row = data as { owner_user_id: string | null; unclaimed: boolean | null } | null
  if (!row || !row.owner_user_id) return refuse(404, 'not_found')
  if (row.unclaimed !== true) return refuse(409, 'not_unclaimed')
  const profile = await db.schema('drive').from('profiles').select('photo_key').eq('id', row.owner_user_id).maybeSingle()
  const photoKey = (profile.data as { photo_key?: string | null } | null)?.photo_key ?? null
  return { ok: true, data: { ownerId: row.owner_user_id, photoKey } }
}

/** The account the admin named: by e-mail (`core.get_user_by_email`) or by the public @ of the app. */
async function resolveTarget(target: TransferTarget): Promise<Outcome<{ userId: string; label: string }>> {
  const db = getSupabaseService()
  if (target.kind === 'email') {
    const { data, error } = await db.schema('core').rpc('get_user_by_email', { user_email: target.email })
    if (error) {
      console.error('[creator-activation] account lookup failed', error.code)
      return refuse(502, 'generic')
    }
    const row = (Array.isArray(data) ? data[0] : null) as { id?: string } | null
    return row?.id ? { ok: true, data: { userId: row.id, label: target.email } } : refuse(404, 'account_not_found')
  }
  const { data, error } = await db.schema('drive').from('profiles').select('id').ilike('nickname', target.handle.replace(/[\\%_]/g, '\\$&')).limit(2)
  if (error) {
    console.error('[creator-activation] account lookup failed', error.code)
    return refuse(502, 'generic')
  }
  const rows = (data ?? []) as Array<{ id: string }>
  return rows.length === 1 ? { ok: true, data: { userId: rows[0].id, label: `@${target.handle}` } } : refuse(404, 'account_not_found')
}

/**
 * #1592 flow item 5: the admin names the account the creator made; profile, routes and installs pass to it in
 * `core.transfer_activation_creator_as`. The photo object is copied into the account's own folder first (the key
 * must live there) and registered by `drive.set_profile_photo_as` after the transfer, only when the account has no
 * photo of its own. A photo that does not pass never undoes the transfer.
 */
export async function transferActivation(
  request: NextRequest,
  clientId: string,
  target: TransferTarget,
  admin: Admin
): Promise<Outcome<{ account: string; photo: boolean }>> {
  const record = await shadowRecord(clientId)
  if (!record.ok) return record
  const account = await resolveTarget(target)
  if (!account.ok) return account
  const targetId = account.data.userId
  if (targetId === record.data.ownerId) return refuse(404, 'account_not_found')
  const db = getSupabaseService()

  const owns = await db.schema('partner').from('clients').select('id').eq('owner_user_id', targetId).limit(1)
  if (owns.error) {
    console.error('[creator-activation] target check failed', owns.error.code)
    return refuse(502, 'generic')
  }
  if ((owns.data ?? []).length > 0) return refuse(409, 'account_has_creator')

  const targetProfile = await db.schema('drive').from('profiles').select('photo_key').eq('id', targetId).maybeSingle()
  const targetHasPhoto = Boolean((targetProfile.data as { photo_key?: string | null } | null)?.photo_key)
  let copiedKey: string | null = null
  if (record.data.photoKey && !targetHasPhoto) {
    const key = profilePhotoPath(targetId)
    const copied = await db.storage.from(PROFILE_PHOTOS_BUCKET).copy(record.data.photoKey, key)
    if (copied.error) console.error('[creator-activation] photo copy failed', clientId)
    else copiedKey = key
  }

  const moved = await db.schema('core').rpc('transfer_activation_creator_as', { p_client_id: clientId, p_target_user_id: targetId })
  if (moved.error) {
    if (copiedKey) await db.storage.from(PROFILE_PHOTOS_BUCKET).remove([copiedKey]).catch(() => null)
    if (isMissingFunction(moved.error.code)) return refuse(503, 'not_migrated')
    console.error('[creator-activation] transfer refused', moved.error.code)
    return refuse(409, 'generic')
  }

  let photo = false
  if (copiedKey) {
    const set = await db.schema('drive').rpc('set_profile_photo_as', { p_user_id: targetId, p_key: copiedKey, p_screened_at: new Date().toISOString() })
    if (set.error) {
      console.error('[creator-activation] photo not registered', set.error.code)
      await db.storage.from(PROFILE_PHOTOS_BUCKET).remove([copiedKey]).catch(() => null)
    } else photo = true
  }

  await logAuditEvent({
    request,
    action: AUDIT.transfer,
    entity: 'CLIENT',
    entityId: clientId,
    userId: admin.id,
    userEmail: admin.email,
    description: `Creator activation: record ${clientId} passed to account ${targetId}`,
  })
  return { ok: true, data: { account: account.data.label, photo } }
}

/**
 * #1592 decision 4: off the air at once. `core.remove_activation_creator_as` takes the routes off (without deleting
 * them) and closes the record; then the photo object is deleted here. A photo that will not delete is left to the
 * daily sweep of orphan photos and does not fail the removal.
 */
export async function removeActivation(request: NextRequest, clientId: string, admin: Admin): Promise<Outcome<{ photoDeleted: boolean }>> {
  const record = await shadowRecord(clientId)
  if (!record.ok) return record
  const db = getSupabaseService()
  const removed = await db.schema('core').rpc('remove_activation_creator_as', { p_client_id: clientId })
  if (removed.error) {
    if (isMissingFunction(removed.error.code)) return refuse(503, 'not_migrated')
    console.error('[creator-activation] remove refused', removed.error.code)
    return refuse(409, 'generic')
  }
  let photoDeleted = record.data.photoKey === null
  if (record.data.photoKey) {
    const gone = await db.storage.from(PROFILE_PHOTOS_BUCKET).remove([record.data.photoKey])
    if (gone.error) console.error('[creator-activation] photo not deleted', clientId)
    else photoDeleted = true
  }
  await logAuditEvent({
    request,
    action: AUDIT.remove,
    entity: 'CLIENT',
    entityId: clientId,
    userId: admin.id,
    userEmail: admin.email,
    description: `Creator activation: record ${clientId} taken off the air`,
  })
  return { ok: true, data: { photoDeleted } }
}

/** For the gate of the view: is this record a shadow profile? `null` when it cannot be read. */
export async function isShadowRecord(clientId: string): Promise<boolean | null> {
  const { data, error } = await getSupabaseService().schema('partner').from('clients').select('unclaimed').eq('id', clientId).maybeSingle()
  if (error) return null
  return (data as { unclaimed?: boolean } | null)?.unclaimed === true
}
