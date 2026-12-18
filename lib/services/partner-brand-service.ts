/**
 * Reads and writes of the Tuggi do parceiro in the CMS (#1257; contract
 * `docs/contracts/tuggi-do-parceiro.md` §5). Server only: every function runs on the service role,
 * after `withAuth({ roles: ['admin'] })` proved an active CMS admin. `partner.*` exists for the
 * service role alone (no USAGE for anon or authenticated).
 *
 * - Queue: `partner.partner_brands` with `logo_status = 'pending'`, oldest first, each logo signed
 *   from the private bucket `partner-logos` (`createSignedUrls`; `getPublicUrl` does not serve).
 * - Decision: `partner.cms_decide_partner_logo` with the CMS user as `p_actor`; `TGB71` = the file
 *   is not the pending one any more.
 * - Pilot: upsert on `client_id` that writes the two pilot columns only.
 * - Settings: the term from `drive.reward_settings_map`, the three switches from
 *   `drive.cms_get_trip_settings` (the read that already serves every switch to the CMS; only the
 *   three of this product leave this module), the packages from `partner.gift_day_packages`.
 *   The term and the switches are written by the routes that already own those writes
 *   (`/api/admin/reward-settings`, `/api/admin/trip-reminder/switches`).
 * - Place suggestions (#1261, §10.3): `partner.cms_list_partner_pick_suggestions` and
 *   `partner.cms_decide_partner_pick_suggestion`; `created` makes the POI by the common path first.
 *
 * The Wi-Fi of the brand row is never selected here (BR-B2B-070 item 6.b). Logs carry the SQLSTATE
 * only, never a row.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import {
  BRAND_TERM_KEY,
  LOGO_SIGNED_URL_TTL_S,
  PARTNER_LOGO_BUCKET,
  classifyPartnerBrandError,
  pickPartnerSwitches,
  type ClientBrand,
  type GiftPackage,
  type LogoDecision,
  type PackagePrice,
  type PartnerBrandError,
  type PartnerBrandSettings,
  type PendingLogo,
  type PilotWindow,
} from '@/lib/partner-brand/brand'
import type { PlaceSuggestion, SuggestionDecision, SuggestionRow } from '@/lib/partner-brand/suggestions'
import { nearbyPois } from '@/lib/services/route-revision-service'
import { POICreationService } from '@/lib/services/poi-creation.service'

export type Outcome<T> = { ok: true; value: T } | { ok: false; error: PartnerBrandError }

/** Never larger than a handful; the cap keeps a runaway queue bounded. */
const QUEUE_LIMIT = 200

const BRAND_COLUMNS =
  'client_id, logo_path, logo_status, logo_submitted_at, logo_decided_at, logo_rejection_reason, approved_logo_path, pilot_starts_at, pilot_ends_at, gift_days, brand_color, brand_ink, brand_color_refusal'

const failed = (code: PartnerBrandError['code']): { ok: false; error: PartnerBrandError } => ({ ok: false, error: { code } })

/** Signs each path once; a path the storage refused comes back without a URL (the card says so). */
async function signLogos(db: SupabaseClient, paths: (string | null)[]): Promise<Map<string, string>> {
  const unique = [...new Set(paths.filter((p): p is string => !!p))]
  const urls = new Map<string, string>()
  if (unique.length === 0) return urls
  const signed = await db.storage.from(PARTNER_LOGO_BUCKET).createSignedUrls(unique, LOGO_SIGNED_URL_TTL_S)
  if (signed.error) console.error('[partner-brand] sign failed')
  for (const s of signed.data ?? []) if (s.path && s.signedUrl) urls.set(s.path, s.signedUrl)
  return urls
}

