/**
 * #1426: the commission of a partner person across a document change. Contract
 * `docs/contracts/parceiro-sem-local.md` §9.14.6 ("Comissão"). Rule BR-B2B-066 item 6.e.iv: the
 * commission is held from the acceptance of the change until the decision, and the purchases of the
 * interval enter in any outcome, to the new document if approved, to the previous one if refused or
 * cancelled; the mark of item 6 still comes first; the rate does not move (6.e.v).
 *
 * Mutations that turn this suite red:
 *  · a purchase in a held stretch counted now, or lost from the `held` list;
 *  · a period across an approved change folded into one line or paid to one receiver;
 *  · the mark of the commission no longer applied before the stretches;
 *  · the route not failing closed when the stretches do not answer.
 *
 * Run with: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --test tests/api/commission-recipients-1426.test.ts
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { commissionByPartner, type CommissionSegment, type RcEvent } from '@/lib/finance/app-revenue'

const ROOT = resolve(import.meta.dirname, '../..')
const CLIENT = '33333333-3333-4333-8333-333333333333'

// ── The commission ───────────────────────────────────────────────────────────────────────────

function purchase(id: string, at: string, partnerId = CLIENT, user = `user-${id}`): RcEvent {
  return {
    eventId: id,
    userId: user,
    type: 'INITIAL_PURCHASE',
    environment: 'PRODUCTION',
    store: 'APP_STORE',
    productId: 'pass',
    currency: 'BRL',
    priceLocal: 100,
    priceUsd: 20,
    takehome: 1,
    countryCode: 'BR',
    periodType: 'NORMAL',
    purchasedAt: at,
    expiresAt: null,
    partnerId,
    transactionId: `t-${id}`,
    cancelReason: null,
    occurredAt: null,
  }
}

const OLD = { documentType: 'cpf', document: '52998224725', documentCountry: null, partyName: 'Ana Souza' }
const NEW = { documentType: 'cnpj', document: '11222333000181', documentCountry: null, partyName: 'Ana Souza ME' }
const ACCEPTED = '2026-12-05T10:00:00Z'
const RATES = new Map([[CLIENT, 0.2]])

test('#1426 BR-B2B-066 item 6.e.iv: a purchase in a change in review does not count now, and its partner is named as held', () => {
  const segments: CommissionSegment[] = [
    { validFrom: null, validTo: ACCEPTED, held: false, recipient: OLD },
    { validFrom: ACCEPTED, validTo: null, held: true, recipient: null },
  ]
  const { lines, held } = commissionByPartner(
    [purchase('a', '2026-12-01T10:00:00Z'), purchase('b', '2026-12-06T10:00:00Z')],
    RATES,
    new Map(),
    new Map([[CLIENT, segments]])
  )
  assert.equal(lines.length, 1)
  assert.equal(lines[0].transactions, 1, 'only the purchase before the acceptance of the change')
  assert.deepEqual(lines[0].recipient, OLD)
  assert.deepEqual(held, [CLIENT])
})

test('#1426 BR-B2B-066 item 6.e.iv: across an approved change the period gives two lines, the interval to the new document', () => {
  const segments: CommissionSegment[] = [
    { validFrom: null, validTo: ACCEPTED, held: false, recipient: OLD },
    { validFrom: ACCEPTED, validTo: null, held: false, recipient: NEW },
  ]
  const { lines, held } = commissionByPartner(
    [purchase('a', '2026-12-01T10:00:00Z'), purchase('b', '2026-12-05T10:00:00Z'), purchase('c', '2026-12-06T10:00:00Z')],
    RATES,
    new Map(),
    new Map([[CLIENT, segments]])
  )
  assert.equal(lines.length, 2, 'one record, two receivers')
  const byDoc = Object.fromEntries(lines.map((l) => [l.recipient?.document, l]))
  assert.equal(byDoc['52998224725'].transactions, 1)
  assert.equal(byDoc['11222333000181'].transactions, 2, 'the purchase at the instant of the acceptance and the one after go to the new document')
  assert.equal(byDoc['11222333000181'].validFrom, ACCEPTED)
  assert.equal(byDoc['11222333000181'].commissionCents, 2 * Math.round(10000 * 0.2), 'the rate of the record, unchanged (6.e.v)')
  assert.deepEqual(held, [])
})

test('#1426 BR-B2B-066 item 6.e.iv: a refused or cancelled change leaves one stretch, and the interval goes to the previous document', () => {
  const { lines } = commissionByPartner(
    [purchase('a', '2026-12-01T10:00:00Z'), purchase('b', '2026-12-06T10:00:00Z')],
    RATES,
    new Map(),
    new Map([[CLIENT, [{ validFrom: null, validTo: null, held: false, recipient: OLD }]]])
  )
  assert.equal(lines.length, 1)
  assert.equal(lines[0].transactions, 2)
  assert.deepEqual(lines[0].recipient, OLD)
})

test('#1426 BR-B2B-066 item 6: the mark of the commission still comes before the stretches', () => {
  const { lines } = commissionByPartner(
    [purchase('a', '2026-11-01T10:00:00Z'), purchase('b', '2026-12-06T10:00:00Z')],
    RATES,
    new Map([[CLIENT, { countsFrom: '2026-11-15T00:00:00Z', excludedReason: null }]]),
    new Map([[CLIENT, [{ validFrom: null, validTo: null, held: false, recipient: OLD }]]])
  )
  assert.equal(lines[0].transactions, 1, 'the purchase before the mark never enters')
})

test('#1426: a partner the stretches do not name keeps one line without a receiver, as before', () => {
  const { lines, held } = commissionByPartner([purchase('a', '2026-12-01T10:00:00Z')], RATES)
  assert.equal(lines.length, 1)
  assert.equal(lines[0].recipient, null)
  assert.deepEqual(held, [])
})

test('#1426: the route loads the stretches with the windows and fails closed when they do not answer', () => {
  const route = readFileSync(resolve(ROOT, 'app/api/finance/app-credit/route.ts'), 'utf8')
  assert.ok(/commissionByPartner\(paid, rates, windows, recipients\)/.test(route))
  assert.ok(/windows === null \|\| recipients === null/.test(route))
  const finance = readFileSync(resolve(ROOT, 'lib/services/finance-service.ts'), 'utf8')
  assert.ok(/rpc\('get_commission_recipients'/.test(finance), 'the stretches are the database answer, not recomputed here')
})
