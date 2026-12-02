'use client'

/**
 * What the curator reads about a place before a version goes to the air (#1327): "o que tem no
 * local" of each annotation (BR-ROTA-008 item 4.a) and the "bom para quem" of the route.
 *
 * BR-ROTA-006 item 3 and BR-ROTA-008 item 4: the attributes go to the air with the version, and the
 * tips are free text that reaches the public route and the promoted POI, so a person reads them
 * here. Read only: the curator corrects through the flows that already exist (BR-ROTA-009 item 2).
 *
 * The labels are the ones the CMS already has for the same values (`CustomRoutes.editor`, the
 * fields of a stop in `RouteEditorModal`; `Pages.AppUsers.insights.usage.party`, the travel party of
 * BR-USUARIO-043 item 8). A key or value with no label shows as stored, never hidden.
 * The tips are rendered as React text, never as HTML.
 */

import { useTranslations } from 'next-intl'
import { placeDetailEntries, type PlaceDetailValue, type PlaceDetails } from '@/lib/routes/route-revisions'

/** Keys whose name the stop fields of `RouteEditorModal` already label. */
const EDITOR_KEY_LABEL: Record<string, string> = {
  wheelchair_access: 'wheelchair',
  parking: 'parking',
  restrooms: 'restrooms',
  rest_areas: 'rest_areas',
  photogenic_rating: 'photogenic',
  best_time: 'best_time_label',
}

/** Values the editor already labels: the yes/no answers and the photogenic scale. */
const EDITOR_ANSWER_LABEL: Record<string, string> = { yes: 'yes', no: 'no_opt', partial: 'partial_opt' }
const EDITOR_PHOTOGENIC_LABEL: Record<string, string> = { low: 'photogenic_basic', medium: 'photogenic_good', high: 'photogenic_great' }

/** The labels of a key and of its values, shared with the POI suggestions (#1336). */
export function usePlaceDetailLabels() {
  const t = useTranslations('Pages.RouteReview.place_details')
  const editor = useTranslations('CustomRoutes.editor')
  const party = useTranslations('Pages.AppUsers.insights.usage.party')

  const keyLabel = (key: string): string => {
    const editorKey = EDITOR_KEY_LABEL[key]
    if (editorKey) return editor(editorKey)
    return t.has(`keys.${key}`) ? t(`keys.${key}`) : key
  }

  const valueLabel = (key: string, value: string): string => {
    if (key === 'good_for') return party.has(value) ? party(value) : value
    if (key === 'best_time') return editor.has(`time_${value}`) ? editor(`time_${value}`) : value
    if (key === 'photogenic_rating' && EDITOR_PHOTOGENIC_LABEL[value]) return editor(EDITOR_PHOTOGENIC_LABEL[value])
    if (t.has(`values.${key}.${value}`)) return t(`values.${key}.${value}`)
    if (EDITOR_ANSWER_LABEL[value]) return editor(EDITOR_ANSWER_LABEL[value])
    return value
  }

  const render = (key: string, value: PlaceDetailValue): string => {
    if (typeof value === 'number') return key === 'suggested_minutes' ? t('minutes', { n: value }) : String(value)
    if (Array.isArray(value)) return value.map((v) => valueLabel(key, v)).join(', ')
    return valueLabel(key, value)
  }

  return { t, keyLabel, render }
}

/** "O que tem no local" of one stop. Nothing when nothing is known (BR-ROTA-008 item 4.a). */
export function PlaceDetailsList({ details, stop }: { details: PlaceDetails; stop: number }) {
  const { t, keyLabel, render } = usePlaceDetailLabels()
  const entries = placeDetailEntries(details)
  if (entries.length === 0) return null
  const titleId = `rr-place-${stop}`
  return (
    <div className="mt-2" role="group" aria-labelledby={titleId}>
      <p id={titleId} className="text-[10px] font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400">{t('title')}</p>
      <dl className="mt-1 grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5 text-xs">
        {entries.map(([key, value]) => (
          <div key={key} className="contents">
            <dt className="font-semibold text-gray-600 dark:text-gray-400">{keyLabel(key)}</dt>
            {key === 'tips' && Array.isArray(value) ? (
              <dd className="text-gray-800 dark:text-gray-200">
                <ul className="list-disc space-y-0.5 pl-4">
                  {value.map((tip, n) => <li key={n} className="whitespace-pre-line">{tip}</li>)}
                </ul>
              </dd>
            ) : (
              <dd className="whitespace-pre-line text-gray-800 dark:text-gray-200">{render(key, value)}</dd>
            )}
          </div>
        ))}
      </dl>
    </div>
  )
}

/** "Bom para quem" of the whole route (`route_metadata.good_for`). Nothing when the author never said. */
export function RouteGoodFor({ values }: { values: string[] }) {
  const { keyLabel, render } = usePlaceDetailLabels()
  if (values.length === 0) return null
  return (
    <p className="mt-2 text-xs text-gray-700 dark:text-gray-300">
      <span className="font-semibold">{keyLabel('good_for')}:</span> {render('good_for', values)}
    </p>
  )
}
