/**
 * Regenerating the free tier's short narration of a place (#1385).
 *
 * The short lives in `core.attraction_free_descriptions`, one row per (place, language, voice).
 * The Edge Function serves the row it finds (step 1 of the five steps, `edge-functions.md` section
 * 7), so asking for `variant: 'short'` while the row exists answers with the same text. Regenerating
 * is therefore two acts in this order: delete the row, then ask. The delete cascades to the
 * translations written from it (`source_free_description_id`), which is what the curator wants:
 * a translation of the text just thrown away would be a second wrong version.
 *
 * Two traps live here and the function exists to hold them:
 *
 * - `supabase-js` does not reject, and RLS does not raise: a DELETE the policy filters out answers
 *   `{ error: null, data: [] }`. Without the `select`, "deleted" would be a guess and the call that
 *   follows would serve the old text back under a "regenerated" toast. Success is the row count.
 * - Once the row is gone, a failed generation leaves the place without a short until the next free
 *   listener asks (the server writes it then). The outcome names that state; it does not pretend
 *   the old text is still there.
 */

export interface FreeShortRow {
  id: string
  attraction_id: string
  language: string
  gender: string
}

export type RegenerateOutcome =
  | { ok: true }
  | { ok: false; stage: 'delete'; message: string }
  | { ok: false; stage: 'generate'; message: string }

export interface RegenerateDeps {
  /** Rows actually removed; the caller passes `.delete().eq('id', id).select('id')`. */
  deleteRow: (id: string) => Promise<{ removed: number; error: { message: string } | null }>
  /** The authenticated Edge Function caller of the CMS. */
  callFunction: (
    name: string,
    body: Record<string, unknown>
  ) => Promise<{ data?: unknown; error?: Error }>
}

export function isFreeVoice(gender: string): gender is 'male' | 'female' {
  return gender === 'male' || gender === 'female'
}

export async function regenerateFreeShort(
  row: FreeShortRow,
  deps: RegenerateDeps
): Promise<RegenerateOutcome> {
  const deleted = await deps.deleteRow(row.id)
  if (deleted.error) return { ok: false, stage: 'delete', message: deleted.error.message }
  if (deleted.removed !== 1) {
    return { ok: false, stage: 'delete', message: 'The row was not removed.' }
  }

  const { data, error } = await deps.callFunction('generate-description', {
    poi_id: row.attraction_id,
    language: row.language,
    ...(isFreeVoice(row.gender) ? { gender: row.gender } : {}),
    variant: 'short',
  })
  if (error) return { ok: false, stage: 'generate', message: error.message }

  // The envelope is `{ success, data }`; `variant: null` or an absent text means nothing was written.
  const answer = data as { success?: boolean; error?: string; data?: { variant?: string | null } } | null
  if (!answer?.success || answer.data?.variant !== 'short') {
    return { ok: false, stage: 'generate', message: answer?.error ?? 'No short was produced.' }
  }
  return { ok: true }
}
