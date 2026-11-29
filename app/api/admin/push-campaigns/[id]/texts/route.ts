/**
 * `PUT /api/admin/push-campaigns/[id]/texts`: `core.cms_save_push_campaign_texts(p_campaign_id,
 * p_texts)` with `texts` in the bundle shape (variant → language → form → title and body),
 * BR-COMUNICACAO-019 12.e (#1318). It is the whole copy of the campaign: the database deletes what
 * is left out (contract Part 32). The length and variable rules are the page's and the
 * database's; here only the shape and a ceiling per field.
 */

import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth-middleware'
import { isTexts, isUuid } from '@/lib/notifications/push-campaigns'
import { core, invalidBody, readJson, refuseRpc } from '@/lib/notifications/push-campaigns-api'

export const PUT = withAuth<{ id: string }>({ roles: ['admin'] }, async (req, ctx, auth) => {
  const { id } = (await ctx.params) as { id: string }
  const body = await readJson(req)
  if (!isUuid(id) || !body || !isTexts(body.texts)) return invalidBody()
  const { error } = await core(auth.supabase).rpc('cms_save_push_campaign_texts', {
    p_campaign_id: id,
    p_texts: body.texts,
  })
  if (error) return refuseRpc('texts', error)
  return NextResponse.json({ ok: true })
})