export async function listPendingLogos(db: SupabaseClient): Promise<Outcome<PendingLogo[]>> {
  const { data, error } = await db
    .schema('partner')
    .from('partner_brands')
    .select('client_id, logo_path, logo_submitted_at, approved_logo_path, client:clients(name)')
    .eq('logo_status', 'pending')
    .order('logo_submitted_at', { ascending: true })
    .limit(QUEUE_LIMIT)
  if (error) {
    console.error('[partner-brand] queue refused:', error.code)
    return failed('read_failed')
  }
  const rows = (data ?? []) as unknown as {
    client_id: string
    logo_path: string
    logo_submitted_at: string | null
    approved_logo_path: string | null
    client: { name: string | null } | { name: string | null }[] | null
  }[]
  const urls = await signLogos(db, rows.flatMap((r) => [r.logo_path, r.approved_logo_path]))
  return {
    ok: true,
    value: rows.map((r) => {
      const client = Array.isArray(r.client) ? r.client[0] : r.client
      return {
        client_id: r.client_id,
        client_name: client?.name ?? null,
        logo_path: r.logo_path,
        logo_submitted_at: r.logo_submitted_at,
        logo_url: urls.get(r.logo_path) ?? null,
        approved_logo_path: r.approved_logo_path,
        approved_logo_url: r.approved_logo_path ? (urls.get(r.approved_logo_path) ?? null) : null,
      }
    }),
  }
}

/** The brand row of one client, or an empty one when nothing was saved yet. */
export async function loadClientBrand(db: SupabaseClient, clientId: string): Promise<Outcome<ClientBrand>> {
  const { data, error } = await db.schema('partner').from('partner_brands').select(BRAND_COLUMNS).eq('client_id', clientId).maybeSingle()
  if (error) {
    console.error('[partner-brand] brand read refused:', error.code)
    return failed('read_failed')
  }
  const row = (data ?? null) as Omit<ClientBrand, 'logo_url' | 'approved_logo_url'> | null
  if (!row) {
    return {
      ok: true,
      value: {
        client_id: clientId,
        logo_path: null,
        logo_status: null,
        logo_submitted_at: null,
        logo_decided_at: null,
        logo_rejection_reason: null,
        logo_url: null,
        approved_logo_path: null,
        approved_logo_url: null,
        pilot_starts_at: null,
        pilot_ends_at: null,
        gift_days: null,
        brand_color: null,
        brand_ink: null,
        brand_color_refusal: null,
      },
    }
  }
  const urls = await signLogos(db, [row.logo_path, row.approved_logo_path])
  return {
    ok: true,
    value: {
      ...row,
      logo_url: row.logo_path ? (urls.get(row.logo_path) ?? null) : null,
      approved_logo_url: row.approved_logo_path ? (urls.get(row.approved_logo_path) ?? null) : null,
    },
  }
}

export async function decideLogo(db: SupabaseClient, decision: LogoDecision, actor: string): Promise<Outcome<Record<string, unknown>>> {
  const { data, error } = await db.schema('partner').rpc('cms_decide_partner_logo', {
    p_client_id: decision.client_id,
    p_logo_path: decision.logo_path,
    p_approve: decision.approve,
    p_reason: decision.reason,
    p_actor: actor,
  })
  if (error) {
    console.error('[partner-brand] decision refused:', error.code)
    return { ok: false, error: classifyPartnerBrandError(error) }
  }
  return { ok: true, value: (data ?? {}) as Record<string, unknown> }
}

/** Insert or update of the two pilot columns only; the rest of the row is the portal's. */
export async function savePilot(db: SupabaseClient, clientId: string, pilot: PilotWindow): Promise<Outcome<PilotWindow>> {
  const { data, error } = await db
    .schema('partner')
    .from('partner_brands')
    .upsert({ client_id: clientId, ...pilot }, { onConflict: 'client_id' })
    .select('pilot_starts_at, pilot_ends_at')
    .maybeSingle()
  if (error || !data) {
    console.error('[partner-brand] pilot write refused:', error?.code ?? 'no row')
    return { ok: false, error: error ? classifyPartnerBrandError(error) : { code: 'write_failed' } }
  }
  return { ok: true, value: data as PilotWindow }
}

