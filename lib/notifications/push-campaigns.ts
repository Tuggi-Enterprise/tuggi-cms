/**
 * Push campaigns ("réguas de push") in the CMS, BR-COMUNICACAO-019 item 12 (epic #1312, #1318).
 *
 * Every automatic push of the server is a campaign the operator edits: the list
 * (`core.cms_list_push_campaigns`), one campaign (`core.cms_get_push_campaign`), its writes
 * (`cms_save_push_campaign`, `cms_save_push_campaign_texts`, `cms_set_push_campaign_active`) and the
 * live audience count (`cms_push_campaign_audience_count`). The names and shapes are the interface
 * fixed in #1314; this module owns the client side of them: constants, the shape checks the API
 * routes run before any RPC, the draft validation of the page and the labels' arithmetic.
 *
 * No Tailwind class lives here (the Tailwind content scan does not read `lib/`).
 */

/** The server push languages, in the order of the grid (BR-IDIOMA-001 item 3). */
export const PUSH_CAMPAIGN_LANGUAGES = ['pt', 'en', 'es', 'fr', 'it', 'de'] as const
export type PushCampaignLanguage = (typeof PUSH_CAMPAIGN_LANGUAGES)[number]
/** The languages the "translate" button fills from Portuguese (BR-COMUNICACAO-019 12.e). */
export const TRANSLATION_TARGETS = ['en', 'es', 'fr', 'it', 'de'] as const satisfies readonly PushCampaignLanguage[]

/**
 * Title and body ceilings of a push, counted without the `{{variables}}`. The owner is the database
 * (`drive.push_text_max`, read through the `limits` of `core.cms_get_push_campaign`, contract Part
 * 32): these two are only the fallback when a campaign comes without `limits` (a new campaign).
 */
export const PUSH_TITLE_MAX = 40
export const PUSH_BODY_MAX = 110
/** Name of a campaign the operator creates (`cms_campaign`). */
export const PUSH_CAMPAIGN_NAME_MAX = 60
/** Hard ceiling of any text field the API accepts, so a pasted novel never reaches an RPC. */
export const PUSH_FIELD_CEILING = 1000

/**
 * Quiet hours of the unrequested push and the window a scheduled campaign may pick
 * (BR-COMUNICACAO-019 item 5: silence from 22:00 to 08:00; 5.a: scheduled from 8 to 21).
 */
export const QUIET_FROM_HOUR = 22
export const QUIET_UNTIL_HOUR = 8
export const SEND_HOURS: readonly number[] = Array.from({ length: 14 }, (_, i) => i + 8)

/** Days of the week as the database stores them: 0 = Sunday. */
export const WEEK_DAYS = [0, 1, 2, 3, 4, 5, 6] as const

/** The base of an open rate (DS-COMPONENTE-100): below it only the count is shown. */
export const OPEN_RATE_MIN_BASE = 30

export const AUDIENCE_DAYS_MIN = 1
export const AUDIENCE_DAYS_MAX = 365
export const AUDIENCE_DEFAULT_OPENED_DAYS = 7
export const AUDIENCE_DEFAULT_INACTIVE_DAYS = 14
export const MAX_SENDS_MIN = 1
export const MAX_SENDS_MAX = 999

/** Debounce of the live audience count after the last filter change (spec 3.4). */
export const AUDIENCE_COUNT_DEBOUNCE_MS = 500

export const PUSH_CAMPAIGN_REGIONS = ['BR', 'EU', 'OTHER'] as const
export type PushCampaignRegion = (typeof PUSH_CAMPAIGN_REGIONS)[number]

export const PUSH_CAMPAIGN_FEATURES = [
  'story',
  'custom_route',
  'passport',
  'missions',
  'referral',
  'trip_planned',
  'travel_diary',
  'saved_place',
] as const
export type PushCampaignFeature = (typeof PUSH_CAMPAIGN_FEATURES)[number]

