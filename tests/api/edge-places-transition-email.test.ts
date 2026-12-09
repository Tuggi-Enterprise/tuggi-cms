/**
 * #813 — the client's e-mails at the portal's transitions (BR-B2B-049 item 10, BR-B2B-050 items 1
 * and 3): approval (kit ready), "no ar", and the single kit reminder. Trigger, recipient (the
 * acceptance e-mail), and that none of them goes twice.
 *
 * `_shared/places-transition-email.ts` runs here under Node with every side effect injected; Deno
 * source loaded through a path built at run time (a static `.ts` import fails the repo's `tsc`).
 *
 * Run with: npm run test:api
 */

import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = resolve(import.meta.dirname, '../..')
const FUNCTIONS = resolve(ROOT, 'supabase/functions')

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let mod: any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let notify: any

before(async () => {
  mod = await import(pathToFileURL(resolve(FUNCTIONS, '_shared/places-transition-email.ts')).href)
  notify = await import(pathToFileURL(resolve(ROOT, 'lib/services/portal-transition-email.ts')).href)
})

const SID = '11111111-2222-4333-8444-555555555555'
const SID2 = '22222222-2222-4333-8444-555555555555'
const ORIGIN = 'https://places.tuggi.app'
const NOW = new Date('2026-10-10T12:00:00Z')
const DAY = 24 * 3600 * 1000
const DRAWN = 'RHJhd25CeVRoZUZ1bmN0aW9uLW5vdC10aGUtV29ya2V'
const NIL = '00000000-0000-0000-0000-000000000000'

type Mail = { to: string; subject: string; html: string; text: string; fromName?: string }
type Row = { submissionId: string; email: string | null; plan: string | null; published: boolean; approvedAt: string | null }

function fake(o: {
  target?: unknown
  claim?: { data?: unknown; error?: unknown }
  rows?: Row[]
  goLive?: (id: string) => unknown
  record?: (id: string, kind: string) => { data: unknown; error: unknown }
  sendOk?: boolean | (() => boolean)
  firstCharges?: unknown[] | (() => never)
  sent?: string[]
  now?: Date
} = {}) {
  const mails: Mail[] = []
  const alerts: string[] = []
  const live: string[] = []
  const records: string[] = []
  const deps = {
    auth: { ensureUser: async () => true, magicLink: async () => ({ tokenHash: 'c'.repeat(56), type: 'magiclink' }) },
    sendEmail: async (to: string, subject: string, html: string, text: string, fromName?: string) => {
      mails.push({ to, subject, html, text, fromName })
      return typeof o.sendOk === 'function' ? o.sendOk() : (o.sendOk ?? true)
    },
    sha256Hex: async (s: string) => `sha(${s})`,
    randomToken: () => DRAWN,
    origin: ORIGIN,
    issueClaim: async () => o.claim ?? { data: null, error: { code: 'TGP10', details: 'draft_claimed' } },
    target: async () => (o.target === undefined ? { submissionId: SID, status: 'approved', email: 'dono@local.com', plan: 'map_only' } : o.target),
    approvedRows: async () => o.rows ?? [],
    goLive: async (id: string) => {
      live.push(id)
      return o.goLive ? o.goLive(id) : null
    },
    recordNotice: async (id: string, kind: string) => {
      records.push(`${id}:${kind}`)
      if (o.record) return o.record(id, kind)
      // The kind probe of #1502: a submission that does not exist fails on the foreign key.
      if (id === NIL) return { data: null, error: { code: '23503' } }
      return { data: true, error: null }
    },
    firstChargeRows: async () => (typeof o.firstCharges === 'function' ? o.firstCharges() : (o.firstCharges ?? [])),
    noticesSent: async (ids: string[], kind: string) => new Set((o.sent ?? []).filter((x) => ids.includes(x) && kind === 'first_charge_notice')),
    alert: async (what: string) => {
      alerts.push(what)
    },
    now: () => o.now ?? NOW,
  }
  return { deps, mails, alerts, live, records }
}

// ─── approval ──────────────────────────────────────────────────────────────────────────────────

