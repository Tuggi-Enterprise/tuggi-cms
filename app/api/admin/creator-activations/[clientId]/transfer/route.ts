/**
 * #1594 (epic #1592, decision 3): passes an activation to the account the creator made, in two steps.
 *
 * - `POST { account }`: the e-mail or public @ the admin typed. Finds the account and answers `{ candidate }`
 *   (nickname, e-mail masked, creation date, the networks of its profile, whether its @ matches); nothing moves.
 * - `POST { userId, acknowledgeMismatch? }`: the confirmation, with the id step one answered. Every check runs again
 *   on the server; an account whose @ differs needs `acknowledgeMismatch: true` (`409 handle_mismatch` otherwise).
 *
 * Accepting the creator terms stays the creator's act, in the app. Gates as in `../../route.ts`.
 */
import { NextResponse, type NextRequest } from 'next/server'
import { cookies } from 'next/headers'
import { withAuth } from '@/lib/auth-middleware'
import { MODULES } from '@/lib/modules'
import { requireModule } from '@/lib/modules/requireModule'
import { isUuid } from '@/lib/routes/route-revisions'
import { parseTransferTarget } from '@/lib/creator-activation/creator-activation'
import { findTransferAccount, transferActivation } from '@/lib/services/creator-activation-service'

const NO_STORE = { 'Cache-Control': 'no-store' }

export const POST = withAuth<{ clientId: string }>({ roles: ['admin', 'editor'] }, async (req: NextRequest, ctx, auth) => {
  const gate = await requireModule(MODULES.CREATOR_ACTIVATION, await cookies())
  if (!gate.ok) return gate.response
  const clientId = (await ctx.params)?.clientId
  if (!isUuid(clientId)) return NextResponse.json({ error: 'not_found' }, { status: 404, headers: NO_STORE })
  const body = (await req.json().catch(() => null)) as { account?: unknown; userId?: unknown; acknowledgeMismatch?: unknown } | null

  if (body?.userId !== undefined) {
    if (!isUuid(body.userId)) return NextResponse.json({ error: 'account_not_found' }, { status: 400, headers: NO_STORE })
    const moved = await transferActivation(req, clientId, body.userId, body.acknowledgeMismatch === true, { id: auth.user.id, email: auth.user.email ?? null })
    if (!moved.ok) return NextResponse.json({ error: moved.error }, { status: moved.status, headers: NO_STORE })
    return NextResponse.json(moved.data, { headers: NO_STORE })
  }

  const target = parseTransferTarget(body?.account)
  if (!target) return NextResponse.json({ error: 'account_not_found' }, { status: 400, headers: NO_STORE })
  const found = await findTransferAccount(clientId, target)
  if (!found.ok) return NextResponse.json({ error: found.error }, { status: found.status, headers: NO_STORE })
  return NextResponse.json({ candidate: found.data }, { headers: NO_STORE })
})
