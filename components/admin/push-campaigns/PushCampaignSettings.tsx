'use client'

/**
 * Audience, Trigger and Limit sections of the campaign page (#1318; spec 3.4 to 3.6;
 * BR-COMUNICACAO-019 12.b, 12.d, 12.f, 12.g). Audience and Limit exist only on scheduled
 * campaigns (Tech Lead, #1314); act campaigns show the locked action in Trigger.
 *
 * Every filter sits in a `fieldset` with `min-w-0`: the native `min-inline-size: min-content`
 * would let the feature table widen the page at 390 instead of scrolling.
 */

import { CalendarClock, Lock } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { DIM, FilterChip, HEAD_SOLO, CELL } from '@/components/ui/dense-table'
import {
  AUDIENCE_DAYS_MAX,
  AUDIENCE_DAYS_MIN,
  MAX_SENDS_MAX,
  MAX_SENDS_MIN,
  MODULE_OWNS_DAY,
  PUSH_CAMPAIGN_FEATURES,
  PUSH_CAMPAIGN_REGIONS,
  QUIET_UNTIL_HOUR,
  SEND_HOURS,
  WEEK_DAYS,
  weeklySends,
  type DraftProblem,
  type DraftWarning,
  type PushCampaignFeature,
  type PushCampaignRegion,
} from '@/lib/notifications/push-campaigns'
import type { Translate } from './labels'
import type { CampaignMeta, Draft } from './draft'
import { FieldError, type CountState, type Update } from './shared'

const CARD = 'rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-gray-900'
const LEGEND = 'mb-2 text-sm font-semibold text-gray-900 dark:text-white'
const REGION_KEY: Record<PushCampaignRegion, string> = { BR: 'region_br', EU: 'region_eu', OTHER: 'region_other' }

/** A sentence with a number field where the copy put `{days}`. */
function WithInput({ sentence, input }: { sentence: string; input: React.ReactNode }) {
  const [before, after = ''] = sentence.split('{days}')
  return (
    <>
      {before}
      {input}
      {after}
    </>
  )
}

const toggle = <T,>(list: T[], value: T) => (list.includes(value) ? list.filter((v) => v !== value) : [...list, value])