test('BR-B2B-049 item 10: approval of an owned submission mails the acceptance e-mail with the plain /status link', async () => {
  const f = fake()
  assert.equal(await mod.notifyApproved(f.deps, SID), 'sent')
  assert.equal(f.mails.length, 1)
  assert.equal(f.mails[0].to, 'dono@local.com')
  assert.equal(f.mails[0].subject, 'Seu local foi aprovado no Tuggi')
  assert.equal(f.mails[0].fromName, 'Tuggi Locais')
  assert.match(f.mails[0].text, /Baixar o kit: https:\/\/places\.tuggi\.app\/status/)
  assert.match(f.mails[0].text, /kit de ativação já está liberado/)
})

test('#813: approval of an ownerless submission (cookie flow) carries the claim link, so that session reaches /status', async () => {
  const f = fake({ claim: { data: [{ email: 'dono@local.com', expires_at: 'x' }], error: null } })
  assert.equal(await mod.notifyApproved(f.deps, SID), 'sent')
  assert.equal(f.mails.length, 1, 'one e-mail, not the access one plus the approval one')
  assert.equal(f.mails[0].subject, 'Seu local foi aprovado no Tuggi')
  assert.match(f.mails[0].text, new RegExp(`/entrar\\?th=c+&tt=magiclink&c=${DRAWN}`))
  assert.match(f.mails[0].text, /vale por 1 hora/)
})

test('#813: a claim that cannot be issued (quota) still sends the approval, with the plain link', async () => {
  const f = fake({ claim: { data: null, error: { code: 'TGP29' } } })
  assert.equal(await mod.notifyApproved(f.deps, SID), 'sent')
  assert.equal(f.mails.length, 1)
  assert.match(f.mails[0].text, /\/status/)
})

test('#813: nothing is sent for a submission that is not approved, or does not exist', async () => {
  const notApproved = fake({ target: { submissionId: SID, status: 'in_review', email: 'a@b.co', plan: null } })
  assert.equal(await mod.notifyApproved(notApproved.deps, SID), 'not_approved')
  const missing = fake({ target: null })
  assert.equal(await mod.notifyApproved(missing.deps, SID), 'not_found')
  assert.equal(notApproved.mails.length + missing.mails.length, 0)
})

test('BR-B2B-050 item 3: the free plan never promises a story; the paid says the story comes next', async () => {
  const free = mod.approvedEmail('map_only', false)(`${ORIGIN}/status`, ORIGIN)
  const paid = mod.approvedEmail('map_and_description', false)(`${ORIGIN}/status`, ORIGIN)
  assert.doesNotMatch(free.text, /história/i)
  assert.match(paid.text, /história do seu local/)
})

test('#813: no transition e-mail carries data of the submission, nor "sem multa"/"sem custo" (BR-B2B-045 item 10)', () => {
  const all = [
    mod.approvedEmail('map_and_description', true)('u', ORIGIN),
    mod.liveEmail('map_and_description')('u', ORIGIN),
    mod.liveEmail('map_only')('u', ORIGIN),
    mod.kitReminderEmail()('u', ORIGIN),
  ]
  for (const m of all) {
    assert.doesNotMatch(m.text, /sem multa|sem custo|cancele/i)
    assert.doesNotMatch(m.text, /CPF|CNPJ|R\$/)
  }
})

test('parseNotify accepts only {event: approved | live, submission_id: uuid}', () => {
  assert.deepEqual(mod.parseNotify({ event: 'approved', submission_id: SID }), { event: 'approved', submissionId: SID })
  assert.deepEqual(mod.parseNotify({ event: 'live', submission_id: SID }), { event: 'live', submissionId: SID })
  assert.equal(mod.parseNotify({ event: 'rejected', submission_id: SID }), null)
  assert.equal(mod.parseNotify({ event: 'approved', submission_id: 'x' }), null)
  assert.equal(mod.parseNotify(null), null)
})

// ─── no ar ─────────────────────────────────────────────────────────────────────────────────────

test('BR-B2B-049 item 8: a published POI moves the submission to live (system) and THEN mails "no ar" with both stores', async () => {
  const f = fake({ rows: [{ submissionId: SID, email: 'dono@local.com', plan: 'map_and_description', published: true, approvedAt: NOW.toISOString() }] })
  const out = await mod.runTransitionEmails(f.deps)
  assert.equal(out.live, 1)
  assert.deepEqual(f.live, [SID])
  assert.equal(f.mails.length, 1)
  assert.equal(f.mails[0].to, 'dono@local.com')
  assert.equal(f.mails[0].subject, 'A história do seu local está no ar no Tuggi')
  assert.ok(f.mails[0].text.includes(mod.APP_STORE_URL))
  assert.ok(f.mails[0].text.includes(mod.PLAY_STORE_URL))
  assert.match(f.mails[0].text, /kit/)
})

