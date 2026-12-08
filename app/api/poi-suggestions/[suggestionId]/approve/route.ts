import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth-middleware'
import { isUuid } from '@/lib/routes/route-revisions'
import { parseCorrectedText } from '@/lib/poi-suggestions/poi-suggestions'
import { approveSuggestion } from '@/lib/services/poi-suggestion-service'

export const dynamic = 'force-dynamic'
// The copy of an approved photo (download, re-encode, upload) runs inside this request.
export const maxDuration = 60

type Params = { suggestionId: string }

/**
 * POST /api/poi-suggestions/[suggestionId]/approve : body `{ text?, category? }` (#1336, BR-ROTA-010 item 4).
 * `text` is the curator's correction of a suggested text before approving (BR-ROTA-009 item 2), 1 to
 * 500 after trimming; absent or null approves as sent. A photo is copied without metadata to the
 * public bucket first. `category` (#1495, item 4.d) is required for a category suggestion, one of its
 * own, and refused for another kind (400 `category_invalid`). Then the push to the author, whose
 * failure changes nothing here. Admin only.
 */
export const POST = withAuth<Params>({ roles: ['admin'] }, async (req: NextRequest, ctx, auth) => {
  const { suggestionId } = (await ctx.params) as Params
  if (!isUuid(suggestionId)) return NextResponse.json({ error: 'invalid_suggestion_id' }, { status: 400 })
  const body = (await req.json().catch(() => null)) as { text?: unknown; category?: unknown } | null
  const text = parseCorrectedText(body?.text, null)
  if (!text.ok) return NextResponse.json({ error: text.error }, { status: 400 })
  // Only READS the access token to hand it to the push Edge Function: withAuth already revalidated it with getUser().
  const { data: { session } } = await auth.supabase.auth.getSession()
  const result = await approveSuggestion(auth.supabase, suggestionId, text.text, body?.category, session?.access_token ?? null)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json(result.data)
})