/**
 * The modules where the ORDER of the variants decides what is sent: the module tries the first
 * variant and falls to the next (BR-COMUNICACAO-019 12.c). Everywhere else the person's situation
 * picks the variant, and an order button would change nothing.
 */
export const ORDERED_MODULES: readonly string[] = ['nearby_event_or_place', 'nearby_route']

/** Variant split by the end of the account id (copy `variants.split_hint`). */
const SPLIT_MODULES: readonly string[] = ['hours_expiring']

/** The kind of every campaign the operator creates; the 16 of today keep their own. */
export const CMS_CAMPAIGN_KIND = 'cms_campaign'

/**
 * Kinds whose `data.type` is the kind itself AND that the push report already names, so the
 * "see in the push report" link can pre-select the chip. The others link without a filter.
 */
const REPORT_TYPE_KINDS: readonly string[] = [
  'weekly_thursday_local',
  'weekly_saturday_local',
  'weekly_first_sunday_local',
  'ranking_streak_at_risk',
  'ranking_rank_at_risk',
  'ranking_rank_drop',
  'hours_expiring',
  CMS_CAMPAIGN_KIND,
]

export type PushCampaignTrigger = 'schedule' | 'event'
export type PushCampaignForm = 'other' | 'one'

export interface PushCampaignAudience {
  never_guide?: boolean
  opened_within_days?: number
  inactive_for_days?: number
  region?: PushCampaignRegion[]
  features_used?: PushCampaignFeature[]
  features_not_used?: PushCampaignFeature[]
}

export interface PushText {
  title: string
  body: string
}

/** `texts` in the bundle shape: variant → language → form → title and body. */
export type PushCampaignTexts = Record<string, Partial<Record<string, Partial<Record<PushCampaignForm, PushText>>>>>

export interface PushCampaignRow {
  id: string
  name: string
  push_kind: string
  trigger: PushCampaignTrigger
  module: string
  is_active: boolean
  is_requested: boolean
  days_of_week: number[] | null
  local_hours: number[] | null
  sent_7d: number | null
  opened_7d: number | null
  /** Local dates, NULL on the 16 kinds (contract Part 32), so an ended campaign never reads "On". */
  starts_on?: string | null
  ends_on?: string | null
}

export interface PushCampaign {
  id: string
  name: string
  push_kind: string
  trigger: PushCampaignTrigger
  module: string
  variant_order: string[]
  days_of_week: number[]
  local_hours: number[]
  audience: PushCampaignAudience
  max_sends_per_person: number | null
  starts_on: string | null
  ends_on: string | null
  is_active: boolean
  is_requested: boolean
  updated_at: string | null
  texts: PushCampaignTexts
  /** Variables each variant may use, by name without braces. */
  variables: Record<string, string[]>
  /** Length ceilings per variant (`drive.push_text_max`); the inbox letter of the welcome takes more. */
  limits?: PushTextLimitsByVariant
}

export interface PushTextLimits {
  title: number
  body: number
}
export type PushTextLimitsByVariant = Record<string, Partial<PushTextLimits> | undefined>

/** What `cms_save_push_campaign` receives. Event campaigns send only id and variant order. */
export interface PushCampaignPayload {
  id?: string
  name?: string
  variant_order?: string[]
  days_of_week?: number[]
  local_hours?: number[]
  audience?: PushCampaignAudience
  max_sends_per_person?: number | null
  starts_on?: string | null
  ends_on?: string | null
}

// ── Variables ────────────────────────────────────────────────────────────────────────────────

const VARIABLE = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g
/** A `{name}` with single braces, the old Thursday and Saturday format. */
const SINGLE_BRACES = /(?<!\{)\{([a-zA-Z0-9_]+)\}(?!\})/

export function variablesIn(text: string): string[] {
  const found = new Set<string>()
  for (const match of text.matchAll(VARIABLE)) found.add(match[1])
  return [...found]
}

/** The text as the length rule reads it: no `{{variable}}`, trimmed. */
export function stripVariables(text: string): string {
  return text.replace(VARIABLE, '').trim()
}