test('#813: "no ar" never goes twice — a second sweep finds the transition refused (TGP10) and sends nothing, without alert', async () => {
  const row = { submissionId: SID, email: 'dono@local.com', plan: 'map_only', published: true, approvedAt: NOW.toISOString() }
  const f = fake({ rows: [row], goLive: () => ({ code: 'TGP10' }) })
  const out = await mod.runTransitionEmails(f.deps)
  assert.equal(out.live, 0)
  assert.equal(f.mails.length, 0)
  assert.deepEqual(f.alerts, [])
})

test('#813: an unpublished approved place is not moved to live', async () => {
  const f = fake({ rows: [{ submissionId: SID, email: 'a@b.co', plan: 'map_only', published: false, approvedAt: NOW.toISOString() }] })
  await mod.runTransitionEmails(f.deps)
  assert.deepEqual(f.live, [])
})

test('BR-B2B-049 item 8 (#906): the sweep reconciles a place published long ago and leaves an unpublished one approved', async () => {
  const old = new Date(NOW.getTime() - 20 * DAY).toISOString()
  const f = fake({
    rows: [
      { submissionId: SID, email: 'antigo@local.com', plan: 'map_only', published: true, approvedAt: old },
      { submissionId: SID2, email: 'sem-contorno@local.com', plan: 'map_and_description', published: false, approvedAt: old },
    ],
  })
  const out = await mod.runTransitionEmails(f.deps)
  assert.deepEqual(f.live, [SID])
  assert.equal(out.live, 1)
  assert.deepEqual(f.mails.filter((m) => m.to === 'antigo@local.com').map((m) => m.subject), ['Seu local está no mapa do Tuggi'])
  // the unpublished one only gets the kit reminder, never "no ar"
  assert.deepEqual(f.mails.filter((m) => m.to === 'sem-contorno@local.com').map((m) => m.subject), ['Já imprimiu o kit do seu local?'])
})

test('BR-B2B-049 item 10 (#906): "no ar" at the act goes only to a submission already in live', async () => {
  const isLive = fake({ target: { submissionId: SID, status: 'live', email: 'dono@local.com', plan: 'map_only' } })
  assert.equal(await mod.notifyLive(isLive.deps, SID), 'sent')
  assert.equal(isLive.mails.length, 1)
  assert.equal(isLive.mails[0].to, 'dono@local.com')
  assert.ok(isLive.mails[0].text.includes(mod.APP_STORE_URL))
  assert.deepEqual(isLive.live, [], 'notifyLive never moves the submission itself')

  const stillApproved = fake()
  assert.equal(await mod.notifyLive(stillApproved.deps, SID), 'not_live')
  assert.equal(await mod.notifyLive(fake({ target: null }).deps, SID), 'not_found')
  assert.equal(stillApproved.mails.length, 0)
})

// ─── kit reminder ──────────────────────────────────────────────────────────────────────────────

test('#813: the kit reminder goes 3 days after the approval, recorded before it is sent', async () => {
  const f = fake({
    rows: [
      { submissionId: SID, email: 'dono@local.com', plan: 'map_only', published: false, approvedAt: new Date(NOW.getTime() - 3 * DAY - 1000).toISOString() },
      { submissionId: SID2, email: 'outro@local.com', plan: 'map_only', published: false, approvedAt: new Date(NOW.getTime() - 2 * DAY).toISOString() },
    ],
  })
  const out = await mod.runTransitionEmails(f.deps)
  assert.equal(out.kit_reminder, 1)
  assert.deepEqual(f.records, [`${SID}:kit_reminder`])
  assert.equal(f.mails.length, 1)
  assert.equal(f.mails[0].to, 'dono@local.com')
  assert.equal(f.mails[0].subject, 'Já imprimiu o kit do seu local?')
})

