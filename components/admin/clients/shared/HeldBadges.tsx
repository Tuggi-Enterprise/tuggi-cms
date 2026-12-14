'use client'

/**
 * WHO OF THE FREE TIER HAS THE STORY AUDIO GENERATED (BR-B2B-044 item 8, #1567; first as #1000).
 *
 * One component for the board card and the directory row, so the two surfaces cannot drift into
 * different words for the same fact. The chip is the directory's neutral one (`partnerBadges`):
 * a hint about whom to offer the Experiência, not a pendency, so it carries no accent colour.
 * Photo left the badge on 2026-12-13 (question 143): it is no longer saved, it goes to review.
 */

import { useTranslations } from 'next-intl'
import type { ClientDirectoryRow } from '@/lib/services/partnership-service'

const CHIP =
  'mt-1 mr-1 inline-block rounded-full border border-gray-400 px-2 py-0.5 text-xs text-gray-900 dark:text-gray-200'

export function HeldBadges({ row }: { row: Pick<ClientDirectoryRow, 'hasStoryAudio'> }) {
  const t = useTranslations('Clients.directory')
  if (!row.hasStoryAudio) return null
  return <span className={CHIP}>{t('heldBadges.storyAudio')}</span>
}
