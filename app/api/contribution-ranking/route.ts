import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth-middleware'
import { parseSubdivision } from '@/lib/contribution-ranking/contribution-ranking'
import { readRanking } from '@/lib/services/contribution-ranking-service'

export const dynamic = 'force-dynamic'

/**
 * GET /api/contribution-ranking?subdivision=BR-SP : the contribution ranking (#1347, BR-ROTA-011
 * item 5), overall without `subdivision`, with the states that have points. Admin only, on the
 * curator's session. 503 `not_available` until the migrations of #1344 are applied.
 */
export const GET = withAuth({ roles: ['admin'] }, async (req, _ctx, auth) => {
  const subdivision = parseSubdivision(req.nextUrl.searchParams.get('subdivision'))
  const result = await readRanking(auth.supabase, subdivision)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json(result.data)
})
