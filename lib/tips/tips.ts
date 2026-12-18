/**
 * #1612 (W4 of #1607): what the CMS screens of the tips packages read and show. These are UI types, the CMS's own:
 * they are not the contract of the database (W3, #1610), and no name here is a column or a function. The data layer
 * (`tips-gateway.ts`) is the one place that will turn the contract into these.
 *
 * BR-ROTA-014 item 6: the category is derived from the anchor and never chosen; Publicity wins over the others.
 * BR-ROTA-014 item 7: 50 items per package, offers alone included.
 */

/** BR-ROTA-015 item 1: the four anchors of a tip. */
export type TipAnchor = 'catalog_point' | 'event' | 'new_place' | 'city'

/** BR-ROTA-014 item 6: closed list. */
export type TipCategory = 'places' | 'events' | 'misc' | 'publicity'

/** What the approval does with a tip (spec 1609 decision 19). */
export type TipDestination =
  | 'already_poi' | 'becomes_poi' | 'stays_marked' | 'event_new' | 'event_updates' | 'event_none' | 'city_tip' | 'offer_alone'

/** What `core.get_tips_revision_v1` says the approval does with an item (contract portal-roteiros.md 17.8). */
export type TipOutcome =
  | 'already_poi' | 'becomes_poi' | 'stays_marked' | 'becomes_event' | 'updates_event' | 'no_event' | 'city_tip' | 'offer_alone'

/** BR-B2B-080: how the person redeems an offer. `app_card` and `verified_code` are closed until #1617. */
export type RedeemWay = 'spoken_code' | 'link' | 'call' | 'whatsapp'

/** What the curator checks before an offer reaches the public: the link, the numbers and the code the owner published. */
export interface OfferContact {
  code: string | null
  link: string | null
  phone: string | null
  whatsapp: string | null
}

/** BR-B2B-079 item 4.b, closed list. */
export type OfferSeal = 'affiliate' | 'paid_partnership' | 'own_service'

export type PackageState = 'draft' | 'in_review' | 'live' | 'paused' | 'rejected' | 'removed'

/** BR-EVENTO-010 item 1: what the creator registered for an event. Money in the unit of the currency, as typed. */
export interface CreatorEvent {
  name: string
  photoUrl: string | null
  startsAt: string
  endsAt: string
  isFree: boolean
  priceMin: number | null
  priceMax: number | null
  currency: string | null
  /** `https` of the official sale (BR-EVENTO-010 item 2.a). */
  ticketUrl: string | null
  /** E.164 number of the organizer or his point of sale (item 2.b). */
  whatsapp: string | null
  /** The host the creator suggested, or a new place on the map (item 4). */
  host: { kind: 'catalog'; name: string } | { kind: 'new'; latitude: number; longitude: number }
  /** An event of the catalog on the same day and city with a like name (item 5.a); null when none. */
  similarEventName: string | null
  /** The events of the catalog the tip may be tied to (item 5.a): same local day, within 20 km, like name. */
  similarEvents: Array<{ id: string; name: string }>
  /** What the curator decided before (`core.set_tip_event_decision`); the defaults when nothing was. */
  decision: EventDecision
}

/** BR-EVENTO-010 items 4.a and 5.a: the curator's choice per event tip, read when the version goes on the air. */
export interface EventDecision {
  /** The suggested POI hosts the event (default yes). */
  linkVenue: boolean
  /** The tip is an event that the catalog already has: nothing is created. */
  existingEventId: string | null
}

export const DEFAULT_EVENT_DECISION: EventDecision = { linkVenue: true, existingEventId: null }

export interface TipOffer {
  title: string
  seal: OfferSeal
  /** Who offers: the creator's @, the place or the Tuggi. */
  owner: string
  /** The link, phone, WhatsApp and code of the owner, for the curator to check (parecer do #1610). */
  contact: OfferContact
}

export interface ReviewTip {
  /** The `ref` of the item in the version: what `core.set_tip_event_decision` takes as `p_item_ref`. */
  id: string
  /** What the approval does with it, as the database says; absent in a fixture, then derived from the anchor. */
  outcome?: TipOutcome
  anchor: TipAnchor
  /** The place, the event or the title of a city tip; null for an offer alone. */
  name: string | null
  text: string
  photoUrls: string[]
  /** An anchor `catalog_point` that is a POI of the Tuggi already: nothing is created. */
  alreadyPoi: boolean
  event: CreatorEvent | null
  offer: TipOffer | null
  /** The photo filter only signals (BR-ROTA-006 item 3). */
  photoFlagged: boolean
}

export interface TipsQueueItem {
  revisionId: string
  packageName: string
  authorHandle: string
  tipCount: number
  /** Counted from the tips by `approvalSummary`, not stored. */
  tips: ReviewTip[]
  submittedAt: string
  isEdit: boolean
}

