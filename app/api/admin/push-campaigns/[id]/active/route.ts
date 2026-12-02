/**
 * `PATCH /api/admin/push-campaigns/[id]/active`: turns a campaign on or off through
 * `core.cms_set_push_campaign_active` (BR-COMUNICACAO-019 12.b, 12.j; #1318). The warning before
 * turning off a requested campaign is the page's; the switch saves what is stored.
 */

import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth-middleware'
import { isUuid } from '@/lib/notifications/push-campaigns'
import { core, invalidBody, readJson, refuseRpc } from '@/lib/notifications/push-campaigns-api'

export const PATCH = withAuth<{ id: string }>({ roles: ['admin'] }, async (req, ctx, auth) => {
  const { id } = (await ctx.params) as { id: string }
  const body = await readJson(req)
  if (!isUuid(id) || !body || typeof body.is_active !== 'boolean') return invalidBody()
  const { error } = await core(auth.supabase).rpc('cms_set_push_campaign_active', {
    p_campaign_id: id,
    p_active: body.is_active,
  })
  if (error) return refuseRpc('active', error)
  return NextResponse.json({ is_active: body.is_active })
})
