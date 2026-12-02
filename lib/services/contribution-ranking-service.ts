/**
 * Server side of the contribution ranking (#1347, BR-ROTA-011 item 5), by
 * `docs/contracts/banco-para-cms.md` Parte 35.
 *
 * IDENTITY. Both RPCs check `core.is_caller_platform_admin()`, which reads the caller's JWT: they run
 * on the curator's cookie client, never on the service role.
 *
 * Nothing from a row goes to the log: the SQLSTATE only.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import {
  classifyRankingError,
  type ContributionRankingRow,
  type ContributionSubdivision,
  type RankingError,
} from '@/lib/contribution-ranking/contribution-ranking'

const TAG = 'contribution-ranking'

export interface RankingResponse {
  /** The scope that was read: `null` for the overall ranking. */
  subdivision: string | null
  rows: ContributionRankingRow[]
  subdivisions: ContributionSubdivision[]
}

type Result = { ok: true; data: RankingResponse } | { ok: false; status: number; error: RankingError }

/**
 * The ranking of one scope and the states of the selector, in the order the database answers
 * (points down, then who reached the total first). A failure of either is the page's error: a
 * ranking without its selector, or a selector without its ranking, would show half the truth.
 */
export async function readRanking(db: SupabaseClient, subdivision: string | null): Promise<Result> {
  const core = db.schema('core')
  const [ranking, states] = await Promise.all([
    subdivision === null
      ? core.rpc('cms_contribution_ranking_v1')
      : core.rpc('cms_contribution_ranking_v1', { p_subdivision_code: subdivision }),
    core.rpc('cms_contribution_subdivisions_v1'),
  ])
  const error = ranking.error ?? states.error
  if (error) {
    console.error(`[${TAG}] read refused:`, error.code)
    return { ok: false, ...classifyRankingError(error.code) }
  }
  return {
    ok: true,
    data: {
      subdivision,
      rows: (ranking.data ?? []) as ContributionRankingRow[],
      subdivisions: (states.data ?? []) as ContributionSubdivision[],
    },
  }
}
