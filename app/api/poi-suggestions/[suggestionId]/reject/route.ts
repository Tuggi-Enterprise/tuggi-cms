import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth-middleware'
import { isUuid } from '@/lib/routes/route-revisions'
import { parseRejectReason } from '@/lib/poi-suggestions/poi-suggestions'
import { rejectSuggestion } from '@/lib/services/poi-suggestion-service'

export const dynamic = 'force-dynamic'

type Params = { suggestionId: string }

/**
 * POST /api/poi-suggestions/[suggestionId]/reject : body `{ reason }` (#1336, BR-ROTA-010 items 3
 * and 5). The reason is required (1 to 1,000 characters) and reaches the author as written; a blank
 * one is refused here, before any call, and by the database again (TGQ08). Then the generic push,
 * without the reason. Admin only.
 */
export const POST = withAuth<Params>({ roles: ['admin'] }, async (req: NextRequest, ctx, auth) => {
  const { suggestionId } = (await ctx.params) as Params
  if (!isUuid(suggestionId)) return NextResponse.json({ error: 'invalid_suggestion_id' }, { status: 400 })
  const body = await req.json().catch(() => null)
  const reason = parseRejectReason((body as { reason?: unknown } | null)?.reason)
  if (!reason.ok) return NextResponse.json({ error: reason.error }, { status: 400 })
  // Only READS the access token to hand it to the push Edge Function: withAuth already revalidated it with getUser().
  const { data: { session } } = await auth.supabase.auth.getSession()
  const result = await rejectSuggestion(auth.supabase, suggestionId, reason.reason, session?.access_token ?? null)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json(result.data)
})