export async function readBrandSettings(db: SupabaseClient): Promise<Outcome<PartnerBrandSettings>> {
  const [map, trip, packages] = await Promise.all([
    db.schema('drive').rpc('reward_settings_map'),
    db.schema('drive').rpc('cms_get_trip_settings'),
    db.schema('partner').from('gift_day_packages').select('days, price_cents, price_currency').order('days', { ascending: true }),
  ])
  if (map.error || trip.error || packages.error) {
    console.error('[partner-brand] settings read refused:', map.error?.code ?? '-', trip.error?.code ?? '-', packages.error?.code ?? '-')
    return failed('read_failed')
  }
  const raw = (map.data as Record<string, unknown> | null)?.[BRAND_TERM_KEY]
  const term = typeof raw === 'number' ? raw : raw === undefined || raw === null ? Number.NaN : Number(raw)
  return {
    ok: true,
    value: {
      term_days: Number.isFinite(term) ? term : null,
      switches: pickPartnerSwitches((trip.data as { switches?: unknown } | null)?.switches),
      packages: (packages.data ?? []) as GiftPackage[],
    },
  }
}

export async function savePackagePrice(db: SupabaseClient, price: PackagePrice): Promise<Outcome<GiftPackage>> {
  const { data, error } = await db
    .schema('partner')
    .from('gift_day_packages')
    .update({ price_cents: price.price_cents, price_currency: price.price_currency })
    .eq('days', price.days)
    .select('days, price_cents, price_currency')
    .maybeSingle()
  if (error) {
    console.error('[partner-brand] price write refused:', error.code)
    return { ok: false, error: classifyPartnerBrandError(error) }
  }
  // The effect is the proof: no row back means no package of that length.
  if (!data) return failed('package_not_found')
  return { ok: true, value: data as GiftPackage }
}

// ─── Place suggestions (#1261, BR-B2B-073 item 3.b; contract §10.3) ─────────────────────────

/** The partner has at most 10 pending (item 3.a); the queue of every partner fits in one page. */
const SUGGESTION_QUEUE_LIMIT = 500

/**
 * The pending suggestions, oldest first, each with the POIs around its pin (the query of "Virar
 * POI"). `clientId` narrows to one partner, for the Marca tab of the record.
 */
export async function listPlaceSuggestions(db: SupabaseClient, clientId: string | null = null): Promise<Outcome<PlaceSuggestion[]>> {
  const read = await listPendingRows(db)
  if (!read.ok) return read
  const rows = read.value.filter((r) => !clientId || r.client_id === clientId)
  const withNearby = await Promise.all(
    rows.map(async (r) => ({
      id: r.id,
      client_id: r.client_id,
      partner_handle: r.partner_handle,
      partner_name: r.partner_name,
      client_type: r.client_type,
      name: r.name,
      latitude: Number(r.latitude),
      longitude: Number(r.longitude),
      note: r.note,
      status: r.status,
      created_at: r.created_at,
      picks_count: Number(r.picks_count ?? 0),
      pending_count: Number(r.pending_count ?? 0),
      nearby: await nearbyPois({ lat: Number(r.latitude), lng: Number(r.longitude) }, db),
    }))
  )
  return { ok: true, value: withNearby }
}

export interface SuggestionOutcome {
  decision: Record<string, unknown>
  /** The POI the CMS created for a `created` answer. */
  attraction_id: string | null
}

/** The failure of a `created` answer after the POI was born: the POI stays, in the usual review. */
export type SuggestionFailure = { ok: false; error: PartnerBrandError; attraction_id?: string }

