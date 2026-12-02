/**
 * Display names of the push campaigns (#1318): a value of an enum never shows raw (DS-COPY-021).
 * Every label reads `Pages.PushCampaigns`; a key the copy has not written yet falls back to what
 * the database calls it, so a new variant from #1315 shows its own name rather than a crash.
 */

import type { useTranslations } from 'next-intl'
import { CMS_CAMPAIGN_KIND, MODULE_OWNS_DAY, type PushCampaignRow } from '@/lib/notifications/push-campaigns'

export type Translate = ReturnType<typeof useTranslations>

/** `Intl.ListFormat` exists in every browser the CMS supports; the repo's `lib` setting predates its typing. */
const ListFormat = (Intl as unknown as {
  ListFormat: new (locale: string, options: { type: 'conjunction' }) => { format(items: string[]): string }
}).ListFormat

/** The 16 kinds of today read the copy's name; a campaign the operator created reads its own. */
export function campaignName(t: Translate, row: Pick<PushCampaignRow, 'name' | 'push_kind'>): string {
  if (row.push_kind !== CMS_CAMPAIGN_KIND && t.has(`campaigns.${row.push_kind}`)) return t(`campaigns.${row.push_kind}`)
  return row.name
}

/** Act modules are named after the campaign (copy section 6). */
export function moduleLabel(t: Translate, module: string): string {
  if (t.has(`module.${module}.label`)) return t(`module.${module}.label`)
  if (t.has(`campaigns.${module}`)) return t(`campaigns.${module}`)
  return module
}

export function moduleHint(t: Translate, module: string): string | null {
  return t.has(`module.${module}.hint`) ? t(`module.${module}.hint`) : null
}

export function variantLabel(t: Translate, variant: string): string {
  return t.has(`variants.${variant}`) ? t(`variants.${variant}`) : variant
}

/** The module's meaning of a variable wins over the shared one (`{{name}}` is an event or a route). */
export function variableText(t: Translate, module: string, name: string, part: 'label' | 'example'): string | null {
  for (const key of [`variables.by_module.${module}.${name}.${part}`, `variables.${name}.${part}`]) {
    if (t.has(key)) return t(key)
  }
  return null
}

/**
 * "When it goes out" (copy section 2): one day spelled out, two or more abbreviated, joined by the
 * locale's conjunction; act campaigns read the action of the module.
 */
export function triggerText(
  t: Translate,
  locale: string,
  row: Pick<PushCampaignRow, 'trigger' | 'module' | 'push_kind' | 'days_of_week' | 'local_hours'>
): string {
  if (row.trigger === 'event') {
    return t.has(`event.${row.push_kind}`) ? t(`event.${row.push_kind}`) : moduleLabel(t, row.module)
  }
  const days = [...(row.days_of_week ?? [])].sort((a, b) => a - b)
  const hours = [...(row.local_hours ?? [])].sort((a, b) => a - b)
  if (hours.length === 0 || (days.length === 0 && !MODULE_OWNS_DAY.includes(row.module))) return t('trigger.not_set')
  const list = new ListFormat(locale, { type: 'conjunction' })
  const hoursText = list.format(hours.map((hour) => t('trigger.hour', { hour })))
  if (MODULE_OWNS_DAY.includes(row.module)) return t('trigger.first_sunday', { hours: hoursText })
  if (days.length === 7) return t('trigger.every_day', { hours: hoursText })
  const daysText =
    days.length === 1 ? t(`days.long.${days[0]}`) : list.format(days.map((day) => t(`days.short.${day}`)))
  return t('trigger.schedule', { days: daysText, hours: hoursText })
}

/** `YYYY-MM-DD` shown as a short day without any time zone moving it. */
export function shortDay(locale: string, isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  return new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit' }).format(new Date(y, m - 1, d, 12))
}
