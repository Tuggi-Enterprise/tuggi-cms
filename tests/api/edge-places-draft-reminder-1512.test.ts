/**
 * #1512: the reminder of a portal draft left halfway. `_shared/places-draft-reminder.ts` (the round of
 * `places-draft-reminder`) and the `resume` and `reminder_stop` actions of `_shared/places-portal-draft.ts`.
 * Rules: BR-B2B-077 (items 2, 4, 5 and 6), BR-B2B-043 item 1. Contract: `docs/contracts/places-cms.md`,
 * "Lembrete do rascunho". Text: `docs/design/copy/portal-lembrete-de-cadastro-e-medicao-1512-1510.md`.
 *
 * Deno source loaded under Node through a path built at run time (a static `.ts` import fails the repo's `tsc`).
 *
 * Run with: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --experimental-test-module-mocks --test tests/api/edge-places-draft-reminder-1512.test.ts
 */

import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const FUNCTIONS = resolve(import.meta.dirname, '../../supabase/functions')

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let rem: any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let draft: any

before(async () => {
  rem = await import(pathToFileURL(resolve(FUNCTIONS, '_shared/places-draft-reminder.ts')).href)
  draft = await import(pathToFileURL(resolve(FUNCTIONS, '_shared/places-portal-draft.ts')).href)
})

const ORIGIN = 'https://partner.tuggi.app'
const SID_A = '11111111-2222-4333-8444-555555555555'
const SID_B = '66666666-2222-4333-8444-555555555555'
const RESUME = 'UmVzdW1lVG9rZW4tZm9yLXRoZS1kcmFmdC1yZW1pbmQ'
const STOP = 'U3RvcFRva2VuLWZvci10aGUtZHJhZnQtcmVtaW5kZXJ'
const EMAIL = 'dono@exemplo.com.br'

const row = (over: Record<string, unknown> = {}) => ({
  submission_id: SID_A,
  reminder_number: 1,
  email: EMAIL,
  access: 'anonymous',
  unsubscribe_token: STOP,
  resume_token: RESUME,
  ...over,
})

type Sent = { to: string; subject: string; html: string; text: string; headers: Record<string, string>; idempotencyKey: string }

function fake(opts: {
  claim?: { data: unknown; error: { code?: string } | null }
  steps?: Record<string, { wizardStep: string | null; planChoice: string | null }> | 'fail'
  send?: (m: Sent, i: number) => { status: number; error?: string } | { status: null }
  releaseError?: boolean
  clock?: number[]
} = {}) {
  const sent: Sent[] = []
  const released: Array<[string, number]> = []
  const claims: number[] = []
  const logs: string[] = []
  let tick = 0
  const deps = {
    claim: async (limit: number) => {
      claims.push(limit)
      return opts.claim ?? { data: [row()], error: null }
    },
    release: async (id: string, n: number) => {
      released.push([id, n])
      return opts.releaseError ? { data: null, error: { code: 'XX000' } } : { data: true, error: null }
    },
    steps: async () => {
      if (opts.steps === 'fail') throw new Error('read failed')
      return new Map(Object.entries(opts.steps ?? { [SID_A]: { wizardStep: '5', planChoice: 'map_only' } }))
    },
    send: async (m: Sent) => {
      sent.push(m)
      return opts.send ? opts.send(m, sent.length - 1) : { status: 200 }
    },
    origin: ORIGIN,
    now: () => (opts.clock ? (opts.clock[Math.min(tick++, opts.clock.length - 1)] ?? 0) : 0),
    log: (l: string) => logs.push(l),
  }
  return { deps, sent, released, claims, logs }
}

test('BR-B2B-077 item 2: one claim of 100 per round, one e-mail per claimed row, nothing released when all go out', async () => {
  const f = fake({ claim: { data: [row(), row({ submission_id: SID_B, reminder_number: 2 })], error: null } })
  const r = await rem.runDraftReminders(f.deps)
  assert.deepEqual(f.claims, [100])
  assert.equal(f.sent.length, 2)
  assert.deepEqual(r, { claimed: 2, sent: 2, released: 0, release_failed: 0, invalid: 0, already_sent: 0, uncertain: 0 })
  assert.deepEqual(f.released, [])
})

