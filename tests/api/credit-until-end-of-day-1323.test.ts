/**
 * #1323, item 9: a period grant ends ON the day the operator picked, and the result says "added to
 * what was there" only when the writer says it stacked. BR-MONETIZACAO-065 (the writer stacks and
 * produces the date, the door returns both dates) and BR-MONETIZACAO-017 (the act is a period
 * asked from the grant date).
 *
 * `drive.apply_non_renewing_pass` takes whole days and adds them to now (or to the live end), so
 * the end keeps the time of day of the grant. The double below does that arithmetic exactly as
 * the SQL does, so the test reads the date the tourist actually gets.
 *
 * The zone is Brazil, the operator's: the picked day arrives as its last second there
 * (`periodEndIso` in `components/admin/credit/period.ts`).
 */
process.env.TZ = 'America/Sao_Paulo'

import { test, before, beforeEach, afterEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import type { NextRequest } from 'next/server'

const USER_ID = '11111111-2222-4333-8444-555555555555'
const TIER_ID = '99999999-8888-4777-8666-555555555555'
const DAY_MS = 86_400_000

interface Call {
  fn: string
  args: Record<string, unknown>
}

/** The live end of the profile before the grant, or null when there is none. */
let previousEnd: Date | null
let calls: Call[]

/** `drive.apply_non_renewing_pass`, the arithmetic of the baseline: GREATEST(now, live end) + days. */
function applyPass(args: Record<string, unknown>) {
  const days = args.p_duration_days as number
  if (!Number.isInteger(days) || days <= 0) {
    return { data: null, error: { code: '22023', message: 'p_duration_days' } }
  }
  const now = Date.now()
  const live = previousEnd !== null && previousEnd.getTime() > now
  const from = live ? Math.max(now, previousEnd!.getTime()) : now
  return {
    data: {
      applied: true,
      duplicate: false,
      stacked: live,
      duration_days: days,
      new_end_date: new Date(from + days * DAY_MS).toISOString(),
    },
    error: null,
  }
}

function createClient() {
  return {
    auth: {
      getUser: async () => ({ data: { user: { id: 'auth-operator-1', email: 'admin@tuggi.app' } }, error: null }),
    },
    schema: () => ({
      from: (table: string) => {
        const query: any = {
          select: () => query,
          eq: () => query,
          maybeSingle: async () =>
            table === 'subscription_tiers'
              ? { data: { id: TIER_ID, name: 'premium', is_active: true }, error: null }
              : { data: { email: 'admin@tuggi.app', role: 'admin', is_active: true }, error: null },
        }
        return query
      },
      rpc: async (fn: string, args: Record<string, unknown>) => {
        calls.push({ fn, args })
        if (fn === 'apply_non_renewing_pass') return applyPass(args)
        return { data: { ok: true, grant_type: 'until', ends_at: args.p_ends_at }, error: null }
      },
    }),
  }
}

let route: typeof import('@/app/api/admin/users/[userId]/credit/route')
let period: typeof import('@/components/admin/credit/period')

before(async () => {
  mock.module('next/headers', { namedExports: { cookies: async () => ({ get: () => undefined, getAll: () => [] }) } })
  mock.module('@/lib/core/supabase-client', {
    namedExports: { getSupabaseRouteHandler: createClient, getSupabaseService: createClient, getSupabase: createClient },
  })
  mock.module('@/lib/services/audit-service', { namedExports: { logAuditEvent: async () => {} } })
  route = await import('@/app/api/admin/users/[userId]/credit/route')
  period = await import('@/components/admin/credit/period')
})

beforeEach(() => {
  previousEnd = null
  calls = []
})

afterEach(() => {
  mock.timers.reset()
})

/** Grants "until `day`" at the instant `now`, the way the dialog sends it. */
async function grantUntil(now: string, day: string) {
  mock.timers.reset()
  mock.timers.enable({ apis: ['Date'], now: new Date(now) })
  const request = new Request(`http://localhost/api/admin/users/${USER_ID}/credit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ grant_type: 'until', tier_id: TIER_ID, ends_at: period.periodEndIso(day) }),
  }) as unknown as NextRequest
  const response = await route.POST(request, { params: Promise.resolve({ userId: USER_ID }) })
  return { status: response.status, body: await response.json() }
}

/** The day an instant falls on, in the operator's zone. */
const localDay = (iso: string) => new Date(iso).toLocaleDateString('pt-BR')

test('BR-MONETIZACAO-065: "until 15/12" ends on 15/12 in the operator zone, at any hour of the grant', async () => {
  const endOfDay = new Date(period.periodEndIso('2026-12-15')!).getTime()
  for (const now of [
    '2026-12-10T23:00:00-03:00', // late at night, already the next day in UTC
    '2026-12-10T00:30:00-03:00', // just after local midnight, still the day before in UTC
    '2026-11-29T15:25:00-03:00', // the afternoon of the card
    '2026-12-14T23:59:00-03:00', // the evening before the picked day
  ]) {
    const { status, body } = await grantUntil(now, '2026-12-15')
    assert.equal(status, 200, now)
    assert.equal(localDay(body.ends_at), '15/12/2026', `${now}: the access ends on the picked day`)
    // The writer takes whole days, so the end keeps the hour of the grant: never after the last
    // second of the picked day, never a full day short of it.
    const end = new Date(body.ends_at).getTime()
    assert.ok(end <= endOfDay, `${now}: not past 15/12 23:59:59`)
    assert.ok(endOfDay - end < DAY_MS, `${now}: less than a day short`)
  }
})

test('BR-MONETIZACAO-017: a period that ends today is refused before any write', async () => {
  const { status, body } = await grantUntil('2026-12-15T09:00:00-03:00', '2026-12-15')
  assert.equal(status, 400)
  assert.equal(body.error.code, 'until_past')
  assert.deepEqual(calls, [], 'neither the period nor the ledger row is written')
})

test('BR-MONETIZACAO-065: the result says "stacked" only when the writer says it stacked', async () => {
  const fresh = await grantUntil('2026-12-10T00:30:00-03:00', '2026-12-15')
  assert.equal(fresh.body.stacked, false, 'no live access: nothing was added to')

  previousEnd = new Date('2027-01-20T12:00:00-03:00')
  const stacked = await grantUntil('2026-12-10T00:30:00-03:00', '2026-12-15')
  assert.equal(stacked.body.stacked, true, 'live access: the period was added to it')
  assert.equal(localDay(stacked.body.ends_at), '25/01/2027')
  // The door still returns both dates (item 4): what was asked, and what happened.
  assert.equal(stacked.body.requested_ends_at, period.periodEndIso('2026-12-15'))
})

test('BR-MONETIZACAO-065: the dialog names the stacking from the server field, never from the dates', async () => {
  const { periodWasStacked } = await import('@/components/admin/credit/outcome')
  assert.equal(periodWasStacked({ stacked: true }), true)
  assert.equal(periodWasStacked({ stacked: false }), false)
  // An envelope without the field, or a truthy non-boolean, says nothing was added.
  assert.equal(periodWasStacked({}), false)
  assert.equal(periodWasStacked({ stacked: 'true' }), false)
  assert.equal(periodWasStacked(null), false)
})

test('#1323: the first day the field offers is tomorrow, the first day the route accepts', () => {
  assert.equal(period.minPeriodDate(new Date('2026-12-14T23:59:00-03:00')), '2026-12-15')
  assert.equal(period.minPeriodDate(new Date('2026-12-14T00:30:00-03:00')), '2026-12-15')
  assert.equal(period.minPeriodDate(new Date('2026-12-31T22:00:00-03:00')), '2027-01-01')
})
