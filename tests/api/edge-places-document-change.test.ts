/**
 * #1426: the action `document_change_accept` of `places-portal-draft`, the acceptance of the terms
 * filled with the new document of a partner person. Contract `docs/contracts/parceiro-sem-local.md`
 * §9.14.4 and §9.14.5. Rules: BR-B2B-066 item 6.e.ii (new acceptance with the new document) and
 * 6.e.iii (the change goes to review; a document of another partner reveals nothing), BR-B2B-047
 * item 2 (the evidence is the request's, never the browser's).
 *
 * Mutations that turn this suite red:
 *  · the user or the session read from the body instead of the verified JWT;
 *  · the RPC called without a JWT, with an invalid one, or with an IP or user agent that fail the shape;
 *  · a key out of §9.14.3, or a value that is not text, reaching the service role;
 *  · `42501 session` answered as 403 instead of a new sign-in;
 *  · the DETAIL of `TGP22` and `TGP10` lost (the Portal marks the field with it);
 *  · `document_change_accept` asking for the draft token it does not have.
 *
 * `_shared/places-portal-draft.ts` runs under Node with the side effects injected (Deno source,
 * loaded by a path built at run time: a static `.ts` import fails the repo's `tsc`).
 *
 * Run with: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --test tests/api/edge-places-document-change.test.ts
 */

import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const FUNCTIONS = resolve(import.meta.dirname, '../../supabase/functions')

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let mod: any

before(async () => {
  mod = await import(pathToFileURL(resolve(FUNCTIONS, '_shared/places-portal-draft.ts')).href)
})

const USER = '99999999-8888-4777-8666-555555555555'
const SESSION = '77777777-6666-4555-8444-333333333333'
const ACCEPT = { terms_version: 'parceiros-sem-local-2026-12-v6', terms_sha256: 'c'.repeat(64) }
const DOCUMENT = { document_type: 'cnpj', document: '11.222.333/0001-81', full_name: 'Ana Souza', legal_name: 'Ana Souza ME', representative_cpf: '529.982.247-25' }
const STATE = {
  client_type: 'creator',
  document_type: 'cpf',
  document_masked: '***.982.247-**',
  document_change: { status: 'in_review', document_type: 'cnpj', document_masked: '**.***.333/0001-**', requested_at: '2026-12-05T10:00:00+00:00', decided_at: null },
  document_change_types: [],
}

type Call = { fn: string; args: Record<string, unknown> }

function fake(answer: { data?: unknown; error?: unknown } = { data: STATE }) {
  const calls: Call[] = []
  const deps = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args })
      return { data: answer.data ?? null, error: answer.error ?? null }
    },
    auth: { claims: async (jwt: string) => (jwt === 'good' ? { sub: USER, sessionId: SESSION } : null) },
  }
  return { deps, calls }
}

const body = (over: Record<string, unknown> = {}) => ({
  action: 'document_change_accept',
  document: DOCUMENT,
  accept: ACCEPT,
  ip: '203.0.113.9',
  user_agent: 'Mozilla/5.0',
  ...over,
})

test('#1426 BR-B2B-066 item 6.e.ii: the user and the session come from the verified JWT, never from the body', async () => {
  const f = fake()
  const r = await mod.handle(f.deps, body({ user_id: 'x', p_user_id: 'y', session_id: 'z', p_session_id: 'w' }), 'good')
  assert.equal(r.status, 200)
  assert.deepEqual(f.calls, [
    {
      fn: 'portal_document_change_accept',
      args: {
        p_user_id: USER,
        p_session_id: SESSION,
        p_document: DOCUMENT,
        p_terms_version: ACCEPT.terms_version,
        p_terms_sha256: ACCEPT.terms_sha256,
        p_ip: '203.0.113.9',
        p_user_agent: 'Mozilla/5.0',
      },
    },
  ])
  assert.ok(mod.DRAFT_RPCS.includes('portal_document_change_accept'), 'the RPC is in the fixed list')
})

test('#1426 §9.14.4: the answer is the object of "Seus dados" with the change in review, as the database masked it', async () => {
  const f = fake()
  const r = await mod.handle(f.deps, body(), 'good')
  assert.deepEqual(r, { status: 200, body: STATE })
  const notObject = await mod.handle(fake({ data: [STATE] }).deps, body(), 'good')
  assert.deepEqual(notObject, { status: 502, body: { error: 'unavailable' } })
})

test('#1426 §9.14.4: no draft token is asked; the Worker has none for this action', async () => {
  const r = await mod.handle(fake().deps, body(), 'good')
  assert.equal(r.status, 200)
})