test('#813: the kit reminder never goes twice — an already recorded notice sends nothing', async () => {
  const f = fake({
    rows: [{ submissionId: SID, email: 'dono@local.com', plan: 'map_only', published: false, approvedAt: new Date(NOW.getTime() - 5 * DAY).toISOString() }],
    record: () => ({ data: false, error: null }),
  })
  const out = await mod.runTransitionEmails(f.deps)
  assert.equal(out.kit_reminder, 0)
  assert.equal(f.mails.length, 0)
})

test('#813: a place that went live gets the "no ar" e-mail and no kit reminder', async () => {
  const f = fake({ rows: [{ submissionId: SID, email: 'dono@local.com', plan: 'map_only', published: true, approvedAt: new Date(NOW.getTime() - 5 * DAY).toISOString() }] })
  await mod.runTransitionEmails(f.deps)
  assert.deepEqual(f.records, [])
  assert.deepEqual(f.mails.map((m) => m.subject), ['Seu local está no mapa do Tuggi'])
})

test('#813: before the notice function exists (PGRST202) nothing is sent and nothing alerts', async () => {
  const f = fake({
    rows: [{ submissionId: SID, email: 'dono@local.com', plan: 'map_only', published: false, approvedAt: new Date(NOW.getTime() - 5 * DAY).toISOString() }],
    record: () => ({ data: null, error: { code: 'PGRST202' } }),
  })
  const out = await mod.runTransitionEmails(f.deps)
  assert.equal(out.kit_reminder, 'not_migrated')
  assert.equal(f.mails.length, 0)
  assert.deepEqual(f.alerts, [])
})

// ─── CMS side ──────────────────────────────────────────────────────────────────────────────────

test('#813: notifyPortalApproval calls places-portal-notify with the operator token and the submission', async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
  const seen: { url: string; init: RequestInit }[] = []
  const ok = await notify.notifyPortalApproval('jwt-1', SID, (async (url: string, init: RequestInit) => {
    seen.push({ url, init })
    return new Response('{}', { status: 200 })
  }) as unknown as typeof fetch)
  assert.equal(ok, true)
  assert.equal(seen[0].url, 'https://proj.supabase.co/functions/v1/places-portal-notify')
  assert.equal((seen[0].init.headers as Record<string, string>).Authorization, 'Bearer jwt-1')
  assert.deepEqual(JSON.parse(String(seen[0].init.body)), { event: 'approved', submission_id: SID })
  assert.equal(await notify.notifyPortalApproval(null, SID), false)
})

test('#906: notifyPortalLive calls places-portal-notify with event live', async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
  const seen: { url: string; init: RequestInit }[] = []
  const ok = await notify.notifyPortalLive('jwt-2', SID, (async (url: string, init: RequestInit) => {
    seen.push({ url, init })
    return new Response('{}', { status: 200 })
  }) as unknown as typeof fetch)
  assert.equal(ok, true)
  assert.equal(seen[0].url, 'https://proj.supabase.co/functions/v1/places-portal-notify')
  assert.deepEqual(JSON.parse(String(seen[0].init.body)), { event: 'live', submission_id: SID })
})

test('#906: places-portal-notify routes event live to notifyLive', () => {
  const src = readFileSync(resolve(FUNCTIONS, 'places-portal-notify/index.ts'), 'utf8')
  assert.match(src, /parsed\.event === 'live'\s*\? await notifyLive\(deps, parsed\.submissionId\)/)
})

test('#813: the decision route asks for the e-mail only on approve, after the transition', () => {
  const src = readFileSync(resolve(ROOT, 'app/api/admin/partnerships/validation/[submissionId]/route.ts'), 'utf8')
  const call = src.indexOf('notifyPortalApproval(data.session')
  assert.ok(call > 0)
  assert.ok(src.indexOf('await approvePortalSubmission(') < call)
  assert.match(src.slice(call - 200, call), /decision\.action === 'approve'/)
})

test('#813: the daily sweep runs the transition e-mails', () => {
  const src = readFileSync(resolve(FUNCTIONS, 'places-payment-sweep/index.ts'), 'utf8')
  assert.match(src, /runTransitionEmails\(transitionDeps\(\)\)/)
})

// ─── partner without a place (#936, contract §8.6) ─────────────────────────────────────────────

