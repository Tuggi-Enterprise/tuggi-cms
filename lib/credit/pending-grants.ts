/**
 * The passes by days and the premium day of one account, as the CMS reads them (#1385).
 *
 * The owner is `drive.cms_get_user_pending_grants` (contract `passes-por-dias-e-dia-de-premium.md`,
 * "CMS"; `banco-para-cms.md`, Part 37). Nothing is derived here: the status of a row, the days it
 * lasts and whether the premium day is still on offer are the database's answer, printed as it
 * came. What this module adds is the shape check, because a read that returns something else must
 * print "not loaded" and never an empty table (measured zero and unknown zero are different facts).
 */

export const PENDING_GRANT_SOURCES = ['day_pass', 'premium_day'] as const
export const PENDING_GRANT_STATUSES = ['pending', 'active', 'revoked'] as const

export type PendingGrantSource = (typeof PENDING_GRANT_SOURCES)[number]
export type PendingGrantStatus = (typeof PENDING_GRANT_STATUSES)[number]

export interface PendingGrant {
  id: string
  source: PendingGrantSource
  /** `null` for the premium day: the table's own CHECK ties `product_id` to `day_pass`. */
  product_id: string | null
  duration_days: number
  status: PendingGrantStatus
  available_from: string
  activated_at: string | null
  created_at: string
}

export interface PendingGrantsEnvelope {
  user_id: string
  /** Oldest first, every row of the account. */
  grants: PendingGrant[]
  /** `false` for an anonymous account and once a `premium_day` row exists (BR-USUARIO-037). */
  premium_day_available: boolean
}

function isGrant(value: unknown): value is PendingGrant {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return (
    typeof row.id === 'string' &&
    (PENDING_GRANT_SOURCES as readonly unknown[]).includes(row.source) &&
    (PENDING_GRANT_STATUSES as readonly unknown[]).includes(row.status) &&
    typeof row.duration_days === 'number' &&
    typeof row.available_from === 'string' &&
    typeof row.created_at === 'string' &&
    (row.product_id === null || typeof row.product_id === 'string') &&
    (row.activated_at === null || typeof row.activated_at === 'string')
  )
}

/** The envelope, or `null` when the answer is not the one the contract describes. */
export function readPendingGrants(raw: unknown): PendingGrantsEnvelope | null {
  if (!raw || typeof raw !== 'object') return null
  const envelope = raw as Record<string, unknown>
  if (typeof envelope.user_id !== 'string') return null
  if (typeof envelope.premium_day_available !== 'boolean') return null
  if (!Array.isArray(envelope.grants) || !envelope.grants.every(isGrant)) return null
  return {
    user_id: envelope.user_id,
    grants: envelope.grants,
    premium_day_available: envelope.premium_day_available,
  }
}
