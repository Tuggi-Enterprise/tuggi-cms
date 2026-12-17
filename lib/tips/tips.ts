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
export type TipDestination = 'already_poi' | 'becomes_poi' | 'stays_marked' | 'event_new' | 'city_tip' | 'offer_alone'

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
}

export interface TipOffer {
  title: string
  seal: OfferSeal
  /** Who offers: the creator's @, the place or the Tuggi. */
  owner: string
}

export interface ReviewTip {
  id: string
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
  title: string
  redeem: 'code' | 'link' | 'app'
  instruction: string
  validUntil: string | null
  active: boolean
  /** In how many packages it hangs. */
  packages: number
}

/** The offer of the Tuggi is always its own service (spec 1609 decision 10). */
export const TUGGI_OFFER_SEAL: OfferSeal = 'own_service'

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
export function destinationOf(tip: ReviewTip): TipDestination {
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
export function offerPromisesAccess(title: string): boolean {
  return ACCESS_PROMISE.test(title)
}

/** BR-B2B-079 item 6: up to 140 characters. */
export const OFFER_TITLE_MAX = 140
