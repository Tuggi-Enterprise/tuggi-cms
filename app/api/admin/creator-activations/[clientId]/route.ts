/**
 * #1594 (epic #1592, decision 4): `DELETE` takes an activation off the air at once: its routes leave (not deleted),
 * the record closes and the photo is deleted. Only a record still `unclaimed`; a transferred one is the creator's.
 * Gates as in `../route.ts`.
 */
import { NextResponse, type NextRequest } from 'next/server'
import { cookies } from 'next/headers'
import { withAuth } from '@/lib/auth-middleware'
import { MODULES } from '@/lib/modules'
import { requireModule } from '@/lib/modules/requireModule'
import { isUuid } from '@/lib/routes/route-revisions'
import { removeActivation } from '@/lib/services/creator-activation-service'

const NO_STORE = { 'Cache-Control': 'no-store' }

export const DELETE = withAuth<{ clientId: string }>({ roles: ['admin', 'editor'] }, async (req: NextRequest, ctx, auth) => {
  const gate = await requireModule(MODULES.CREATOR_ACTIVATION, await cookies())
  if (!gate.ok) return gate.response
  const clientId = (await ctx.params)?.clientId
  if (!isUuid(clientId)) return NextResponse.json({ error: 'not_found' }, { status: 404, headers: NO_STORE })
  const removed = await removeActivation(req, clientId, { id: auth.user.id, email: auth.user.email ?? null })
  if (!removed.ok) return NextResponse.json({ error: removed.error }, { status: removed.status, headers: NO_STORE })
  return NextResponse.json(removed.data, { headers: NO_STORE })
})
