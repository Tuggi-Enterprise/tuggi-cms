'use client'

/**
 * "Can publish itineraries in the app" on the partner sheet (#1420, BR-ROTA-006 item 1):
 * `partner.clients.can_publish_routes`, which the database copies to every account of the record.
 *
 * Admin only, in the Pessoas tab next to the app accounts it reaches. Saves on click through
 * `PATCH /api/admin/clients/:id/route-publishing` and shows the value the database kept, not the
 * one asked: when a trigger keeps the other value the route answers 409 `not_applied` and the box
 * goes back to what is stored. Off is how the CMS blocks an abusive author (App Store 1.2). While
 * the column does not exist the door answers `available: false` and nothing is drawn.
 */

import { useEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { Route } from 'lucide-react'
import { SECTION_CARD, SECTION_TITLE } from '@/components/ui/page-shell'

export function RoutePublishingToggle({ clientId }: { clientId: string }) {
  const t = useTranslations('Clients.routePublishing')
  const [available, setAvailable] = useState(false)
  const [enabled, setEnabled] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [failure, setFailure] = useState<'error' | 'notApplied' | null>(null)
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch(`/api/admin/clients/${clientId}/route-publishing`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data) return
        setAvailable(data.available === true)
        setEnabled(data.can_publish_routes === true)
      })
      .catch(() => { /* not drawn */ })
    return () => {
      cancelled = true
      if (savedTimer.current) clearTimeout(savedTimer.current)
    }
  }, [clientId])

  if (!available) return null

  const toggle = async (next: boolean) => {
    const previous = enabled
    setEnabled(next)
    setSaving(true)
    setFailure(null)
    setSaved(false)
    try {
      const res = await fetch(`/api/admin/clients/${clientId}/route-publishing`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: next }),
      })
      const data = await res.json().catch(() => null)
      if (res.status === 409 && data?.error?.code === 'not_applied') {
        setEnabled(data.can_publish_routes === true)
        setFailure('notApplied')
        return
      }
      if (!res.ok || !data) throw new Error(String(res.status))
      setEnabled(data.can_publish_routes === true)
      setSaved(true)
      if (savedTimer.current) clearTimeout(savedTimer.current)
      savedTimer.current = setTimeout(() => setSaved(false), 2000)
    } catch {
      setEnabled(previous)
      setFailure('error')
    } finally {
      setSaving(false)
    }
  }

  const inputId = `can-publish-${clientId}`
  const hintId = `can-publish-hint-${clientId}`

  return (
    <section className={SECTION_CARD}>
      <h3 className={SECTION_TITLE}>
        <Route className="h-4 w-4 text-tuggi-blue" aria-hidden="true" />
        {t('section')}
      </h3>
      <div className="flex items-start gap-3">
        <input
          id={inputId}
          type="checkbox"
          checked={enabled}
          disabled={saving}
          onChange={(event) => { void toggle(event.target.checked) }}
          aria-describedby={hintId}
          className="mt-0.5 h-4 w-4 rounded border-gray-400 text-tuggi-blue focus:ring-tuggi-blue disabled:opacity-50"
        />
        <div className="min-w-0">
          <label htmlFor={inputId} className="text-sm font-semibold text-gray-900 dark:text-white">
            {t('label')}
          </label>
          {saved && <span className="ml-2 text-xs font-semibold text-green-700 dark:text-green-400" role="status">{t('saved')}</span>}
          <p id={hintId} className="text-xs text-gray-500 dark:text-gray-400">{t('hint')}</p>
          {failure && (
            <p className="text-xs text-red-700 dark:text-red-400 mt-1" role="alert">
              {t(failure === 'notApplied' ? 'notApplied' : 'error')}
            </p>
          )}
        </div>
      </div>
    </section>
  )
}
