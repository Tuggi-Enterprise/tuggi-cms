import { NextRequest, NextResponse } from 'next/server'
import { randomUUID } from 'node:crypto'
import { withAuth } from '@/lib/auth-middleware'
import { answer } from '@/lib/services/tips-http'
import { createTuggiOffer, listTuggiOffers, parseNewOffer } from '@/lib/services/tips-service'

export const dynamic = 'force-dynamic'

/** GET /api/tips/offers (#1612, BR-B2B-079 item 2.c): the offers of the Tuggi, newest first. Admin only. */
export const GET = withAuth({ roles: ['admin'] }, async (_req, _ctx, auth) => answer(await listTuggiOffers(auth.supabase)))

/**
 * POST /api/tips/offers (#1612, BR-B2B-079 items 2.c, 4.b, 7 and 8): a new offer of the Tuggi, born approved. The
 * rules of the form run again here; the database has the last word. Admin only.
 */
export const POST = withAuth({ roles: ['admin'] }, async (req: NextRequest, _ctx, auth) => {
  const parsed = parseNewOffer(await req.json().catch(() => null))
  if (!parsed.ok) return NextResponse.json({ error: 'invalid', ...(parsed.problem ? { field: parsed.problem.field } : {}) }, { status: 400 })
  return answer(await createTuggiOffer(auth.supabase, parsed.offer, randomUUID()))
})
