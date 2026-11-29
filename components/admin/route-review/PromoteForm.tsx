'use client'

/**
 * The form of a POI the curator creates, born not approved and followed by the usual review.
 *
 * - "Virar POI" for one annotation (#1106, BR-ROTA-009): the text starts as the author's and the
 *   curator only corrects it (item 2); the POIs around the annotation are listed first, so a
 *   duplicate is seen before it is created (item 1). An author who is a partner gets the line that
 *   the POI goes out with "Contado por @parceiro" (#1261, BR-B2B-073 item 8), in `notice`.
 * - "Criar o ponto" of a partner's place suggestion (#1261, BR-B2B-073 item 3.b): the name the
 *   partner sent; the POIs around the pin are already beside it, so `nearby` is left out.
 */

import { useState, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { SAVE_ACTION } from '@/components/ui/page-shell'
import { NEARBY_POI_RADIUS_M, type NearbyPoi } from '@/lib/routes/route-revisions'

export interface PromoteValues {
  name: string
  description: string
  city: string
  country: string
  state: string
  photoKey: string | null
}

export interface PromoteFormProps {
  /** What the form starts with; the curator corrects it. */
  initial: Pick<PromoteValues, 'name' | 'description'> & Partial<Pick<PromoteValues, 'city' | 'country' | 'state'>>
  /** POIs around the point, listed before the fields. Left out where the host already lists them. */
  nearby?: NearbyPoi[]
  /** Photos the POI may take (the annotation's), by storage key, with `photoUrls` to show them. */
  photoKeys?: string[]
  photoUrls?: Record<string, string>
  /** Unique per form on the page: the name of the photo radio group. */
  formId: string
  /** The sentence above the fields; the annotation's by default. */
  hint?: string
  /** A line before the buttons (the "Contado por" of a partner author). */
  notice?: ReactNode
  busy: boolean
  onSubmit: (values: PromoteValues) => void
  onCancel: () => void
}

const inputClass =
  'block w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm focus:border-tuggi-blue focus:outline-none focus:ring-2 focus:ring-tuggi-blue/40'

export function PromoteForm({ initial, nearby, photoKeys = [], photoUrls = {}, formId, hint, notice, busy, onSubmit, onCancel }: PromoteFormProps) {
  const t = useTranslations('Pages.RouteReview.promote')
  const [values, setValues] = useState<PromoteValues>({
    name: initial.name,
    description: initial.description,
    city: initial.city ?? nearby?.[0]?.city ?? '',
    country: initial.country ?? nearby?.[0]?.country ?? '',
    state: initial.state ?? '',
    photoKey: null,
  })
  const set = (patch: Partial<PromoteValues>) => setValues((v) => ({ ...v, ...patch }))
  const complete = [values.name, values.description, values.city, values.country].every((v) => v.trim())

  return (
    <form
      className="mt-2 space-y-3 rounded-md border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/50 p-3"
      onSubmit={(e) => {
        e.preventDefault()
        if (complete) onSubmit(values)
      }}
    >
      <p className="text-xs text-gray-600 dark:text-gray-400">{hint ?? t('hint')}</p>

      {nearby && (
        <div>
          <p className="text-xs font-semibold text-gray-700 dark:text-gray-300">{t('nearby_title', { radius: NEARBY_POI_RADIUS_M })}</p>
          {nearby.length === 0 ? (
            <p className="text-xs text-gray-500 dark:text-gray-400">{t('nearby_none', { radius: NEARBY_POI_RADIUS_M })}</p>
          ) : (
            <ul className="mt-1 divide-y divide-gray-100 dark:divide-gray-800 rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 text-xs">
              {nearby.map((p) => (
                <li key={p.id} className="flex justify-between gap-2 px-2 py-1">
                  <span className="font-medium text-gray-900 dark:text-white">{p.name}</span>
                  <span className="tabular-nums text-gray-500 dark:text-gray-400">{t('distance', { meters: p.distance_m })}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="grid grid-cols-2 gap-2">
        <label className="col-span-2 text-xs font-semibold text-gray-700 dark:text-gray-300">
          {t('name')}
          <input className={inputClass} value={values.name} onChange={(e) => set({ name: e.target.value })} required />
        </label>
        <label className="col-span-2 text-xs font-semibold text-gray-700 dark:text-gray-300">
          {t('description')}
          <textarea className={inputClass} rows={4} value={values.description} onChange={(e) => set({ description: e.target.value })} required />
        </label>
        <label className="text-xs font-semibold text-gray-700 dark:text-gray-300">
          {t('city')}
          <input className={inputClass} value={values.city} onChange={(e) => set({ city: e.target.value })} required />
        </label>
        <label className="text-xs font-semibold text-gray-700 dark:text-gray-300">
          {t('country')}
          <input className={inputClass} value={values.country} onChange={(e) => set({ country: e.target.value })} required />
        </label>
        <label className="text-xs font-semibold text-gray-700 dark:text-gray-300">
          {t('state')}
          <input className={inputClass} value={values.state} onChange={(e) => set({ state: e.target.value })} />
        </label>
      </div>

      {photoKeys.length > 0 && (
        <fieldset>
          <legend className="text-xs font-semibold text-gray-700 dark:text-gray-300">{t('photo')}</legend>
          <div className="mt-1 flex flex-wrap gap-2">
            <label className="flex items-center gap-1 text-xs">
              <input type="radio" name={`photo-${formId}`} checked={values.photoKey === null} onChange={() => set({ photoKey: null })} />
              {t('no_photo')}
            </label>
            {photoKeys.map((key, i) => (
              <label key={key} className="flex items-center gap-1 text-xs">
                <input type="radio" name={`photo-${formId}`} checked={values.photoKey === key} onChange={() => set({ photoKey: key })} />
                {photoUrls[key] ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={photoUrls[key]} alt={t('photo_alt', { n: i + 1 })} className="h-12 w-12 rounded object-cover" />
                ) : (
                  t('photo_alt', { n: i + 1 })
                )}
              </label>
            ))}
          </div>
        </fieldset>
      )}

      {notice}

      <div className="flex gap-2">
        <button type="submit" disabled={busy || !complete} className={SAVE_ACTION}>
          {busy ? t('submitting') : t('submit')}
        </button>
        <Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={busy}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  )
}
