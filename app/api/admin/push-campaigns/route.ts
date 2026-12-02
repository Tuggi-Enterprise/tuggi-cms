/**
 * The CMS door to the push campaigns, BR-COMUNICACAO-019 item 12 (#1318).
 *
 * `GET`  the list (`core.cms_list_push_campaigns()`) and the base of the header, the people with
 *        push on right now (`core.cms_push_campaign_audience_count('{}')`); a failed base reads
 *        `null` ("sem dado"), never 0.
 * `POST` creates a campaign through `core.cms_save_push_campaign` without `id`: the database sets
 *        `push_kind = 'cms_campaign'`, fixed text, scheduled, born off.
 *
 * Admin by `withAuth`; the RPCs run on the operator's session (see `push-campaigns-api.ts`).
 */

import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth-middleware'
import { isCampaignPayload } from '@/lib/notifications/push-campaigns'
import { core, invalidBody, readJson, refuseRpc } from '@/lib/notifications/push-campaigns-api'

export const GET = withAuth({ roles: ['admin'] }, async (_req, _ctx, auth) => {
  const [list, base] = await Promise.all([
    core(auth.supabase).rpc('cms_list_push_campaigns'),
    core(auth.supabase).rpc('cms_push_campaign_audience_count', { p_audience: {} }),
  ])
  if (list.error) return refuseRpc('list', list.error)
  if (base.error) console.error('[push-campaigns] base count refused:', base.error.code)
  return NextResponse.json({
    campaigns: Array.isArray(list.data) ? list.data : [],
    base_count: base.error || typeof base.data !== 'number' ? null : base.data,
  })
})

export const POST = withAuth({ roles: ['admin'] }, async (req, _ctx, auth) => {
  const body = await readJson(req)
  if (!body || body.id !== undefined || typeof body.name !== 'string' || !isCampaignPayload(body)) return invalidBody()
  const { data, error } = await core(auth.supabase).rpc('cms_save_push_campaign', { p_payload: body })
  if (error) return refuseRpc('create', error)
  return NextResponse.json({ id: data })
})
