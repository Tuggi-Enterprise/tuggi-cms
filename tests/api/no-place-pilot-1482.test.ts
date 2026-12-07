/**
 * #1482 — the approval of a partner without a place writes its pilot, and without the months of the
 * pilot the database refuses it (`TGP34`, DETAIL `pilot_months`). BR-B2B-070 item 9.g.iii; contract
 * `docs/contracts/parceiro-sem-local.md` §4.6.
 *
 * The database is faked; what runs for real is the one reader of the refusal, the approval route of
 * the app request, `ClientService.approveClient` and the curator's messages. The Portal path (the
 * guide and the transfer) is in `guide-partner-936.test.ts`.
 *
 * Mutations that turn this suite red:
 *  · the refusal answered as 503 "try again", or as a success;
 *  · another `TGP34` DETAIL, or another code with DETAIL `pilot_months`, read as the refusal;
 *  · `approveClient` throwing a plain Error for it (the callers cannot name it);
 *  · a screen without the curator's message for it.
 *
 * Run with: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --experimental-test-module-mocks --test tests/api/no-place-pilot-1482.test.ts
 */

import { before, beforeEach, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { NextRequest } from 'next/server'

import ptMessages from '@/messages/pt.json'
import enMessages from '@/messages/en.json'
import esMessages from '@/messages/es.json'
import { isPilotMonthsMissing, PILOT_MONTHS_MISSING, PilotMonthsMissingError } from '@/lib/partnerships/no-place-pilot'

const ROOT = resolve(import.meta.dirname, '../..')
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8')
const ACTOR = '99999999-9999-4999-8999-999999999999'
const CLIENT = '33333333-3333-4333-8333-333333333333'
/** A message by its path, or `undefined`. */
function message(messages: unknown, path: string): string | undefined {
  let node: unknown = messages
  for (const key of path.split('.')) node = node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined
  return typeof node === 'string' ? node : undefined
}
const REFUSAL = { code: 'TGP34', details: 'pilot_months', message: 'no partner_brand.pilot_months' }

interface World {
  rpcAnswer: { data: unknown; error: Record<string, unknown> | null }
  clientUpdateError: Record<string, unknown> | null
  client: Record<string, unknown>
  inserts: string[]
}
let w: World

function reset(over: Partial<World> = {}) {
  w = {
    rpcAnswer: { data: null, error: { code: 'XX000' } },
    clientUpdateError: null,
    client: { id: CLIENT, status: 'pending', cms_user_id: null },
    inserts: [],
    ...over,
  }
}

function table(name: string) {
  let update: Record<string, unknown> | null = null
  let insert = false
  const q: any = {
    select: () => q,
    eq: () => q,
    update: (values: Record<string, unknown>) => ((update = values), q),
    insert: () => {
      insert = true
      w.inserts.push(name)
      return q
    },
    single: async () => {
      if (name === 'clients' && update) {
        if (w.clientUpdateError) return { data: null, error: w.clientUpdateError }
        Object.assign(w.client, update)
      }
      if (name === 'clients') return { data: { ...w.client }, error: null }
      if (name === 'cms_users' && insert) return { data: { id: 'cms-1' }, error: null }
      return { data: null, error: null }
    },
    then: (done: (v: unknown) => unknown) => done({ data: null, error: null }),
  }
  return q
}

const service = {
  schema: () => ({
    rpc: async () => w.rpcAnswer,
    from: (name: string) => table(name),
  }),
}

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }, auth: unknown) => Promise<Response>
let approvePOST: Handler
let clients: typeof import('@/lib/services/client-service')

before(async () => {
  mock.module('@/lib/auth-middleware', {
    namedExports: {
      withAuth: (_policy: unknown, handler: unknown) => handler,
      withRateLimit: () => (handler: unknown) => handler,
    },
  })
  mock.module('@/lib/core/supabase-client', {
    namedExports: { getSupabaseService: () => service, getSupabase: () => service },
  })
  mock.module('@/lib/services/audit-service', { namedExports: { logAuditEvent: async () => true } })
  ;({ POST: approvePOST } = (await import('@/app/api/admin/partner-requests/[requestId]/approve/route')) as unknown as {
    POST: Handler
  })
  clients = await import('@/lib/services/client-service')
})

