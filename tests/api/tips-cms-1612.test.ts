/**
 * #1612 (W4 of #1607): the rules the CMS screens of the tips packages apply, on the UI types (`lib/tips/tips.ts`).
 * Run: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --experimental-test-module-mocks --test tests/api/tips-cms-1612.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  alertsOf,
  approvalSummary,
  eventPosterPath,
  tuggiOfferProblem,
  type NewTuggiOffer,
  canApprovePackage,
  categoryOf,
  destinationOf,
  eventEndProblem,
  isOfferAlone,
  offerPromisesAccess,
  whatsappHref,
  type CreatorEvent,
  type ReviewTip,
} from '../../lib/tips/tips'

const tip = (over: Partial<ReviewTip>): ReviewTip => ({
  id: 't', anchor: 'new_place', name: 'Praia', text: 'x', photoUrls: [], alreadyPoi: false, event: null, offer: null, photoFlagged: false, ...over,
})
const event: CreatorEvent = {
  name: 'Festival de Verão', photoUrl: null, startsAt: '2027-01-14T20:00:00-03:00', endsAt: '2027-01-16T23:00:00-03:00', isFree: false,
  priceMin: 50, priceMax: 120, currency: 'BRL', ticketUrl: 'https://tickets.test/x', whatsapp: '+5522999990000',
  host: { kind: 'new', latitude: -22.7, longitude: -41.9 }, similarEventName: null, similarEvents: [], decision: { linkVenue: true, existingEventId: null },
}
const offer = { title: '10% no passeio', seal: 'paid_partnership' as const, owner: '@ana', contact: { code: null, link: null, phone: null, whatsapp: null } }

test('BR-ROTA-014 item 6 (#1612): the category comes from the anchor, and the offer wins over the others', () => {
  assert.equal(categoryOf(tip({ anchor: 'catalog_point' })), 'places')
  assert.equal(categoryOf(tip({ anchor: 'new_place' })), 'places')
  assert.equal(categoryOf(tip({ anchor: 'event', event })), 'events')
  assert.equal(categoryOf(tip({ anchor: 'city', name: 'Internet' })), 'misc')
  assert.equal(categoryOf(tip({ anchor: 'catalog_point', offer })), 'publicity')
  assert.equal(categoryOf(tip({ anchor: 'event', event, offer })), 'publicity')
})

test('BR-ROTA-015 items 3 and 5.b, BR-EVENTO-010 item 5 (#1612): what the approval does with each tip', () => {
  assert.equal(destinationOf(tip({ anchor: 'new_place' })), 'becomes_poi')
  assert.equal(destinationOf(tip({ anchor: 'new_place', offer })), 'stays_marked', 'a new place of a tip with offer is not born a POI')
  assert.equal(destinationOf(tip({ anchor: 'catalog_point' })), 'already_poi')
  assert.equal(destinationOf(tip({ anchor: 'event', event })), 'event_new')
  assert.equal(destinationOf(tip({ anchor: 'city', name: 'Internet' })), 'city_tip')
  const alone = tip({ anchor: 'city', name: null, text: '', offer })
  assert.ok(isOfferAlone(alone))
  assert.equal(destinationOf(alone), 'offer_alone')
})

test('BR-EVENTO-010 item 5 (#1612): the queue says how many POIs, events, city tips and offers the approval makes', () => {
  const tips = [tip({}), tip({ id: 'b', anchor: 'event', event }), tip({ id: 'c', anchor: 'city', name: 'Internet' }), tip({ id: 'd', offer })]
  assert.deepEqual(approvalSummary(tips), { pois: 1, events: 1, cityTips: 1, offers: 1 })
  assert.deepEqual(alertsOf(tips), ['offer', 'event'])
  assert.deepEqual(alertsOf([tip({ photoFlagged: true })]), ['photo'])
})

test('BR-EVENTO-010 item 2.d (#1612): the package waits for the curator to check the WhatsApp of every event', () => {
  const tips = [tip({ id: 'ev', anchor: 'event', event })]
  assert.equal(canApprovePackage(tips, new Set()), false)
  assert.equal(canApprovePackage(tips, new Set(['ev'])), true)
  assert.equal(canApprovePackage([tip({ id: 'ev', anchor: 'event', event: { ...event, whatsapp: null } })], new Set()), true, 'link only: nothing to check')
  assert.equal(canApprovePackage([tip({})], new Set()), true)
  assert.equal(whatsappHref('+5522999990000'), 'https://wa.me/5522999990000')
  assert.equal(whatsappHref('22999990000'), null)
})

test('BR-EVENTO-010 item 1.c (#1612): the end is after the start and has not passed', () => {
  const now = new Date('2027-01-15T12:00:00-03:00')
  assert.equal(eventEndProblem(event, now), null)
  assert.equal(eventEndProblem({ ...event, endsAt: '2027-01-10T00:00:00-03:00' }, now), 'before_start')
  assert.equal(eventEndProblem({ ...event, endsAt: '2027-01-16T23:00:00-03:00' }, new Date('2027-02-01T00:00:00Z')), 'past')
})

test('BR-B2B-079 item 7 (#1612): an offer of the Tuggi cannot promise hours, pass, subscription or access', () => {
  for (const bad of ['1 hora grátis no Tuggi', 'Passe de 7 dias', 'Assinatura premium', 'Acesso ao guia']) assert.equal(offerPromisesAccess(bad), true, bad)
  assert.equal(offerPromisesAccess('10% de desconto no eSIM da Airalo'), false)
})

test('BR-EVENTO-010 item 5 (#1612): the destination is what the database says the approval does, and the activation account makes no event', () => {
  assert.equal(destinationOf(tip({ anchor: 'event', event, outcome: 'becomes_event' })), 'event_new')
  assert.equal(destinationOf(tip({ anchor: 'event', event, outcome: 'updates_event' })), 'event_updates')
  assert.equal(destinationOf(tip({ anchor: 'event', event, outcome: 'no_event' })), 'event_none')
  assert.equal(destinationOf(tip({ anchor: 'new_place', offer, outcome: 'stays_marked' })), 'stays_marked')
})

const base: NewTuggiOffer = {
  name: 'eSIM Airalo', benefit: '10% no primeiro eSIM com o código do Tuggi', seal: 'affiliate', redeem: 'spoken_code', code: 'TUGGI10',
  link: '', phone: '', whatsapp: '', instruction: 'Digite o código ao pagar.', validUntil: null,
}

test('BR-B2B-079 items 4.b, 6 and 7, BR-B2B-080 item 2 (#1612): the form of an offer of the Tuggi applies the rules of core.offer_input', () => {
  assert.equal(tuggiOfferProblem(base), null)
  assert.deepEqual(tuggiOfferProblem({ ...base, seal: null }), { field: 'seal', problem: 'required' }, 'the seal has no default')
  assert.deepEqual(tuggiOfferProblem({ ...base, name: 'x'.repeat(61) }), { field: 'name', problem: 'too_long' })
  assert.deepEqual(tuggiOfferProblem({ ...base, benefit: 'x'.repeat(141) }), { field: 'benefit', problem: 'too_long' })
  assert.deepEqual(tuggiOfferProblem({ ...base, benefit: '1 hora grátis no Tuggi' }), { field: 'benefit', problem: 'blocked' })
  assert.deepEqual(tuggiOfferProblem({ ...base, instruction: 'x'.repeat(160) }), null, '160 is the limit')
  assert.deepEqual(tuggiOfferProblem({ ...base, instruction: 'x'.repeat(161) }), { field: 'instruction', problem: 'too_long' })
  assert.deepEqual(tuggiOfferProblem({ ...base, code: '' }), { field: 'code', problem: 'required' }, 'the code goes with the spoken code')
  assert.deepEqual(tuggiOfferProblem({ ...base, redeem: 'link', link: 'http://x.test' }), { field: 'link', problem: 'format' }, 'https only')
  assert.equal(tuggiOfferProblem({ ...base, redeem: 'link', link: 'https://airalo.test/tuggi' }), null)
  assert.deepEqual(tuggiOfferProblem({ ...base, redeem: 'call', phone: '22999990000' }), { field: 'phone', problem: 'format' }, 'E.164')
  assert.equal(tuggiOfferProblem({ ...base, redeem: 'whatsapp', whatsapp: '+55 (22) 99999-0000' }), null)
})

test('BR-EVENTO-010 item 4 (#1612): the poster goes to its own folder in the public bucket, only from a diary photo', () => {
  const ev = '0a1b2c3d-0000-4000-8000-00000000aaaa'
  const photo = '11111111-2222-4333-8444-555555555555'
  assert.equal(eventPosterPath(ev, `u/d/${photo}.JPG`), `event-posters/${ev}/${photo}.jpg`)
  assert.equal(eventPosterPath(ev, 'u/d/capa.jpg'), null)
  assert.equal(eventPosterPath('../x', `u/d/${photo}.jpg`), null)
})
