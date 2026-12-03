/**
 * "Can publish itineraries" on the partner record (#1420, BR-ROTA-006 item 1): the permission lives
 * in `partner.clients.can_publish_routes`, born false, and only the CMS turns it on and off here.
 * The database copies it to `drive.profiles.can_publish_routes` of every account of the record (the
 * owner and the accounts linked to the place); the copy is read only, a direct write is refused with
 * `TGP41`.
 *
 * `GET`   `{ available, can_publish_routes }`. `available: false` while the column does not exist
 *         (migration 20261203120000 not applied): the switch is not drawn, never an error.
 * `PATCH` `{ enabled: boolean }` → `{ available, can_publish_routes }`, the value read back from the
 *         database. Off is the block of an abusive author that App Store guideline 1.2 requires.
 *         When the database keeps another value (a trigger of the record decided) the answer is 409
 *         `not_applied` with the value it kept: success is the effect, not the request.
 *
 * Admin only, and `service_role` on the server: `partner` has no grant for the CMS session.
 */

import { NextResponse } from 'next/server'
import { withAuth, withRateLimit } from '@/lib/auth-middleware'
import { getSupabaseService } from '@/lib/core/supabase-client'
import { logAuditEvent } from '@/lib/services/audit-service'
import { isMissingColumn } from '@/lib/routes/route-publication'

type Params = { clientId: string }

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const NO_STORE = { 'Cache-Control': 'no-store' }

function fail(status: number, code: string): NextResponse {
  return NextResponse.json({ error: { code } }, { status })
}

async function clientIdOf(ctx: { params?: Promise<Params> }): Promise<string | null> {
  const clientId = (await ctx.params)?.clientId
  return clientId && UUID_PATTERN.test(clientId) ? clientId : null
}

export const GET = withRateLimit(120, 60_000)(
  withAuth<Params>({ roles: ['admin'] }, async (_req, ctx) => {
    const clientId = await clientIdOf(ctx)
    if (!clientId) return fail(400, 'invalid_client_id')

    const { data, error } = await getSupabaseService()
      .schema('partner')
      .from('clients')
      .select('can_publish_routes')
      .eq('id', clientId)
      .maybeSingle()

    if (isMissingColumn(error)) return NextResponse.json({ available: false, can_publish_routes: false }, { headers: NO_STORE })
    if (error) {
      console.error('[client-route-publishing] read refused:', error.code)
      return fail(500, 'read_failed')
    }
    if (!data) return fail(404, 'client_not_found')
    return NextResponse.json({ available: true, can_publish_routes: data.can_publish_routes === true }, { headers: NO_STORE })
  })
)

export const PATCH = withRateLimit(30, 60_000)(
  withAuth<Params>({ roles: ['admin'] }, async (req, ctx, auth) => {
    const clientId = await clientIdOf(ctx)
    if (!clientId) return fail(400, 'invalid_client_id')

    let body: unknown
    try {
      body = await req.json()
    } catch {
      return fail(400, 'invalid_body')
    }
    const enabled = (body as { enabled?: unknown } | null)?.enabled
    if (typeof enabled !== 'boolean') return fail(400, 'invalid_enabled')

    const { data, error } = await getSupabaseService()
      .schema('partner')
      .from('clients')
      .update({ can_publish_routes: enabled })
      .eq('id', clientId)
      .select('can_publish_routes')
      .maybeSingle()

    if (isMissingColumn(error)) return fail(409, 'unavailable')
    if (error) {
      // TGP41: the copy on an account refused the value. Only the code goes to the log (no PII).
      console.error('[client-route-publishing] write refused:', error.code)
      return error.code === 'TGP41' ? fail(409, 'copy_refused') : fail(500, 'write_failed')
    }
    if (!data) return fail(404, 'client_not_found')

    const kept = data.can_publish_routes === true
    await logAuditEvent({
      request: req,
      action: 'SET_ROUTE_PUBLISHING',
      entity: 'CLIENT',
      entityId: clientId,
      userId: auth.user.id,
      userEmail: auth.cmsUser.email,
      description: `Route publishing asked ${enabled ? 'on' : 'off'} for partner record ${clientId}, database kept ${kept ? 'on' : 'off'}.`,
    })

    if (kept !== enabled) {
      return NextResponse.json({ error: { code: 'not_applied' }, available: true, can_publish_routes: kept }, { status: 409 })
    }
    return NextResponse.json({ available: true, can_publish_routes: kept })
  })
)
