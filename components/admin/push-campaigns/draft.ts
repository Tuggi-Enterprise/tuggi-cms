/**
 * The editable state of the campaign page (#1318) and its conversions: from what
 * `core.cms_get_push_campaign` returns, to the lib's validation draft, to the save payload.
 */

import {
  AUDIENCE_DEFAULT_INACTIVE_DAYS,
  AUDIENCE_DEFAULT_OPENED_DAYS,
  CMS_CAMPAIGN_KIND,
  MODULE_OWNS_DAY,
  PUSH_CAMPAIGN_REGIONS,
  audienceOfDraft,
  formsOf,
  hasScheduleSections,
  textsOfDraft,
  variablesOf,
  variantsOf,
  type PushCampaign,
  type PushCampaignDraft,
  type PushCampaignFeature,
  type PushCampaignForm,
  type PushCampaignPayload,
  type PushCampaignRegion,
  type PushCampaignTexts,
  type PushCampaignTrigger,
  type PushTextLimitsByVariant,
} from '@/lib/notifications/push-campaigns'

/** What never changes on the page: the campaign's identity and what the database decides. */
export interface CampaignMeta {
  id: string | null
  push_kind: string
  trigger: PushCampaignTrigger
  module: string
  is_requested: boolean
  is_active: boolean
  updated_at: string | null
  variables: Record<string, string[]>
  /** Ceilings per variant from the database (`limits`, contract Part 32); empty takes 40 and 110. */
  limits: PushTextLimitsByVariant
  forms: Record<string, PushCampaignForm[]>
}

/** What the operator edits, compared as JSON for "unsaved changes". */
export interface Draft {
  name: string
  variantOrder: string[]
  texts: PushCampaignTexts
  days: number[]
  hours: number[]
  neverGuide: boolean
  opensMode: 'any' | 'opened' | 'inactive'
  openedDaysInput: string
  inactiveDaysInput: string
  regions: PushCampaignRegion[]
  used: PushCampaignFeature[]
  notUsed: PushCampaignFeature[]
  maxSendsInput: string
  startsOn: string
  endsOn: string
}

export function metaOf(campaign: PushCampaign): CampaignMeta {
  const variants = variantsOf(campaign)
  return {
    id: campaign.id,
    push_kind: campaign.push_kind,
    trigger: campaign.trigger,
    module: campaign.module,
    is_requested: campaign.is_requested,
    is_active: campaign.is_active,
    updated_at: campaign.updated_at,
    variables: Object.fromEntries(variants.map((v) => [v, variablesOf(campaign, v)])),
    limits: campaign.limits ?? {},
    forms: Object.fromEntries(variants.map((v) => [v, formsOf(campaign.texts ?? {}, v)])),
  }
}

export function draftOf(campaign: PushCampaign): Draft {
  const audience = campaign.audience ?? {}
  return {
    name: campaign.name ?? '',
    variantOrder: variantsOf(campaign),
    texts: campaign.texts ?? {},
    days: [...(campaign.days_of_week ?? [])].sort((a, b) => a - b),
    hours: [...(campaign.local_hours ?? [])].sort((a, b) => a - b),
    neverGuide: !!audience.never_guide,
    opensMode: audience.opened_within_days ? 'opened' : audience.inactive_for_days ? 'inactive' : 'any',
    openedDaysInput: String(audience.opened_within_days ?? AUDIENCE_DEFAULT_OPENED_DAYS),
    inactiveDaysInput: String(audience.inactive_for_days ?? AUDIENCE_DEFAULT_INACTIVE_DAYS),
    regions: audience.region?.length ? [...audience.region] : [...PUSH_CAMPAIGN_REGIONS],
    used: [...(audience.features_used ?? [])],
    notUsed: [...(audience.features_not_used ?? [])],
    maxSendsInput: campaign.max_sends_per_person ? String(campaign.max_sends_per_person) : '',
    startsOn: campaign.starts_on ?? '',
    endsOn: campaign.ends_on ?? '',
  }
}

/** A new campaign: fixed text, scheduled, no day or hour, whole audience, no limit, born off (spec §5). */
export const NEW_META: CampaignMeta = {
  id: null,
  push_kind: CMS_CAMPAIGN_KIND,
  trigger: 'schedule',
  module: 'fixed_text',
  is_requested: false,
  is_active: false,
  updated_at: null,
  variables: { default: [] },
  limits: {},
  forms: { default: ['other'] },
}

export const newDraft = (): Draft => ({
  name: '',
  variantOrder: ['default'],
  texts: {},
  days: [],
  hours: [],
  neverGuide: false,
  opensMode: 'any',
  openedDaysInput: String(AUDIENCE_DEFAULT_OPENED_DAYS),
  inactiveDaysInput: String(AUDIENCE_DEFAULT_INACTIVE_DAYS),
  regions: [...PUSH_CAMPAIGN_REGIONS],
  used: [],
  notUsed: [],
  maxSendsInput: '',
  startsOn: '',
  endsOn: '',
})

export function validationDraft(meta: CampaignMeta, draft: Draft): PushCampaignDraft {
  return {
    name: draft.name,
    isNew: meta.id === null,
    isCmsCampaign: meta.push_kind === CMS_CAMPAIGN_KIND,
    trigger: meta.trigger,
    module: meta.module,
    variants: draft.variantOrder,
    texts: draft.texts,
    forms: meta.forms,
    variables: meta.variables,
    limits: meta.limits,
    days_of_week: draft.days,
    local_hours: draft.hours,
    audience: { never_guide: draft.neverGuide, features_used: draft.used, features_not_used: draft.notUsed },
    openedDaysInput: draft.openedDaysInput,
    inactiveDaysInput: draft.inactiveDaysInput,
    opensMode: draft.opensMode,
    regions: draft.regions,
    maxSendsInput: draft.maxSendsInput,
    limitMode: draft.maxSendsInput.trim() ? 'max' : 'none',
    starts_on: draft.startsOn,
    ends_on: draft.endsOn,
  }
}

/** Only what the page edits: an act campaign sends its variant order and nothing else (Tech Lead, #1314). */
export function payloadOf(meta: CampaignMeta, draft: Draft): PushCampaignPayload {
  const payload: PushCampaignPayload = { variant_order: draft.variantOrder }
  if (meta.push_kind === CMS_CAMPAIGN_KIND) payload.name = draft.name.trim()
  if (!hasScheduleSections(meta.trigger)) return payload
  if (!MODULE_OWNS_DAY.includes(meta.module)) payload.days_of_week = draft.days
  payload.local_hours = draft.hours
  payload.audience = audienceOfDraft(validationDraft(meta, draft))
  payload.max_sends_per_person = draft.maxSendsInput.trim() ? Number(draft.maxSendsInput) : null
  payload.starts_on = draft.startsOn || null
  payload.ends_on = draft.endsOn || null
  return payload
}

export const textsPayloadOf = (meta: CampaignMeta, draft: Draft) =>
  textsOfDraft({ variants: draft.variantOrder, texts: draft.texts, forms: meta.forms })

export const audienceOf = (meta: CampaignMeta, draft: Draft) => audienceOfDraft(validationDraft(meta, draft))
