/**
 * Server helpers of the push campaign routes (`app/api/admin/push-campaigns/**`, #1318).
 *
 * The `core.cms_*` campaign functions gate on the active CMS admin of the JWT, so the routes call
 * them with the operator's session client (`AuthContext.supabase`), never `service_role`, whose
 * JWT carries no e-mail. Logs carry the SQLSTATE only, never a text or a person.
 */

import { NextResponse } from 'next/server'
import {
  classifyPushCampaignError,
  pushCampaignErrorStatus,
  type PushCampaignError,
} from '@/lib/notifications/push-campaigns'

export function refuse(error: PushCampaignError): NextResponse {
  return NextResponse.json({ error }, { status: pushCampaignErrorStatus(error) })
}

export const invalidBody = () => refuse({ code: 'invalid_body' })

/** Maps a supabase-js `{ error }` (it never rejects) to the route answer, logging the SQLSTATE only. */
export function refuseRpc(tag: string, error: { code?: string | null }): NextResponse {
  console.error(`[push-campaigns] ${tag} refused:`, error.code)
  return refuse(classifyPushCampaignError(error))
}

export async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = await req.json()
    return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** The core schema through the operator's session client. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const core = (supabase: any) => supabase.schema('core')

/**
 * POSTs to an Edge Function with the operator's access token, the pattern of
 * `app/api/routes/[id]/translations/generate`. `null` when the session has no token.
 */
export async function callEdgeFunction(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  path: string,
  body: unknown
): Promise<{ ok: boolean; status: number; json: unknown } | null> {
  const { data } = await supabase.auth.getSession()
  const token: string | undefined = data?.session?.access_token
  if (!token) return null
  const response = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const json = await response.json().catch(() => null)
  return { ok: response.ok, status: response.status, json }
}
