/**
 * One push campaign, BR-COMUNICACAO-019 item 12 (#1318).
 *
 * `GET` `core.cms_get_push_campaign(p_id)`: the row, `texts` in the bundle shape, and the variables
 *       and length `limits` per variant (contract Part 32); `null` is a campaign that does not exist (404).
 * `PUT` `core.cms_save_push_campaign(p_payload)` with the `id` of the path. The page sends only what
 *       it edits; `push_kind`, trigger and module are refused here before the database refuses them.
 */

import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth-middleware'
import { isCampaignPayload, isUuid } from '@/lib/notifications/push-campaigns'
import { core, invalidBody, readJson, refuse, refuseRpc } from '@/lib/notifications/push-campaigns-api'

export const GET = withAuth<{ id: string }>({ roles: ['admin'] }, async (_req, ctx, auth) => {
  const { id } = (await ctx.params) as { id: string }
  if (!isUuid(id)) return refuse({ code: 'not_found' })
  const { data, error } = await core(auth.supabase).rpc('cms_get_push_campaign', { p_id: id })
  if (error) return refuseRpc('read', error)
  if (!data) return refuse({ code: 'not_found' })
  return NextResponse.json(data)
})

export const PUT = withAuth<{ id: string }>({ roles: ['admin'] }, async (req, ctx, auth) => {
  const { id } = (await ctx.params) as { id: string }
  const body = await readJson(req)
  if (!isUuid(id) || !body || (body.id !== undefined && body.id !== id)) return invalidBody()
  const payload = { ...body, id }
  if (!isCampaignPayload(payload)) return invalidBody()
  const { data, error } = await core(auth.supabase).rpc('cms_save_push_campaign', { p_payload: payload })
  if (error) return refuseRpc('save', error)
  return NextResponse.json({ id: data ?? id })
})
