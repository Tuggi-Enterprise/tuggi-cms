/**
 * #1424 — "Ver como o parceiro" of a person without a place: `GET /api/admin/partnerships/portal-view/partner/{clientId}`.
 * Contract `docs/contracts/places-cms.md` §11.1 (workspace).
 *
 * The sibling of `../[submissionId]/route.ts` for the creator, influencer, driver and tour guide, who
 * have no portal submission: the access is bound to the `partner.clients` record instead. Same
 * gate, same limit, same 303 to the portal, and the access exists only in the `Location` header.
 * `404` unless the record is an approved person with an account (`issuePartnerPortalView`).
 *
 * #1594 (epic #1592): an editor with the module `creator_activation` opens the view too, but only of a shadow
 * profile (`partner.clients.unclaimed = true`), the account the Tuggi made for a creator before the creator's own.
 * Any other record stays the admin's alone. The admin path reads nothing new, so it keeps working before the column.
 */

import { NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import { withAuth, withRateLimit } from '@/lib/auth-middleware'
import { MODULES } from '@/lib/modules'
import { requireModule } from '@/lib/modules/requireModule'
import { isShadowRecord } from '@/lib/services/creator-activation-service'
import { issuePartnerPortalView } from '@/lib/services/portal-view-service'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const GET = withRateLimit(20, 60_000)(
  withAuth<{ clientId: string }>({ roles: ['admin', 'editor'] }, async (req, ctx, auth) => {
    const params = await ctx.params
    const clientId = params?.clientId
    if (!clientId || !UUID_PATTERN.test(clientId)) {
      return NextResponse.json({ error: 'invalid_client_id' }, { status: 400, headers: { 'Cache-Control': 'no-store' } })
    }
    if (auth.cmsUser.role !== 'admin') {
      const gate = await requireModule(MODULES.CREATOR_ACTIVATION, await cookies())
      if (!gate.ok) return gate.response
      // Not a shadow profile, or unreadable: the same 404 as a record that does not exist.
      if ((await isShadowRecord(clientId)) !== true) {
        return NextResponse.json({ error: 'not_found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
      }
    }
    const issued = await issuePartnerPortalView(req, clientId, { id: auth.user.id, email: auth.user.email ?? null })
    if (!issued.ok) return NextResponse.json({ error: issued.error }, { status: issued.status, headers: { 'Cache-Control': 'no-store' } })
    const res = NextResponse.redirect(issued.data.url, 303)
    res.headers.set('Cache-Control', 'no-store')
    res.headers.set('Referrer-Policy', 'no-referrer')
    return res
  })
)