export function measurePushText(text: string): number {
  return stripVariables(text).length
}

export function fillVariables(text: string, values: Record<string, string>): string {
  return text.replace(VARIABLE, (whole, name: string) => values[name] ?? whole)
}

// ── Reading the campaign ─────────────────────────────────────────────────────────────────────

/**
 * The variants in the order the page shows them: `variant_order`, then any variant with text, then
 * any variant the sender reads (the keys of `variables`). The save replaces the whole copy and the
 * database refuses it when a variant the sender reads is missing (contract Part 32), so every one
 * of them is on the page.
 */
export function variantsOf(campaign: Pick<PushCampaign, 'variant_order' | 'texts'> & Partial<Pick<PushCampaign, 'variables'>>): string[] {
  const order = [...(campaign.variant_order ?? [])]
  for (const key of [...Object.keys(campaign.texts ?? {}), ...Object.keys(campaign.variables ?? {})]) {
    if (!order.includes(key)) order.push(key)
  }
  return order.length ? order : ['default']
}

const isPositiveInt = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0

/** The ceilings of a variant: the database's `limits`, else 40 and 110. */
export function limitsOf(limits: PushTextLimitsByVariant | null | undefined, variant: string): PushTextLimits {
  const title = limits?.[variant]?.title
  const body = limits?.[variant]?.body
  return { title: isPositiveInt(title) ? title : PUSH_TITLE_MAX, body: isPositiveInt(body) ? body : PUSH_BODY_MAX }
}

/** The forms the database gave a variant: `one` only where some language carries it. */
export function formsOf(texts: PushCampaignTexts, variant: string): PushCampaignForm[] {
  const byLanguage = texts[variant] ?? {}
  return Object.values(byLanguage).some((forms) => forms?.one) ? ['one', 'other'] : ['other']
}

/** Variables of a variant: the database's list, else what the Portuguese text uses. */
export function variablesOf(campaign: Pick<PushCampaign, 'variables' | 'texts'>, variant: string): string[] {
  const listed = campaign.variables?.[variant]
  if (Array.isArray(listed)) return listed
  const pt = campaign.texts?.[variant]?.pt ?? {}
  return variablesIn(Object.values(pt).map((f) => `${f?.title ?? ''} ${f?.body ?? ''}`).join(' '))
}

/** The variable a plural form counts on, for the "when it is 1" label. */
export function pluralVariableOf(variables: readonly string[]): string {
  return variables.find((v) => ['count', 'heard', 'missed'].includes(v)) ?? variables[0] ?? ''
}

export type VariantOrderHint = 'order_hint' | 'split_hint' | 'by_fact_hint'

export function variantOrderHint(module: string): VariantOrderHint {
  if (ORDERED_MODULES.includes(module)) return 'order_hint'
  if (SPLIT_MODULES.includes(module)) return 'split_hint'
  return 'by_fact_hint'
}

export function reportTypeOf(pushKind: string): string | null {
  return REPORT_TYPE_KINDS.includes(pushKind) ? pushKind : null
}

/** Sends per week of a scheduled campaign: days × hours (spec 3.4). */
export function weeklySends(days: readonly number[], hours: readonly number[]): number {
  return days.length * hours.length
}

// ── Status (spec 2.3) ────────────────────────────────────────────────────────────────────────

export type PushCampaignStatus =
  | { kind: 'on' }
  | { kind: 'off' }
  | { kind: 'starts'; date: string }
  | { kind: 'ended'; date: string }

/** `YYYY-MM-DD` of today in São Paulo, the date the operator's calendar reads. */
export function todayInSaoPaulo(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(now)
}

export function campaignStatus(
  row: Pick<PushCampaignRow, 'is_active' | 'starts_on' | 'ends_on'>,
  today: string
): PushCampaignStatus {
  if (!row.is_active) return { kind: 'off' }
  if (row.ends_on && row.ends_on < today) return { kind: 'ended', date: row.ends_on }
  if (row.starts_on && row.starts_on > today) return { kind: 'starts', date: row.starts_on }
  return { kind: 'on' }
}