const GUIDE = { submissionId: SID, status: 'live', email: 'guia@exemplo.com', plan: 'no_place', category: 'tour_guide' }
const TRANSFER = { submissionId: SID, status: 'approved', email: 'transfer@exemplo.com', plan: 'no_place', category: 'transfer' }
const PLACE_WORDS = /seu local|mapa|kit|adesivo|display|história/i

/** #936, operator's ask: the QR is also in the app — the line and the two store links, in text and HTML. */
function assertAppLine(mail: { text: string; html: string }) {
  assert.match(mail.text, /Baixe o Tuggi e entre com este e-mail para ver o seu QR Code também no app\./)
  for (const url of ['https://apps.apple.com/app/tuggi-drive/id6744379818', 'https://play.google.com/store/apps/details?id=com.tuggidrive.app']) {
    assert.ok(mail.text.includes(url), url)
    assert.ok(mail.html.includes(url), url)
  }
}

test('BR-B2B-064 items 10 and 14: the guide, already live at approval, gets "Seu perfil de guia está no Tuggi" and nothing about a place or a kit', async () => {
  const f = fake({ target: GUIDE })
  assert.equal(await mod.notifyApproved(f.deps, SID), 'sent')
  assert.equal(f.mails.length, 1)
  assert.equal(f.mails[0].to, 'guia@exemplo.com')
  assert.equal(f.mails[0].subject, 'Seu perfil de guia está no Tuggi')
  assert.match(f.mails[0].text, /perto das cidades onde você atua/)
  assert.match(f.mails[0].text, /QR Code/)
  assert.match(f.mails[0].text, /tirá-lo do app/)
  assertAppLine(f.mails[0])
  assert.doesNotMatch(f.mails[0].text, PLACE_WORDS)
  // item 14: never the radius, a count, a position or "forever".
  assert.doesNotMatch(f.mails[0].text, /\bkm\b|para sempre|gratuit|turistas por|posição|—/i)
})

test('BR-B2B-065 items 2 and 4: the transfer without an address gets "Seu cadastro foi aprovado no Tuggi" with the QR and the code, and no listing', async () => {
  const f = fake({ target: TRANSFER })
  assert.equal(await mod.notifyApproved(f.deps, SID), 'sent')
  assert.equal(f.mails[0].subject, 'Seu cadastro foi aprovado no Tuggi')
  assert.match(f.mails[0].text, /QR Code e o seu código para indicar o Tuggi aos seus passageiros/)
  assertAppLine(f.mails[0])
  assert.doesNotMatch(f.mails[0].text, PLACE_WORDS)
  assert.doesNotMatch(f.mails[0].text, /aparece no app|—/)
})

test('BR-B2B-064, BR-B2B-065: a place in live is still not "approved" for the approval e-mail; only no_place is', async () => {
  const place = fake({ target: { submissionId: SID, status: 'live', email: 'dono@local.com', plan: 'map_only', category: 'restaurant' } })
  assert.equal(await mod.notifyApproved(place.deps, SID), 'not_approved')
  assert.equal(place.mails.length, 0)
})

test('BR-B2B-064, BR-B2B-065: "no ar" never goes to no_place, at the act or in the sweep', async () => {
  const f = fake({ target: GUIDE })
  assert.equal(await mod.notifyLive(f.deps, SID), 'no_place')
  assert.equal(f.mails.length, 0)

  const sweep = fake({ rows: [{ submissionId: SID, email: 'guia@exemplo.com', plan: 'no_place', published: true, approvedAt: null }] })
  const out = await mod.runTransitionEmails(sweep.deps)
  assert.equal(out.live, 0)
  assert.deepEqual(sweep.live, [])
  assert.equal(sweep.mails.length, 0)
})

test('BR-B2B-064, BR-B2B-065: the kit reminder never goes to no_place, however long it stays approved', async () => {
  const old = new Date(NOW.getTime() - 30 * DAY).toISOString()
  const f = fake({
    rows: [
      { submissionId: SID, email: 'transfer@exemplo.com', plan: 'no_place', published: false, approvedAt: old },
      { submissionId: SID2, email: 'dono@local.com', plan: 'map_only', published: false, approvedAt: old },
    ],
  })
  const out = await mod.runTransitionEmails(f.deps)
  assert.equal(out.kit_reminder, 1)
  assert.deepEqual(f.records, [`${SID2}:kit_reminder`])
  assert.deepEqual(f.mails.map((m) => m.to), ['dono@local.com'])
})

