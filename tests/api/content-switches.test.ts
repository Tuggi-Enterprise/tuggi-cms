/**
 * #1530: the read of the switches of the single model, `GET /api/admin/content-switches`, and the pieces the screen
 * derives (`lib/content-switches.ts`). BR-MONETIZACAO-092 item 9, BR-CONTEUDO-011 item 10.d, BR-ROTA-009 7.g.
 *
 * Pinned here: admin only, nothing read before the gate; the three switches in a fixed order, a key that is not in the
 * database shown as missing and never as off; who changed a switch by the CMS name, else the e-mail; the sample read
 * by the reader that already exists; `no-store`; a refused read is an error with its SQLSTATE, never empty switches.
 * The writes are the two doors of #1233 and #855, pinned in `trip-reminder.test.ts` (the actor is the session's).
 *
 * Run with: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --experimental-test-module-mocks --test \
 *   tests/api/content-switches.test.ts
 */

import { test, before, beforeEach } from 'node:test'
import { mock } from 'node:test'
import assert from 'node:assert/strict'
import type { NextRequest } from 'next/server'

const OPERATOR_UID = 'cccccccc-2222-4333-8444-555555555555'
const OTHER_UID = 'dddddddd-2222-4333-8444-555555555555'

let role: string
let reads: string[]
let switchRows: unknown[] | null
let switchError: { code: string } | null
let rewardMap: Record<string, unknown> | null
let users: Record<string, string>
let cmsNames: Record<string, string | null>

function client() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const c: any = {
    auth: {
      getUser: async () => ({ data: { user: { id: OPERATOR_UID, email: 'admin@tuggi.app' } }, error: null }),
      getSession: async () => ({ data: { session: { access_token: 't' } }, error: null }),
      admin: {
        getUserById: async (id: string) => {
          reads.push(`user:${id}`)
          return { data: { user: users[id] ? { id, email: users[id] } : null }, error: null }
        },
      },
    },
    schema: (schema: string) => ({
      from: (table: string) => {
        let email: string | null = null
        let columns = ''
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const q: any = {
          select: (cols: string) => {
            columns = cols
            return q
          },
          eq: (column: string, value: string) => {
            if (column === 'email') email = value
            return q
          },
          in: async () => {
            reads.push(`${schema}.${table}`)
            return { data: switchError ? null : switchRows, error: switchError }
          },
          maybeSingle: async () => {
            if (table === 'cms_users' && columns === 'full_name' && email !== null) {
              reads.push(`cms_users:${email}`)
              return { data: email in cmsNames ? { full_name: cmsNames[email] } : null, error: null }
            }
            // The gate of withAuth reads the session's CMS row.
            return { data: { id: 'cms-1', email: 'admin@tuggi.app', role, is_active: true }, error: null }
          },
        }
        return q
      },
      rpc: async (fn: string) => {
        reads.push(`rpc:${fn}`)
        return { data: rewardMap, error: null }
      },
    }),
  }
  return c
}

/* eslint-disable @typescript-eslint/no-explicit-any */
let route: any
let lib: any
/* eslint-enable @typescript-eslint/no-explicit-any */

before(async () => {
  mock.module('next/headers', { namedExports: { cookies: async () => ({ get: () => undefined, getAll: () => [] }) } })
  mock.module('@/lib/core/supabase-client', {
    namedExports: {
      getSupabaseRouteHandler: () => client(),
      getSupabaseService: () => client(),
      getSupabase: () => client(),
    },
  })
  route = await import('@/app/api/admin/content-switches/route')
  lib = await import('@/lib/content-switches')
})

beforeEach(() => {
  role = 'admin'
  reads = []
  switchError = null
  switchRows = [
    { key: 'content.free_short_place', is_on: false, rule_id: 'BR-CONTEUDO-011', updated_at: null, updated_by: null },
    { key: 'content.free_short_audio', is_on: true, rule_id: 'BR-MONETIZACAO-092', updated_at: '2026-12-10T17:32:00Z', updated_by: OPERATOR_UID },
    { key: 'content.free_short_creator', is_on: true, rule_id: 'BR-CONTEUDO-011', updated_at: '2026-12-10T18:00:00Z', updated_by: OTHER_UID },
  ]
  rewardMap = { 'content.creator_route_full_stops': 2, 'welcome.minutes': 120 }
  users = { [OPERATOR_UID]: 'admin@tuggi.app', [OTHER_UID]: 'curadoria@tuggi.app' }
  cmsNames = { 'admin@tuggi.app': 'Leandro', 'curadoria@tuggi.app': null }
})

