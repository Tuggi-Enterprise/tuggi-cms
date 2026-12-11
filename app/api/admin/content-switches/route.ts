/**
 * GET /api/admin/content-switches — the switches of the single model and the sample of a creator's route (#1530,
 * BR-MONETIZACAO-092 item 9, BR-CONTEUDO-011 item 10.d, BR-ROTA-009 7.g). Read only; the writes are the doors that
 * already exist (`lib/content-switches.ts`).
 *
 * Admin only, by `withAuth` (`/api/*` is outside the proxy matcher, so it is the whole gate), and only then the service
 * client:
 * - `drive.feature_switches`, a `select` of the three keys. `cms_get_trip_settings` does not return `updated_by`. The
 *   table is revoked from anon and authenticated only; `service_role` reads it by the schema's default privileges.
 * - the sample by `drive.reward_settings_map()`, the reader `/api/admin/reward-settings` already uses: the table
 *   itself is closed to every client role.
 * - who changed a switch: `auth.users` e-mail of `updated_by`, then the CMS name of that e-mail (`core.cms_users`
 *   is keyed by e-mail, as the login reads it).
 *
 * Logs carry the SQLSTATE only.
 */

import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth-middleware'
import { getSupabaseService } from '@/lib/core/supabase-client'
import {
  CONTENT_SWITCH_KEYS,
  normalizeContentSwitches,
  sampleOf,
  type ContentSwitchesEnvelope,
  type SwitchRow,
} from '@/lib/content-switches'

const NO_STORE = { 'Cache-Control': 'no-store' }

function unreadable(sqlstate: string | undefined): NextResponse {
  return NextResponse.json({ error: { code: 'unreadable', sqlstate: sqlstate ?? null } }, { status: 500, headers: NO_STORE })
}

export const GET = withAuth({ roles: ['admin'] }, async () => {
  const service = getSupabaseService()
  const [switchesRead, mapRead] = await Promise.all([
    service.schema('drive').from('feature_switches')
      .select('key, is_on, rule_id, updated_at, updated_by')
      .in('key', [...CONTENT_SWITCH_KEYS]),
    service.schema('drive').rpc('reward_settings_map'),
  ])
  if (switchesRead.error || mapRead.error) {
    console.error('[content-switches] read refused:', switchesRead.error?.code ?? '-', mapRead.error?.code ?? '-')
    return unreadable(switchesRead.error?.code ?? mapRead.error?.code)
  }

  const rows = (switchesRead.data as SwitchRow[] | null) ?? []
  const actors = [...new Set(rows.map((r) => r.updated_by).filter((id): id is string => typeof id === 'string'))]
  const names: Record<string, string> = {}
  for (const id of actors) {
    // A name that cannot be read leaves the date alone: it never fails the screen.
    const { data: user } = await service.auth.admin.getUserById(id)
    const email = user?.user?.email ?? null
    if (!email) continue
    const { data: cms } = await service.schema('core').from('cms_users').select('full_name').eq('email', email).maybeSingle()
    const fullName = (cms as { full_name?: unknown } | null)?.full_name
    names[id] = typeof fullName === 'string' && fullName.trim() ? fullName.trim() : email
  }

  const envelope: ContentSwitchesEnvelope = {
    switches: normalizeContentSwitches(rows, names),
    sample: sampleOf(mapRead.data as Record<string, unknown> | null),
  }
  return NextResponse.json(envelope, { headers: NO_STORE })
})
