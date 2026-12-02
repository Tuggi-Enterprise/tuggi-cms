/**
 * `POST /api/admin/push-campaigns/test`: "send me a test" of the campaign page (#1318).
 *
 * Sends the title and body the preview shows (sample values already in place of the variables) to
 * the app account of the operator who is logged in: the CMS and the app share one Supabase Auth, so
 * the operator's auth uid IS the app user with that e-mail. It goes through the direct push path,
 * `firebase-push-notification/send` with `type: 'user'` and `push_kind: 'cms_direct'` (requested,
 * consent only, BR-COMUNICACAO-019 3.t), never through a campaign: nothing is written to
 * `drive.push_campaign_sends`, so the campaign report and the per-person limit do not see it.
 *
 * The answer is an outcome the page can say: `sent`, `no_device` (no app account with push on for
 * this e-mail) or `failed`. The user id is the session's; the body cannot choose a recipient.
 */

import { NextResponse } from 'next/server'
import { withAuth, withRateLimit } from '@/lib/auth-middleware'
import { PUSH_BODY_MAX, PUSH_TITLE_MAX, isPushText } from '@/lib/notifications/push-campaigns'
import { callEdgeFunction, invalidBody, readJson } from '@/lib/notifications/push-campaigns-api'
import { directPushNotSent } from '@/lib/notifications/direct-push-outcome'

/** Sample values can make a filled text longer than the rule; this only stops a pasted novel. */
const TEST_SLACK = 3

export const POST = withRateLimit(10, 60_000)(withAuth({ roles: ['admin'] }, async (req, _ctx, auth) => {
  const body = await readJson(req)
  const text = { title: body?.title, body: body?.body }
  if (
    !isPushText(text) ||
    !text.title.trim() ||
    !text.body.trim() ||
    text.title.length > PUSH_TITLE_MAX * TEST_SLACK ||
    text.body.length > PUSH_BODY_MAX * TEST_SLACK
  ) {
    return invalidBody()
  }

  const answer = await callEdgeFunction(auth.supabase, 'firebase-push-notification/send', {
    type: 'user',
    push_kind: 'cms_direct',
    userIds: [auth.user.id],
    notification: { title: text.title.trim(), body: text.body.trim(), data: {} },
    priority: 'high',
  })
  if (!answer) return NextResponse.json({ outcome: 'failed' }, { status: 401 })
  if (!answer.ok) {
    console.error('[push-campaigns] test push refused:', answer.status)
    return NextResponse.json({ outcome: 'failed' }, { status: 502 })
  }
  const json = answer.json as { result?: { success?: number; failure?: number }; gate?: Record<string, number> } | null
  const notSent = directPushNotSent(json?.result, json?.gate)
  if (!notSent) return NextResponse.json({ outcome: 'sent' })
  const noDevice = notSent.key === 'no_tokens' || notSent.key === 'not_sent_off'
  return NextResponse.json({ outcome: noDevice ? 'no_device' : 'failed' })
}))
