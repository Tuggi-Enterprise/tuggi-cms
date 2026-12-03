/**
 * #1426: the document change of a partner person, CMS side. Contract
 * `docs/contracts/parceiro-sem-local.md` §9.14.6. Rule BR-B2B-066 item 6.e: the change goes to the
 * team's review (iii), a document already another partner's is marked here and the approval does not
 * write it (iii), the approval declares no rate (v), and the previous document stays in a history only
 * the CMS sees (vi). The commission of the change is in `commission-recipients-1426.test.ts`.
 *
 * Mutations that turn this suite red:
 *  · "Aprovar" enabled on a change marked `document_in_use`, or disabled on a clean one;
 *  · the refusal confirmed with an empty reason, or the reason not sent to the database;
 *  · the cancellation requiring a reason;
 *  · the history showing a whole number before "Mostrar", or the wrong "from" on a refused change.
 *
 * Run with: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --experimental-test-module-mocks --test tests/api/document-change-1426.test.ts
 */

import { test, before, beforeEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { NextIntlClientProvider } from 'next-intl'

import {
  changeIdOf,
  documentChangeReasonOf,
  maskDocument,
  parseDocumentChangeRows,
  partyShift,
  readDocumentChangeOutcome,
  type DocumentChangeRow,
} from '@/lib/partner-requests/document-changes'

const ROOT = resolve(import.meta.dirname, '../..')
const MESSAGES = JSON.parse(readFileSync(resolve(ROOT, 'messages/pt.json'), 'utf8'))

// ── The database, faked: the RPCs of §9.14.6 and the record read of the history ────────────────

type Answer = { data: unknown; error: { code: string } | null }
const db = {
  calls: [] as { schema: string; fn: string; args: unknown }[],
  rpc: {} as Record<string, Answer>,
  record: { data: null, error: null } as Answer,
}
const service = {
  schema: (schema: string) => ({
    rpc: async (fn: string, args?: unknown) => {
      db.calls.push({ schema, fn, args })
      return db.rpc[fn] ?? { data: null, error: null }
    },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => db.record }) }) }),
  }),
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let changes: any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let board: any

before(async () => {
  mock.module('@/lib/core/supabase-client', { namedExports: { getSupabaseService: () => service } })
  changes = await import('@/lib/services/document-change-service')
  board = await import('@/components/admin/clients/board/PartnerRequests')
})

beforeEach(() => {
  db.calls = []
  db.rpc = {}
  db.record = { data: null, error: null }
})

const CLIENT = '33333333-3333-4333-8333-333333333333'
const OTHER = '44444444-4444-4444-8444-444444444444'

const ROW = {
  change_id: 7,
  client_id: CLIENT,
  client_type: 'creator',
  owner_user_id: '11111111-1111-4111-8111-111111111111',
  display_name: 'ana.souza',
  requested_at: '2026-12-05T10:00:00+00:00',
  acceptance_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  terms_version: 'parceiros-sem-local-2026-12-v6',
  current_document_type: 'cpf',
  current_document: '52998224725',
  current_document_country: null,
  current_party_name: 'Ana Souza',
  current_legal_representative_name: null,
  document_type: 'cnpj',
  document: '11222333000181',
  document_country: null,
  full_name: 'Ana Souza',
  legal_name: 'Ana Souza ME',
  representative_cpf: '52998224725',
  representative_document_type: null,
  representative_document: null,
  representative_document_country: null,
  document_in_use: false,
}

const [clean, marked] = parseDocumentChangeRows([ROW, { ...ROW, change_id: 8, client_id: OTHER, document_in_use: true }])!

function messages() {
  return { Clients: { board: { requests: MESSAGES.Clients.board.requests, documentChanges: MESSAGES.Clients.board.documentChanges } } }
}

function render(element: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(
    // eslint-disable-next-line react/no-children-prop
    createElement(NextIntlClientProvider, { locale: 'pt', messages: messages(), timeZone: 'America/Sao_Paulo', children: element })
  )
}

function renderQueue(rows: DocumentChangeRow[], status: 'loading' | 'failed' | 'ready' = 'ready'): string {
  return render(
    createElement(board.PartnerRequestsQueue, {
      requests: [],
      status: 'ready',
      busyId: null,
      notice: null,
      onApprove: () => {},
      onRefuse: () => {},
      changes: rows,
      changesStatus: status,
    })
  )
}

/** The `<button>` whose text is `label`, inside the row that contains `marker`. */
function buttonIn(html: string, marker: string, label: string): string {
  const row = html.split('<tr').find((r) => r.includes(marker)) ?? ''
  return row.split('<button').find((b) => b.includes(`>${label}<`)) ?? ''
}

// ── The queue ────────────────────────────────────────────────────────────────────────────────