/** Scheduled first, then by first day (every day first) and first hour; events by display name. */
export function sortCampaigns<T extends PushCampaignRow>(rows: T[], nameOf: (row: T) => string, locale: string): {
  schedule: T[]
  event: T[]
} {
  const firstOf = (values: number[] | null | undefined) => (values && values.length ? Math.min(...values) : 99)
  const dayKey = (row: T) => ((row.days_of_week?.length ?? 0) === 7 ? -1 : firstOf(row.days_of_week))
  const schedule = rows
    .filter((r) => r.trigger !== 'event')
    .sort((a, b) => dayKey(a) - dayKey(b) || firstOf(a.local_hours) - firstOf(b.local_hours))
  const collator = new Intl.Collator(locale)
  const event = rows.filter((r) => r.trigger === 'event').sort((a, b) => collator.compare(nameOf(a), nameOf(b)))
  return { schedule, event }
}

// ── Draft validation (spec 3.3 to 3.6, 4) ────────────────────────────────────────────────────

export interface PushCampaignDraft {
  name: string
  isNew: boolean
  isCmsCampaign: boolean
  trigger: PushCampaignTrigger
  module: string
  variants: string[]
  texts: PushCampaignTexts
  /** Forms per variant, as the database gave them. */
  forms: Record<string, PushCampaignForm[]>
  variables: Record<string, string[]>
  /** Ceilings per variant as the database gave them; a variant without one takes 40 and 110. */
  limits?: PushTextLimitsByVariant
  days_of_week: number[]
  local_hours: number[]
  audience: PushCampaignAudience
  /** Raw input of the audience day fields, so "abc" is an error rather than a silent 7. */
  openedDaysInput: string
  inactiveDaysInput: string
  opensMode: 'any' | 'opened' | 'inactive'
  regions: PushCampaignRegion[]
  maxSendsInput: string
  limitMode: 'none' | 'max'
  starts_on: string
  ends_on: string
}

export type DraftProblemCode =
  | 'name_required'
  | 'title_required'
  | 'body_required'
  | 'title_too_long'
  | 'body_too_long'
  | 'unknown_variable'
  | 'single_braces'
  | 'days_required'
  | 'hours_required'
  | 'region_required'
  | 'days_invalid'
  | 'max_invalid'
  | 'ends_before_start'

export interface DraftProblem {
  /** The id of the field the problem sits on; text fields are `text:<variant>:<lang>:<form>:<title|body>`. */
  field: string
  code: DraftProblemCode
  values?: Record<string, string | number>
  variant?: string
}

export interface DraftWarning {
  field: string
  code: 'variable_missing' | 'ended_in_past'
  values?: Record<string, string | number>
}

export const textFieldId = (variant: string, language: string, form: PushCampaignForm, part: 'title' | 'body') =>
  `text:${variant}:${language}:${form}:${part}`

function isWholeInRange(input: string, min: number, max: number): boolean {
  if (!/^\d+$/.test(input.trim())) return false
  const n = Number(input)
  return n >= min && n <= max
}

/** The scheduled-only sections apply (Tech Lead, #1314: event campaigns edit only texts and variants). */
export const hasScheduleSections = (trigger: PushCampaignTrigger) => trigger === 'schedule'

/** Trip question goes out on the module's day, the first Sunday; the screen edits only its hours. */
export const MODULE_OWNS_DAY: readonly string[] = ['trip_question']

