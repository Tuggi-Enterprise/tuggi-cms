import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth-middleware'
import { isUuid, parseRejectReason } from '@/lib/routes/route-revisions'
import { answer } from '@/lib/services/tips-http'
import { decideOfferVersion } from '@/lib/services/tips-service'

export const dynamic = 'force-dynamic'

type Params = { versionId: string }

/**
 * POST /api/tips/offers/versions/[versionId]/decide (#1612, BR-B2B-079 item 8): body `{ approve: boolean, reason? }`. A
 * refusal needs the reason, up to 1,000 characters, which the owner reads. Admin only.
 */
export const POST = withAuth<Params>({ roles: ['admin'] }, async (req: NextRequest, ctx, auth) => {
  const { versionId } = (await ctx.params) as Params
  if (!isUuid(versionId)) return NextResponse.json({ error: 'invalid_version_id' }, { status: 400 })
  const body = (await req.json().catch(() => null)) as { approve?: unknown; reason?: unknown } | null
  if (typeof body?.approve !== 'boolean') return NextResponse.json({ error: 'invalid_body' }, { status: 400 })
  let reason: string | null = null
  if (!body.approve) {
    const r = parseRejectReason(body.reason)
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 })
    reason = r.reason
  }
  return answer(await decideOfferVersion(auth.supabase, versionId, body.approve, reason), () => ({ ok: true }))
})
