/**
 * #1612 (W4 of #1607): turns the documents of the database (contract `portal-roteiros.md` section 17) into the UI types
 * of `tips.ts`. Pure: the service reads, signs the photos and passes the pieces here, and a test feeds it a document.
 * Nothing here logs or keeps a value; a field that does not have the expected shape becomes `null` or the empty list.
 */

import {
  DEFAULT_EVENT_DECISION,
  type CreatorEvent,
  type OfferContact,
  type OfferQueueItem,
  type OfferSeal,
  type PackageState,
  type RedeemWay,
  type ReviewTip,
  type TipAnchor,
  type TipCategory,
  type TipOffer,
  type TipOutcome,
  type TipsPackageRow,
  type TipsQueueItem,
  type TuggiOffer,
} from './tips'

type Doc = Record<string, unknown>

export const isDoc = (v: unknown): v is Doc => typeof v === 'object' && v !== null && !Array.isArray(v)
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const list = (v: unknown): Doc[] => (Array.isArray(v) ? v.filter(isDoc) : [])

const SEALS: readonly OfferSeal[] = ['affiliate', 'paid_partnership', 'own_service']
const WAYS: readonly RedeemWay[] = ['spoken_code', 'link', 'call', 'whatsapp']
const OUTCOMES: readonly TipOutcome[] = [
  'already_poi', 'becomes_poi', 'stays_marked', 'becomes_event', 'updates_event', 'no_event', 'city_tip', 'offer_alone',
]

const CATEGORIES: readonly TipCategory[] = ['ads', 'places', 'events', 'misc']

const sealOf = (v: unknown): OfferSeal => (SEALS.includes(v as OfferSeal) ? (v as OfferSeal) : 'paid_partnership')

/** The contact of a version of an offer: what the curator checks (https links only; the database already demands it). */
export function contactOf(version: Doc | null): OfferContact {
  const link = text(version?.link_url)
  return {
    code: text(version?.code),
    link: link && /^https:\/\/\S+$/.test(link) ? link : null,
    phone: text(version?.phone),
    whatsapp: text(version?.whatsapp),
  }
}

/** The version the curator reads: the one waiting, else the one on the air (core.offer_owner_document). */
function versionOf(offer: Doc): Doc | null {
  return isDoc(offer.pending) ? offer.pending : isDoc(offer.live) ? offer.live : null
}

function tipOffer(offer: unknown): TipOffer | null {
  if (!isDoc(offer)) return null
  const v = versionOf(offer)
  if (!v) return null
  const name = text(v.name) ?? ''
  const benefit = text(v.benefit)
  return {
    title: benefit ? `${name}: ${benefit}` : name,
    seal: sealOf(v.seal),
    owner: text(offer.owner_label) ?? '',
    contact: contactOf(v),
  }
}

function anchorOf(kind: unknown): TipAnchor {
  if (kind === 'poi') return 'catalog_point'
  if (kind === 'annotation') return 'new_place'
  if (kind === 'event') return 'event'
  return 'city'
}

function eventOf(item: Doc, photoUrl: string | null, similar: Doc[]): CreatorEvent | null {
  const e = isDoc(item.event) ? item.event : null
  if (!e) return null
  const decision = isDoc(item.decision) ? item.decision : null
  const venueName = text(item.venue_name)
  return {
    name: text(e.name) ?? text(item.title) ?? '',
    photoUrl,
    startsAt: text(e.starts_at) ?? '',
    endsAt: text(e.ends_at) ?? '',
    isFree: e.is_free === true,
    priceMin: num(e.price_min),
    priceMax: num(e.price_max),
    currency: text(e.currency),
    ticketUrl: text(e.ticket_url),
    whatsapp: text(e.whatsapp),
    host: text(item.venue_attraction_id) && venueName
      ? { kind: 'catalog', name: venueName }
      : { kind: 'new', latitude: num(item.lat) ?? 0, longitude: num(item.lng) ?? 0 },
    similarEventName: text(similar[0]?.name),
    similarEvents: similar.flatMap((s) => (text(s.event_id) ? [{ id: String(s.event_id), name: text(s.name) ?? '' }] : [])),
    decision: decision
      ? { linkVenue: decision.link_venue !== false, existingEventId: text(decision.existing_event_id) }
      : { ...DEFAULT_EVENT_DECISION },
  }
}

