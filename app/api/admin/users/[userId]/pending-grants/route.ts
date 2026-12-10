/**
 * The CMS door to the passes by days and the premium day of one account (#1385).
 *
 * `GET` reads `drive.cms_get_user_pending_grants`, which the database grants to `service_role`
 * only and which opens with `core.assert_platform_admin()`. The gate on this side is `withAuth`
 * with the `admin` role, the same as the hour ledger next door: a `viewer` gets 403 and the
 * panel says so in words. The function is read-only, so running it on the service client costs
 * nothing the operator's cookie would have kept (no `granted_by` to record).
 *
 * The database message never crosses to the browser: it carries the routine name, and the screen
 * is photographed into support tickets. The log gets the SQLSTATE and nothing else, no user id.
 */

import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth-middleware'
import { getSupabaseService } from '@/lib/core/supabase-client'
import { classifyLedgerError, creditErrorStatus } from '@/lib/credit/errors'
import { readPendingGrants } from '@/lib/credit/pending-grants'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Personal data: never stored by a shared cache. */
const NO_STORE = { 'Cache-Control': 'no-store' }

export const GET = withAuth<{ userId: string }>(
  { roles: ['admin'] },
  async (_req, ctx) => {
    const params = await ctx.params
    const userId = params?.userId
    if (!userId || !UUID_RE.test(userId)) {
      return NextResponse.json({ error: { code: 'invalid_user_id' } }, { status: 400, headers: NO_STORE })
    }

    const { data, error } = await getSupabaseService()
      .schema('drive')
      .rpc('cms_get_user_pending_grants', { p_user_id: userId })

    if (error) {
      console.error('[pending-grants] read refused:', error.code)
      const refusal = classifyLedgerError(error, 'read')
      return NextResponse.json({ error: refusal }, { status: creditErrorStatus(refusal), headers: NO_STORE })
    }

    // A 200 that is not the contract's shape is a failure, not an empty list.
    const envelope = readPendingGrants(data)
    if (!envelope) {
      console.error('[pending-grants] unexpected answer shape')
      return NextResponse.json({ error: { code: 'unknown' } }, { status: 500, headers: NO_STORE })
    }

    return NextResponse.json(envelope, { headers: NO_STORE })
  }
)