test('#1426: without a JWT, or with one that does not verify, it is a new sign-in and nothing is called', async () => {
  for (const jwt of ['', 'forged']) {
    const f = fake()
    const r = await mod.handle(f.deps, body(), jwt)
    assert.deepEqual(r, { status: 401, body: { error: 'relogin' } })
    assert.equal(f.calls.length, 0)
  }
})

test('#1426 BR-B2B-047 item 2: an IP or a user agent that fail the shape stop before the service role', async () => {
  for (const [over, field] of [
    [{ ip: undefined }, 'ip'],
    [{ ip: '1.2.3.4; drop' }, 'ip'],
    [{ ip: 42 }, 'ip'],
    [{ user_agent: '' }, 'user_agent'],
    [{ user_agent: 'x'.repeat(1025) }, 'user_agent'],
  ] as const) {
    const f = fake()
    const r = await mod.handle(f.deps, body(over), 'good')
    assert.deepEqual(r, { status: 400, body: { error: 'invalid', field } }, JSON.stringify(over))
    assert.equal(f.calls.length, 0)
  }
})

test('#1426 §9.14.3: the document is an object of the fixed keys, each text or null; anything else stops here', async () => {
  for (const [document, field] of [
    [undefined, 'document'],
    [{}, 'document'],
    [['cpf'], 'document'],
    ['52998224725', 'document'],
    [{ ...DOCUMENT, tax_id: '1' }, 'tax_id'],
    [{ ...DOCUMENT, 'Weird Key!': '1' }, 'document'],
    [{ ...DOCUMENT, document: 52998224725 }, 'document'],
    [{ ...DOCUMENT, legal_name: 'x'.repeat(201) }, 'legal_name'],
    [{ ...DOCUMENT, document_type: null }, 'document_type'],
  ] as const) {
    const f = fake()
    const r = await mod.handle(f.deps, body({ document }), 'good')
    assert.deepEqual(r, { status: 400, body: { error: 'invalid', field } }, JSON.stringify(document))
    assert.equal(f.calls.length, 0)
  }
  const nulls = fake()
  const ok = await mod.handle(nulls.deps, body({ document: { document_type: 'cpf', document: '52998224725', full_name: 'Ana', legal_name: null } }), 'good')
  assert.equal(ok.status, 200, 'null is a value the contract accepts')
})

test('#1426: the terms reference is checked like the app request acceptance', async () => {
  const f = fake()
  const r = await mod.handle(f.deps, body({ accept: { terms_version: 'v6', terms_sha256: 'nope' } }), 'good')
  assert.deepEqual(r, { status: 400, body: { error: 'invalid', field: 'accept' } })
  assert.equal(f.calls.length, 0)
})

test('#1426 §9.14.5: the errors of the database become the answers the Portal reads', async () => {
  const cases: [Record<string, string>, unknown][] = [
    [{ code: '42501', details: 'session' }, { status: 401, body: { error: 'relogin' } }],
    [{ code: '42501' }, { status: 403, body: { error: 'forbidden' } }],
    [{ code: 'TGP01' }, { status: 404, body: { error: 'not_found' } }],
    [{ code: 'TGP22', details: 'representative_cpf' }, { status: 422, body: { error: 'invalid', field: 'representative_cpf' } }],
    [{ code: 'TGP22', details: 'document_type' }, { status: 422, body: { error: 'invalid', field: 'document_type' } }],
    [{ code: 'TGP10', details: 'change_in_review' }, { status: 409, body: { error: 'conflict', detail: 'change_in_review' } }],
    [{ code: 'TGP10', details: 'same_document' }, { status: 409, body: { error: 'conflict', detail: 'same_document' } }],
    [{ code: 'TGP09', details: 'terms_version' }, { status: 409, body: { error: 'terms_changed' } }],
    [{ code: 'TGP33', details: 'cnpj' }, { status: 409, body: { error: 'conflict', detail: 'tgp33' } }],
    [{ code: 'PGRST202' }, { status: 503, body: { error: 'unavailable' } }],
    [{ code: 'XX000', message: 'Ana Souza 52998224725' }, { status: 502, body: { error: 'unavailable' } }],
  ]
  for (const [error, expected] of cases) {
    const r = await mod.handle(fake({ error }).deps, body(), 'good')
    assert.deepEqual(r, expected, JSON.stringify(error))
  }
})

test('#1426 BR-B2B-066 item 6.e.iii: no answer of the action says the document is another partner\'s', async () => {
  // The database accepts that change like any other (§9.14.2: no conflict mark reaches the Portal),
  // so the only answer is the state; nothing here invents a mark the database does not send.
  const r = await mod.handle(fake().deps, body(), 'good')
  assert.ok(!JSON.stringify(r.body).includes('in_use'))
})
