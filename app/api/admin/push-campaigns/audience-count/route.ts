/**
 * `POST /api/admin/push-campaigns/audience-count`: the live count of a campaign audience,
 * `core.cms_push_campaign_audience_count(p_audience)` (push on, live device, the filters of
 * BR-COMUNICACAO-019 12.d; #1318). A refusal is an error, never a 0.
 */

import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth-middleware'
import { isAudience } from '@/lib/notifications/push-campaigns'
import { core, invalidBody, readJson, refuseRpc } from '@/lib/notifications/push-campaigns-api'

export const POST = withAuth({ roles: ['admin'] }, async (req, _ctx, auth) => {
  const body = await readJson(req)
  if (!body || !isAudience(body.audience)) return invalidBody()
  const { data, error } = await core(auth.supabase).rpc('cms_push_campaign_audience_count', { p_audience: body.audience })
  if (error) return refuseRpc('audience count', error)
  if (typeof data !== 'number') return refuseRpc('audience count', { code: 'unknown' })
  return NextResponse.json({ count: data })
})