export function validateDraft(draft: PushCampaignDraft, today: string): { problems: DraftProblem[]; warnings: DraftWarning[] } {
  const problems: DraftProblem[] = []
  const warnings: DraftWarning[] = []

  if (draft.isCmsCampaign && !draft.name.trim()) problems.push({ field: 'name', code: 'name_required' })

  for (const variant of draft.variants) {
    const forms = draft.forms[variant] ?? ['other']
    const allowed = new Set(draft.variables[variant] ?? [])
    const limits = limitsOf(draft.limits, variant)
    const ptVariables = new Set<string>()
    for (const form of forms) {
      const pt = draft.texts[variant]?.pt?.[form]
      for (const name of variablesIn(`${pt?.title ?? ''} ${pt?.body ?? ''}`)) ptVariables.add(name)
    }
    for (const language of PUSH_CAMPAIGN_LANGUAGES) {
      const byForm = draft.texts[variant]?.[language] ?? {}
      const filled = forms.some((f) => (byForm[f]?.title ?? '').trim() || (byForm[f]?.body ?? '').trim())
      if (language !== 'pt' && !filled) continue
      const used = new Set<string>()
      for (const form of forms) {
        for (const part of ['title', 'body'] as const) {
          const text = byForm[form]?.[part] ?? ''
          const field = textFieldId(variant, language, form, part)
          const max = limits[part]
          const length = measurePushText(text)
          if (!text.trim()) {
            problems.push({ field, variant, code: part === 'title' ? 'title_required' : 'body_required' })
            continue
          }
          if (length > max) problems.push({ field, variant, code: part === 'title' ? 'title_too_long' : 'body_too_long', values: { max } })
          const single = SINGLE_BRACES.exec(text)
          if (single) problems.push({ field, variant, code: 'single_braces', values: { fixed: `{{${single[1]}}}` } })
          for (const name of variablesIn(text)) {
            used.add(name)
            if (!allowed.has(name)) problems.push({ field, variant, code: 'unknown_variable', values: { variable: `{{${name}}}` } })
          }
        }
      }
      if (language !== 'pt') {
        const missing = [...ptVariables].find((name) => !used.has(name))
        if (missing) {
          warnings.push({
            field: textFieldId(variant, language, forms[forms.length - 1], 'body'),
            code: 'variable_missing',
            values: { variable: `{{${missing}}}` },
          })
        }
      }
    }
  }

  if (hasScheduleSections(draft.trigger)) {
    if (!MODULE_OWNS_DAY.includes(draft.module) && draft.days_of_week.length === 0) {
      problems.push({ field: 'days', code: 'days_required' })
    }
    if (draft.local_hours.length === 0) problems.push({ field: 'hours', code: 'hours_required' })
    if (draft.regions.length === 0) problems.push({ field: 'region', code: 'region_required' })
    if (draft.opensMode === 'opened' && !isWholeInRange(draft.openedDaysInput, AUDIENCE_DAYS_MIN, AUDIENCE_DAYS_MAX)) {
      problems.push({ field: 'opened_days', code: 'days_invalid' })
    }
    if (draft.opensMode === 'inactive' && !isWholeInRange(draft.inactiveDaysInput, AUDIENCE_DAYS_MIN, AUDIENCE_DAYS_MAX)) {
      problems.push({ field: 'inactive_days', code: 'days_invalid' })
    }
    if (draft.limitMode === 'max' && !isWholeInRange(draft.maxSendsInput, MAX_SENDS_MIN, MAX_SENDS_MAX)) {
      problems.push({ field: 'max_sends', code: 'max_invalid' })
    }
    if (draft.starts_on && draft.ends_on && draft.ends_on < draft.starts_on) {
      problems.push({ field: 'ends_on', code: 'ends_before_start' })
    } else if (draft.ends_on && draft.ends_on < today) {
      warnings.push({ field: 'ends_on', code: 'ended_in_past' })
    }
  }

  return { problems, warnings }
}

