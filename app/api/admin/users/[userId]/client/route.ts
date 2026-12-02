/**
 * PATCH /api/admin/users/[userId]/client - Set or clear an app user's linked client.
 *
 * The link is the column drive.profiles.client_id (FK -> partner.clients,
 * ON DELETE SET NULL). Once populated, the app surfaces that client's partner QR
 * (https://tuggi.app/d/<slug>) in the user's Passaporte via drive.get_user_profile_v1.
 *
 * The current link is read through the core.dashboard_user_detail RPC (linked_client
 * field) — there is no GET here. Writes go through the core.admin_set_app_user_client
 * RPC, called with the service role. This route owns the audit log; the admin gate is
 * `withAuth` (#1323), which revalidates the session with the Auth server (`getUser`) instead
 * of trusting the cookie (`getSession`), and answers a gate failure without detail.
 *
 * NOTE: this is the APP user <-> client link (drive.profiles / auth.users identity),
 * unrelated to the CMS user <-> client link (partner.client_cms_users / "Team" tab).
 */

import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth-middleware'
import { getSupabaseService } from '@/lib/core/supabase-client'
import { logAuditEvent } from '@/lib/services/audit-service'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const PATCH = withAuth<{ userId: string }>({ roles: ['admin'] }, async (request, ctx, auth) => {
  const params = await ctx.params
  const userId = params?.userId
  if (!userId || !UUID_RE.test(userId)) {
    return NextResponse.json({ error: 'invalid_user_id' }, { status: 400 })
  }

  const body = await request.json().catch(() => null)
  if (!body || typeof body !== 'object' || !('client_id' in body)) {
    return NextResponse.json({ error: 'client_id is required (uuid or null)' }, { status: 400 })
  }

  const clientId: string | null = body.client_id || null
  if (clientId !== null && (typeof clientId !== 'string' || !UUID_RE.test(clientId))) {
    return NextResponse.json({ error: 'invalid_client_id' }, { status: 400 })
  }

  // Validation + write happen inside the RPC (service role bypasses RLS on drive.profiles).
  const { error: rpcError } = await getSupabaseService()
    .schema('partner')
    .rpc('admin_set_app_user_client', {
      target_user_id: userId,
      target_client_id: clientId,
    })

  if (rpcError) {
    if (rpcError.message?.includes('client_not_found')) {
      return NextResponse.json({ error: 'client_not_found' }, { status: 400 })
    }
    if (rpcError.message?.includes('app_user_not_found')) {
      return NextResponse.json({ error: 'app_user_not_found' }, { status: 404 })
    }
    // The database message stays in the server log; the screen gets a code it can translate.
    console.error('[client-link] admin_set_app_user_client failed:', rpcError.code)
    return NextResponse.json({ error: 'link_failed' }, { status: 500 })
  }

  await logAuditEvent({
    request,
    action: 'UPDATE_PROFILE',
    entity: 'USER',
    entityId: userId,
    userId: auth.cmsUser.id,
    userEmail: auth.cmsUser.email ?? null,
    description: clientId
      ? `Admin linked app user ${userId} to client ${clientId}`
      : `Admin unlinked app user ${userId} from its client`,
  })

  return NextResponse.json({ success: true, client_id: clientId })
})
