/**
 * Pieces the sections of the campaign page share (#1318): the error line under a field and the
 * message key of each draft problem, so the field and the save bar say the same thing.
 */

import type { DraftProblem, PushCampaignForm } from '@/lib/notifications/push-campaigns'
import type { Translate } from './labels'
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
    <p id={`${id}-error`} className="mt-1 text-xs text-red-700">
      {t(problemKey(problem), problem.values ?? {})}
    </p>
  )
}