/** The audience jsonb a draft saves: only the keys that filter (spec 3.4; three regions = no key). */
export function audienceOfDraft(draft: Pick<PushCampaignDraft, 'audience' | 'opensMode' | 'openedDaysInput' | 'inactiveDaysInput' | 'regions'>): PushCampaignAudience {
  const out: PushCampaignAudience = {}
  if (draft.audience.never_guide) out.never_guide = true
  if (draft.opensMode === 'opened') out.opened_within_days = Number(draft.openedDaysInput)
  if (draft.opensMode === 'inactive') out.inactive_for_days = Number(draft.inactiveDaysInput)
  if (draft.regions.length > 0 && draft.regions.length < PUSH_CAMPAIGN_REGIONS.length) out.region = [...draft.regions]
  if (draft.audience.features_used?.length) out.features_used = [...draft.audience.features_used]
  if (draft.audience.features_not_used?.length) out.features_not_used = [...draft.audience.features_not_used]
  return out
}

/**
 * Texts the save sends, the whole copy of the campaign: `cms_save_push_campaign_texts` replaces it,
 * so every variant of the draft goes, each with every language that has a field filled. A language
 * with nothing filled is left out (it falls back, spec 3.3 rule 2); a variant without Portuguese
 * never gets here, `validateDraft` blocks the save first.
 */
export function textsOfDraft(draft: Pick<PushCampaignDraft, 'variants' | 'texts' | 'forms'>): PushCampaignTexts {
  const out: PushCampaignTexts = {}
  for (const variant of draft.variants) {
    const forms = draft.forms[variant] ?? ['other']
    for (const language of PUSH_CAMPAIGN_LANGUAGES) {
      const byForm = draft.texts[variant]?.[language] ?? {}
      const filled = forms.some((f) => (byForm[f]?.title ?? '').trim() || (byForm[f]?.body ?? '').trim())
      if (!filled) continue
      out[variant] ??= {}
      const entry: Partial<Record<PushCampaignForm, PushText>> = {}
      for (const form of forms) entry[form] = { title: (byForm[form]?.title ?? '').trim(), body: (byForm[form]?.body ?? '').trim() }
      out[variant][language] = entry
    }
  }
  return out
}

// ── Shape checks of the API routes (before any RPC) ──────────────────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const VARIANT_KEY = /^[a-z0-9_]{1,40}$/
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const MAX_VARIANTS = 20

export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value)
const isText = (value: unknown): value is string => typeof value === 'string' && value.length <= PUSH_FIELD_CEILING
const isIntIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
const isUniqueList = <T>(value: unknown, item: (v: unknown) => v is T, max: number): value is T[] =>
  Array.isArray(value) && value.length <= max && value.every(item) && new Set(value).size === value.length
const isDateOrNull = (value: unknown) => value === null || (typeof value === 'string' && ISO_DATE.test(value))
const oneOf = <T extends string>(list: readonly T[]) => (v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v)

export function isPushText(value: unknown): value is PushText {
  const v = value as PushText | null
  return !!v && typeof v === 'object' && isText(v.title) && isText(v.body)
}

export function isAudience(value: unknown): value is PushCampaignAudience {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const allowed = new Set(['never_guide', 'opened_within_days', 'inactive_for_days', 'region', 'features_used', 'features_not_used'])
  const a = value as Record<string, unknown>
  if (Object.keys(a).some((k) => !allowed.has(k))) return false
  if (a.never_guide !== undefined && typeof a.never_guide !== 'boolean') return false
  for (const key of ['opened_within_days', 'inactive_for_days'] as const) {
    if (a[key] !== undefined && !isIntIn(a[key], AUDIENCE_DAYS_MIN, AUDIENCE_DAYS_MAX)) return false
  }
  if (a.opened_within_days !== undefined && a.inactive_for_days !== undefined) return false
  if (a.region !== undefined && !isUniqueList(a.region, oneOf(PUSH_CAMPAIGN_REGIONS), 3)) return false
  for (const key of ['features_used', 'features_not_used'] as const) {
    if (a[key] !== undefined && !isUniqueList(a[key], oneOf(PUSH_CAMPAIGN_FEATURES), PUSH_CAMPAIGN_FEATURES.length)) return false
  }
  const used = (a.features_used as string[] | undefined) ?? []
  const notUsed = (a.features_not_used as string[] | undefined) ?? []
  return !used.some((f) => notUsed.includes(f))
}

