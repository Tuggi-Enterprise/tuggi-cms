/**
 * #1527, BR-MONETIZACAO-092 items 9.a and 9.d, BR-B2B-019 item 9: what a place of the portal plays is decided by its
 * plan in force, read from the database, and no longer by `partner_client_id` (which stays after the plan ends).
 *
 * The reader is `partner.place_free_short_standing(p_attraction_id uuid)`, executable by `service_role` only, and
 * returns one row `(plan_in_force boolean, had_experience boolean, short_terms_accepted boolean)`, or no row when the
 * attraction is not a place of the portal. Interface fixed in #1527 for the `data`; until its migration is applied the
 * call fails, so it is made only with `content.free_short_place` on.
 */

/** The part of a supabase client this reads: `.schema('partner').rpc(...)`. */
interface StandingClient {
  schema(name: string): {
    rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string } | null }>;
  };
}

export interface PlaceStanding {
  /** The Experiência of this place is on the air now (`partner.place_has_story` of its submission). */
  planInForce: boolean;
  /** The place had the Experiência at some time; a Presença story was never published (BR-B2B-019, 2nd edge case). */
  hadExperience: boolean;
  /** The terms the place accepted license the short after the paid right ends (BR-B2B-055 item 6, BR-B2B-019 9.b). */
  shortTermsAccepted: boolean;
}

/** Reads the standing of a place; `null` when it is not a place of the portal. Throws when the read fails. */
export async function readPlaceStanding(
  admin: StandingClient,
  attractionId: string,
  functionName: string,
): Promise<PlaceStanding | null> {
  const { data, error } = await admin.schema('partner').rpc('place_free_short_standing', { p_attraction_id: attractionId });
  if (error) {
    console.error(`[${functionName}] BR-MONETIZACAO-092 9.d: place_free_short_standing failed (sqlstate ${error.code ?? 'unknown'})`);
    throw new Error(`place_standing_unavailable: ${error.code ?? 'unknown'}`);
  }
  const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null | undefined;
  if (!row) return null;
  const { plan_in_force, had_experience, short_terms_accepted } = row;
  if (typeof plan_in_force !== 'boolean' || typeof had_experience !== 'boolean' || typeof short_terms_accepted !== 'boolean') {
    console.error(`[${functionName}] BR-MONETIZACAO-092 9.d: place_free_short_standing answered an unreadable row`);
    throw new Error('place_standing_unreadable');
  }
  return { planInForce: plan_in_force, hadExperience: had_experience, shortTermsAccepted: short_terms_accepted };
}
