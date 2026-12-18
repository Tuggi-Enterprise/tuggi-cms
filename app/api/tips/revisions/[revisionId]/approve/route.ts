import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth-middleware'
import { isUuid } from '@/lib/routes/route-revisions'
import { answer } from '@/lib/services/tips-http'
import { approveTipsRevision, parseDecisions } from '@/lib/services/tips-service'

export const dynamic = 'force-dynamic'
// The translation of the approved text runs inside this request, as in the route approval.
export const maxDuration = 300

type Params = { revisionId: string }

/**
 * POST /api/tips/revisions/[revisionId]/approve (#1612, BR-ROTA-014 item 5, BR-EVENTO-010 items 4 and 5): body
 * `{ decisions?: [{ itemRef, linkVenue, existingEventId }] }`. Records the curator's choice per event, approves with
 * `core.approve_route_revision`, copies the posters. Admin only.
 */
export const POST = withAuth<Params>({ roles: ['admin'] }, async (req: NextRequest, ctx, auth) => {
  const { revisionId } = (await ctx.params) as Params
  if (!isUuid(revisionId)) return NextResponse.json({ error: 'invalid_revision_id' }, { status: 400 })
  const body = (await req.json().catch(() => ({}))) as { decisions?: unknown } | null
  const decisions = parseDecisions(body?.decisions)
  if (!decisions) return NextResponse.json({ error: 'invalid_decisions' }, { status: 400 })
  // Only READS the token to hand it to the translation and the push: withAuth already revalidated it with getUser().
  const { data: { session } } = await auth.supabase.auth.getSession()
  return answer(await approveTipsRevision(auth.supabase, revisionId, decisions, session?.access_token ?? null), (d) => ({
    translation: d.approval.translation, posters: d.posters,
  }))
})