async function decideSuggestion(
  db: SupabaseClient,
  suggestionId: string,
  decision: 'link' | 'created' | 'refuse',
  attractionId: string | null,
  reason: string | null,
  actor: string
): Promise<Outcome<Record<string, unknown>>> {
  const { data, error } = await db.schema('partner').rpc('cms_decide_partner_pick_suggestion', {
    p_suggestion_id: suggestionId,
    p_decision: decision,
    p_attraction_id: attractionId,
    p_reason: reason,
    p_actor: actor,
  })
  if (error) {
    console.error('[partner-brand] suggestion decision refused:', error.code)
    return { ok: false, error: classifyPartnerBrandError(error) }
  }
  return { ok: true, value: (data ?? {}) as Record<string, unknown> }
}

/**
 * One answer to a pending suggestion. `created` checks that the suggestion is still pending, creates
 * the POI by the common path of the curation (`POICreationService`, the one of
 * `/api/pois/create-manual`: born not approved, the usual review follows) at the partner's pin, and
 * then marks the suggestion with it. The POI is the curation's: no partner credit, not the
 * partner's POI (item 3.c), so nothing of the partner is written on it.
 *
 * `actor` is the auth user (`p_actor`, as the logo decision); `cmsUserId` is `created_by` of the POI,
 * as the common path writes it.
 */
export async function answerPlaceSuggestion(
  db: SupabaseClient,
  answer: SuggestionDecision,
  actor: string,
  cmsUserId: string
): Promise<{ ok: true; value: SuggestionOutcome } | SuggestionFailure> {
  if (answer.decision === 'link') {
    const done = await decideSuggestion(db, answer.suggestion_id, 'link', answer.attraction_id, null, actor)
    return done.ok ? { ok: true, value: { decision: done.value, attraction_id: null } } : done
  }
  if (answer.decision === 'refuse') {
    const done = await decideSuggestion(db, answer.suggestion_id, 'refuse', null, answer.reason, actor)
    return done.ok ? { ok: true, value: { decision: done.value, attraction_id: null } } : done
  }

  const queue = await listPendingRows(db)
  if (!queue.ok) return queue
  const suggestion = queue.value.find((r) => r.id === answer.suggestion_id)
  if (!suggestion) return failed('suggestion_not_pending')

  const created = await POICreationService.createPOIWithCoordinates({
    name: answer.poi.name,
    city: answer.poi.city,
    state: answer.poi.state,
    country: answer.poi.country,
    latitude: Number(suggestion.latitude),
    longitude: Number(suggestion.longitude),
    import_source: 'manual',
    source_type: 'manual',
    additionalFields: { created_by: cmsUserId, description: answer.poi.description },
  })
  if (!created.success || !created.attraction_id) {
    console.error('[partner-brand] suggestion POI not created')
    return failed('write_failed')
  }
  const done = await decideSuggestion(db, answer.suggestion_id, 'created', created.attraction_id, null, actor)
  if (!done.ok) return { ...done, attraction_id: created.attraction_id }
  return { ok: true, value: { decision: done.value, attraction_id: created.attraction_id } }
}

async function listPendingRows(db: SupabaseClient): Promise<Outcome<SuggestionRow[]>> {
  const { data, error } = await db
    .schema('partner')
    .rpc('cms_list_partner_pick_suggestions', { p_status: 'pending', p_limit: SUGGESTION_QUEUE_LIMIT, p_offset: 0 })
  if (error) {
    console.error('[partner-brand] suggestions refused:', error.code)
    return failed('read_failed')
  }
  return { ok: true, value: (data ?? []) as SuggestionRow[] }
}

/**
 * The admin sends the logo in the partner's name (#1620; BR-B2B-062 item 4.c, the operator's
 * decision of 2026-12-18): the file goes to the private bucket under a new name, then the row is
 * approved on the spot with the admin as decider. The partner's pilot and Wi-Fi are not in the
 * payload. If the row is refused, the file is removed: no orphan in the bucket.
 */
