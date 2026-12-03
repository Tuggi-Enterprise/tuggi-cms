'use client'

/**
 * "Publishes itineraries in the app" on the app user sheet, read only (#1420, BR-ROTA-006 item 1).
 *
 * The permission belongs to the partner record and is switched on the partner sheet
 * (`RoutePublishingToggle`); the user sheet has no switch. This shows the account's copy
 * (`drive.profiles.can_publish_routes`) from `GET /api/admin/users/:id/route-publishing`, with a
 * link to the record that gives it, or says that only a partner publishes. Admin only; while the
 * door answers `available: false`, or fails, nothing is drawn.
 */

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useLocale, useTranslations } from 'next-intl'
import { Route } from 'lucide-react'
import { SECTION_CARD, SECTION_TITLE } from '@/components/ui/page-shell'

interface Answer {
  userId: string
  can_publish_routes: boolean
  partner: { id: string; name: string | null } | null
}

export function RoutePublishingStatus({ userId }: { userId: string }) {
  const t = useTranslations('Pages.AppUsers')
  const locale = useLocale()
  const [answer, setAnswer] = useState<Answer | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch(`/api/admin/users/${userId}/route-publishing`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data || data.available !== true) return
        setAnswer({ userId, can_publish_routes: data.can_publish_routes === true, partner: data.partner ?? null })
      })
      .catch(() => { /* not drawn */ })
    return () => { cancelled = true }
  }, [userId])

  // An answer of the previous user is never shown while the next one loads.
  if (!answer || answer.userId !== userId) return null
  const { partner } = answer

  return (
    <section className={SECTION_CARD}>
      <h3 className={SECTION_TITLE}>
        <Route className="h-4 w-4 text-tuggi-blue" aria-hidden="true" />
        {t('can_publish_label')}
      </h3>
      <p className="text-sm font-semibold text-gray-900 dark:text-white">
        {answer.can_publish_routes ? t('can_publish_yes') : t('can_publish_no')}
      </p>
      {partner ? (
        <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
          {t('can_publish_from_partner')}{' '}
          <Link
            href={`/${locale}/admin/clients?clientId=${encodeURIComponent(partner.id)}&tab=team`}
            className="font-semibold text-primary-800 hover:underline dark:text-tuggi-blue"
          >
            {partner.name?.trim() || t('can_publish_open_partner')}
          </Link>
        </p>
      ) : (
        <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">{t('can_publish_no_partner')}</p>
      )}
    </section>
  )
}
