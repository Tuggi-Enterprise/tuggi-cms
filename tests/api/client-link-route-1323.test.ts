/**
 * #1323 item 8: PATCH /api/admin/users/[userId]/client behind `withAuth`. The route used to read
 * the session from the cookie (`getSession`, never revalidated) and to answer a failed RPC with the
 * database message. Now the gate is the shared one (`getUser`, admin only) and a failure is a code.
 */
import { test, before, beforeEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { NextRequest } from 'next/server'

const USER_ID = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890'
const CLIENT_ID = '0b4c1f7e-2d8a-4f43-9a51-7d6e2c3b1a90'

const scenario = {
  user: { id: 'auth-1', email: 'admin@tuggi.app' } as { id: string; email: string } | null,
  role: 'admin' as string | null,
  rpcError: null as { code: string; message: string } | null,
  rpcCalls: [] as Array<{ schema: string; fn: string; args: Record<string, unknown> }>,
  audits: [] as Array<{ userId: string; description: string }>,
}

const routeClient = {
  auth: {
    getUser: async () =>
      scenario.user ? { data: { user: scenario.user }, error: null } : { data: { user: null }, error: { message: 'no session' } },
    getSession: async () => {
      throw new Error('getSession must not be called: the cookie session is not revalidated')
    },
  },
  schema: () => ({
    from: () => {
      const query: any = {
        select: () => query,
        eq: () => query,
        maybeSingle: async () => ({
          data: scenario.role ? { id: 'cms-1', email: 'admin@tuggi.app', role: scenario.role, is_active: true } : null,
          error: null,
        }),
      }
      return query
    },
  }),
}

const serviceClient = {
  schema: (schema: string) => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      scenario.rpcCalls.push({ schema, fn, args })
      return { data: null, error: scenario.rpcError }
    },
  }),
}

let route: typeof import('@/app/api/admin/users/[userId]/client/route')

before(async () => {
  mock.module('next/headers', { namedExports: { cookies: async () => ({ get: () => undefined, getAll: () => [] }) } })
  mock.module('@/lib/core/supabase-client', {
    namedExports: {
      getSupabaseRouteHandler: () => routeClient,
      getSupabaseService: () => serviceClient,
      getSupabase: () => serviceClient,
    },
  })
  mock.module('@/lib/services/audit-service', {
    namedExports: {
      logAuditEvent: async (input: { userId: string; description: string }) => {
        scenario.audits.push({ userId: input.userId, description: input.description })
      },
    },
  })
  route = await import('@/app/api/admin/users/[userId]/client/route')
})

beforeEach(() => {
  scenario.user = { id: 'auth-1', email: 'admin@tuggi.app' }
  scenario.role = 'admin'
  scenario.rpcError = null
  scenario.rpcCalls = []
  scenario.audits = []
})

const patch = (body: unknown, userId = USER_ID) =>
  route.PATCH(
    new Request(`http://localhost/api/admin/users/${userId}/client`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }) as unknown as NextRequest,
    { params: Promise.resolve({ userId }) }
  )

test('#1323: without a session the gate answers 401 and nothing is written', async () => {
  scenario.user = null
  const response = await patch({ client_id: CLIENT_ID })
  assert.equal(response.status, 401)
  assert.equal(scenario.rpcCalls.length, 0)
})

test('#1323: a viewer, and someone outside the CMS, get 403 and nothing is written', async () => {
  for (const role of ['viewer', 'editor', null]) {
    scenario.role = role
    const response = await patch({ client_id: CLIENT_ID })
    assert.equal(response.status, 403, String(role))
  }
  assert.equal(scenario.rpcCalls.length, 0)
})

test('#1323: an admin links and unlinks; the audit names the CMS user of the gate', async () => {
  let response = await patch({ client_id: CLIENT_ID })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { success: true, client_id: CLIENT_ID })

  response = await patch({ client_id: null })
  assert.equal(response.status, 200)
  assert.deepEqual(scenario.rpcCalls, [
    { schema: 'partner', fn: 'admin_set_app_user_client', args: { target_user_id: USER_ID, target_client_id: CLIENT_ID } },
    { schema: 'partner', fn: 'admin_set_app_user_client', args: { target_user_id: USER_ID, target_client_id: null } },
  ])
  assert.deepEqual(scenario.audits.map((a) => a.userId), ['cms-1', 'cms-1'])
})

test('#1323: a failed RPC answers a code, never the database message', async () => {
  scenario.rpcError = { code: '23503', message: 'insert or update on table "profiles" violates foreign key constraint' }
  const response = await patch({ client_id: CLIENT_ID })
  assert.equal(response.status, 500)
  const body = await response.json()
  assert.deepEqual(body, { error: 'link_failed' })
  assert.equal(scenario.audits.length, 0)
})

test('the two refusals the screen translates keep their codes', async () => {
  scenario.rpcError = { code: 'P0001', message: 'client_not_found' }
  assert.deepEqual(await (await patch({ client_id: CLIENT_ID })).json(), { error: 'client_not_found' })
  scenario.rpcError = { code: 'P0001', message: 'app_user_not_found' }
  const response = await patch({ client_id: CLIENT_ID })
  assert.equal(response.status, 404)
  assert.deepEqual(await response.json(), { error: 'app_user_not_found' })
})

test('#1323: a malformed id or body is refused before the database', async () => {
  assert.equal((await patch({ client_id: CLIENT_ID }, 'not-a-uuid')).status, 400)
  assert.equal((await patch({ client_id: 'drop table' })).status, 400)
  assert.equal((await patch({})).status, 400)
  assert.equal(scenario.rpcCalls.length, 0)
})

test('#1323: the route has no gate of its own; it is withAuth, admin only', () => {
  const source = readFileSync(path.resolve(__dirname, '../../app/api/admin/users/[userId]/client/route.ts'), 'utf8')
  assert.match(source, /export const PATCH = withAuth<\{ userId: string \}>\(\{ roles: \['admin'\] \}/)
  assert.doesNotMatch(source, /getSession\(|getSupabaseRouteHandler|rpcError\.message \}/)
})