export interface TipsPackageRow {
  id: string
  name: string
  authorHandle: string
  tipCount: number
  offerCount: number
  state: PackageState
  /** The link of the page, when there is a version on the air (BR-ROTA-014 item 8). */
  publicUrl: string | null
}

export interface TuggiOffer {
  id: string
  /** The name of the offer (up to 60). */
  title: string
  /** What the person receives, with the condition (BR-B2B-079 item 6, up to 140). */
  benefit: string
  seal: OfferSeal
  redeem: RedeemWay[]
  contact: OfferContact
  instruction: string
  validUntil: string | null
  /** Not removed: the curator can still take it off the air. */
  active: boolean
  /** In how many packages it hangs. */
  packages: number
}

/** BR-B2B-079 item 4.b: the Tuggi's own coupon is "own service"; an affiliate code of the Tuggi is "affiliate". The curator chooses, no default. */
export const TUGGI_OFFER_SEALS: readonly OfferSeal[] = ['affiliate', 'own_service']

/** An offer version waiting for the curator (BR-B2B-079 item 8). */
export interface OfferQueueItem {
  versionId: string
  offerId: string
  name: string
  benefit: string
  ownerLabel: string
  seal: OfferSeal
  redeem: RedeemWay[]
  contact: OfferContact
  instruction: string | null
  validUntil: string | null
  submittedAt: string
  /** A second version or later: the first stays on the air until the decision. */
  isEdit: boolean
}

/** BR-ROTA-014 item 7. */
export const PACKAGE_MAX_ITEMS = 50

/** BR-ROTA-014 item 6: derived from the anchor; the offer wins ("a dica de um lugar com oferta é Publicidade"). */
export function categoryOf(tip: Pick<ReviewTip, 'anchor' | 'offer'>): TipCategory {
  if (tip.offer) return 'publicity'
  if (tip.anchor === 'event') return 'events'
  if (tip.anchor === 'city') return 'misc'
  return 'places'
}

/** An offer alone in the package has no anchor of its own: it is a city anchor without a name. */
export function isOfferAlone(tip: Pick<ReviewTip, 'anchor' | 'name' | 'offer'>): boolean {
  return tip.offer !== null && tip.anchor === 'city' && tip.name === null
}

/** What approving does with this tip, in one word (BR-ROTA-015 item 3, BR-EVENTO-010 item 5, BR-ROTA-015 item 5.b). */
const DESTINATION_OF_OUTCOME: Record<TipOutcome, TipDestination> = {
  already_poi: 'already_poi', becomes_poi: 'becomes_poi', stays_marked: 'stays_marked', becomes_event: 'event_new',
  updates_event: 'event_updates', no_event: 'event_none', city_tip: 'city_tip', offer_alone: 'offer_alone',
}

export function destinationOf(tip: ReviewTip): TipDestination {
  if (tip.outcome) return DESTINATION_OF_OUTCOME[tip.outcome]
  if (isOfferAlone(tip)) return 'offer_alone'
  if (tip.anchor === 'event') return 'event_new'
  if (tip.anchor === 'city') return 'city_tip'
  if (tip.anchor === 'catalog_point' || tip.alreadyPoi) return 'already_poi'
  // BR-ROTA-015 item 5.b: a new place of a tip with an offer does not become a POI at the approval
  return tip.offer ? 'stays_marked' : 'becomes_poi'
}

export interface ApprovalSummary {
  pois: number
  events: number
  cityTips: number
  offers: number
}

/** The queue column "o que a aprovação faz". */
export function approvalSummary(tips: ReviewTip[]): ApprovalSummary {
  const s: ApprovalSummary = { pois: 0, events: 0, cityTips: 0, offers: 0 }
  for (const t of tips) {
    const d = destinationOf(t)
    if (d === 'becomes_poi') s.pois += 1
    else if (d === 'event_new') s.events += 1
    else if (d === 'city_tip') s.cityTips += 1
    if (t.offer) s.offers += 1
  }
  return s
}

export type QueueAlert = 'offer' | 'event' | 'photo'

/** The alerts of the queue row: what the curator must look at before approving. */
export function alertsOf(tips: ReviewTip[]): QueueAlert[] {
  const out: QueueAlert[] = []
  if (tips.some((t) => t.offer)) out.push('offer')
  if (tips.some((t) => t.event)) out.push('event')
  if (tips.some((t) => t.photoFlagged)) out.push('photo')
  return out
}

/**
 * BR-EVENTO-010 item 2.d: the curator checks that the link and the number are the official sale. The package cannot be
 * approved while the number of an event is still unchecked: the checked numbers are what the screen tracks.
 */
export function canApprovePackage(tips: ReviewTip[], whatsappChecked: ReadonlySet<string>): boolean {
  return tips.every((t) => !t.event?.whatsapp || whatsappChecked.has(t.id))
}