// ─── first charge notice (#1502, BR-B2B-046 item 11) ───────────────────────────────────────────

/** A free-until acceptance as `place_first_charge_schedule()` + the runtime give it. 31415: not the list price, so nothing is hardcoded. */
const CHARGE = {
  submissionId: SID,
  status: 'live',
  email: 'dono@local.com',
  placeName: 'Pousada do Farol',
  voucherCode: 'RESERVEON',
  paymentMethod: 'credit_card',
  freeUntil: '2027-02-10',
  firstChargeOn: '2027-02-11',
  amountCents: 31415,
}
/** Noon in São Paulo of a `YYYY-MM-DD`. */
const spNoon = (day: string) => new Date(`${day}T15:00:00Z`)
const NOTICE_SUBJECT = 'O seu local continua no Tuggi com o Experiência'

test('BR-B2B-046 item 11.2: the notice goes on first_charge_on - 7 days (São Paulo), recorded after the send, not the day before', async () => {
  // 2027-02-04 02:00 UTC is still 2027-02-03 in São Paulo: one day early.
  const early = fake({ firstCharges: [CHARGE], now: new Date('2027-02-04T02:00:00Z') })
  assert.equal(await mod.runFirstChargeNotices(early.deps), 0)
  assert.equal(early.mails.length, 0)

  const f = fake({ firstCharges: [CHARGE], now: new Date('2027-02-04T03:30:00Z') })
  assert.equal(await mod.runFirstChargeNotices(f.deps), 1)
  assert.deepEqual(f.mails.map((m) => [m.to, m.subject]), [['dono@local.com', NOTICE_SUBJECT]])
  assert.deepEqual(f.records, [`${NIL}:first_charge_notice`, `${SID}:first_charge_notice`], 'probe, then the record after the send')
  assert.deepEqual(f.alerts, [])
})

test('BR-B2B-046 item 11.6: a recorded notice never goes again, not even when first_charge_on moved', async () => {
  for (const day of ['2027-02-05', '2027-02-10']) {
    const f = fake({ firstCharges: [CHARGE], sent: [SID], now: spNoon(day) })
    assert.equal(await mod.runFirstChargeNotices(f.deps), 0)
    assert.equal(f.mails.length, 0)
    assert.deepEqual(f.records, [])
  }
  const moved = fake({ firstCharges: [{ ...CHARGE, status: 'in_review', firstChargeOn: '2027-02-20' }], sent: [SID], now: spNoon('2027-02-15') })
  assert.equal(await mod.runFirstChargeNotices(moved.deps), 0)
  assert.equal(moved.mails.length, 0)
})

test('BR-B2B-046 item 11.2: an acceptance that qualifies less than 7 days before the charge gets the notice the first day it qualifies', async () => {
  const f = fake({ firstCharges: [{ ...CHARGE, status: 'in_review' }], now: spNoon('2027-02-08') })
  assert.equal(await mod.runFirstChargeNotices(f.deps), 1)
  assert.equal(f.mails[0].subject, NOTICE_SUBJECT)
  const eve = fake({ firstCharges: [CHARGE], now: spNoon('2027-02-10') })
  assert.equal(await mod.runFirstChargeNotices(eve.deps), 1, 'the eve is the last day')
})

test('BR-B2B-046 items 11.2 and 11.8: on the charge day the notice no longer goes; its absence alerts the operator', async () => {
  const f = fake({ firstCharges: [CHARGE], now: spNoon('2027-02-11') })
  assert.equal(await mod.runFirstChargeNotices(f.deps), 0)
  assert.equal(f.mails.length, 0)
  assert.deepEqual(f.alerts, ['first_charge_notice_missing'])
})