let seq = 0
const get = () =>
  new Request('http://localhost/api/admin/content-switches', {
    method: 'GET',
    headers: { 'x-forwarded-for': `10.9.2.${(seq += 1) % 250}` },
  }) as unknown as NextRequest
const ctx = { params: Promise.resolve({}) }

test('#1530 BR-MONETIZACAO-092: only an admin reads the switches, and nothing is read before the gate', async () => {
  for (const r of ['editor', 'viewer', 'client']) {
    role = r
    reads = []
    const response = await route.GET(get(), ctx)
    assert.equal(response.status, 403, r)
    assert.deepEqual(reads, [], `${r}: no switch, map or user read`)
  }
})

test('#1530 BR-MONETIZACAO-092 item 9, BR-CONTEUDO-011 10.d: the three switches in the fixed order, with who and when, never cached', async () => {
  const response = await route.GET(get(), ctx)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('Cache-Control'), 'no-store')
  const body = await response.json()
  assert.deepEqual(
    body.switches.map((s: { key: string; is_on: boolean }) => [s.key, s.is_on]),
    [
      ['content.free_short_audio', true],
      ['content.free_short_creator', true],
      ['content.free_short_place', false],
    ]
  )
  assert.equal(body.switches[0].updated_by_name, 'Leandro', 'the CMS name of the account')
  assert.equal(body.switches[1].updated_by_name, 'curadoria@tuggi.app', 'no CMS name: the e-mail')
  assert.equal(body.switches[2].updated_by_name, null, 'never changed: the seed')
  assert.equal(body.switches[2].updated_at, null)
  assert.ok(!JSON.stringify(body).includes(OPERATOR_UID), 'the account id does not leave the server')
})

test('#1530 BR-ROTA-009 7.g.iii: the sample comes from the reader of #855, as the one editable setting of its table', async () => {
  const body = await (await route.GET(get(), ctx)).json()
  assert.deepEqual(body.sample, { key: 'content.creator_route_full_stops', value: 2, unit: 'count', rule_id: 'BR-ROTA-009' })
  assert.ok(reads.includes('rpc:reward_settings_map'))
})

test('#1530: a switch the database does not have is missing, never off; a sample it does not have is absent', async () => {
  switchRows = [{ key: 'content.free_short_audio', is_on: true, rule_id: 'BR-MONETIZACAO-092', updated_at: null, updated_by: null }]
  rewardMap = { 'welcome.minutes': 120 }
  const body = await (await route.GET(get(), ctx)).json()
  assert.deepEqual(
    body.switches.map((s: { is_on: boolean | null }) => s.is_on),
    [true, null, null]
  )
  assert.equal(body.sample, null)
})

test('#1530: a read the database refuses is an error with its SQLSTATE, never a list of switches off', async () => {
  switchError = { code: '42501' }
  const response = await route.GET(get(), ctx)
  assert.equal(response.status, 500)
  assert.deepEqual(await response.json(), { error: { code: 'unreadable', sqlstate: '42501' } })
})

test('#1530: an account that is gone leaves the date and no name', async () => {
  users = {}
  const body = await (await route.GET(get(), ctx)).json()
  assert.equal(body.switches[0].updated_at, '2026-12-10T17:32:00Z')
  assert.equal(body.switches[0].updated_by_name, null)
})

test('#1530 BR-MONETIZACAO-092 item 1, BR-ROTA-009 7.g.vi, BR-CONTEUDO-011 10.d: what has no effect as it stands', () => {
  const row = (key: string, is_on: boolean | null) => ({ key, is_on, rule_id: null, updated_at: null, updated_by_name: null })
  const on = (audio: boolean, creator: boolean, place: boolean) =>
    lib.withoutEffect([
      row('content.free_short_audio', audio),
      row('content.free_short_creator', creator),
      row('content.free_short_place', place),
    ])
  assert.deepEqual(on(true, true, true), { creator: false, sample: false })
  assert.deepEqual(on(false, true, false), { creator: true, sample: true }, 'creators and the sample need the points switch')
  assert.deepEqual(on(false, false, true), { creator: false, sample: true }, 'the places switch acts for every tier: no warning')
  assert.equal(lib.itemId('content.free_short_creator'), 'free_short_creator')
})