export async function uploadAdminLogo(
  db: SupabaseClient,
  clientId: string,
  bytes: Uint8Array,
  actor: string
): Promise<Outcome<{ logo_path: string }>> {
  const path = `${clientId}/${crypto.randomUUID()}.png`
  const bucket = db.storage.from(PARTNER_LOGO_BUCKET)
  const up = await bucket.upload(path, bytes, { contentType: 'image/png', upsert: false })
  if (up.error) {
    console.error('[partner-brand] logo upload refused')
    return failed('write_failed')
  }
  const now = new Date().toISOString()
  const { data, error } = await db
    .schema('partner')
    .from('partner_brands')
    .upsert(
      {
        client_id: clientId,
        logo_path: path,
        approved_logo_path: path,
        logo_status: 'approved',
        logo_submitted_at: now,
        logo_use_accepted_at: now,
        logo_decided_at: now,
        logo_decided_by: actor,
        logo_rejection_reason: null,
      },
      { onConflict: 'client_id' }
    )
    .select('logo_path')
    .maybeSingle()
  if (error || !data) {
    console.error('[partner-brand] admin logo write refused:', error?.code ?? 'no row')
    const removed = await bucket.remove([path])
    if (removed.error) console.error('[partner-brand] orphan logo not removed')
    return { ok: false, error: error ? classifyPartnerBrandError(error) : { code: 'write_failed' } }
  }
  return { ok: true, value: { logo_path: path } }
}

/** The gift package of the partner: only `gift_days`, `null` for none. The foreign key owns the list. */
export async function saveGiftDays(db: SupabaseClient, clientId: string, giftDays: number | null): Promise<Outcome<{ gift_days: number | null }>> {
  const { data, error } = await db
    .schema('partner')
    .from('partner_brands')
    .upsert({ client_id: clientId, gift_days: giftDays }, { onConflict: 'client_id' })
    .select('gift_days')
    .maybeSingle()
  if (error || !data) {
    console.error('[partner-brand] gift days write refused:', error?.code ?? 'no row')
    return { ok: false, error: error ? classifyPartnerBrandError(error) : { code: 'write_failed' } }
  }
  return { ok: true, value: data as { gift_days: number | null } }
}

/** The packages the curator can pick, from the database (BR-B2B-071 item 1). */
export async function listGiftPackages(db: SupabaseClient): Promise<Outcome<GiftPackage[]>> {
  const { data, error } = await db.schema('partner').from('gift_day_packages').select('days, price_cents, price_currency').order('days', { ascending: true })
  if (error) {
    console.error('[partner-brand] packages read refused:', error.code)
    return failed('read_failed')
  }
  return { ok: true, value: (data ?? []) as GiftPackage[] }
}

export interface SavedBrandColor {
  brand_color: string | null
  brand_ink: string | null
  brand_color_refusal: ClientBrand['brand_color_refusal']
}

/**
 * The partner's color through `partner.cms_set_partner_brand_color` (#1620; the database pairs the ink,
 * DS-MARCA-002, and writes the audit row: the route does not log again). A refused color comes back
 * without error, with `brand_color_refusal`. `42883` / `PGRST202`: the function is not there yet.
 */
export async function saveBrandColor(db: SupabaseClient, clientId: string, color: string | null, actor: string): Promise<Outcome<SavedBrandColor>> {
  const { data, error } = await db
    .schema('partner')
    .rpc('cms_set_partner_brand_color', { p_client_id: clientId, p_color: color, p_actor: actor })
  if (error) {
    console.error('[partner-brand] color write refused:', error.code)
    if (error.code === '42883' || error.code === 'PGRST202') return failed('color_unavailable')
    if (error.code === 'TGP22') return failed('invalid_color')
    if (error.code === '22023') return failed(error.details === 'client' ? 'client_not_found' : 'invalid_value')
    return failed('write_failed')
  }
  const row = (Array.isArray(data) ? data[0] : data) as SavedBrandColor | null | undefined
  if (!row) return failed('write_failed')
  return { ok: true, value: { brand_color: row.brand_color, brand_ink: row.brand_ink, brand_color_refusal: row.brand_color_refusal } }
}
