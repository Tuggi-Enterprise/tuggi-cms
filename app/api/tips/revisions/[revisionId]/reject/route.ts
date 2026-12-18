import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth-middleware'
import { isUuid, parseRejectReason } from '@/lib/routes/route-revisions'
import { answer } from '@/lib/services/tips-http'
import { rejectTipsRevision } from '@/lib/services/tips-service'

export const dynamic = 'force-dynamic'

type Params = { revisionId: string }

/** POST /api/tips/revisions/[revisionId]/reject (#1612, BR-ROTA-006 item 3): body `{ reason }`, up to 1,000 characters. Admin only. */
export const POST = withAuth<Params>({ roles: ['admin'] }, async (req: NextRequest, ctx, auth) => {
  const { revisionId } = (await ctx.params) as Params
  if (!isUuid(revisionId)) return NextResponse.json({ error: 'invalid_revision_id' }, { status: 400 })
  const body = (await req.json().catch(() => null)) as { reason?: unknown } | null
  const reason = parseRejectReason(body?.reason)
  if (!reason.ok) return NextResponse.json({ error: reason.error }, { status: 400 })
  const { data: { session } } = await auth.supabase.auth.getSession()
  return answer(await rejectTipsRevision(auth.supabase, revisionId, reason.reason, session?.access_token ?? null), () => ({ ok: true }))
})
