/**
 * The switches of the single model (#1530, BR-MONETIZACAO-092 item 9, BR-CONTEUDO-011 item 10.d, BR-ROTA-009 7.g):
 * what the free account hears, by kind of content, and the size of the sample of a creator's route. The read is
 * `GET /api/admin/content-switches`; the writes are the two doors that already exist, one per table
 * (`PATCH /api/admin/trip-reminder/switches` and `PATCH /api/admin/reward-settings`), so there is one writer each.
 */

/** The three switches, in the order the screen shows them (spec of #1530, section 1). */
export const CONTENT_SWITCH_KEYS = ['content.free_short_audio', 'content.free_short_creator', 'content.free_short_place'] as const
export type ContentSwitchKey = (typeof CONTENT_SWITCH_KEYS)[number]

/** BR-ROTA-009 item 7.g.iii: how many stops with the creator's text the free account hears whole. In `drive.reward_settings`. */
export const SAMPLE_KEY = 'content.creator_route_full_stops'

export interface ContentSwitch {
  key: ContentSwitchKey
  /** `null`: the key is not in the database (the migration of Parte 38 did not run). Never read as off. */
  is_on: boolean | null
  rule_id: string | null
  updated_at: string | null
  /** Who changed it last: the CMS name, else the e-mail. `null` with `updated_at` = an account that is gone. */
  updated_by_name: string | null
}

export interface ContentSwitchesEnvelope {
  switches: ContentSwitch[]
  /** The sample, for `RewardSettingsTable`; `null` when the key is not in the database. */
  sample: { key: string; value: number; unit: 'count'; rule_id: 'BR-ROTA-009' } | null
}

export interface SwitchRow {
  key?: unknown
  is_on?: unknown
  rule_id?: unknown
  updated_at?: unknown
  updated_by?: unknown
}

/**
 * Puts the rows read from `drive.feature_switches` in the fixed order, one per key, and a missing key as `is_on: null`.
 * `names` maps an `updated_by` to the name shown.
 */
export function normalizeContentSwitches(rows: SwitchRow[] | null, names: Record<string, string>): ContentSwitch[] {
  return CONTENT_SWITCH_KEYS.map((key) => {
    const row = (rows ?? []).find((r) => r?.key === key)
    if (!row) return { key, is_on: null, rule_id: null, updated_at: null, updated_by_name: null }
    const by = typeof row.updated_by === 'string' ? row.updated_by : null
    return {
      key,
      is_on: row.is_on === true,
      rule_id: typeof row.rule_id === 'string' ? row.rule_id : null,
      updated_at: typeof row.updated_at === 'string' ? row.updated_at : null,
      updated_by_name: by ? (names[by] ?? null) : null,
    }
  })
}

/** The sample from `drive.reward_settings_map()`: a whole number from 1 up (`reward_settings_value_ck`), else absent. */
export function sampleOf(map: Record<string, unknown> | null): ContentSwitchesEnvelope['sample'] {
  const raw = map?.[SAMPLE_KEY]
  const value = typeof raw === 'number' ? raw : Number(raw)
  if (raw === undefined || raw === null || !Number.isFinite(value)) return null
  return { key: SAMPLE_KEY, value, unit: 'count', rule_id: 'BR-ROTA-009' }
}

/**
 * The switches that have no effect as they stand. Creators' content needs the points' switch: without it the free
 * account has no guide at all (BR-MONETIZACAO-092 item 1), and so does the sample (BR-ROTA-009 7.g.vi). The places'
 * switch does not: it decides what every tier hears of a place that stopped paying (BR-CONTEUDO-011 10.d).
 */
export function withoutEffect(switches: ContentSwitch[]): { creator: boolean; sample: boolean } {
  const audioOn = switches.find((s) => s.key === 'content.free_short_audio')?.is_on === true
  const creatorOn = switches.find((s) => s.key === 'content.free_short_creator')?.is_on === true
  return { creator: creatorOn && !audioOn, sample: !audioOn }
}

/** The message id of a key under `ContentSwitches.items` (dots are next-intl's separators). */
export const itemId = (key: ContentSwitchKey): string => key.slice('content.'.length)
