import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth-middleware'
import { listQueue } from '@/lib/services/poi-suggestion-service'

export const dynamic = 'force-dynamic'

/**
 * GET /api/poi-suggestions : the queue of suggestions for a POI (#1336, BR-ROTA-010 item 3), oldest
 * first, from `core.list_pending_poi_suggestions()` on the curator's session. Admin only. 503
 * `not_available` until the migrations of #1331 and #1334 are applied.
 */
export const GET = withAuth({ roles: ['admin'] }, async (_req, _ctx, auth) => {
  const result = await listQueue(auth.supabase)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ items: result.data })
})
