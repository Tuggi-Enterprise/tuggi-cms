/**
 * The CMS approval queue of user route versions (#1106, epic #1102). Contract:
 * `docs/contracts/diario-de-bordo.md` (workspace), migrations 20261106130000 and 20261106140000 of
 * db-tuggiApp.
 *
 * BR-ROTA-006 item 3: every version of a user route is approved by a person, and nothing automatic
 * approves. The CMS decides a VERSION, never the route: `core.approve_route_revision` and
 * `core.reject_route_revision` are the only doors. `core.upsert_custom_route` with `p_status` is
 * never an approval (it would put a version on the air without deciding it); it stays for removing
 * by moderation and restoring.
 *
 * Kept free of server imports: the review screen imports the diff and the line split.
 */

/** BR-ROTA-006 item 3: the reason the author reads, 1 to 1,000 characters, delivered as written. */
export const REJECT_REASON_MAX = 1000

/**
 * How far around an annotation the promotion dialog looks for existing POIs, so the curator sees
 * a likely duplicate before creating one (BR-ROTA-009 item 1). A display choice of #1106, not a
 * business number: the database decides nothing with it.
 */
export const NEARBY_POI_RADIUS_M = 300

/** The translation the CMS asks for after an approval: the default every reader falls back to. */
export const APPROVAL_TRANSLATION = { language: 'en-us', gender: 'male' } as const

/** Private bucket of the diary photos (contract, "Storage"). */
export const DIARY_PHOTO_BUCKET = 'travel-diary-photos'
/** Public bucket the app reads POI images from. */
export const POI_IMAGE_BUCKET = 'travel-app-images'
/** Seconds a signed photo URL lives on the review screen. */
export const REVIEW_PHOTO_URL_TTL_S = 600

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value)
}

export interface LatLng {
  lat: number
  lng: number
}

/** One row of `core.list_pending_route_revisions()`. */
export interface QueueItem {
  revision_id: string
  route_id: string
  revision_no: number
  submitted_at: string
  route_status: string
  slug: string | null
  author_user_id: string | null
  author_nickname: string | null
  name: string
  live_revision_id: string | null
  live_revision_no: number | null
  filter_flag_reason: string | null
  report_count: number
  /** The partner the author publishes for (#1261); `null` for any other author. Added by the CMS. */
  author_partner?: AuthorPartner | null
}

/** The partner record behind an author: the badge, the link to the record and the "Contado por" @. */
export interface AuthorPartner {
  client_id: string
  /** `partner.clients.name`, the trade name. */
  name: string | null
  /** The @ of the partner page; `null` when the record has none. */
  handle: string | null
}

/** One stop of a version, as `core.resolve_user_route_stops` writes it. */
export interface RevisionStop {
  kind: 'annotation' | 'poi'
  ref: string
  title: string | null
  description: string | null
  lat: number | null
  lng: number | null
  at: string | null
  photo_keys: string[]
  /**
   * The categories the creator put on a POI stop (#1495, BR-ROTA-009 item 7.a): 1 to 3 ids of
   * `core.poi_category_vocabulary`, in the author's order; `[]` on an annotation and on a POI stop
   * without them. The POI stop's `description` and `photo_keys` are the creator's text and photos.
   */
  categories: string[]
  /**
   * "O que tem no local" of an annotation (BR-ROTA-008 item 4.a), only what is known: no `unknown`,
   * no empty list. `{}` on a story stop and on a version sent before 20261129210000.
   */
  place_details: PlaceDetails
  /**
   * The author accepted a description drafted with the AI help of the app (#1394, BR-ROTA-009 item
   * 2). Internal: the curator sees the tag, the tourist never. `true` only when the stop says so;
   * absent (a story stop, a version sent before #1394) reads as false.
   */
  description_ai_assisted?: boolean
  /**
   * The type of an annotation stop (BR-ROTA-008 item 4.c): `establishment` becomes a place at the
   * approval, `attraction` a POI (BR-ROTA-009 item 1.e). `null` on a story stop and on a version
   * sent before the type, which the approval reads as an attraction.
   */
  point_type?: 'attraction' | 'establishment' | null
  /** `restaurant`, `cafe`... of an establishment that has one; shown as stored when unknown. */
  establishment_type?: string | null
  /**
   * The stop carries a link to a place already on the air (`linked_origin` creator or curator, #1337):
   * the approval links it instead of creating a place, while the link holds.
   */
  linked?: boolean
}

