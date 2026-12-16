/**
 * #1424 — "Ver como o parceiro" of a person without a place: `GET /api/admin/partnerships/portal-view/partner/{clientId}`.
 * Contract `docs/contracts/places-cms.md` §11.1 (workspace).
 *
 * The sibling of `../[submissionId]/route.ts` for the creator, influencer, driver and tour guide, who
 * have no portal submission: the access is bound to the `partner.clients` record instead. Same
 * gate, same limit, same 303 to the portal, and the access exists only in the `Location` header.
 * `404` unless the record is an approved person with an account (`issuePartnerPortalView`).
 */

import { NextResponse } from 'next/server'
import { withAuth, withRateLimit } from '@/lib/auth-middleware'
import { issuePartnerPortalView } from '@/lib/services/portal-view-service'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const GET = withRateLimit(20, 60_000)(
  withAuth<{ clientId: string }>({ roles: ['admin'] }, async (req, ctx, auth) => {
    const params = await ctx.params
    const clientId = params?.clientId
    if (!clientId || !UUID_PATTERN.test(clientId)) {
      return NextResponse.json({ error: 'invalid_client_id' }, { status: 400, headers: { 'Cache-Control': 'no-store' } })
    }
    const issued = await issuePartnerPortalView(req, clientId, { id: auth.user.id, email: auth.user.email ?? null })
    if (!issued.ok) return NextResponse.json({ error: issued.error }, { status: issued.status, headers: { 'Cache-Control': 'no-store' } })
    const res = NextResponse.redirect(issued.data.url, 303)
    res.headers.set('Cache-Control', 'no-store')
    res.headers.set('Referrer-Policy', 'no-referrer')
    return res
  })
)
