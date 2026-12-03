/**
 * Whether an app account publishes routes, read only (#1420, BR-ROTA-006 item 1).
 *
 * The permission lives on the partner record (`partner.clients.can_publish_routes`) and is turned on
 * and off on the partner sheet (`/api/admin/clients/:clientId/route-publishing`). The profile column
 * this reads is the copy the database writes for every account of a record; nothing writes it here,
 * and a direct write would be refused with `TGP41`.
 *
 * `GET` `{ available, can_publish_routes, partner: { id, name } | null }`. `partner` is the record
 *       that gives the account the permission: the place it is linked to (`drive.profiles.client_id`),
 *       else the record it owns (`partner.clients.owner_user_id`), the same order as the badge of the
 *       review queue (`authorPartners`). `null` means the account has no record, and only a partner
 *       publishes. `available: false` while the profile column does not exist: nothing is drawn.
 *
 * Admin only, and `service_role` on the server: `partner` and this column have no grant for the CMS
 * session. `withAuth` is the whole gate of `/api/*`.
 */

import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth-middleware'
import { getSupabaseService } from '@/lib/core/supabase-client'
import { isMissingColumn } from '@/lib/routes/route-publication'

type Params = { userId: string }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type ClientRow = { id: string; name: string | null; owner_user_id: string | null }

export const GET = withAuth<Params>({ roles: ['admin'] }, async (_req, ctx) => {
  const { userId } = (await ctx.params) as Params
  if (!userId || !UUID_RE.test(userId)) {
    return NextResponse.json({ error: { code: 'invalid_user_id' } }, { status: 400 })
  }

  const service = getSupabaseService()
  const profile = await service
    .schema('drive')
    .from('profiles')
    .select('can_publish_routes, client_id')
    .eq('id', userId)
    .maybeSingle()

  if (isMissingColumn(profile.error)) {
    return NextResponse.json({ available: false, can_publish_routes: false, partner: null })
  }
  if (profile.error) {
    console.error('[route-publishing] profile read refused:', profile.error.code)
    return NextResponse.json({ error: { code: 'read_failed' } }, { status: 500 })
  }
  if (!profile.data) return NextResponse.json({ error: { code: 'user_not_found' } }, { status: 404 })

  const linkedId = typeof profile.data.client_id === 'string' && UUID_RE.test(profile.data.client_id)
    ? profile.data.client_id
    : null
  const filters = [`owner_user_id.eq.${userId}`, ...(linkedId ? [`id.eq.${linkedId}`] : [])]
  const clients = await service
    .schema('partner')
    .from('clients')
    .select('id, name, owner_user_id')
    .or(filters.join(','))

  if (clients.error) {
    console.error('[route-publishing] partner records read refused:', clients.error.code)
    return NextResponse.json({ error: { code: 'read_failed' } }, { status: 500 })
  }
  const rows = (clients.data ?? []) as ClientRow[]
  const record = rows.find((c) => c.id === linkedId) ?? rows.find((c) => c.owner_user_id === userId) ?? null

  return NextResponse.json({
    available: true,
    can_publish_routes: profile.data.can_publish_routes === true,
    partner: record ? { id: record.id, name: record.name } : null,
  })
})
