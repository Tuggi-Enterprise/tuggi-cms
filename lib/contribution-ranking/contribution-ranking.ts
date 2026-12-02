/**
 * The contribution ranking of the CMS (#1347, BR-ROTA-011 item 5): who brings content, overall and
 * by state. Every number is the database's (`docs/contracts/banco-para-cms.md` Parte 35): the
 * points, the level and the order, ties included, come ready and the CMS neither sums, levels nor
 * sorts. This module only shapes the scope and reads the errors.
 *
 * No prize (item 6) and only here (item 7): nothing in this module is read by a surface of the app,
 * the site or the Portal.
 */

/** A row of `core.cms_contribution_ranking_v1`, as the contract writes it. */
export interface ContributionRankingRow {
  rank_position: number
  /** Opens the user's file; never printed (#1347). */
  user_id: string
  /** The @, read now; `null` when the account has no profile row. */
  nickname: string | null
  points: number
  /** Level by the points of every state, also in the ranking of one state. */
  level: number
  reached_at: string
}

/** A row of `core.cms_contribution_subdivisions_v1`, for the state selector. */
export interface ContributionSubdivision {
  subdivision_code: string
  contributors: number
  points: number
}

export type RankingError = 'not_admin' | 'invalid_subdivision' | 'not_available' | 'failed'

/**
 * The scope of the ranking from `?subdivision=`: `null` is the overall ranking. The database accepts
 * any case and spaces at the ends; the CMS sends the code as the selector lists it, upper case.
 */
export function parseSubdivision(value: string | null | undefined): string | null {
  const code = value?.trim().toUpperCase()
  return code ? code : null
}

/** The SQLSTATEs of Parte 35, as HTTP. */
export function classifyRankingError(code: string | undefined): { status: number; error: RankingError } {
  switch (code) {
    case '42501': return { status: 403, error: 'not_admin' }
    case '22023': return { status: 400, error: 'invalid_subdivision' }
    // the migration is not applied: the function does not exist
    case 'PGRST202': case '42883': return { status: 503, error: 'not_available' }
    default: return { status: 500, error: 'failed' }
  }
}