beforeEach(() => reset())

const AUTH = { user: { id: ACTOR, email: 'curadoria@tuggi.app' }, cmsUser: { role: 'admin' } }
const post = () =>
  new Request('http://cms.test/api', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }) as unknown as NextRequest
const params = (requestId: string) => ({ params: Promise.resolve({ requestId }) })

test('BR-B2B-070 9.g.iii: only TGP34 with DETAIL pilot_months is the refusal for want of the months of the pilot', () => {
  assert.equal(isPilotMonthsMissing(REFUSAL), true)
  assert.equal(isPilotMonthsMissing({ code: 'TGP34', details: 'other' }), false)
  assert.equal(isPilotMonthsMissing({ code: 'TGP34' }), false)
  assert.equal(isPilotMonthsMissing({ code: 'TGP22', details: 'pilot_months' }), false)
  assert.equal(isPilotMonthsMissing(null), false)
})

test('BR-B2B-070 9.g.iii: the app request refused for want of the months answers 409 pilot_months_missing, not a 503', async () => {
  w.rpcAnswer = { data: null, error: REFUSAL }
  const res = await approvePOST(post(), params('12'), AUTH)
  assert.equal(res.status, 409)
  assert.deepEqual(await res.json(), { error: PILOT_MONTHS_MISSING })

  w.rpcAnswer = { data: null, error: { code: 'TGP34', details: 'other' } }
  assert.equal((await approvePOST(post(), params('12'), AUTH)).status, 503, 'another DETAIL stays a plain failure')
})

test('BR-B2B-070 9.g.iii: ClientService.approveClient throws PilotMonthsMissingError when the database refuses the approval', async () => {
  reset({ clientUpdateError: REFUSAL })
  await assert.rejects(clients.ClientService.approveClient(CLIENT, 'cms-op', 'ana@guia.com.br', 'Ana Guia'), PilotMonthsMissingError)
  assert.equal(w.client.status, 'pending')
  assert.ok(!w.inserts.includes('client_cms_users'), 'no owner link after a refused approval')

  reset({ clientUpdateError: { code: '23514', message: 'check' } })
  await assert.rejects(
    clients.ClientService.approveClient(CLIENT, 'cms-op', 'ana@guia.com.br', 'Ana Guia'),
    (err: unknown) => err instanceof Error && !(err instanceof PilotMonthsMissingError)
  )
})

test('BR-B2B-070 9.g.iii: the record route answers the refusal by code, and each screen has the curator message for it', () => {
  const route = read('app/api/admin/clients/[clientId]/approve/route.ts')
  assert.match(route, /error instanceof PilotMonthsMissingError[\s\S]{0,160}status: 409/)

  const queue = read('components/admin/clients/board/PartnerRequests.tsx')
  assert.match(queue, /body\.error === PILOT_MONTHS_MISSING/)
  assert.ok(message(ptMessages, `Clients.board.requests.outcomes.${PILOT_MONTHS_MISSING}`))

  const header = read('components/admin/clients/shared/ApprovalHeaderControls.tsx')
  assert.match(header, /data\.code === PILOT_MONTHS_MISSING \? t\('errors\.pilotMonthsMissing'\)/)
  for (const messages of [ptMessages, enMessages, esMessages]) assert.ok(message(messages, 'Clients.approval.errors.pilotMonthsMissing'))

  const decision = read('components/admin/partner-proposals/ValidationDecision.tsx')
  assert.match(decision, /outcome\.error === PILOT_MONTHS_MISSING\) setError\(\{ text: t\('dialogs\.approvePilotMonthsMissing'\) \}\)/)
  assert.ok(message(ptMessages, 'PartnerValidation.dialogs.approvePilotMonthsMissing'))

  // BR-B2B-070 9.g.iii: no number of months in the message: the number lives in the configuration.
  const texts = [
    message(ptMessages, `Clients.board.requests.outcomes.${PILOT_MONTHS_MISSING}`),
    message(ptMessages, 'Clients.approval.errors.pilotMonthsMissing'),
    message(ptMessages, 'PartnerValidation.dialogs.approvePilotMonthsMissing'),
  ]
  for (const text of texts) assert.doesNotMatch(text ?? '', /\d/)
})
