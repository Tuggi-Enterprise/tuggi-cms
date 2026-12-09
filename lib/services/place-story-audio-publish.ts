/**
 * THE AUDIO THE OWNER HEARD IS THE ONE THAT GOES ON AIR, when the curation approves the text unchanged (#1507,
 * BR-B2B-051 item 5.a, BR-B2B-044 item 3). Contract: `docs/contracts/places-cms.md` (workspace), "O áudio guardado
 * e a aprovação".
 *
 * Runs right after `applyPartnerPlaceDescription` wrote (or found) the approved story as the pt-br/male row:
 *  1. `partner.place_story_audio_for_text(submission, story)`: the owner's audio of exactly this text, by the
 *     database's normalization and hash. No row = the curation changed the text, or the owner never made the audio
 *     of it, and nothing changes: `generate-description` voices the row later, as before;
 *  2. with a row: the private file is copied to the master path of the POI's pt-br voice in `travel-app-audios`, and
 *     `audio_url` is written ONLY where the row still holds this very text, so a voice never pairs with another;
 *  3. the app's read model is rebuilt, best effort.
 *
 * NEVER BREAKS THE APPROVAL. Before migration `20261208220000` the function does not exist (`PGRST202`/`42883`) and
 * the answer is `not_migrated`; every failure is an outcome, logged with ids and codes only, and the approval goes
 * on: a row without audio is voiced by `generate-description`, the path of every approval before #1505.
 *
 * Service role: the read function is granted to `service_role` only, and the bucket has no policy.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { getSupabaseService } from '@/lib/core/supabase-client'
import { AUDIO_BUCKET } from '@/lib/partnerships/place-changes'
import { rebuildReadModel } from '@/lib/services/place-change-service'
import { BASE_GENDER, BASE_LANGUAGE } from '@/lib/services/place-description-policy-service'

/** The owner's audios (migration `20261208220000`, D4). Twin of `PLACE_STORY_AUDIO_BUCKET` in `_shared/places-story.ts`. */
export const PLACE_STORY_AUDIO_BUCKET = 'place-story-audios'

/** The codes of a function the database does not have yet. Same pair as `places-portal-draft`'s `NOT_MIGRATED_CODES`. */
const NOT_MIGRATED_CODES = new Set(['PGRST202', '42883'])

export type OwnerStoryAudioOutcome =
  /** The owner's file is the pt-br audio of the place. */
  | 'published'
  /** No audio of this text: the curation changed it, or the owner never listened to it. */
  | 'no_audio'
  /** The migration is not applied: the approval of before #1505. */
  | 'not_migrated'
  /** The row no longer holds this text: nothing points to the copied file. */
  | 'text_changed'
  | 'failed'

/** `master_audio/<poi>/<poi>-pt-br-male.mp3`: the path `generate-description` writes the base voice to. */
export function masterAudioPath(attractionId: string): string {
  return `master_audio/${attractionId}/${attractionId}-${BASE_LANGUAGE}-${BASE_GENDER}.mp3`
}

export async function publishOwnerStoryAudio(
  input: { submissionId: string; attractionId: string; story: string },
  db: SupabaseClient = getSupabaseService()
): Promise<OwnerStoryAudioOutcome> {
  try {
    return await publish(input, db)
  } catch {
    console.error('[story-audio] publish threw', input.submissionId)
    return 'failed'
  }
}

async function publish(
  { submissionId, attractionId, story }: { submissionId: string; attractionId: string; story: string },
  db: SupabaseClient
): Promise<OwnerStoryAudioOutcome> {
  const found = await db.schema('partner').rpc('place_story_audio_for_text', { p_submission_id: submissionId, p_text: story })
  if (found.error) {
    if (found.error.code && NOT_MIGRATED_CODES.has(found.error.code)) return 'not_migrated'
    console.error('[story-audio] lookup failed', submissionId, found.error.code)
    return 'failed'
  }
  const row = (Array.isArray(found.data) ? found.data[0] : found.data) as
    | { generation_id?: unknown; audio_path?: unknown }
    | null
    | undefined
  if (!row || typeof row.generation_id !== 'string' || typeof row.audio_path !== 'string') return 'no_audio'
  // The database CHECK allows only this path; anything else is not ours to publish.
  if (row.audio_path !== `${submissionId}/${row.generation_id}.mp3`) {
    console.error('[story-audio] unexpected path', submissionId)
    return 'failed'
  }

  const file = await db.storage.from(PLACE_STORY_AUDIO_BUCKET).download(row.audio_path)
  if (file.error || !file.data) {
    console.error('[story-audio] download failed', submissionId)
    return 'failed'
  }
  const target = masterAudioPath(attractionId)
  const up = await db.storage.from(AUDIO_BUCKET).upload(target, file.data, { contentType: 'audio/mpeg', upsert: true })
  if (up.error) {
    console.error('[story-audio] upload failed', attractionId)
    return 'failed'
  }
  const audioUrl = db.storage.from(AUDIO_BUCKET).getPublicUrl(target).data.publicUrl

  const written = await db
    .schema('core')
    .from('attraction_descriptions')
    .update({ audio_url: audioUrl })
    .eq('attraction_id', attractionId)
    .eq('language', BASE_LANGUAGE)
    .eq('gender', BASE_GENDER)
    .eq('description', story)
    .select('id')
  if (written.error) {
    console.error('[story-audio] audio_url not written', attractionId, written.error.code)
    return 'failed'
  }
  if ((written.data ?? []).length === 0) return 'text_changed'

  await rebuildReadModel(db, attractionId)
  return 'published'
}