export function isTexts(value: unknown): value is PushCampaignTexts {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const variants = Object.entries(value as Record<string, unknown>)
  if (variants.length === 0 || variants.length > MAX_VARIANTS) return false
  const isLanguage = oneOf(PUSH_CAMPAIGN_LANGUAGES)
  return variants.every(([variant, byLanguage]) => {
    if (!VARIANT_KEY.test(variant) || !byLanguage || typeof byLanguage !== 'object' || Array.isArray(byLanguage)) return false
    return Object.entries(byLanguage as Record<string, unknown>).every(([language, byForm]) => {
      if (!isLanguage(language) || !byForm || typeof byForm !== 'object' || Array.isArray(byForm)) return false
      const forms = Object.entries(byForm as Record<string, unknown>)
      return forms.length > 0 && forms.every(([form, text]) => (form === 'other' || form === 'one') && isPushText(text))
    })
  })
}

/** The save payload, with only the keys the page may write (`push_kind`, trigger and module never). */
export function isCampaignPayload(value: unknown): value is PushCampaignPayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const p = value as Record<string, unknown>
  const allowed = new Set(['id', 'name', 'variant_order', 'days_of_week', 'local_hours', 'audience', 'max_sends_per_person', 'starts_on', 'ends_on'])
  if (Object.keys(p).some((k) => !allowed.has(k))) return false
  if (p.id !== undefined && !isUuid(p.id)) return false
  if (p.name !== undefined && !(typeof p.name === 'string' && p.name.trim().length > 0 && p.name.length <= PUSH_CAMPAIGN_NAME_MAX)) return false
  if (p.variant_order !== undefined && !isUniqueList(p.variant_order, (v): v is string => typeof v === 'string' && VARIANT_KEY.test(v), MAX_VARIANTS)) return false
  if (p.days_of_week !== undefined && !isUniqueList(p.days_of_week, (v): v is number => isIntIn(v, 0, 6), 7)) return false
  if (p.local_hours !== undefined && !isUniqueList(p.local_hours, (v): v is number => typeof v === 'number' && SEND_HOURS.includes(v), SEND_HOURS.length)) return false
  if (p.audience !== undefined && !isAudience(p.audience)) return false
  if (p.max_sends_per_person !== undefined && p.max_sends_per_person !== null && !isIntIn(p.max_sends_per_person, MAX_SENDS_MIN, MAX_SENDS_MAX)) return false
  if (p.starts_on !== undefined && !isDateOrNull(p.starts_on)) return false
  if (p.ends_on !== undefined && !isDateOrNull(p.ends_on)) return false
  if (typeof p.starts_on === 'string' && typeof p.ends_on === 'string' && p.ends_on < p.starts_on) return false
  return true
}

// ── Errors ───────────────────────────────────────────────────────────────────────────────────

export type PushCampaignErrorCode = 'invalid_body' | 'forbidden' | 'not_found' | 'unavailable' | 'unknown'

export interface PushCampaignError {
  code: PushCampaignErrorCode
  sqlstate?: string
}

const SQLSTATE_CODE: Record<string, PushCampaignErrorCode> = {
  '22023': 'invalid_body',
  '23514': 'invalid_body',
  '42501': 'forbidden',
  P0002: 'not_found',
  // The function is not in the database yet (#1315 not applied): PostgREST answers PGRST202.
  PGRST202: 'unavailable',
  '42883': 'unavailable',
}

export function classifyPushCampaignError(error: { code?: string | null } | null | undefined): PushCampaignError {
  const sqlstate = error?.code ?? undefined
  return { code: (sqlstate && SQLSTATE_CODE[sqlstate]) || 'unknown', sqlstate }
}

export function pushCampaignErrorStatus(error: PushCampaignError): number {
  switch (error.code) {
    case 'invalid_body':
      return 400
    case 'forbidden':
      return 403
    case 'not_found':
      return 404
    case 'unavailable':
      return 503
    default:
      return 500
  }
}