/**
 * The keys and values of `core.place_details_vocabulary()` (db-tuggiApp 20261129210000), the one
 * list. The CMS keeps no copy of the values: it shows whatever the version carries, and a key or
 * value it has no label for shows as stored, so nothing reaches the air unread (BR-ROTA-006 item 3).
 */
export type PlaceDetailValue = string | string[] | number
export type PlaceDetails = Record<string, PlaceDetailValue>

/**
 * Display order of the keys, the order of `core.place_details_vocabulary()`. Only an order: a key
 * outside it still shows, after these, alphabetically.
 */
export const PLACE_DETAIL_ORDER = [
  'wheelchair_access', 'parking', 'restrooms', 'rest_areas', 'pet_friendly', 'photogenic_rating', 'activities',
  'tips', 'good_for', 'best_time', 'entrance_fee', 'suggested_minutes', 'crowd_level',
] as const

/**
 * BR-ROTA-008 item 4.a: `unknown` is not shown. Drops null, "unknown", blank text and empty lists,
 * as `core.place_details_known` does; a list keeps only its non blank strings.
 */
export function normalizePlaceDetails(raw: unknown): PlaceDetails {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: PlaceDetails = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'string') {
      if (value.trim() && value !== 'unknown') out[key] = value
    } else if (typeof value === 'number') {
      if (Number.isFinite(value)) out[key] = value
    } else if (Array.isArray(value)) {
      const items = value.filter((v): v is string => typeof v === 'string' && v.trim() !== '' && v !== 'unknown')
      if (items.length > 0) out[key] = items
    }
  }
  return out
}

/** The known keys of a stop in display order: the vocabulary's first, then any other alphabetically. */
export function placeDetailEntries(details: PlaceDetails): Array<[string, PlaceDetailValue]> {
  const order: readonly string[] = PLACE_DETAIL_ORDER
  const rank = (k: string) => (order.includes(k) ? order.indexOf(k) : order.length)
  return Object.entries(details).sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
}

/** `route_metadata.good_for` of a version (BR-ROTA-008 item 4.a, BR-USUARIO-043 item 8); `[]` when never said. */
export function goodForOf(routeMetadata: unknown): string[] {
  if (!routeMetadata || typeof routeMetadata !== 'object') return []
  const raw = (routeMetadata as Record<string, unknown>).good_for
  return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string' && v.trim() !== '') : []
}

/** The columns of `core.custom_route_revisions` the review reads. */
export interface RevisionContent {
  id: string
  route_id: string
  revision_no: number
  state: 'pending' | 'approved' | 'rejected' | 'cancelled'
  name: string
  description: string | null
  visibility: string
  cover_photo_key: string | null
  stops: RevisionStop[]
  uncovered_segments: UncoveredSegment[]
  filter_flag_reason: string | null
  submitted_at: string
  /** "Bom para quem" of the whole route, from `route_metadata.good_for` (#1325); `[]` when never said. */
  good_for: string[]
  /** Where the author says the route is (#1602): free text of the author, shown so the curator reads it before approving. */
  country?: string | null
  region?: string | null
  city?: string | null
  /**
   * Where the version came from, `route_metadata.source_kind`: `map` is a route drawn on the map of
   * the places portal (#1414, contract `portal-roteiros.md` §9), whose line is the routing engine's
   * and whose own points are annotation stops with no time nor trip. `null` when the version does
   * not say (a diary or trip version sent before #1414).
   */
  origin?: string | null
  /** `car`, `walk` or `bike` (BR-ROTA-001); `null` when the version has none. */
  travel_mode?: string | null
  /** Meters and seconds of the line, `route_metadata.distance` and `.duration`; `null` when absent. */
  distance_m?: number | null
  duration_s?: number | null
}

export const REVISION_COLUMNS =
  'id, route_id, revision_no, state, name, description, visibility, cover_photo_key, stops, uncovered_segments, linestring, filter_flag_reason, submitted_at, route_metadata, travel_mode, country, region, city'

/** A route drawn on the map of the places portal (#1414): `route_metadata.source_kind = 'map'`. */
export const MAP_ORIGIN = 'map'

