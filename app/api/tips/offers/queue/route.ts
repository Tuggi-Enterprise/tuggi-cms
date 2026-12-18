import { withAuth } from '@/lib/auth-middleware'
import { answer } from '@/lib/services/tips-http'
import { listOfferQueue } from '@/lib/services/tips-service'

export const dynamic = 'force-dynamic'

/** GET /api/tips/offers/queue (#1612, BR-B2B-079 item 8): the offer versions waiting, with the link, phone, WhatsApp and code. Admin only. */
export const GET = withAuth({ roles: ['admin'] }, async (_req, _ctx, auth) => answer(await listOfferQueue(auth.supabase)))