/** The link that opens the WhatsApp of the organizer for the curator to check; digits only after the `+`. */
export function whatsappHref(e164: string): string | null {
  return /^\+[1-9]\d{7,14}$/.test(e164) ? `https://wa.me/${e164.slice(1)}` : null
}

/** BR-EVENTO-010 item 1.c: the end is after the start and has not passed. */
export function eventEndProblem(e: Pick<CreatorEvent, 'startsAt' | 'endsAt'>, now: Date): 'before_start' | 'past' | null {
  const start = Date.parse(e.startsAt)
  const end = Date.parse(e.endsAt)
  if (!(end > start)) return 'before_start'
  return end < now.getTime() ? 'past' : null
}

/** BR-ROTA-014 item 7: the 50 count the offers alone. */
export function isOverCap(tips: ReviewTip[]): boolean {
  return tips.length > PACKAGE_MAX_ITEMS
}

/** The "Tuggi offer" cannot promise what BR-B2B-079 item 7 forbids first among all: hours, pass, subscription or access. */
const ACCESS_PROMISE = /\b(horas?|hours?|passe|pass|dias? de acesso|assinatura|subscription|premium|acesso|access)\b/i
export function offerPromisesAccess(text: string): boolean {
  return ACCESS_PROMISE.test(text)
}

/** `core.offer_input`: the name has up to 60 characters. */
export const OFFER_NAME_MAX = 60
/** BR-B2B-079 item 6: what the offer gives has up to 140 characters. */
export const OFFER_BENEFIT_MAX = 140
/** BR-B2B-080 item 2: the instruction has up to 160 characters. */
export const OFFER_INSTRUCTION_MAX = 160
/** `core.offer_input`: the code goes with `spoken_code`, up to 40 characters. */
export const OFFER_CODE_MAX = 40

/** What the form of an offer of the Tuggi collects (the CMS lets one way to redeem per offer). */
export interface NewTuggiOffer {
  name: string
  benefit: string
  seal: OfferSeal | null
  redeem: RedeemWay
  code: string
  link: string
  phone: string
  whatsapp: string
  instruction: string
  validUntil: string | null
}

export type OfferField = 'name' | 'benefit' | 'seal' | 'code' | 'link' | 'phone' | 'whatsapp' | 'instruction'
export type OfferProblem = { field: OfferField; problem: 'required' | 'too_long' | 'blocked' | 'format' }

const E164 = /^\+[1-9]\d{7,14}$/
const chars = (v: string) => Array.from(v.trim()).length

/** The first problem of the form, with the rules of `core.offer_input` (the server has the last word). */
export function tuggiOfferProblem(o: NewTuggiOffer): OfferProblem | null {
  if (chars(o.name) === 0) return { field: 'name', problem: 'required' }
  if (chars(o.name) > OFFER_NAME_MAX) return { field: 'name', problem: 'too_long' }
  if (offerPromisesAccess(o.name)) return { field: 'name', problem: 'blocked' }
  if (chars(o.benefit) === 0) return { field: 'benefit', problem: 'required' }
  if (chars(o.benefit) > OFFER_BENEFIT_MAX) return { field: 'benefit', problem: 'too_long' }
  if (offerPromisesAccess(o.benefit)) return { field: 'benefit', problem: 'blocked' }
  if (!o.seal) return { field: 'seal', problem: 'required' }
  if (o.redeem === 'spoken_code') {
    if (chars(o.code) === 0) return { field: 'code', problem: 'required' }
    if (chars(o.code) > OFFER_CODE_MAX) return { field: 'code', problem: 'too_long' }
  }
  if (o.redeem === 'link' && !/^https:\/\/\S+$/.test(o.link.trim())) return { field: 'link', problem: o.link.trim() ? 'format' : 'required' }
  if (o.redeem === 'call' && !E164.test(o.phone.replace(/[\s().-]/g, ''))) return { field: 'phone', problem: o.phone.trim() ? 'format' : 'required' }
  if (o.redeem === 'whatsapp' && !E164.test(o.whatsapp.replace(/[\s().-]/g, ''))) return { field: 'whatsapp', problem: o.whatsapp.trim() ? 'format' : 'required' }
  if (chars(o.instruction) > OFFER_INSTRUCTION_MAX) return { field: 'instruction', problem: 'too_long' }
  if (offerPromisesAccess(o.instruction)) return { field: 'instruction', problem: 'blocked' }
  return null
}

/**
 * Where the poster of an event goes in the public image bucket: one folder per event, the file named by the diary photo
 * (a uuid and an image extension). Anything else is no photo of ours: `null`.
 */
export function eventPosterPath(eventId: string, photoKey: string): string | null {
  const file = photoKey.split('/').pop() ?? ''
  const m = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(jpe?g|webp|png)$/i.exec(file)
  if (!m || !/^[0-9a-f-]{36}$/i.test(eventId)) return null
  return `event-posters/${eventId.toLowerCase()}/${m[1].toLowerCase()}.${m[2].toLowerCase()}`
}