test('#1426 BR-B2B-066 item 6.e.iii: the queue reads the document now and the new one whole, with the mark of the CMS', () => {
  assert.equal(clean.changeId, 7)
  assert.deepEqual(clean.current, { type: 'cpf', number: '52998224725', country: null })
  assert.deepEqual(clean.next, { type: 'cnpj', number: '11222333000181', country: null })
  assert.equal(clean.documentInUse, false)
  assert.equal(marked.documentInUse, true)
  assert.equal(partyShift(clean.current, clean.next), 'toCompany')
  assert.equal(partyShift(clean.next, clean.current), 'toPerson')
  assert.equal(partyShift(clean.current, { type: 'cpf', number: '1', country: null }), null)
  assert.deepEqual(parseDocumentChangeRows([{ ...ROW, document_type: 'ssn' }, { ...ROW, change_id: 0 }]), [], 'a row it cannot decide is dropped')
  assert.equal(parseDocumentChangeRows({}), null)
})

test('#1426 BR-B2B-066 item 6.e.iii: "Aprovar" is disabled on a document already another partner\'s, enabled on a clean one', () => {
  const html = renderQueue([clean, marked])
  assert.ok(html.includes('Trocas de documento'))
  assert.ok(html.includes('2 trocas esperando conferência'))
  assert.ok(!html.includes('Nenhum pedido esperando decisão'), 'the band is not empty while a change waits')
  const approveClean = buttonIn(html, `clientId=${CLIENT}`, 'Aprovar')
  const approveMarked = buttonIn(html, `clientId=${OTHER}`, 'Aprovar')
  assert.ok(approveClean && !approveClean.includes('disabled=""'), 'clean change: approve offered')
  assert.ok(approveMarked.includes('disabled=""'), 'marked change: approve disabled')
  assert.ok(approveMarked.includes('aria-describedby="document-change-hint-8"'), 'the hint says why')
  assert.ok(html.includes('Documento já está em outro parceiro'))
  assert.ok(html.includes('CPF 529.982.247-25') && html.includes('CNPJ 11.222.333/0001-81'), 'whole numbers on the admin queue (5.b)')
  assert.ok(html.includes('Passa de pessoa para empresa'))
  assert.ok(html.includes('Parada desde'))
})

test('#1426: no change and no request is the empty band; a failed read of the changes says so', () => {
  assert.ok(renderQueue([]).includes('Nenhum pedido esperando decisão'))
  assert.ok(!renderQueue([]).includes('Trocas de documento'), 'an empty table does not render')
  assert.ok(renderQueue([], 'failed').includes('Não deu para ler as trocas'))
})

test('#1426 BR-B2B-066 item 6.e.iii: refusing asks for a reason of 1 to 500 characters before it can be confirmed', () => {
  const rowsFor = (reason: string) =>
    render(
      createElement(
        'table',
        null,
        createElement(
          'tbody',
          null,
          createElement(board.DocumentChangeRows, {
            change: clean,
            busy: false,
            mode: 'refuse',
            reason,
            onReason: () => {},
            onApprove: () => {},
            onOpen: () => {},
            onClose: () => {},
            onConfirm: () => {},
          })
        )
      )
    )
  const empty = rowsFor('   ')
  assert.ok(empty.includes('Motivo da recusa'))
  assert.ok(empty.includes('placeholder="Não conseguimos confirmar que o documento é seu."'))
  const confirm = (html: string) => html.split('<button').find((b) => b.includes('>Recusar com este motivo<')) ?? ''
  assert.ok(confirm(empty).includes('disabled=""'), 'no reason, no refusal')
  assert.ok(!confirm(rowsFor('Não conseguimos confirmar que o documento é seu.')).includes('disabled=""'))

  assert.deepEqual(documentChangeReasonOf('  motivo  ', true), { reason: 'motivo' })
  assert.equal(documentChangeReasonOf('', true), null)
  assert.equal(documentChangeReasonOf('x'.repeat(501), true), null)
  assert.equal(documentChangeReasonOf(undefined, true), null)
  assert.deepEqual(documentChangeReasonOf(undefined, false), { reason: null }, 'cancelling takes no reason')
  assert.deepEqual(documentChangeReasonOf('', false), { reason: null })
  assert.equal(changeIdOf('7'), 7)
  assert.equal(changeIdOf('7; drop'), null)
})

