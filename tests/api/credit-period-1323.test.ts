/**
 * #1323: the day of a period grant is the operator's day, and the last day the field offers is a
 * day the route accepts. BR-MONETIZACAO-017 (one year from the grant, refused above it).
 *
 * The zone is fixed to Brazil before anything reads a date: the defect only exists west of UTC,
 * where `new Date('YYYY-MM-DD')` is the evening of the day before.
 */
process.env.TZ = 'America/Sao_Paulo'

import { test, before, mock } from 'node:test'
import assert from 'node:assert/strict'

let period: typeof import('@/components/admin/credit/period')
let maxPeriodEnd: (from: Date) => Date

before(async () => {
  // The route module is imported for `maxPeriodEnd` only; its clients are never called here.
  mock.module('next/headers', { namedExports: { cookies: async () => ({ get: () => undefined, getAll: () => [] }) } })
  mock.module('@/lib/core/supabase-client', {
    namedExports: { getSupabaseRouteHandler: () => ({}), getSupabaseService: () => ({}), getSupabase: () => ({}) },
  })
  mock.module('@/lib/services/audit-service', { namedExports: { logAuditEvent: async () => {} } })
  period = await import('@/components/admin/credit/period')
  ;({ maxPeriodEnd } = await import('@/app/api/admin/users/[userId]/credit/route'))
})

/** The route runs on Vercel in UTC, and `maxPeriodEnd` adds the year by the server's calendar. */
function serverLimit(now: Date): number {
  process.env.TZ = 'UTC'
  try {
    return maxPeriodEnd(now).getTime()
  } finally {
    process.env.TZ = 'America/Sao_Paulo'
  }
}

test('#1323: the picked day is read as local midnight, never as UTC midnight', () => {
  const day = period.parseDateInput('2026-12-15')
  assert.ok(day)
  assert.equal(day.getDate(), 15)
  assert.equal(day.getMonth(), 11)
  assert.equal(period.formatDateInput('2026-12-15', 'pt-BR'), '15/12/2026')
  // The old reading, kept here as the proof of what it did.
  assert.equal(new Date('2026-12-15').toLocaleDateString('pt-BR'), '14/12/2026')
})

test('#1323: the request carries the last second of the picked day in the operator zone', () => {
  assert.equal(period.periodEndIso('2026-12-15'), '2026-12-16T02:59:59.000Z')
})

test('#1323: an empty, half-typed or impossible date is not a date, and nothing throws', () => {
  for (const value of ['', 'T23:59:59', '2026-12', '20261-12-15', '2026-02-30', '2026-13-01', 'abc']) {
    assert.equal(period.parseDateInput(value), null, value)
    assert.equal(period.periodEndIso(value), null, value)
    assert.equal(period.formatDateInput(value, 'pt-BR'), '', value)
  }
})

test('BR-MONETIZACAO-017: the last day the field offers is accepted by the route, the day after is refused', () => {
  const nows: Array<[string, boolean]> = [
    ['2026-11-29T15:25:00-03:00', true], // the day of the card
    ['2026-11-29T00:00:30-03:00', true], // just after local midnight
    ['2026-11-29T23:59:30-03:00', true], // just before it, already the next day in UTC
    ['2026-12-31T21:30:00-03:00', true], // a new year in UTC, not yet in Brazil
    // Around 29 February the server adds the year by the UTC calendar and the field by the local
    // one, and they can land a day apart. The field may then stop one day early, never one late.
    ['2028-02-29T10:00:00-03:00', false],
    ['2027-02-28T22:00:00-03:00', false],
  ]
  for (const [iso, exact] of nows) {
    const now = new Date(iso)
    const max = period.maxPeriodDate(now)
    const limit = serverLimit(now)
    const lastAccepted = new Date(period.periodEndIso(max)!).getTime()
    assert.ok(lastAccepted <= limit, `${iso}: ${max} is refused as until_too_far`)
    if (!exact) continue

    const nextDay = period.parseDateInput(max)!
    nextDay.setDate(nextDay.getDate() + 1)
    const refused = new Date(period.periodEndIso(period.toDateInput(nextDay))!).getTime()
    assert.ok(refused > limit, `${iso}: the day after ${max} is still accepted, the field stops a day early`)
  }
})

test('BR-MONETIZACAO-017: on the day of the card the field stops at 28/11/2027', () => {
  assert.equal(period.maxPeriodDate(new Date('2026-11-29T15:25:00-03:00')), '2027-11-28')
})
