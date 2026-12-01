/**
 * `GET /api/dashboard/reports/install-origin?from=YYYY-MM-DD&to=YYYY-MM-DD`: installs by week, method,
 * origin and landing page of Reports › Install origin (#1373), from `drive.install_origin_report_v1`
 * (service_role only, migration 20261201230000 of db-tuggiApp).
 *
 * Admin by `withAuth`, then service_role: the function has no caller check of its own. Aggregates only,
 * no user id and no campaign (BR-USUARIO-032 item 2.f.iii). A bad day is 400 before the database; a
 * refusal answers its SQLSTATE, never its message; rows outside the interface are a 502, never a table.
 */

import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth-middleware'
import { getSupabaseService } from '@/lib/core/supabase-client'
import { parseInstallOriginRows } from '@/lib/acquisition/install-origin'

export const dynamic = 'force-dynamic'

const DAY = /^\d{4}-\d{2}-\d{2}$/

/** A real calendar day in `YYYY-MM-DD`: `2026-02-31` has the shape and is not a day. */
function isDay(v: string | null): v is string {
  return v !== null && DAY.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v
}

export const GET = withAuth({ roles: ['admin'] }, async (req: NextRequest) => {
  const params = new URL(req.url).searchParams
  const p_from = params.get('from')
  const p_to = params.get('to')
  if (!isDay(p_from) || !isDay(p_to) || p_from > p_to) {
    return NextResponse.json({ error: 'invalid period', code: '22023' }, { status: 400 })
  }

  const { data, error } = await getSupabaseService().schema('drive').rpc('install_origin_report_v1', { p_from, p_to })
  if (error) {
    // SQLSTATE only: the message of a refused call can echo the arguments.
    const code = error.code ?? 'unknown'
    console.error('[dashboard/reports/install-origin] read refused:', code)
    const status = code === '22023' ? 400 : 502
    return NextResponse.json({ error: 'install origin read refused', code }, { status })
  }

  const rows = parseInstallOriginRows(data)
  if (!rows) {
    console.error('[dashboard/reports/install-origin] rows outside the interface')
    return NextResponse.json({ error: 'install origin rows outside the interface', code: 'shape' }, { status: 502 })
  }
  return NextResponse.json({ data: rows })
})
