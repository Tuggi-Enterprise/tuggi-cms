/**
 * `POST /api/admin/push-campaigns/translate`: fills en, es, fr, it and de of ONE variant from its
 * Portuguese, both forms when the variant has a plural (BR-COMUNICACAO-019 12.e; #1318). Nothing
 * is saved: the page puts the translation in the fields and the operator saves it.
 *
 * No second translator: this reuses the marketing translator the newsletter already calls,
 * `translateText` of `supabase/functions/_shared/translationUtility.ts` behind
 * `send-newsletter/translate` (admin, the operator's JWT, the Gemini key of the function secrets).
 * Its prompt keeps every `{{variable}}` as written. The strings travel as `paragraphs` so each one
 * is translated alone and comes back in the same position; empty ones cost nothing (it returns '').
 *
 * `withRateLimit` is a brake on a double click, not a barrier: each call is five model calls.
 */

import { NextResponse } from 'next/server'
import { withAuth, withRateLimit } from '@/lib/auth-middleware'
import {
  TRANSLATION_TARGETS,
  isPushText,
  type PushCampaignForm,
  type PushText,
} from '@/lib/notifications/push-campaigns'
import { callEdgeFunction, invalidBody, readJson } from '@/lib/notifications/push-campaigns-api'

const failed = (status = 502) => NextResponse.json({ error: { code: 'translation_failed' } }, { status })

export const POST = withRateLimit(20, 60_000)(withAuth({ roles: ['admin'] }, async (req, _ctx, auth) => {
  const body = await readJson(req)
  const other = body?.other
  const one = body?.one
  if (!isPushText(other) || !other.title.trim() || !other.body.trim()) return invalidBody()
  if (one !== undefined && (!isPushText(one) || !one.title.trim() || !one.body.trim())) return invalidBody()

  const forms: PushCampaignForm[] = one ? ['other', 'one'] : ['other']
  const source: Record<PushCampaignForm, PushText | undefined> = { other, one: one as PushText | undefined }
  const paragraphs = forms.flatMap((form) => [source[form]!.title.trim(), source[form]!.body.trim()])

  const answer = await callEdgeFunction(auth.supabase, 'send-newsletter/translate', {
    source: { paragraphs },
    targetLanguages: [...TRANSLATION_TARGETS],
  })
  if (!answer) return NextResponse.json({ error: { code: 'forbidden' } }, { status: 401 })
  if (!answer.ok) {
    console.error('[push-campaigns] translate refused:', answer.status)
    return failed()
  }

  const byLanguage = (answer.json as { translations?: Record<string, { paragraphs?: unknown }> } | null)?.translations
  const translations: Record<string, Partial<Record<PushCampaignForm, PushText>>> = {}
  for (const language of TRANSLATION_TARGETS) {
    const out = byLanguage?.[language]?.paragraphs
    if (!Array.isArray(out) || out.length !== paragraphs.length || !out.every((s) => typeof s === 'string')) {
      console.error('[push-campaigns] translate answered an unexpected shape for', language)
      return failed()
    }
    translations[language] = {}
    forms.forEach((form, i) => {
      translations[language][form] = { title: String(out[i * 2]).trim(), body: String(out[i * 2 + 1]).trim() }
    })
  }
  return NextResponse.json({ translations })
}))