test('BR-B2B-077 item 2: the Resend idempotency key is the pair (draft, number)', async () => {
  const f = fake({ claim: { data: [row(), row({ submission_id: SID_B, reminder_number: 2 })], error: null } })
  await rem.runDraftReminders(f.deps)
  assert.deepEqual(f.sent.map((m) => m.idempotencyKey), [`draft-reminder/${SID_A}/1`, `draft-reminder/${SID_B}/2`])
})

test('#1512: a send that failed with an HTTP error is released with its own pair', async () => {
  const f = fake({ send: () => ({ status: 500, error: 'application_error' }) })
  const r = await rem.runDraftReminders(f.deps)
  assert.deepEqual(f.released, [[SID_A, 1]])
  assert.equal(r.sent, 0)
  assert.equal(r.released, 1)
  assert.equal(r.uncertain, 0)
})

test('BR-B2B-077 item 2: a send with no answer (network, timeout) is kept as uncertain, never released, so it never goes twice', async () => {
  const f = fake({
    claim: { data: [row(), row({ submission_id: SID_B, reminder_number: 2 })], error: null },
    send: (_m, i) => (i === 0 ? { status: null } : { status: 500, error: 'application_error' }),
  })
  const r = await rem.runDraftReminders(f.deps)
  assert.deepEqual(f.released, [[SID_B, 2]])
  assert.equal(r.uncertain, 1)
  assert.equal(r.released, 1)
  assert.equal(r.sent, 0)
})

test('#1512: Resend answering that the pair was already sent is kept as sent, never released (no hourly loop)', async () => {
  const f = fake({ send: () => ({ status: 409, error: 'invalid_idempotent_request' }) })
  const r = await rem.runDraftReminders(f.deps)
  assert.deepEqual(f.released, [])
  assert.equal(r.already_sent, 1)
})

test('#1512: a 409 that is not the idempotency one is a failure and is released', async () => {
  const f = fake({ send: () => ({ status: 409, error: 'concurrent_idempotent_requests' }) })
  await rem.runDraftReminders(f.deps)
  assert.deepEqual(f.released, [[SID_A, 1]])
})

test('#1512: a release that fails is counted, and the round goes on', async () => {
  const f = fake({ send: () => ({ status: 429 }), releaseError: true })
  const r = await rem.runDraftReminders(f.deps)
  assert.equal(r.release_failed, 1)
  assert.equal(r.released, 0)
})

test('#1512: past the round budget the rest is handed back without sending', async () => {
  const f = fake({
    claim: { data: [row(), row({ submission_id: SID_B })], error: null },
    clock: [0, 0, rem.ROUND_BUDGET_MS + 1],
  })
  const r = await rem.runDraftReminders(f.deps)
  assert.equal(f.sent.length, 1)
  assert.deepEqual(f.released, [[SID_B, 1]])
  assert.equal(r.sent, 1)
})

test('#1512: a row out of shape is neither sent nor released', async () => {
  const f = fake({ claim: { data: [row({ resume_token: 'short' }), row({ reminder_number: 3 }), row({ email: 'x' }), row({ access: 'other' })], error: null } })
  const r = await rem.runDraftReminders(f.deps)
  assert.equal(f.sent.length, 0)
  assert.deepEqual(f.released, [])
  assert.equal(r.invalid, 4)
})

test('#1512: the claim missing in the database is not_migrated; any other claim error aborts with its code', async () => {
  await assert.rejects(rem.runDraftReminders(fake({ claim: { data: null, error: { code: 'PGRST202' } } }).deps), rem.NotMigratedError)
  await assert.rejects(rem.runDraftReminders(fake({ claim: { data: null, error: { code: '42501' } } }).deps), (e: unknown) => e instanceof rem.ClaimError && (e as { code: string }).code === '42501')
})