test('#1426 BR-B2B-066 items 6.e.iii and 6.e.iv: the three decisions reach their RPC with the actor, the refusal with its reason', async () => {
  db.rpc.refuse_document_change_as = { data: { change_id: 7, status: 'refused', changed: true, reason: null }, error: null }
  const refused = await changes.decideDocumentChange(7, 'refuse', 'Não conseguimos confirmar que o documento é seu.', 'actor-1')
  assert.deepEqual(refused, { ok: true, outcome: { kind: 'refused' } })
  assert.deepEqual(db.calls[db.calls.length - 1], {
    schema: 'partner',
    fn: 'refuse_document_change_as',
    args: { p_change_id: 7, p_actor: 'actor-1', p_reason: 'Não conseguimos confirmar que o documento é seu.' },
  })

  db.rpc.approve_document_change_as = { data: { change_id: 8, status: 'in_review', changed: false, reason: 'document_in_use', client_id: OTHER }, error: null }
  assert.deepEqual(await changes.decideDocumentChange(8, 'approve', null, 'actor-1'), { ok: true, outcome: { kind: 'document_in_use' } })
  assert.deepEqual(db.calls[db.calls.length - 1]?.args, { p_change_id: 8, p_actor: 'actor-1' }, 'the approval declares nothing: no rate, no mark')

  db.rpc.cancel_document_change_as = { data: { change_id: 7, status: 'canceled', changed: true, reason: null }, error: null }
  assert.deepEqual(await changes.decideDocumentChange(7, 'cancel', null, 'actor-1'), { ok: true, outcome: { kind: 'canceled' } })
  assert.deepEqual(db.calls[db.calls.length - 1]?.args, { p_change_id: 7, p_actor: 'actor-1', p_reason: null })

  db.rpc.refuse_document_change_as = { data: null, error: { code: '22023' } }
  assert.deepEqual(await changes.decideDocumentChange(7, 'refuse', 'x', 'a'), { ok: false, error: 'invalid_reason' })
  db.rpc.refuse_document_change_as = { data: null, error: { code: 'P0002' } }
  assert.deepEqual(await changes.decideDocumentChange(9, 'refuse', 'x', 'a'), { ok: false, error: 'not_found' })

  assert.deepEqual(readDocumentChangeOutcome({ changed: false, reason: 'not_in_review', status: 'approved' }), { kind: 'not_in_review' })
  assert.deepEqual(readDocumentChangeOutcome({ changed: true, status: 'approved', client_id: CLIENT, commission_rate: 0.3 }), { kind: 'approved', clientId: CLIENT })
  assert.equal(readDocumentChangeOutcome([]), null)
})

test('#1426: before the migration is applied the queue and the history read empty, not failed', async () => {
  db.rpc.list_document_changes_as = { data: null, error: { code: 'PGRST202' } }
  assert.deepEqual(await changes.listDocumentChanges(), [])
  db.rpc.list_document_changes_as = { data: null, error: { code: 'XX000' } }
  assert.equal(await changes.listDocumentChanges(), null, 'any other error is a failure the band shows')
})

// ── The history ──────────────────────────────────────────────────────────────────────────────

test('#1426 BR-B2B-066 item 6.e.vi: the history keeps the replaced document, and each change names the one in force then', async () => {
  const base = { reason: null, decided_by: 'actor-1', terms_version: 'v6', full_name: 'Ana', legal_name: null }
  db.rpc.list_document_history_as = {
    data: [
      // newest first: a refusal after the approval, then the approval of CPF → CNPJ
      { ...base, change_id: 9, status: 'refused', requested_at: '2026-12-20T10:00:00Z', decided_at: '2026-12-21T10:00:00Z', reason: 'Não conseguimos confirmar.', document_type: 'cpf', document: '11144477735' },
      { ...base, change_id: 7, status: 'approved', requested_at: '2026-12-05T10:00:00Z', decided_at: '2026-12-06T10:00:00Z', document_type: 'cnpj', document: '11222333000181', previous_document_type: 'cpf', previous_document: '52998224725', previous_document_country: null },
    ],
    error: null,
  }
  db.record = { data: { tax_id: '11222333000181', tax_id_type: 'cnpj', tax_id_country: null }, error: null }
  const history = await changes.readDocumentHistory(CLIENT)
  assert.equal(history.length, 2)
  assert.deepEqual(history[0].from, { type: 'cnpj', number: '11222333000181', country: null }, 'the refused change left the record\'s document')
  assert.deepEqual(history[1].from, { type: 'cpf', number: '52998224725', country: null }, 'the approved change replaced the previous one')
  assert.equal(history[0].change.reason, 'Não conseguimos confirmar.')
  assert.equal(history[0].change.previous, null, 'only the approved change carries a previous document')
})

test('#1426 BR-B2B-066 item 6.e.vi: before "Mostrar" the history carries only the mask', () => {
  assert.equal(maskDocument({ type: 'cpf', number: '52998224725' }), '•••.982.247-••')
  assert.equal(maskDocument({ type: 'cnpj', number: '11222333000181' }), '••.•••.333/0001-••')
  assert.equal(maskDocument({ type: 'passport', number: 'AB123456' }), '••••••', 'a document of another country is masked whole')
  assert.equal(maskDocument({ type: 'cpf', number: '123' }), '••••••', 'a malformed number does not leak by failing the format')
  const route = readFileSync(resolve(ROOT, 'app/api/admin/partnerships/clients/[clientId]/document-history/route.ts'), 'utf8')
  assert.ok(/if \(!audited\) return/.test(route), 'the whole number only leaves with the audit row')
})
