import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth-middleware'
import { isUuid } from '@/lib/routes/route-revisions'
import { approveRevision } from '@/lib/services/route-revision-service'
import { eventsWithoutDecision, readRouteEvents } from '@/lib/services/revision-review-service'
import { approveTipsRevision, parseDecisions } from '@/lib/services/tips-service'

export const dynamic = 'force-dynamic'
// The translation of the approved text (route and annotations) runs inside this request.
export const maxDuration = 300

type Params = { revisionId: string }

/**
 * POST /api/route-revisions/[revisionId]/approve (#1106, BR-ROTA-006 item 3). The ONLY approval of a
 * user route version: `core.approve_route_revision`, never `core.upsert_custom_route` with
 * `p_status`. Then `generate-translated-audio` when the approved text needs it (contract, item 4),
 * and the push to the author (#1120), whose failure changes nothing here. Admin only.
 */
export const POST = withAuth<Params>({ roles: ['admin'] }, async (req, ctx, auth) => {
  const { revisionId } = (await ctx.params) as Params
  if (!isUuid(revisionId)) return NextResponse.json({ error: 'invalid_revision_id' }, { status: 400 })
  // Only READS the access token to hand it to the Edge Function: withAuth already revalidated it with getUser().
  const { data: { session } } = await auth.supabase.auth.getSession()
  // BR-ROTA-006 item 2.i: a version with event stops carries the curator's choice per event, and the approval makes the
  // events (BR-EVENTO-010 item 5) and copies their posters, as the approval of a package does.
  const body = (await req.json().catch(() => ({}))) as { decisions?: unknown } | null
  const decisions = parseDecisions(body?.decisions)
  if (!decisions) return NextResponse.json({ error: 'invalid_decisions' }, { status: 400 })
  // BR-EVENTO-010 item 2.d: the screen does not reach here with an event unchecked, and a direct call does not either.
  // A failed read is never "no events" (503, as in the read of the version).
  const read = await readRouteEvents(auth.supabase, revisionId)
  if (!read.ok) return NextResponse.json({ error: 'events_unavailable' }, { status: 503 })
  if (eventsWithoutDecision(read.data.events, decisions).length > 0) return NextResponse.json({ error: 'event_decision_missing' }, { status: 409 })
  if (decisions.length > 0) {
    const tips = await approveTipsRevision(auth.supabase, revisionId, decisions, session?.access_token ?? null)
    if (!tips.ok) return NextResponse.json({ error: tips.error }, { status: tips.status })
    return NextResponse.json({ ...tips.data.approval, posters: tips.data.posters })
  }
  const result = await approveRevision(auth.supabase, revisionId, session?.access_token ?? null)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json(result.data)
})
