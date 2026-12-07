/**
 * #1482, BR-B2B-070 item 9.g.iii (contract `parceiro-sem-local.md` §4.6): a partner without a place
 * gets its pilot in the act that approves it, and the database refuses that approval when
 * `drive.reward_settings` has no `partner_brand.pilot_months` (`TGP34`, DETAIL `pilot_months`).
 * Nothing is approved then. This is the one reader of that refusal, for both approval paths:
 * `drive.approve_partner_request_as` (the app request) and `ClientService.approveClient` (the record,
 * and the guide and the transfer of the Portal).
 */

/** The answer every route gives for the refusal; the screens pick the curator's message by it. */
export const PILOT_MONTHS_MISSING = 'pilot_months_missing' as const

/** Is this database error the refusal of an approval without the months of the pilot? */
export function isPilotMonthsMissing(error: { code?: string | null; details?: string | null } | null | undefined): boolean {
  return error?.code === 'TGP34' && error.details === 'pilot_months'
}

/** Thrown by `ClientService.approveClient` for that refusal, so callers can answer it by name. */
export class PilotMonthsMissingError extends Error {
  readonly code = PILOT_MONTHS_MISSING
  constructor() {
    super('The approval of a partner without a place needs partner_brand.pilot_months (TGP34)')
    this.name = 'PilotMonthsMissingError'
  }
}