export function AudienceSection({
  t,
  locale,
  draft,
  update,
  count,
  baseCount,
  onRetryCount,
  problemOf,
}: {
  t: Translate
  locale: string
  draft: Draft
  update: Update
  count: CountState
  baseCount: number | null | undefined
  onRetryCount: () => void
  problemOf: (field: string) => DraftProblem | undefined
}) {
  const number = new Intl.NumberFormat(locale)
  const featureState = (feature: PushCampaignFeature) =>
    draft.used.includes(feature) ? 'used' : draft.notUsed.includes(feature) ? 'not_used' : 'any'
  const setFeature = (feature: PushCampaignFeature, state: 'any' | 'used' | 'not_used') =>
    update((d) => ({
      used: state === 'used' ? [...d.used.filter((f) => f !== feature), feature] : d.used.filter((f) => f !== feature),
      notUsed: state === 'not_used' ? [...d.notUsed.filter((f) => f !== feature), feature] : d.notUsed.filter((f) => f !== feature),
    }))
  const weekly = weeklySends(draft.days, draft.hours)
  const shown = count.state === 'ready' ? count.count : count.state === 'counting' ? count.last : null
  const daysInput = (field: 'openedDaysInput' | 'inactiveDaysInput', id: string, enabled: boolean) => (
    <Input
      id={id}
      type="number"
      inputMode="numeric"
      min={AUDIENCE_DAYS_MIN}
      max={AUDIENCE_DAYS_MAX}
      value={draft[field]}
      disabled={!enabled}
      aria-label={t('audience.days_input')}
      aria-invalid={problemOf(id) ? true : undefined}
      aria-describedby={problemOf(id) ? `${id}-error` : undefined}
      onChange={(event) => update({ [field]: event.target.value } as Partial<Draft>)}
      className="mx-1.5 inline-block h-8 w-20 rounded-lg border-gray-200 px-2 text-right tabular-nums focus:ring-tuggi-blue"
    />
  )

  return (
    <section aria-labelledby="audience-title" className={CARD}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h2 id="audience-title" className="text-lg font-bold text-gray-900 dark:text-white">{t('audience.title')}</h2>
        <div className="text-right" aria-live="polite">
          {count.state === 'failed' ? (
            <p className="flex flex-wrap items-center justify-end gap-2 text-sm text-red-700">
              {t('audience.count_failed')}
              <Button variant="ghost" size="sm" onClick={onRetryCount}>{t('page.retry')}</Button>
            </p>
          ) : (
            <p className="text-sm">
              <span className={`text-lg font-bold tabular-nums ${count.state === 'counting' ? DIM : 'text-gray-900 dark:text-white'}`}>
                {shown === null ? '…' : number.format(shown)}
              </span>{' '}
              {baseCount !== undefined && baseCount !== null ? <span className={DIM}>{t('audience.of_base', { base: number.format(baseCount) })}</span> : null}
              {count.state === 'counting' ? <span className={`ml-2 text-xs ${DIM}`}>{t('audience.counting')}</span> : null}
              {count.state === 'ready' ? <span className="sr-only">{t('audience.count', { count: count.count })}</span> : null}
            </p>
          )}
          {count.state === 'ready' && count.count === 0 ? <p className="text-xs text-amber-700">{t('audience.count_zero_hint')}</p> : null}
          <p className={`text-xs ${DIM}`}>{t('trigger.weekly_sends', { count: weekly })}</p>
        </div>
      </div>
      <p className={`mt-1 text-xs ${DIM}`}>{t('audience.count_hint')} {t('audience.combine_hint')}</p>

      <div className="mt-4 space-y-5">
        <fieldset className="min-w-0">
          <legend className={LEGEND}>{t('audience.guide_label')}</legend>
          <label className="flex items-start gap-2 text-sm text-gray-800 dark:text-gray-200">
            <input
              type="checkbox"
              checked={draft.neverGuide}
              onChange={(event) => update({ neverGuide: event.target.checked })}
              className="mt-0.5 h-4 w-4 rounded border-gray-400 text-tuggi-blue focus:ring-tuggi-blue"
            />
            <span>
              {t('audience.never_guide')}
              <span className={`block text-xs ${DIM}`}>{t('audience.never_guide_hint')}</span>
            </span>
          </label>
        </fieldset>

        <fieldset className="min-w-0">
          <legend className={LEGEND}>{t('audience.opens_label')}</legend>
          <div className="space-y-2 text-sm text-gray-800 dark:text-gray-200">
            <label className="flex items-center gap-2">
              <input type="radio" name="opens" checked={draft.opensMode === 'any'} onChange={() => update({ opensMode: 'any' })} className="h-4 w-4 text-tuggi-blue focus:ring-tuggi-blue" />
              {t('audience.opens_any')}
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <input id="opens-opened" type="radio" name="opens" checked={draft.opensMode === 'opened'} onChange={() => update({ opensMode: 'opened' })} className="h-4 w-4 text-tuggi-blue focus:ring-tuggi-blue" />
              <label htmlFor="opens-opened" className="flex flex-wrap items-center">
                <WithInput sentence={t.raw('audience.opened_within') as string} input={daysInput('openedDaysInput', 'opened_days', draft.opensMode === 'opened')} />
              </label>
            </div>
            <FieldError id="opened_days" t={t} problem={problemOf('opened_days')} />
            <div className="flex flex-wrap items-center gap-2">
              <input id="opens-inactive" type="radio" name="opens" checked={draft.opensMode === 'inactive'} onChange={() => update({ opensMode: 'inactive' })} className="h-4 w-4 text-tuggi-blue focus:ring-tuggi-blue" />
              <label htmlFor="opens-inactive" className="flex flex-wrap items-center">
                <WithInput sentence={t.raw('audience.inactive_for') as string} input={daysInput('inactiveDaysInput', 'inactive_days', draft.opensMode === 'inactive')} />
              </label>
            </div>
            <FieldError id="inactive_days" t={t} problem={problemOf('inactive_days')} />
            <p className={`text-xs ${DIM}`}>{t('audience.opens_hint')}</p>
          </div>
        </fieldset>

        <fieldset className="min-w-0" aria-describedby={problemOf('region') ? 'region-error' : 'region-hint'}>
          <legend className={LEGEND}>{t('audience.region')}</legend>
          <div className="flex flex-wrap gap-4 text-sm text-gray-800 dark:text-gray-200">
            {PUSH_CAMPAIGN_REGIONS.map((region, i) => (
              <label key={region} className="flex items-center gap-2">
                <input
                  id={i === 0 ? 'region' : undefined}
                  type="checkbox"
                  checked={draft.regions.includes(region)}
                  onChange={() => update((d) => ({ regions: PUSH_CAMPAIGN_REGIONS.filter((r) => toggle(d.regions, region).includes(r)) }))}
                  className="h-4 w-4 rounded border-gray-400 text-tuggi-blue focus:ring-tuggi-blue"
                />
                {t(`audience.${REGION_KEY[region]}`)}
              </label>
            ))}
          </div>
          <p id="region-hint" className={`mt-1 text-xs ${DIM}`}>{t('audience.region_hint')}</p>
          <FieldError id="region" t={t} problem={problemOf('region')} />
        </fieldset>

        <fieldset className="min-w-0">
          <legend className={LEGEND}>{t('audience.features_label')}</legend>
          <div className="overflow-x-auto rounded-lg border border-gray-200 dark:border-gray-800">
            <table className="w-full min-w-[420px] border-collapse">
              <thead>
                <tr>
                  <th scope="col" className={HEAD_SOLO}>{t('audience.feature_col')}</th>
                  <th scope="col" className={`${HEAD_SOLO} text-center`}>{t('audience.any')}</th>
                  <th scope="col" className={`${HEAD_SOLO} text-center`}>{t('audience.used')}</th>
                  <th scope="col" className={`${HEAD_SOLO} text-center`}>{t('audience.not_used')}</th>
                </tr>
              </thead>
              <tbody>
                {PUSH_CAMPAIGN_FEATURES.map((feature) => {
                  const label = t(`audience.features.${feature}`)
                  return (
                    <tr key={feature} className="border-t border-gray-100 dark:border-gray-800">
                      <th scope="row" className={`${CELL} text-left font-normal`}>{label}</th>
                      {(['any', 'used', 'not_used'] as const).map((state) => (
                        <td key={state} className={`${CELL} text-center`}>
                          <input
                            type="radio"
                            name={`feature-${feature}`}
                            checked={featureState(feature) === state}
                            onChange={() => setFeature(feature, state)}
                            aria-label={`${label}: ${state === 'any' ? t('audience.any') : state === 'used' ? t('audience.used') : t('audience.not_used')}`}
                            className="h-4 w-4 text-tuggi-blue focus:ring-tuggi-blue"
                          />
                        </td>
                      ))}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </fieldset>
      </div>
    </section>
  )
}

export function TriggerSection({
  t,
  meta,
  draft,
  update,
  problemOf,
}: {
  t: Translate
  meta: CampaignMeta
  draft: Draft
  update: Update
  problemOf: (field: string) => DraftProblem | undefined
}) {
  if (meta.trigger === 'event') {
    return (
      <section aria-labelledby="trigger-title" className={CARD}>
        <h2 id="trigger-title" className="text-lg font-bold text-gray-900 dark:text-white">{t('trigger.title')}</h2>
        <div className="mt-3 flex items-start gap-2 rounded-lg bg-gray-50 p-3 dark:bg-gray-800">
          <Lock className="mt-0.5 h-4 w-4 shrink-0 text-gray-500" aria-hidden="true" />
          <div className="min-w-0 text-sm">
            <p className="text-gray-900 dark:text-white">
              <span className="font-semibold">{t('trigger.event_label')}:</span>{' '}
              {t.has(`event.${meta.push_kind}`) ? t(`event.${meta.push_kind}`) : null}
            </p>
            <p className={`text-xs ${DIM}`}>{t('trigger.event_locked')}</p>
            {t.has(`module.${meta.module}.hint`) ? <p className={`mt-1 text-xs ${DIM}`}>{t(`module.${meta.module}.hint`)}</p> : null}
          </div>
        </div>
        <p className={`mt-2 text-xs ${DIM}`}>
          {meta.is_requested ? t('trigger.requested_now') : t('trigger.event_quiet_hint', { until: QUIET_UNTIL_HOUR })}
        </p>
      </section>
    )
  }
  const ownsDay = MODULE_OWNS_DAY.includes(meta.module)
  return (
    <section aria-labelledby="trigger-title" className={CARD}>
      <h2 id="trigger-title" className="text-lg font-bold text-gray-900 dark:text-white">{t('trigger.title')}</h2>
      {t.has(`module.${meta.module}.hint`) ? <p className={`mt-1 text-xs ${DIM}`}>{t(`module.${meta.module}.hint`)}</p> : null}
      {ownsDay ? (
        <p className="mt-3 flex items-center gap-2 text-sm text-gray-800 dark:text-gray-200">
          <CalendarClock className="h-4 w-4 text-gray-500" aria-hidden="true" />
          {t('trigger.first_sunday_hint')}
        </p>
      ) : (
        <div className="mt-3">
          <p id="days-label" className="mb-2 text-sm font-semibold text-gray-900 dark:text-white">{t('trigger.days_label')}</p>
          <div id="days" tabIndex={-1} role="group" aria-labelledby="days-label" aria-describedby={problemOf('days') ? 'days-error' : undefined} className="flex flex-wrap gap-2">
            {WEEK_DAYS.map((day) => (
              <FilterChip key={day} active={draft.days.includes(day)} onClick={() => update((d) => ({ days: toggle(d.days, day).sort((a, b) => a - b) }))}>
                {t(`days.short.${day}`)}
              </FilterChip>
            ))}
          </div>
          <FieldError id="days" t={t} problem={problemOf('days')} />
        </div>
      )}
      <div className="mt-4">
        <p id="hours-label" className="mb-2 text-sm font-semibold text-gray-900 dark:text-white">{t('trigger.hours_label')}</p>
        <div id="hours" tabIndex={-1} role="group" aria-labelledby="hours-label" aria-describedby={problemOf('hours') ? 'hours-error' : undefined} className="flex flex-wrap gap-2">
          {SEND_HOURS.map((hour) => (
            <FilterChip key={hour} active={draft.hours.includes(hour)} onClick={() => update((d) => ({ hours: toggle(d.hours, hour).sort((a, b) => a - b) }))}>
              {t('trigger.hour', { hour })}
            </FilterChip>
          ))}
        </div>
        <FieldError id="hours" t={t} problem={problemOf('hours')} />
        <p className={`mt-2 text-xs ${DIM}`}>
          {t('trigger.hours_hint', { first: SEND_HOURS[0], last: SEND_HOURS[SEND_HOURS.length - 1] })} {t('trigger.no_timezone_hint')}
        </p>
      </div>
    </section>
  )
}

export function LimitsSection({
  t,
  draft,
  update,
  problemOf,
  warningOf,
}: {
  t: Translate
  draft: Draft
  update: Update
  problemOf: (field: string) => DraftProblem | undefined
  warningOf: (field: string) => DraftWarning | undefined
}) {
  const dateField = (field: 'startsOn' | 'endsOn', id: string, label: string, hint: string) => (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1 block text-xs font-semibold text-gray-700 dark:text-gray-200">{label}</label>
      <Input
        id={id}
        type="date"
        value={draft[field]}
        min={field === 'endsOn' ? draft.startsOn || undefined : undefined}
        max={field === 'startsOn' ? draft.endsOn || undefined : undefined}
        onChange={(event) => update({ [field]: event.target.value } as Partial<Draft>)}
        aria-invalid={problemOf(id) ? true : undefined}
        aria-describedby={problemOf(id) ? `${id}-error` : `${id}-hint`}
        className="w-full max-w-[220px] rounded-xl border-gray-200 focus:ring-tuggi-blue"
      />
      <p id={`${id}-hint`} className={`mt-1 text-xs ${DIM}`}>{hint}</p>
      <FieldError id={id} t={t} problem={problemOf(id)} />
    </div>
  )
  return (
    <section aria-labelledby="limits-title" className={CARD}>
      <h2 id="limits-title" className="text-lg font-bold text-gray-900 dark:text-white">{t('limits.title')}</h2>
      <div className="mt-3">
        <label htmlFor="max_sends" className="mb-1 block text-xs font-semibold text-gray-700 dark:text-gray-200">{t('limits.max_sends')}</label>
        <Input
          id="max_sends"
          type="number"
          inputMode="numeric"
          min={MAX_SENDS_MIN}
          max={MAX_SENDS_MAX}
          value={draft.maxSendsInput}
          onChange={(event) => update({ maxSendsInput: event.target.value })}
          aria-invalid={problemOf('max_sends') ? true : undefined}
          aria-describedby={problemOf('max_sends') ? 'max_sends-error' : 'max_sends-hint'}
          className="w-28 rounded-xl border-gray-200 text-right tabular-nums focus:ring-tuggi-blue"
        />
        <p id="max_sends-hint" className={`mt-1 text-xs ${DIM}`}>{t('limits.max_sends_hint')}</p>
        <FieldError id="max_sends" t={t} problem={problemOf('max_sends')} />
      </div>
      <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
        {dateField('startsOn', 'starts_on', t('limits.starts_on'), t('limits.starts_on_hint'))}
        {dateField('endsOn', 'ends_on', t('limits.ends_on'), t('limits.ends_on_hint'))}
      </div>
      {warningOf('ends_on') ? <p className="mt-2 text-xs text-amber-700">{t('limits.ended_in_past')}</p> : null}
    </section>
  )
}