test('BR-B2B-046 item 11.1: no notice to a submission still awaiting payment or rejected; canceled and charged ones never reach the list', async () => {
  for (const status of ['awaiting_payment', 'rejected', 'draft']) {
    const f = fake({ firstCharges: [{ ...CHARGE, status }], now: spNoon('2027-02-05') })
    assert.equal(await mod.runFirstChargeNotices(f.deps), 0, status)
    assert.equal(f.mails.length, 0, status)
  }
  // Canceled (`canceled_at`, `renews`), charged (`paid_at`) and rejected are dropped by the database list.
  const src = readFileSync(resolve(FUNCTIONS, '_shared/places-transition-email-runtime.ts'), 'utf8')
  assert.match(src, /rpc\('place_first_charge_schedule', \{\}\)/)
})

test('BR-B2B-046 item 11.6: a provider failure records nothing and the next sweep sends it; failing on the eve alerts the operator', async () => {
  const failed = fake({ firstCharges: [CHARGE], sendOk: false, now: spNoon('2027-02-06') })
  assert.equal(await mod.runFirstChargeNotices(failed.deps), 0)
  assert.deepEqual(failed.records, [`${NIL}:first_charge_notice`], 'only the probe, no record')
  assert.deepEqual(failed.alerts, ['sweep_first_charge_notice_email_failed'])

  const next = fake({ firstCharges: [CHARGE], now: spNoon('2027-02-07') })
  assert.equal(await mod.runFirstChargeNotices(next.deps), 1)
  assert.deepEqual(next.records, [`${NIL}:first_charge_notice`, `${SID}:first_charge_notice`])

  const eve = fake({ firstCharges: [CHARGE], sendOk: false, now: spNoon('2027-02-10') })
  await mod.runFirstChargeNotices(eve.deps)
  assert.deepEqual(eve.alerts, ['first_charge_notice_missing'])
})

test('BR-B2B-046 item 11.6: before the database accepts the notice kind (23514), nothing is sent, so nothing can repeat', async () => {
  const f = fake({
    firstCharges: [CHARGE],
    now: spNoon('2027-02-05'),
    record: () => ({ data: null, error: { code: '23514' } }),
  })
  assert.equal(await mod.runFirstChargeNotices(f.deps), 'not_migrated')
  assert.equal(f.mails.length, 0)
  assert.deepEqual(f.alerts, [])
})

test('BR-B2B-046 item 11: a read failure of the list alerts and sends nothing; the sweep reports the notice next to the other e-mails', async () => {
  const f = fake({
    firstCharges: () => {
      throw new Error('first charge schedule 500')
    },
    now: spNoon('2027-02-05'),
  })
  assert.equal(await mod.runFirstChargeNotices(f.deps), 'db_error')
  assert.deepEqual(f.alerts, ['sweep_first_charge_notice_read_failed'])

  const sweep = fake({ firstCharges: [CHARGE], now: spNoon('2027-02-05') })
  const out = await mod.runTransitionEmails(sweep.deps)
  assert.equal(out.first_charge_notice, 1)
  assert.equal(out.kit_reminder, 0)
})

