/**
 * #1373: the API door of Reports › Install origin. `/api/dashboard/reports/install-origin` reads
 * `drive.install_origin_report_v1` on service_role, because the migration grants EXECUTE to service_role
 * only: a browser call with the operator's session answers 42501.
 *
 * Pinned here: admin only and nothing read before the gate; a bad period is 400 before the database;
 * the documented argument names; the rows leave parsed, totals only (BR-USUARIO-032 item 2.f.iii); a
 * refusal answers its code, never its message; rows outside the interface are a 502.
 *
 * Run with: npm run test:api
 */

import { test, before, beforeEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import type { NextRequest } from 'next/server'

type Call = { target: string; args: unknown }
let calls: Call[]
let role: string
let signedIn: boolean
let rpcAnswer: { data?: unknown; error?: { code: string; message: string } }

function client() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const c: any = {
    auth: { getUser: async () => (signedIn ? { data: { user: { id: 'op', email: 'admin@tuggi.app' } }, error: null } : { data: { user: null }, error: { message: 'no session' } }) },
    schema: (schema: string) => ({
      from: () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { id: 'cms-1', email: 'admin@tuggi.app', role, is_active: true }, error: null }) }
        return q
      },
      rpc: async (fn: string, args?: unknown) => {
        calls.push({ target: `${schema}.${fn}`, args })
        return { data: rpcAnswer.data ?? null, error: rpcAnswer.error ?? null }
      },
    }),
  }
  return c
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let route: any

before(async () => {
  mock.module('next/headers', { namedExports: { cookies: async () => ({ get: () => undefined, getAll: () => [] }) } })
  mock.module('@/lib/core/supabase-client', {
    namedExports: { getSupabaseRouteHandler: () => client(), getSupabaseService: () => client(), getSupabase: () => client() },
  })
  route = await import('@/app/api/dashboard/reports/install-origin/route')
})

beforeEach(() => {
  calls = []
  role = 'admin'
  signedIn = true
  rpcAnswer = { data: [] }
})

const PATH = '/api/dashboard/reports/install-origin'
const get = (query: string) => new Request(`http://localhost${PATH}${query}`) as unknown as NextRequest
const ctx = { params: Promise.resolve({}) }
const OK = '?from=2026-12-01&to=2027-02-28'

test('#1373: 401 without a session, 403 to every non-admin role, and nothing is read before the gate', async () => {
  signedIn = false
  assert.equal((await route.GET(get(OK), ctx)).status, 401)
  signedIn = true
  for (const r of ['editor', 'viewer', 'client']) {
    role = r
    assert.equal((await route.GET(get(OK), ctx)).status, 403, r)
  }
  assert.deepEqual(calls, [])
})

test('#1373: a bad period is 400 with 22023 and never reaches the database', async () => {
  for (const q of ['', '?from=2026-12-01', '?to=2026-12-01', '?from=01/12/2026&to=2026-12-31', '?from=2026-02-31&to=2026-03-01', '?from=2026-12-31&to=2026-12-01', '?from=2026-12-01&to=2026-12-01T00:00']) {
    const res = await route.GET(get(q), ctx)
    assert.equal(res.status, 400, q)
    assert.equal((await res.json()).code, '22023', q)
  }
  assert.deepEqual(calls, [])
})

test('#1373 BR-USUARIO-032 item 2.f.iii: the admin reads install_origin_report_v1 with p_from and p_to, and gets the parsed totals', async () => {
  rpcAnswer = {
    data: [
      { week_start: '2026-11-30', method: 'play_referrer', origin_source: '=HYPERLINK("x")', origin_medium: '<b>', landing_page: 'route', installs: '3' },
      { week_start: '2026-12-07', method: 'unknown', origin_source: null, origin_medium: null, landing_page: null, installs: 1 },
    ],
  }
  const res = await route.GET(get(OK), ctx)
  assert.equal(res.status, 200)
  assert.deepEqual(calls, [{ target: 'drive.install_origin_report_v1', args: { p_from: '2026-12-01', p_to: '2027-02-28' } }])
  const { data } = await res.json()
  assert.deepEqual(data, [
    { weekStart: '2026-11-30', method: 'play_referrer', originSource: '=HYPERLINK("x")', originMedium: '<b>', landingPage: 'route', installs: 3 },
    { weekStart: '2026-12-07', method: 'unknown', originSource: null, originMedium: null, landingPage: null, installs: 1 },
  ])
  // Same day on both ends is a valid one-day period.
  assert.equal((await route.GET(get('?from=2026-12-01&to=2026-12-01'), ctx)).status, 200)
})

test('#1373: a refusal answers 502 with its SQLSTATE only, never the message', async () => {
  for (const code of ['42501', 'PGRST202', 'XX000']) {
    rpcAnswer = { error: { code, message: 'permission denied for function install_origin_report_v1 (p_from => 2026-12-01)' } }
    const res = await route.GET(get(OK), ctx)
    assert.equal(res.status, 502, code)
    const body = await res.json()
    assert.equal(body.code, code)
    assert.doesNotMatch(JSON.stringify(body), /permission denied|2026-12-01/)
  }
})

test('#1373: rows outside the interface are a 502, never a table', async () => {
  for (const data of [{ rows: [] }, [{ week_start: '2026-11-30', method: 'guess', origin_source: null, origin_medium: null, landing_page: null, installs: 1 }], [{ week_start: '2026-11-30', method: 'unknown', origin_source: null, origin_medium: null, landing_page: null, installs: -1 }]]) {
    rpcAnswer = { data }
    const res = await route.GET(get(OK), ctx)
    assert.equal(res.status, 502, JSON.stringify(data))
    assert.equal((await res.json()).data, undefined)
  }
})
