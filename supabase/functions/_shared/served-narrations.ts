/**
 * #1531, BR-AUDIO-033 items 12 and 13: what an Edge Function served with a voice to an app account, written to
 * `drive.record_served_narrations`. `drive.record_poi_listen` reads it to mark each captured listen served or not
 * (BR-AUDIO-033 3.i, #1524).
 * Contract: `docs/contracts/edge-functions.md`, section "Registro do que foi servido".
 *
 * Callers: `generate-description` (`answerItem`) and `generate-translated-audio` (stop mode). The same contract is kept,
 * in another repo and another deploy, by `tuggi-drive-v2/supabase/functions/get_offline_area/served-narrations.ts`:
 * a change here is a change there.
 *
 * The record never holds the narration back nor breaks it. It runs after the answer is built, in the background
 * (`EdgeRuntime.waitUntil`), and every failure (the function missing, a refused shape, the network) is one log line
 * with a code, without the account and without the point.
 */

export type ServedSource = 'creator_text' | 'point_narration';
export type ServedVariant = 'full' | 'short';

/** One item of `p_items`, in the shape of the contract. */
export interface ServedNarration {
  point_ref: string;
  source: ServedSource;
  variant: ServedVariant;
  route_id: string | null;
}

/** The cap of one call of `drive.record_served_narrations`; a larger answer goes in pieces. */
export const MAX_SERVED_ITEMS_PER_CALL = 1000;

/**
 * The variant an answer served with a voice, or `null`. The name, the invite and `null` are not narrations (the name of
 * the point and the call of the Tuggi), and a text without `audio_url` was not heard.
 */
function voicedVariant(answer: unknown): ServedVariant | null {
  const a = answer as { variant?: unknown; audio_url?: unknown } | null | undefined;
  if (a?.variant !== 'full' && a?.variant !== 'short') return null;
  return typeof a.audio_url === 'string' && a.audio_url !== '' ? a.variant : null;
}

/** The narration of the point itself, when the answer carries it with a voice. */
export function pointNarrationServed(pointRef: string, answer: unknown): ServedNarration | null {
  const variant = voicedVariant(answer);
  return variant && pointRef ? { point_ref: pointRef, source: 'point_narration', variant, route_id: null } : null;
}

/** The creator's text of a route stop (`stop.ref`), when the answer carries it with a voice. */
export function creatorTextServed(pointRef: string, routeId: string, answer: unknown): ServedNarration | null {
  const variant = voicedVariant(answer);
  return variant && pointRef && routeId ? { point_ref: pointRef, source: 'creator_text', variant, route_id: routeId } : null;
}

const keyOf = (i: ServedNarration) => `${i.point_ref}|${i.source}|${i.variant}|${i.route_id ?? ''}`;

/**
 * Records everything one answer served, in one call (pieces of `MAX_SERVED_ITEMS_PER_CALL` above it). Never throws and
 * never answers anything the caller could wait on: the answer of the database is only logged, with counts and codes.
 * The database keeps what is measured and skips a point of the Tuggi, so the caller sends all it served.
 */
export async function recordServedNarrations(
  // deno-lint-ignore no-explicit-any
  admin: any,
  userId: string,
  items: ServedNarration[],
  logTag: string,
): Promise<void> {
  const unique = [...new Map(items.map((i) => [keyOf(i), i])).values()];
  if (!userId || unique.length === 0) return;
  for (let i = 0; i < unique.length; i += MAX_SERVED_ITEMS_PER_CALL) {
    const piece = unique.slice(i, i + MAX_SERVED_ITEMS_PER_CALL);
    try {
      const { data, error } = await admin.schema('drive').rpc('record_served_narrations', {
        p_user_id: userId,
        p_items: piece,
      });
      if (error) {
        console.error(`[${logTag}] served narrations not recorded (sqlstate: ${error.code || 'unknown'}, items: ${piece.length})`);
        continue;
      }
      const recorded = typeof data?.recorded === 'number' ? data.recorded : 'unknown';
      const reason = typeof data?.reason === 'string' ? `, reason: ${data.reason}` : '';
      console.log(`[${logTag}] served narrations: ${recorded} recorded of ${piece.length}${reason}`);
    } catch (e) {
      console.error(`[${logTag}] served narrations not recorded (${e instanceof Error ? e.name : 'unknown'}, items: ${piece.length})`);
    }
  }
}

declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void } | undefined;

/**
 * Keeps the record alive after the answer goes (`EdgeRuntime.waitUntil`, Supabase background tasks). Outside the edge
 * runtime (a test) the promise runs on its own; `recordServedNarrations` never rejects.
 */
export function afterAnswer(task: Promise<void>): void {
  if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(task);
}
