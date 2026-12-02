/**
 * THE THREE READS BEHIND THE USAGE, VALUE AND CONTENT TABS of the tourist's record.
 *
 * `core.cms_get_app_user_usage`, `core.cms_get_app_user_value` and `core.cms_get_app_user_content`,
 * all `(p_user_id uuid) returns jsonb`, called with the operator's session as the Passaporte does.
 * Every type below mirrors `docs/contracts/banco-para-cms.md` Part 33 key by key: every key always
 * comes back, absence is `null`, an empty list is `[]` and a count with no row is `0`. Nothing here
 * carries a full name, e-mail, phone, birth date, gender, coordinate or diary text
 * (BR-USUARIO-042 item 5); another person arrives as `user_id` and `nickname`.
 *
 * Not on purpose: the city of residence (BR-USUARIO-043 item 4) and the planned trips
 * (BR-USUARIO-055 item 6).
 */

/** ISO 8601 with offset, as the database prints a `timestamptz`. */
type Timestamp = string

export interface AppUserUsage {
  user_id: string
  time_zone: string
  opens_since: Timestamp
  active_days_7d: number
  active_days_30d: number
  active_days_90d: number
  /** `false`: the window starts before `opens_since`, so the number is a floor (BR-COMUNICACAO-022 item 4). */
  active_days_7d_complete: boolean
  active_days_30d_complete: boolean
  active_days_90d_complete: boolean
  /** The oldest open STILL KEPT (90 days of retention), never the first open of the account's life. */
  earliest_open_kept_at: Timestamp | null
  last_open_at: Timestamp | null
  last_used_at: Timestamp | null
  traveler: {
    travel_party: string | null
    /** Never `[]`: no answer is `null`. */
    travel_modes: string[] | null
    travel_frequency: string | null
    age_range: string | null
  }
}

export interface AppUserPartnerRef {
  name: string | null
  handle: string | null
  client_type: string | null
}

export interface AppUserValue {
  user_id: string
  purchases: {
    count: number
    paid_usd: number
    paid_by_currency: Array<{ currency: string; amount: number }>
    first_at: Timestamp | null
    last_at: Timestamp | null
  }
  refunds: {
    count: number
    refunded_usd: number
  }
  first_purchase_at: Timestamp | null
  referrals: {
    brought: number
    activated: number
    brought_by: {
      user_id: string | null
      nickname: string | null
      redeemed_at: Timestamp
      redeemed_via: string
      status: string
      activated_at: Timestamp | null
    } | null
  }
  attribution: {
    source: string | null
    tier: string | null
    attributed_at: Timestamp | null
    partner: ({ id: string } & AppUserPartnerRef) | null
    first_event: {
      recorded_at: Timestamp
      occurred_at: Timestamp | null
      matched_by: string
      mechanism: string | null
      outcome: string
      partner_id: string | null
      utm_source: string | null
      utm_medium: string | null
      utm_campaign: string | null
    } | null
  }
  partner_audience: Array<{
    client_id: string
    name: string | null
    handle: string | null
    client_type: string
    origin: string
    joined_at: Timestamp
    /** `null` is "did not answer", never `false`. */
    contact_consent: boolean | null
  }>
}

export interface AppUserContent {
  user_id: string
  discovered_pois: {
    total: number
    live: number
    listeners: number
    items: Array<{
      id: string
      name: string
      entity_kind: string
      live: boolean
      created_at: Timestamp | null
      approved_at: Timestamp | null
    }>
  }
  story_feedback: {
    up: number
    down: number
    down_by_reason: { disliked: number; wrong_info: number; no_reason: number }
    comments_total: number
    latest_comments: Array<{
      id: string
      created_at: Timestamp
      target_kind: string
      attraction_id: string | null
      route_id: string | null
      item_name: string | null
      language: string | null
      reason: string | null
      /** Free text the tourist typed: printed as text, never as HTML (BR-CONTEUDO-009 item 7). */
      comment: string
    }>
  }
  diaries: {
    diaries: number
    open: boolean
    last_opened_at: Timestamp | null
    annotations: number
    photos: number
  }
}

export interface AppUserInsights {
  usage: AppUserUsage
  value: AppUserValue
  content: AppUserContent
}

export type AppUserInsightKind = keyof AppUserInsights

export const APP_USER_INSIGHT_RPC: Record<AppUserInsightKind, string> = {
  usage: 'cms_get_app_user_usage',
  value: 'cms_get_app_user_value',
  content: 'cms_get_app_user_content',
}

/**
 * What the screen does with an answer. `forbidden` is the 42501 of `core.assert_platform_admin()`;
 * `not_found` is P0002, an account without `drive.profiles`. Everything else is `failed`, with a retry.
 */
export type InsightAnswer<D> =
  | { status: 'ready'; data: D }
  | { status: 'forbidden' }
  | { status: 'not_found' }
  | { status: 'failed' }

export type AppUserInsightAnswer<K extends AppUserInsightKind> = InsightAnswer<AppUserInsights[K]>

interface RpcClient {
  schema(name: string): {
    rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string } | null }>
  }
}

/** supabase-js resolves with `{ error }` and never rejects; a network failure still throws, so both land here. */
export async function readAppUserInsight<K extends AppUserInsightKind>(
  supabase: RpcClient,
  kind: K,
  userId: string
): Promise<AppUserInsightAnswer<K>> {
  try {
    const { data, error } = await supabase.schema('core').rpc(APP_USER_INSIGHT_RPC[kind], { p_user_id: userId })
    if (error) {
      if (error.code === '42501') return { status: 'forbidden' }
      if (error.code === 'P0002') return { status: 'not_found' }
      console.error(`[app-user-insights] ${APP_USER_INSIGHT_RPC[kind]} failed:`, error.code)
      return { status: 'failed' }
    }
    if (!data || typeof data !== 'object') return { status: 'failed' }
    return { status: 'ready', data: data as AppUserInsights[K] }
  } catch {
    return { status: 'failed' }
  }
}

/** A tab with nothing to show: the empty state instead of a page of zeros and dashes. */
export function isUsageEmpty(u: AppUserUsage): boolean {
  const t = u.traveler
  return (
    u.active_days_90d === 0 && !u.last_open_at && !u.last_used_at &&
    !t.travel_party && !t.travel_modes?.length && !t.travel_frequency && !t.age_range
  )
}

export function isValueEmpty(v: AppUserValue): boolean {
  const a = v.attribution
  return (
    v.purchases.count === 0 && v.refunds.count === 0 && !v.first_purchase_at &&
    v.referrals.brought === 0 && !v.referrals.brought_by &&
    !a.source && !a.partner && !a.first_event && v.partner_audience.length === 0
  )
}

export function isContentEmpty(c: AppUserContent): boolean {
  return (
    c.discovered_pois.total === 0 && c.story_feedback.up === 0 && c.story_feedback.down === 0 &&
    c.diaries.diaries === 0 && c.diaries.annotations === 0 && c.diaries.photos === 0
  )
}
