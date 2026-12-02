/**
 * Pieces the list and the drawer of a push campaign share (#1318, #1319): the error line under a
 * field, the message key of each draft problem (so the field and the save bar say the same thing)
 * and the state pill, so the list row and the drawer header never disagree (spec 10.2).
 */

import { cn } from '@/lib/utils'
import { FIELD_ERROR, STATUS_PILL } from '@/components/ui/page-shell'
import { campaignStatus, todayInSaoPaulo, type DraftProblem, type PushCampaignForm, type PushCampaignRow } from '@/lib/notifications/push-campaigns'
import { shortDay, type Translate } from './labels'
import type { Draft } from './draft'

export type Update = (patch: Partial<Draft> | ((d: Draft) => Partial<Draft>)) => void

export type CountState =
  | { state: 'idle' }
  | { state: 'counting'; last: number | null }
  | { state: 'ready'; count: number }
  | { state: 'failed' }

/** Which field the preview shows and where a variable goes in (spec 3.3, 3.7). */
export interface FocusTarget {
  variant: string
  language: string
  form: PushCampaignForm
  part: 'title' | 'body'
}

export function problemKey(problem: DraftProblem): string {
  switch (problem.code) {
    case 'name_required':
      return 'page.name_required'
    case 'days_required':
    case 'hours_required':
      return `trigger.errors.${problem.code}`
    case 'region_required':
    case 'days_invalid':
      return `audience.errors.${problem.code}`
    case 'max_invalid':
    case 'ends_before_start':
      return `limits.errors.${problem.code}`
    default:
      return `texts.errors.${problem.code}`
  }
}

export function FieldError({ id, t, problem }: { id: string; t: Translate; problem?: DraftProblem }) {
  if (!problem) return null
  return (
    <p id={`${id}-error`} className={FIELD_ERROR}>
      {t(problemKey(problem), problem.values ?? {})}
    </p>
  )
}

/** On, starts on, ended on and off, in the pill of padrao-paginas-cms §0 (spec 2.3 and 10.2). */
export function StatusCell({ row, t, locale }: { row: Pick<PushCampaignRow, 'is_active' | 'starts_on' | 'ends_on'>; t: Translate; locale: string }) {
  const status = campaignStatus(row, todayInSaoPaulo())
  const tone = status.kind === 'on' ? 'on' : status.kind === 'starts' ? 'scheduled' : 'off'
  const text =
    status.kind === 'on'
      ? t('status.on')
      : status.kind === 'off'
        ? t('status.off')
        : status.kind === 'starts'
          ? t('status.starts_on', { date: shortDay(locale, status.date) })
          : t('status.ended_on', { date: shortDay(locale, status.date) })
  return <span className={cn('inline-block whitespace-nowrap', STATUS_PILL.base, STATUS_PILL[tone])}>{text}</span>
}
