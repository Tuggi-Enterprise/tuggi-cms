import { NextRequest } from 'next/server'
import { withAuth } from '@/lib/auth-middleware'
import { answer } from '@/lib/services/tips-http'
import { listTipsPackages } from '@/lib/services/tips-service'
import type { PackageState } from '@/lib/tips/tips'

export const dynamic = 'force-dynamic'

const STATES: readonly PackageState[] = ['draft', 'in_review', 'live', 'paused', 'rejected', 'removed']

/** GET /api/tips/packages?search=&state=&withOffer=1 (#1612, decision 19 of spec 1609): the packs of tips, apart from the routes. Admin only. */
export const GET = withAuth({ roles: ['admin'] }, async (req: NextRequest, _ctx, auth) => {
  const p = new URL(req.url).searchParams
  const state = p.get('state') ?? 'all'
  return answer(await listTipsPackages(auth.supabase, {
    search: (p.get('search') ?? '').slice(0, 80),
    state: STATES.find((s) => s === state) ?? 'all',
    withOffer: p.get('withOffer') === '1',
  }))
})