test('BR-B2B-077 item 4: the resume link carries the token in t and the campaign UTMs of its number', async () => {
  const f = fake({ claim: { data: [row(), row({ submission_id: SID_B, reminder_number: 2 })], error: null } })
  await rem.runDraftReminders(f.deps)
  for (const [i, n] of [[0, 1], [1, 2]] as const) {
    const url = new URL(rem.resumeUrl(ORIGIN, { resume_token: RESUME, reminder_number: n }))
    assert.equal(url.origin + url.pathname, `${ORIGIN}/continuar`)
    assert.equal(url.searchParams.get('t'), RESUME)
    assert.equal(url.searchParams.get('utm_source'), 'email')
    assert.equal(url.searchParams.get('utm_medium'), 'email')
    assert.equal(url.searchParams.get('utm_campaign'), 'draft_reminder')
    assert.equal(url.searchParams.get('utm_content'), `draft_reminder_${n}`)
    assert.ok(f.sent[i].text.includes(url.toString()), `e-mail ${n} has its link`)
  }
})

test('BR-B2B-077 item 5: a stop link in the body and the RFC 8058 one-click headers on the POST route', async () => {
  const f = fake()
  await rem.runDraftReminders(f.deps)
  const m = f.sent[0]
  assert.ok(m.text.includes(`Não quero mais receber estes lembretes: ${ORIGIN}/parar-lembretes?t=${STOP}`))
  assert.ok(m.html.includes(`${ORIGIN}/parar-lembretes?t=${STOP}`))
  assert.deepEqual(m.headers, {
    'List-Unsubscribe': `<${ORIGIN}/api/portal/reminder-stop?t=${STOP}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  })
})

test('#1512: Resend gets the headers, the Idempotency-Key and the address; the body has no submission id', async () => {
  const calls: { url: string; init: RequestInit }[] = []
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return new Response(JSON.stringify({ id: 'r1' }), { status: 200 })
  }) as unknown as typeof fetch
  const send = rem.resendSender(fetchFn, 're_key', 'Tuggi Locais <news@tuggi.app>')
  const mail = { ...rem.reminderEmail(ORIGIN, row(), 'local'), to: EMAIL, idempotencyKey: `draft-reminder/${SID_A}/1` }
  assert.deepEqual(await send(mail), { status: 200 })
  const h = calls[0].init.headers as Record<string, string>
  assert.equal(calls[0].url, 'https://api.resend.com/emails')
  assert.equal(h['Idempotency-Key'], `draft-reminder/${SID_A}/1`)
  const body = JSON.parse(String(calls[0].init.body))
  assert.deepEqual(body.to, [EMAIL])
  assert.equal(body.from, 'Tuggi Locais <news@tuggi.app>')
  assert.equal(body.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click')
  assert.ok(!JSON.stringify(body).includes(SID_A))
})

test('#1512: the Resend error name comes back; a thrown fetch is status null', async () => {
  const bad = rem.resendSender((async () => new Response(JSON.stringify({ name: 'invalid_idempotent_request' }), { status: 409 })) as unknown as typeof fetch, 'k', 'f')
  assert.deepEqual(await bad({ ...rem.reminderEmail(ORIGIN, row(), null), to: EMAIL, idempotencyKey: 'k' }), { status: 409, error: 'invalid_idempotent_request' })
  const down = rem.resendSender((async () => { throw new Error('x') }) as unknown as typeof fetch, 'k', 'f')
  assert.deepEqual(await down({ ...rem.reminderEmail(ORIGIN, row(), null), to: EMAIL, idempotencyKey: 'k' }), { status: null })
})

test('BR-B2B-077 item 6: the copy of e-mail 1, with the step in the preheader and no validity line', () => {
  const m = rem.reminderEmail(ORIGIN, row(), 'responsavel')
  assert.equal(m.subject, 'Continue o seu cadastro no Tuggi')
  assert.ok(m.html.includes('Você parou nos dados de quem responde pelo local, e o que já preencheu está guardado.'))
  assert.ok(m.text.startsWith('Olá,\n\nvocê começou o seu cadastro no Tuggi, e o botão abaixo leva direto ao passo onde parou.'))
  assert.ok(m.text.includes('Continuar de onde parei: '))
  assert.ok(m.text.includes('Não reconhece este cadastro? Escreva para suporte@tuggi.app.'))
  assert.ok(!/vale por|funciona uma vez|último lembrete/.test(m.text))
})

test('BR-B2B-077 item 6: e-mail 2 by step, and the line that it is the last one', () => {
  const pay = rem.reminderEmail(ORIGIN, row({ reminder_number: 2 }), 'pagamento')
  assert.equal(pay.subject, 'No plano Experiência, você cancela quando quiser')
  // BR-B2B-045 items 5 and 10: with a free-period voucher nothing is paid, and the claim does not carry the voucher.
  assert.ok(!/devolv/.test(pay.text + pay.subject))
  // BR-B2B-077 item 6: no validation deadline.
  const accept = rem.reminderEmail(ORIGIN, row({ reminder_number: 2 }), 'aceite')
  assert.ok(!/dias úteis|prazo/.test(accept.text + accept.subject))
  assert.ok(pay.text.includes('Este é o último lembrete deste cadastro.'))
  assert.ok(pay.text.includes('O que você já preencheu continua guardado'))
  const story = rem.reminderEmail(ORIGIN, row({ reminder_number: 2 }), 'historia')
  assert.equal(story.subject, 'A história do seu local, a gente escreve com você')
})

test('BR-B2B-077 item 6: no e-mail carries a trade name, a price or an urgency', async () => {
  const f = fake({
    claim: { data: [row(), row({ submission_id: SID_B, reminder_number: 2 })], error: null },
    steps: { [SID_A]: { wizardStep: '1', planChoice: null }, [SID_B]: { wizardStep: '6', planChoice: 'map_and_description' } },
  })
  await rem.runDraftReminders(f.deps)
  for (const m of f.sent) {
    assert.ok(!/R\$|desconto|cupom|últimas vagas|acaba/i.test(m.text + m.subject), m.subject)
  }
})

test('#1512: the step name follows the wizard list of the path (paid has pagamento before aceite; no_place has none)', () => {
  assert.equal(rem.stepName({ wizardStep: '6', planChoice: 'map_and_description' }), 'pagamento')
  assert.equal(rem.stepName({ wizardStep: '7', planChoice: 'map_and_description' }), 'aceite')
  assert.equal(rem.stepName({ wizardStep: '6', planChoice: 'map_only' }), 'aceite')
  // #1518: the story comes before the CNPJ and address step (portal `stepsFor`).
  assert.equal(rem.stepName({ wizardStep: '2', planChoice: null }), 'historia')
  assert.equal(rem.stepName({ wizardStep: '3', planChoice: 'map_only' }), 'endereco')
  assert.equal(rem.stepName({ wizardStep: '3', planChoice: 'map_and_description' }), 'endereco')
  assert.equal(rem.stepName({ wizardStep: '3', planChoice: 'no_place' }), null)
  assert.equal(rem.stepName({ wizardStep: 'x', planChoice: 'map_only' }), null)
  assert.equal(rem.stepName({ wizardStep: '9', planChoice: 'map_only' }), null)
  assert.equal(rem.stepName(undefined), null)
})

test('#1512: without the step (read failed, or the path without an address) the e-mail drops {onde} and the map paragraph', async () => {
  const f = fake({ steps: 'fail', claim: { data: [row(), row({ submission_id: SID_B, reminder_number: 2 })], error: null } })
  const r = await rem.runDraftReminders(f.deps)
  assert.equal(r.sent, 2)
  assert.ok(f.sent[0].html.includes('Você continua do passo onde parou, e o que já preencheu está guardado.'))
  assert.ok(!/seu local/.test(f.sent[0].text + f.sent[0].subject))
  assert.ok(!f.sent[0].text.includes('mapa do Tuggi'))
  assert.equal(f.sent[1].subject, 'Continue o seu cadastro no Tuggi')
})

test('#1512: the log carries counts and codes, never an address, a token or a submission id', async () => {
  const f = fake({ send: () => ({ status: 500 }) })
  await rem.runDraftReminders(f.deps)
  const all = f.logs.join('\n')
  for (const secret of [EMAIL, RESUME, STOP, SID_A]) assert.ok(!all.includes(secret), secret)
})

// --- places-portal-draft: `resume` and `reminder_stop` --------------------------------------------

const HEX_A = 'a'.repeat(64)
const HEX_B = 'b'.repeat(64)

function draftDeps(answers: Record<string, { data?: unknown; error?: unknown }>) {
  const calls: { fn: string; args: Record<string, unknown> }[] = []
  const deps = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args })
      const a = answers[fn] ?? {}
      return { data: a.data ?? null, error: a.error ?? null }
    },
  }
  return { deps, calls }
}

test('BR-B2B-077 item 4: resume sends the two hashes to resume_places_draft, a fixed function of the list', async () => {
  const f = draftDeps({ resume_places_draft: { data: [{ submission_id: SID_A, access: 'anonymous', expires_at: '2026-12-20T00:00:00Z' }] } })
  const r = await draft.handle(f.deps, { action: 'resume', token_sha256: HEX_B, resume_sha256: HEX_A }, '')
  assert.equal(r.status, 200)
  assert.deepEqual(r.body, { submission_id: SID_A, access: 'anonymous', expires_at: '2026-12-20T00:00:00Z' })
  assert.deepEqual(f.calls, [{ fn: 'resume_places_draft', args: { p_token_sha256: HEX_A, p_draft_token_sha256: HEX_B } }])
  assert.ok(draft.DRAFT_RPCS.includes('resume_places_draft'))
  assert.ok(draft.DRAFT_RPCS.includes('unsubscribe_places_draft_reminders'))
})

test('#1512: resume refuses a hash out of shape before the database', async () => {
  const f = draftDeps({})
  assert.equal((await draft.handle(f.deps, { action: 'resume', token_sha256: HEX_B, resume_sha256: 'A'.repeat(64) }, '')).status, 400)
  assert.equal((await draft.handle(f.deps, { action: 'resume', resume_sha256: HEX_A }, '')).status, 400)
  assert.equal(f.calls.length, 0)
})

test('#1512: resume refusals keep the TGP10 DETAIL and map TGP01 to not_found; missing function is not_migrated', async () => {
  for (const [code, details, status, body] of [
    ['TGP10', 'resume_used', 409, { error: 'conflict', detail: 'resume_used' }],
    ['TGP10', 'resume_expired', 409, { error: 'conflict', detail: 'resume_expired' }],
    ['TGP10', 'draft_submitted', 409, { error: 'conflict', detail: 'draft_submitted' }],
    ['TGP01', 'email_changed', 404, { error: 'not_found' }],
    ['TGP22', 'token', 422, { error: 'invalid', field: 'token' }],
    ['PGRST202', '', 409, { error: 'not_migrated' }],
  ] as const) {
    const f = draftDeps({ resume_places_draft: { error: { code, details } } })
    const r = await draft.handle(f.deps, { action: 'resume', token_sha256: HEX_B, resume_sha256: HEX_A }, '')
    assert.equal(r.status, status, `${code} ${details}`)
    assert.deepEqual(r.body, body)
  }
})

test('BR-B2B-077 item 5: reminder_stop needs no cookie token, true is stopped, false is not_found', async () => {
  const yes = draftDeps({ unsubscribe_places_draft_reminders: { data: true } })
  const r = await draft.handle(yes.deps, { action: 'reminder_stop', stop_sha256: HEX_A }, '')
  assert.deepEqual([r.status, r.body], [200, { stopped: true }])
  assert.deepEqual(yes.calls, [{ fn: 'unsubscribe_places_draft_reminders', args: { p_token_sha256: HEX_A } }])
  const no = draftDeps({ unsubscribe_places_draft_reminders: { data: false } })
  assert.equal((await draft.handle(no.deps, { action: 'reminder_stop', stop_sha256: HEX_A }, '')).status, 404)
  const bad = draftDeps({})
  assert.equal((await draft.handle(bad.deps, { action: 'reminder_stop', stop_sha256: 'x' }, '')).status, 400)
  assert.equal(bad.calls.length, 0)
})

test('#1512 contract: the masked refusal of get_terms and submit reaches the Worker as 409 conflict, detail masked', () => {
  assert.deepEqual(draft.rpcFailure({ code: 'TGP10', details: 'masked' }), { status: 409, body: { error: 'conflict', detail: 'masked' } })
})