/** One item of `core.get_tips_revision_v1`, with the signed URLs of its photos by storage key. */
export function toReviewTip(item: Doc, urls: ReadonlyMap<string, string>, revisionFlagged: boolean): ReviewTip {
  const keys = Array.isArray(item.photo_keys) ? item.photo_keys.filter((k): k is string => typeof k === 'string') : []
  const photoUrls = keys.flatMap((k) => (urls.has(k) ? [urls.get(k)!] : []))
  const offer = tipOffer(item.offer)
  const kind = item.kind
  const name = kind === 'offer' ? null : text(item.title)
  const outcome = OUTCOMES.includes(item.outcome as TipOutcome) ? (item.outcome as TipOutcome) : undefined
  return {
    id: String(item.ref ?? ''),
    outcome,
    anchor: anchorOf(kind),
    // BR-ROTA-014 item 6: the database derives it (`core.tip_category`); an answer out of the list is the neutral one, never a guess
    category: CATEGORIES.includes(item.category as TipCategory) ? (item.category as TipCategory) : 'misc',
    name,
    text: text(item.description) ?? '',
    photoUrls,
    alreadyPoi: outcome === 'already_poi',
    event: kind === 'event' ? eventOf(item, photoUrls[0] ?? null, list(item.similar_events)) : null,
    offer,
    // the filter flags the version, not the photo (BR-ROTA-006 item 3): every tip with a photo carries the signal
    photoFlagged: revisionFlagged && photoUrls.length > 0,
  }
}

/** The photo keys of every item of a version, once each: what the service signs. */
export function photoKeysOf(items: Doc[]): string[] {
  const out: string[] = []
  for (const it of items) {
    if (!Array.isArray(it.photo_keys)) continue
    for (const k of it.photo_keys) if (typeof k === 'string' && !out.includes(k)) out.push(k)
  }
  return out
}

/** A row of `core.list_pending_tips_revisions` and the document of that version. */
export function toQueueItem(row: Doc, revision: Doc, urls: ReadonlyMap<string, string>): TipsQueueItem {
  const flagged = text(row.filter_flag_reason) !== null
  const tips = list(revision.items).map((i) => toReviewTip(i, urls, flagged))
  return {
    revisionId: String(row.revision_id ?? ''),
    packageName: text(row.name) ?? '',
    authorHandle: text(row.author_nickname) ?? '',
    tipCount: num(row.items_count) ?? tips.length,
    tips,
    submittedAt: text(row.submitted_at) ?? '',
    isEdit: text(row.live_revision_id) !== null,
  }
}

// ── offers ────────────────────────────────────────────────────────────────────────────────────

function redeemOf(v: Doc | null): RedeemWay[] {
  return (Array.isArray(v?.redeem_methods) ? (v!.redeem_methods as unknown[]) : []).filter((w): w is RedeemWay => WAYS.includes(w as RedeemWay))
}

/** An offer of `core.cms_list_offers_v1`. */
export function toTuggiOffer(offer: Doc): TuggiOffer | null {
  const v = versionOf(offer)
  const id = text(offer.offer_id)
  if (!v || !id) return null
  const state = text(offer.state)
  return {
    id,
    title: text(v.name) ?? '',
    benefit: text(v.benefit) ?? '',
    seal: sealOf(v.seal),
    redeem: redeemOf(v),
    contact: contactOf(v),
    instruction: text(v.instruction) ?? '',
    validUntil: text(v.valid_until),
    active: state !== 'removed',
    packages: num(offer.packs_count) ?? 0,
  }
}

/** An entry of `core.list_pending_offer_versions`: the owner document with `pending_version_id`. */
export function toOfferQueueItem(offer: Doc): OfferQueueItem | null {
  const pending = isDoc(offer.pending) ? offer.pending : null
  const versionId = text(offer.pending_version_id)
  const offerId = text(offer.offer_id)
  if (!pending || !versionId || !offerId) return null
  return {
    versionId,
    offerId,
    name: text(pending.name) ?? '',
    benefit: text(pending.benefit) ?? '',
    ownerLabel: text(offer.owner_label) ?? '',
    seal: sealOf(pending.seal),
    redeem: redeemOf(pending),
    contact: contactOf(pending),
    instruction: text(pending.instruction),
    validUntil: text(pending.valid_until),
    submittedAt: text(pending.submitted_at) ?? '',
    isEdit: (num(pending.version_no) ?? 1) > 1,
  }
}

// ── packages ──────────────────────────────────────────────────────────────────────────────────

/** `core.custom_routes.status` to the state the list shows (BR-ROTA-006 items 5 and 6). */
export function packageState(status: unknown): PackageState {
  switch (status) {
    case 'active': return 'live'
    case 'pending_review': return 'in_review'
    case 'paused': return 'paused'
    case 'removed_by_author':
    case 'removed_by_moderation': return 'removed'
    default: return 'draft'
  }
}

export const TIPS_PAGE_BASE = 'https://tuggi.app/t/'

/** A pack of `core.custom_routes` (kind `tips`) with the stops of the version on the air, when there is one. */
export function toPackageRow(route: Doc, liveStops: Doc[] | null, authorHandle: string | null): TipsPackageRow {
  const stops = liveStops ?? []
  const state = packageState(route.status)
  const slug = text(route.slug)
  return {
    id: String(route.id ?? ''),
    name: text(route.name) ?? '',
    authorHandle: authorHandle ?? '',
    tipCount: stops.length,
    offerCount: stops.filter((s) => text(s.offer_id) !== null).length,
    state,
    publicUrl: state === 'live' && slug ? `${TIPS_PAGE_BASE}${slug}` : null,
  }
}
