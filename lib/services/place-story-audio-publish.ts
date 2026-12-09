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
 *
 * #1509: `publishOwnerStoryTranslations` does the same for each language the owner made of this very text
 * (BR-B2B-010 item 5, BR-B2B-051 as amended for #1509): the database writes the translated description only where the
 * approval kept the text, then the file follows.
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

/**
 * `master_audio/<poi>/<poi>-<language>-male.mp3`: the path `generate-description` writes a male voice to; pt-br by
 * default, the base voice.
 */
export function masterAudioPath(attractionId: string, language: string = BASE_LANGUAGE): string {
  return `master_audio/${attractionId}/${attractionId}-${language}-${BASE_GENDER}.mp3`
}

/** Copies the owner's private file to the POI's master path; the public URL, or `null` when a step failed. */
async function copyToMaster(db: SupabaseClient, privatePath: string, attractionId: string, language: string): Promise<string | null> {
  const file = await db.storage.from(PLACE_STORY_AUDIO_BUCKET).download(privatePath)
  if (file.error || !file.data) {
    console.error('[story-audio] download failed', attractionId, language)
    return null
  }
  const target = masterAudioPath(attractionId, language)
  const up = await db.storage.from(AUDIO_BUCKET).upload(target, file.data, { contentType: 'audio/mpeg', upsert: true })
  if (up.error) {
    console.error('[story-audio] upload failed', attractionId, language)
    return null
  }
  return db.storage.from(AUDIO_BUCKET).getPublicUrl(target).data.publicUrl
}

/**
 * `audio_url` on the male row of `language`, ONLY where it still holds `description`: a voice never pairs with
 * another text. Its own statement, after the text: `invalidate_audio_on_description_change` nulls the audio of a
 * statement that changes the description. `true` = written; `false` = the row holds another text; `null` = failed.
 */
async function pointAudio(db: SupabaseClient, attractionId: string, language: string, description: string, audioUrl: string): Promise<boolean | null> {
  const written = await db
    .schema('core')
    .from('attraction_descriptions')
    .update({ audio_url: audioUrl })
    .eq('attraction_id', attractionId)
    .eq('language', language)
    .eq('gender', BASE_GENDER)
    .eq('description', description)
    .select('id')
  if (written.error) {
    console.error('[story-audio] audio_url not written', attractionId, language, written.error.code)
    return null
  }
  return (written.data ?? []).length > 0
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

  const audioUrl = await copyToMaster(db, row.audio_path, attractionId, BASE_LANGUAGE)
  if (!audioUrl) return 'failed'
  const pointed = await pointAudio(db, attractionId, BASE_LANGUAGE, story, audioUrl)
  if (pointed === null) return 'failed'
  if (!pointed) return 'text_changed'

  await rebuildReadModel(db, attractionId)
  return 'published'
}

// ── #1509: the languages the owner made ─────────────────────────────────────────────────────────────────────────

export type OwnerStoryTranslationOutcome =
  /** The translated text and the owner's file are the POI's narration in that language. */
  | 'published'
  /** The database's answers of `place_apply_story_translation` other than `written`: nothing is copied. */
  | 'unchanged'
  | 'text_changed'
  | 'blocked'
  | 'not_found'
  | 'failed'

export type OwnerStoryTranslationsResult =
  | { status: 'not_migrated' | 'failed' }
  | { status: 'done'; languages: Record<string, OwnerStoryTranslationOutcome> }

const APPLY_ANSWERS: ReadonlySet<string> = new Set(['written', 'unchanged', 'text_changed', 'blocked', 'not_found'])
const LANGUAGE_TAG = /^[a-z]{2,3}-[a-z]{2}$/

/**
 * Each language the owner generated of the approved text goes on air with its translation and its audio, without a
 * new generation (#1509, BR-B2B-010 item 5, BR-B2B-051 as amended for #1509). Same moment and conditions as
 * `publishOwnerStoryAudio`:
 *  1. `partner.place_story_translations_for_text(submission, story)`: the owner's translations of exactly this text.
 *     None = the curation changed it, or the owner made none: the app keeps producing on demand;
 *  2. per language, `partner.place_apply_story_translation(generation, poi)`: the database writes the translated text
 *     on the male row of the language only where the pt-br row still holds the approved text and no curated or
 *     generated text of that language stands (`written`); any other answer leaves the language as it was;
 *  3. only on `written`, the private file is copied to the POI's master path of the language and `audio_url` is
 *     written where the row holds this very translation;
 *  4. one read model rebuild at the end, when something was written.
 *
 * NEVER BREAKS THE APPROVAL: before the migration the answer is `not_migrated`, and every failure is an outcome logged
 * with ids, language and codes only. A row whose file did not follow is voiced by the app's on-demand generation.
 */
export async function publishOwnerStoryTranslations(
  input: { submissionId: string; attractionId: string; story: string },
  db: SupabaseClient = getSupabaseService()
): Promise<OwnerStoryTranslationsResult> {
  try {
    return await publishTranslations(input, db)
  } catch {
    console.error('[story-translation] publish threw', input.submissionId)
    return { status: 'failed' }
  }
}

async function publishTranslations(
  { submissionId, attractionId, story }: { submissionId: string; attractionId: string; story: string },
  db: SupabaseClient
): Promise<OwnerStoryTranslationsResult> {
  const found = await db
    .schema('partner')
    .rpc('place_story_translations_for_text', { p_submission_id: submissionId, p_text: story })
  if (found.error) {
    if (found.error.code && NOT_MIGRATED_CODES.has(found.error.code)) return { status: 'not_migrated' }
    console.error('[story-translation] lookup failed', submissionId, found.error.code)
    return { status: 'failed' }
  }
  const rows = (Array.isArray(found.data) ? found.data : found.data ? [found.data] : []) as Array<Record<string, unknown>>

  const languages: Record<string, OwnerStoryTranslationOutcome> = {}
  let wrote = false
  for (const row of rows) {
    const { generation_id: id, language, translated_text: text, audio_path: path } = row
    if (typeof language !== 'string' || !LANGUAGE_TAG.test(language)) continue
    // The database CHECK allows only this path; anything else is not ours to publish.
    if (typeof id !== 'string' || typeof text !== 'string' || !text || path !== `${submissionId}/${id}.mp3`) {
      console.error('[story-translation] unexpected row', submissionId, language)
      languages[language] = 'failed'
      continue
    }

    const applied = await db
      .schema('partner')
      .rpc('place_apply_story_translation', { p_generation_id: id, p_attraction_id: attractionId })
    if (applied.error || typeof applied.data !== 'string' || !APPLY_ANSWERS.has(applied.data)) {
      console.error('[story-translation] apply failed', submissionId, language, applied.error?.code ?? 'answer')
      languages[language] = 'failed'
      continue
    }
    if (applied.data !== 'written') {
      languages[language] = applied.data as OwnerStoryTranslationOutcome
      continue
    }
    wrote = true

    const audioUrl = await copyToMaster(db, path, attractionId, language)
    const pointed = audioUrl ? await pointAudio(db, attractionId, language, text, audioUrl) : null
    languages[language] = pointed === null ? 'failed' : pointed ? 'published' : 'text_changed'
  }

  if (wrote) await rebuildReadModel(db, attractionId)
  return { status: 'done', languages }
}