test('BR-B2B-046 item 11.4: the notice carries the server amount, the dd/mm/yyyy date, the place, the card, the recurrence and the cancel link', async () => {
  const f = fake({ firstCharges: [CHARGE], now: spNoon('2027-02-05') })
  await mod.runFirstChargeNotices(f.deps)
  const m = f.mails[0]
  assert.match(m.text, /a história do seu local, Pousada do Farol, está no app do Tuggi/)
  assert.match(m.text, /Com o voucher RESERVEON, o Experiência é grátis até 10\/02\/2027\./)
  assert.match(m.text, /A 1ª mensalidade, de R\$ 314,15, é cobrada em 11\/02\/2027 no cartão que você cadastrou, e depois todo mês, pelo mesmo valor, sem fidelidade\./)
  assert.match(m.text, /Ver o meu plano: https:\/\/places\.tuggi\.app\/status\/plano\n/)
  assert.match(m.text, /Cancelar o plano: https:\/\/places\.tuggi\.app\/status\/cobrancas#cancelar/)
  assert.ok(m.html.includes('href="https://places.tuggi.app/status/cobrancas#cancelar"'))
  assert.match(m.text, /Cancele quando quiser pelo portal, sem multa\./)
  assert.match(m.html, /A 1ª mensalidade, de R\$ 314,15, é cobrada em 11\/02\/2027 no cartão cadastrado\./, 'preheader')
  assert.doesNotMatch(m.text, /não estiver aprovado até/, 'a live place has no 11.3 condition')
  assert.doesNotMatch(m.text, /R\$ 250/)
})

test('BR-B2B-046 item 11.5: the notice is not the cancellation flow: no "cancel before and pay nothing", no deadline, no offer', async () => {
  for (const status of ['in_review', 'changes_requested', 'approved', 'live']) {
    const m = mod.firstChargeNoticeEmail({ ...CHARGE, status })('u', ORIGIN)
    assert.doesNotMatch(m.text, /nada é cobrado|não pague|sem pagar|cancele antes|cancele até|antes de 11\/02/i, status)
    assert.doesNotMatch(m.text, /CPF|CNPJ|\d{4} \d{4}|final \d{4}/, status)
  }
})

test('BR-B2B-046 item 11.3: a place not approved yet is told that the first fee is charged on the date if approved before it, else within 2 days after the approval, never before (BR-B2B-045 item 5)', () => {
  for (const status of ['in_review', 'changes_requested']) {
    const m = mod.firstChargeNoticeEmail({ ...CHARGE, status })('u', ORIGIN)
    assert.match(m.text, /o cadastro do seu local, Pousada do Farol, está em análise no Tuggi\./)
    assert.match(m.text, /é cobrada em 11\/02\/2027 no cartão que você cadastrou se o seu local for aprovado antes dessa data\. Se a aprovação sair depois, a cobrança vem em até 2 dias depois dela, nunca antes\. Daí em diante, todo mês, pelo mesmo valor, sem fidelidade\./)
    assert.match(m.html, /só é cobrada com o local aprovado, a partir de 11\/02\/2027\./, 'preheader')
    assert.doesNotMatch(m.text, /no dia da aprovação/)
  }
  const approved = mod.firstChargeNoticeEmail({ ...CHARGE, status: 'approved' })('u', ORIGIN)
  assert.match(approved.text, /o seu local, Pousada do Farol, foi aprovado no Tuggi/)
  assert.doesNotMatch(approved.text, /não estiver aprovado até/)
  const noName = mod.firstChargeNoticeEmail({ ...CHARGE, placeName: null })('u', ORIGIN)
  assert.match(noName.text, /a história do seu local está no app/)
})

test('BR-B2B-046 item 11.3: the approval of a place approved after the free-until date says the first fee, with the amount, is charged within 2 days (BR-B2B-045 item 5)', async () => {
  const target = { submissionId: SID, status: 'approved', email: 'dono@local.com', plan: 'map_and_description', category: null }
  const f = fake({ target, firstCharges: [{ ...CHARGE, status: 'approved', firstChargeOn: '2027-02-15' }], now: spNoon('2027-02-15') })
  assert.equal(await mod.notifyApproved(f.deps, SID), 'sent')
  const m = f.mails[0]
  assert.equal(m.subject, 'Seu local foi aprovado no Tuggi')
  assert.match(m.text, /A 1ª mensalidade do Experiência, de R\$ 314,15, é cobrada em até 2 dias, no cartão que você cadastrou, e depois todo mês, pelo mesmo valor, sem fidelidade\./)
  assert.match(m.text, /Cancele quando quiser pelo portal, sem multa\./)
  assert.match(m.text, /Cancelar o plano: https:\/\/places\.tuggi\.app\/status\/cobrancas#cancelar/)

  // Approved before the free-until date: the charge is not today, the approval says nothing of it.
  const early = fake({ target, firstCharges: [{ ...CHARGE, status: 'approved' }], now: spNoon('2027-01-20') })
  await mod.notifyApproved(early.deps, SID)
  assert.doesNotMatch(early.mails[0].text, /R\$|mensalidade|cancele/)
})

test('BR-B2B-046 item 11.3: a failed read of the schedule does not hold the approval e-mail; it goes without the line and alerts', async () => {
  const f = fake({
    target: { submissionId: SID, status: 'approved', email: 'dono@local.com', plan: 'map_and_description', category: null },
    firstCharges: () => {
      throw new Error('first charge schedule 500')
    },
  })
  assert.equal(await mod.notifyApproved(f.deps, SID), 'sent')
  assert.doesNotMatch(f.mails[0].text, /R\$/)
  assert.deepEqual(f.alerts, ['approval_first_charge_read_failed'])
})
