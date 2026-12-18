import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth-middleware'
import { isUuid } from '@/lib/routes/route-revisions'
import { answer } from '@/lib/services/tips-http'
import { retireTuggiOffer } from '@/lib/services/tips-service'

export const dynamic = 'force-dynamic'

type Params = { offerId: string }

/** POST /api/tips/offers/[offerId]/retire (#1612, BR-B2B-079 item 9): takes an offer of the Tuggi off the air; nothing is deleted. Admin only. */
export const POST = withAuth<Params>({ roles: ['admin'] }, async (_req, ctx, auth) => {
  const { offerId } = (await ctx.params) as Params
  if (!isUuid(offerId)) return NextResponse.json({ error: 'invalid_offer_id' }, { status: 400 })
  return answer(await retireTuggiOffer(auth.supabase, offerId), () => ({ ok: true }))
})