/** BR-ROTA-008 item 7: a join between two trips of 2,000 m or more, as the server stored it. */
export interface UncoveredSegment {
  from_index: number
  to_index: number
  meters: number
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string') : [])

export function normalizeStops(raw: unknown): RevisionStop[] {
  if (!Array.isArray(raw)) return []
  const out: RevisionStop[] = []
  for (const s of raw as Record<string, unknown>[]) {
    if (!s || (s.kind !== 'annotation' && s.kind !== 'poi') || typeof s.ref !== 'string') continue
    const annotation = s.kind === 'annotation'
    const pointType = annotation && (s.point_type === 'attraction' || s.point_type === 'establishment') ? s.point_type : null
    out.push({
      kind: s.kind,
      ref: s.ref,
      title: str(s.title),
      description: str(s.description),
      lat: num(s.lat),
      lng: num(s.lng),
      at: str(s.at),
      photo_keys: strings(s.photo_keys),
      categories: annotation ? [] : strings(s.categories),
      place_details: normalizePlaceDetails(s.place_details),
      description_ai_assisted: annotation && s.description_ai_assisted === true,
      point_type: pointType,
      establishment_type: pointType === 'establishment' ? str(s.establishment_type) : null,
      linked: pointType === 'establishment' && (s.linked_origin === 'creator' || s.linked_origin === 'curator')
        && isUuid(s.linked_attraction_id),
    })
  }
  return out
}

export function normalizeSegments(raw: unknown): UncoveredSegment[] {
  if (!Array.isArray(raw)) return []
  return (raw as Record<string, unknown>[])
    .map((s) => ({ from_index: num(s?.from_index), to_index: num(s?.to_index), meters: num(s?.meters) }))
    .filter((s): s is UncoveredSegment => s.from_index !== null && s.to_index !== null && s.meters !== null)
}

const metaOf = (routeMetadata: unknown): Record<string, unknown> =>
  routeMetadata && typeof routeMetadata === 'object' && !Array.isArray(routeMetadata) ? (routeMetadata as Record<string, unknown>) : {}

/** A database row of `core.custom_route_revisions` as the review uses it. */
export function toRevisionContent(row: Record<string, unknown>): RevisionContent {
  const meta = metaOf(row.route_metadata)
  return {
    id: String(row.id),
    route_id: String(row.route_id),
    revision_no: Number(row.revision_no),
    state: row.state as RevisionContent['state'],
    name: String(row.name ?? ''),
    description: str(row.description),
    visibility: String(row.visibility ?? ''),
    cover_photo_key: str(row.cover_photo_key),
    stops: normalizeStops(row.stops),
    uncovered_segments: normalizeSegments(row.uncovered_segments),
    filter_flag_reason: str(row.filter_flag_reason),
    submitted_at: String(row.submitted_at ?? ''),
    good_for: goodForOf(row.route_metadata),
    country: str(row.country),
    region: str(row.region),
    city: str(row.city),
    origin: str(meta.source_kind),
    travel_mode: str(row.travel_mode),
    distance_m: num(meta.distance),
    duration_s: num(meta.duration),
  }
}

/** Every photo key of a version: stops first, then the cover, once each. */
export function revisionPhotoKeys(rev: Pick<RevisionContent, 'stops' | 'cover_photo_key'>): string[] {
  const keys: string[] = []
  for (const s of rev.stops) for (const k of s.photo_keys) if (!keys.includes(k)) keys.push(k)
  if (rev.cover_photo_key && !keys.includes(rev.cover_photo_key)) keys.push(rev.cover_photo_key)
  return keys
}

/**
 * Stops that carry the author's text, the ones translated and narrated after the approval: an
 * annotation with a note or a description, and a POI stop with the creator's text (BR-ROTA-009 item
 * 7.c, #1495). The same choice as `stopTexts` of `generate-translated-audio`.
 */
export function narratedStopCount(stops: RevisionStop[]): number {
  return stops.filter((s) => (s.kind === 'annotation' ? Boolean(s.title || s.description) : Boolean(s.description))).length
}

// ─── Refusal ──────────────────────────────────────────────────────────────────

export type RejectReasonError = 'reason_required' | 'reason_too_long'

/**
 * BR-ROTA-006 item 3: the reason is required and goes to the author as the curator wrote it. Blank
 * is refused (the database refuses it too, TGW04); more than 1,000 characters is refused here
 * rather than cut by the database.
 */
export function parseRejectReason(value: unknown): { ok: true; reason: string } | { ok: false; error: RejectReasonError } {
  if (typeof value !== 'string' || value.trim().length === 0) return { ok: false, error: 'reason_required' }
  if (value.length > REJECT_REASON_MAX) return { ok: false, error: 'reason_too_long' }
  return { ok: true, reason: value }
}

// ─── Errors of the RPCs ───────────────────────────────────────────────────────

export type RevisionActionError =
  | 'not_admin' | 'revision_not_found' | 'already_decided' | 'route_removed' | 'invalid_text'
  | 'not_a_stop' | 'not_link_only' | 'not_available' | 'revision_action_failed'

/** The codes of the contract (42501, TGW04, TGW08, TGW09, TGW17, TGW18, TGA09) to an HTTP answer. */
export function classifyRevisionError(code: string | undefined): { status: number; error: RevisionActionError } {
  switch (code) {
    case '42501': return { status: 403, error: 'not_admin' }
    case 'TGW08': return { status: 404, error: 'revision_not_found' }
    case 'TGW18': return { status: 409, error: 'already_decided' }
    case 'TGW09': return { status: 409, error: 'route_removed' }
    case 'TGW04': return { status: 400, error: 'invalid_text' }
    case 'TGW17': return { status: 400, error: 'not_a_stop' }
    // BR-ROTA-013: the route of a creator who has not taken the profile yet must be link_only
    case 'TGA09': return { status: 409, error: 'not_link_only' }
    // the migration is not applied yet: the function or the table does not exist
    case 'PGRST202': case '42883': case 'PGRST205': case '42P01': return { status: 503, error: 'not_available' }
    default: return { status: 500, error: 'revision_action_failed' }
  }
}

// ─── After the approval ───────────────────────────────────────────────────────

/**
 * Whether the CMS asks `generate-translated-audio` for the approved version (contract, "O que fica
 * com o dev", item 4): the name or description changed (`text_changed`, the database deleted the old
 * translations), the route has no ready translation yet, or the version has stop text (each
 * version starts with no stop translation, BR-ROTA-008 item 5, BR-ROTA-009 item 7.c).
 */
export function needsTranslationAfterApproval(input: {
  textChanged: boolean
  routeTranslationReady: boolean
  narratedStops: number
}): boolean {
  return input.textChanged || !input.routeTranslationReady || input.narratedStops > 0
}

// ─── Diff between the version on the air and the pending one ─────────────────

export type FieldName = 'name' | 'description' | 'visibility' | 'cover'
export type StopChange = 'added' | 'removed' | 'edited' | 'moved' | 'same'

export interface RevisionDiff {
  /** No version on the air: a first submission, nothing to compare. */
  first: boolean
  fields: Array<{ field: FieldName; before: string | null; after: string | null }>
  stops: Array<{ kind: RevisionStop['kind']; ref: string; title: string | null; change: StopChange }>
  /** The joined line changed (a trip came in or left the diary). */
  lineChanged: boolean
}

const stopKey = (s: Pick<RevisionStop, 'kind' | 'ref'>) => `${s.kind}:${s.ref}`
/** A changed "o que tem no local", tips included, is an edit the curator has to see (BR-ROTA-006 item 10). */
const placeDetailsKey = (d: PlaceDetails | undefined) => JSON.stringify(placeDetailEntries(d ?? {}))

/**
 * What changed from the version on the air to the pending one, in the pending order, removed stops
 * at the end. `moved` is a stop kept in both whose place among the kept stops changed.
 */
export function diffRevisions(
  live: (Pick<RevisionContent, 'name' | 'description' | 'visibility' | 'cover_photo_key' | 'stops'> & { linestring?: unknown }) | null,
  pending: Pick<RevisionContent, 'name' | 'description' | 'visibility' | 'cover_photo_key' | 'stops'> & { linestring?: unknown },
): RevisionDiff {
  if (!live) {
    return {
      first: true,
      fields: [],
      stops: pending.stops.map((s) => ({ kind: s.kind, ref: s.ref, title: s.title, change: 'added' as const })),
      lineChanged: false,
    }
  }
  const fields: RevisionDiff['fields'] = []
  const field = (name: FieldName, before: string | null, after: string | null) => {
    if ((before ?? null) !== (after ?? null)) fields.push({ field: name, before: before ?? null, after: after ?? null })
  }
  field('name', live.name, pending.name)
  field('description', live.description, pending.description)
  field('visibility', live.visibility, pending.visibility)
  field('cover', live.cover_photo_key, pending.cover_photo_key)

  const liveByKey = new Map(live.stops.map((s) => [stopKey(s), s]))
  const pendingKeys = new Set(pending.stops.map(stopKey))
  const keptLive = live.stops.map(stopKey).filter((k) => pendingKeys.has(k))
  const keptPending = pending.stops.map(stopKey).filter((k) => liveByKey.has(k))

  const stops: RevisionDiff['stops'] = pending.stops.map((s) => {
    const before = liveByKey.get(stopKey(s))
    if (!before) return { kind: s.kind, ref: s.ref, title: s.title, change: 'added' as const }
    const edited = before.title !== s.title || before.description !== s.description
      || before.photo_keys.join('|') !== s.photo_keys.join('|')
      || before.categories.join('|') !== s.categories.join('|')
      || placeDetailsKey(before.place_details) !== placeDetailsKey(s.place_details)
    if (edited) return { kind: s.kind, ref: s.ref, title: s.title, change: 'edited' as const }
    const moved = keptLive.indexOf(stopKey(s)) !== keptPending.indexOf(stopKey(s))
    return { kind: s.kind, ref: s.ref, title: s.title, change: moved ? 'moved' as const : 'same' as const }
  })
  for (const s of live.stops) {
    if (!pendingKeys.has(stopKey(s))) stops.push({ kind: s.kind, ref: s.ref, title: s.title, change: 'removed' })
  }
  const lineChanged = JSON.stringify(live.linestring ?? null) !== JSON.stringify(pending.linestring ?? null)
  return { first: false, fields, stops, lineChanged }
}

// ─── The line on the map ──────────────────────────────────────────────────────

/**
 * Splits the joined line into the recorded stretches and the uncovered ones (BR-ROTA-008 item 7:
 * the server already kept only the joins of 2,000 m or more; the CMS keeps no threshold). An
 * uncovered stretch is the straight join between `from_index` and `to_index`.
 */
export function splitLineAtGaps(line: LatLng[], segments: UncoveredSegment[]): { recorded: LatLng[][]; uncovered: LatLng[][] } {
  const recorded: LatLng[][] = []
  const uncovered: LatLng[][] = []
  let cursor = 0
  const sorted = [...segments].sort((a, b) => a.from_index - b.from_index)
  for (const s of sorted) {
    if (s.from_index < cursor || s.to_index <= s.from_index || s.to_index >= line.length) continue
    const piece = line.slice(cursor, s.from_index + 1)
    if (piece.length >= 2) recorded.push(piece)
    uncovered.push([line[s.from_index], line[s.to_index]])
    cursor = s.to_index
  }
  const tail = line.slice(cursor)
  if (tail.length >= 2) recorded.push(tail)
  return { recorded, uncovered }
}

// ─── Promotion of an annotation to a POI (BR-ROTA-009) ───────────────────────

export interface PromotionInput {
  annotationId: string
  name: string
  description: string
  city: string
  country: string
  state: string | null
  photoKey: string | null
}

export type PromotionError = 'invalid_annotation' | NewPoiFieldsError | 'invalid_photo'

/** The text of a POI the curator creates: name, description, city and country required, state optional. */
export interface NewPoiFields {
  name: string
  description: string
  city: string
  country: string
  state: string | null
}

export type NewPoiFieldsError = 'name_required' | 'description_required' | 'city_required' | 'country_required'

/**
 * The fields of a POI born from the CMS, trimmed. One check for the two doors that create one: the
 * promotion of an annotation (BR-ROTA-009) and the partner's place suggestion (BR-B2B-073 item 3.b).
 */
export function parseNewPoiFields(body: unknown): { ok: true; fields: NewPoiFields } | { ok: false; error: NewPoiFieldsError } {
  const b = (body ?? {}) as Record<string, unknown>
  const t = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  if (!t(b.name)) return { ok: false, error: 'name_required' }
  if (!t(b.description)) return { ok: false, error: 'description_required' }
  if (!t(b.city)) return { ok: false, error: 'city_required' }
  if (!t(b.country)) return { ok: false, error: 'country_required' }
  return { ok: true, fields: { name: t(b.name), description: t(b.description), city: t(b.city), country: t(b.country), state: t(b.state) || null } }
}

/** The body of the promotion. The text is the author's, corrected only (BR-ROTA-009 item 2). */
export function parsePromotion(body: unknown): { ok: true; input: PromotionInput } | { ok: false; error: PromotionError } {
  const b = (body ?? {}) as Record<string, unknown>
  if (!isUuid(b.annotationId)) return { ok: false, error: 'invalid_annotation' }
  const fields = parseNewPoiFields(b)
  if (!fields.ok) return fields
  if (b.photoKey !== undefined && b.photoKey !== null && (typeof b.photoKey !== 'string' || !b.photoKey)) {
    return { ok: false, error: 'invalid_photo' }
  }
  return { ok: true, input: { annotationId: b.annotationId, ...fields.fields, photoKey: (b.photoKey as string | null | undefined) ?? null } }
}

/**
 * Whether the curator can turn an annotation into a POI by hand: it needs the author's text
 * (BR-ROTA-009, edge case), and an establishment becomes a place at the approval, never a POI
 * (BR-ROTA-009 item 1.e; `core.promote_annotation_to_poi` refuses it with TGW22).
 */
export function canPromote(stop: Pick<RevisionStop, 'kind' | 'title' | 'description' | 'point_type'>): boolean {
  return stop.kind === 'annotation' && stop.point_type !== 'establishment' && Boolean(stop.title || stop.description)
}

/**
 * What approving the version does with a stop, so the curator knows before deciding (#1417):
 *
 * - `tuggi_poi`: a POI of the Tuggi already on the air; nothing is born.
 * - `keeps`: the annotation became a POI or a place before; it stands as it is.
 * - `creates_poi`: an attraction with text becomes a narrated POI (BR-ROTA-009 item 1).
 * - `creates_place`: an establishment with its name becomes a place (BR-ROTA-009 item 1.e).
 * - `links`: an establishment linked to a place on the air plays there; nothing is born, while the
 *   link holds (the database checks it at the approval, `core.route_stop_link_target`).
 * - `none`: no text (an attraction) or no name (an establishment); nothing is born.
 *
 * Only what the screen says: the approval decides in the database
 * (`core.publish_route_annotations_as_pois`), and this reads the same fields it reads.
 */
export type ApprovalFate = 'tuggi_poi' | 'keeps' | 'creates_poi' | 'creates_place' | 'links' | 'none'

export function approvalFate(
  stop: Pick<RevisionStop, 'kind' | 'title' | 'description' | 'point_type' | 'linked'>,
  promotedId: string | null | undefined,
): ApprovalFate {
  if (stop.kind === 'poi') return 'tuggi_poi'
  if (promotedId) return 'keeps'
  const title = stop.title?.trim() ?? ''
  if (stop.point_type === 'establishment') {
    if (!title) return 'none'
    return stop.linked ? 'links' : 'creates_place'
  }
  return title || stop.description?.trim() ? 'creates_poi' : 'none'
}

/**
 * Where the chosen photo is copied in the public POI bucket (BR-ROTA-009 item 3). The file name is
 * the photo id, so a repeated promotion writes the same object. `null` for a format the app does
 * not show (HEIC).
 */
export function promotedPhotoPath(attractionId: string, photoKey: string): string | null {
  const file = photoKey.split('/').pop() ?? ''
  const m = /^([0-9a-f-]{36})\.(jpe?g|webp|png)$/i.exec(file)
  if (!m || !isUuid(m[1])) return null
  return `user-annotations/${attractionId}/${m[1].toLowerCase()}.${m[2].toLowerCase()}`
}

export function photoContentType(path: string): string {
  if (/\.png$/i.test(path)) return 'image/png'
  if (/\.webp$/i.test(path)) return 'image/webp'
  return 'image/jpeg'
}

/** A POI next to an annotation or a suggested pin, nearest first. */
export interface NearbyPoi {
  id: string
  name: string
  city: string | null
  country: string | null
  /** `primary_category`, the slug of the catalog. */
  category: string | null
  /** `false` while the POI waits for the usual review: linked to a suggestion, it shows off the air. */
  approved: boolean
  distance_m: number
}

/** Degrees of latitude and longitude that cover `radiusM` around `lat`, for the bounding box. */
export function boundingBox(point: LatLng, radiusM: number): { minLat: number; maxLat: number; minLng: number; maxLng: number } {
  const dLat = radiusM / 111_320
  const dLng = radiusM / (111_320 * Math.max(Math.cos((point.lat * Math.PI) / 180), 0.01))
  return { minLat: point.lat - dLat, maxLat: point.lat + dLat, minLng: point.lng - dLng, maxLng: point.lng + dLng }
}
