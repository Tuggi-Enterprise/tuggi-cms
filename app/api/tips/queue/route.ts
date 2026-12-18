import { withAuth } from '@/lib/auth-middleware'
import { answer } from '@/lib/services/tips-http'
import { listTipsQueue } from '@/lib/services/tips-service'

export const dynamic = 'force-dynamic'

/**
 * GET /api/tips/queue (#1612, BR-ROTA-006 item 3, BR-ROTA-014): the versions of packs of tips waiting, oldest first, each
 * with what the approval does per item and the link, phone and WhatsApp of every offer and event. Admin only.
 */
export const GET = withAuth({ roles: ['admin'] }, async (_req, _ctx, auth) => answer(await listTipsQueue(auth.supabase)))
