/**
 * Rows of `drive.install_origin_report_v1` for the Install origin bench (#1373): three methods, six
 * origins, a missing origin and page, and an empty week, from the frontier week to the clock's week.
 */

import { INSTALL_ORIGIN_START, mondayOf } from '@/lib/acquisition/install-origin'
import { addDays } from '@/lib/engagement/months'

/** A Wednesday twelve weeks after the frontier: the 12-week preset fits and is the default. */
export const NOW_WITH_DATA = new Date('2027-02-24T15:00:00-03:00')
/** Two days after the frontier: only "since the start" fits. */
export const NOW_AT_START = new Date(`${addDays(INSTALL_ORIGIN_START, 2)}T15:00:00-03:00`)

type Wire = {
  week_start: string
  method: 'play_referrer' | 'ip_match' | 'unknown'
  origin_source: string | null
  origin_medium: string | null
  landing_page: string | null
  installs: number
}

const ORIGINS: [string, string, string][] = [
  ['google', 'organic', 'home'],
  ['(direct)', '(none)', 'home'],
  ['instagram.com', 'referral', 'route'],
  ['tuggi_invite', 'referral', 'invite'],
  ['pousada-do-sol', 'partner', 'partner'],
  ['newsletter', 'email', 'blog'],
]

/** Every week from the frontier week to the week of `NOW_WITH_DATA`; the fifth one has no row. */
export function rowsWithData(): Wire[] {
  const out: Wire[] = []
  const last = mondayOf('2027-02-24')
  let i = 0
  for (let week = mondayOf(INSTALL_ORIGIN_START); week <= last; week = addDays(week, 7), i++) {
    if (i === 5) continue
    ORIGINS.forEach(([source, medium, landing], j) => {
      const exact = (i + j) % 3
      const guess = ((i * 2 + j) % 5) + (j === 0 ? 4 : 0)
      if (exact > 0 && j !== 3) out.push({ week_start: week, method: 'play_referrer', origin_source: source, origin_medium: medium, landing_page: landing, installs: exact })
      if (guess > 0) out.push({ week_start: week, method: 'ip_match', origin_source: source, origin_medium: medium, landing_page: landing, installs: guess })
    })
    if (i % 4 === 1) out.push({ week_start: week, method: 'ip_match', origin_source: null, origin_medium: null, landing_page: null, installs: 1 })
    out.push({ week_start: week, method: 'unknown', origin_source: null, origin_medium: null, landing_page: null, installs: 3 + (i % 4) })
  }
  return out
}
