/**
 * Server side of the queue of suggestions for a POI (#1336, BR-ROTA-010). Every decision is the
 * database's (`docs/contracts/banco-para-cms.md` Parte 34); this module shapes the calls.
 *
 * IDENTITY. The three RPCs check `core.is_caller_platform_admin()`, which reads the caller's JWT:
 * they run on the curator's cookie client, never on the service role. The suggested photo is read
 * and signed on the same client (admin read of `travel-diary-photos`). The service role is used for
 * two things only: the partner badge of the author (`authorPartners`, as in the route queue) and
 * writing the copy of the approved photo into the public POI bucket.
 *
 * Nothing from a row goes to the log: ids and codes only. Never the text, the reason or the author.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { getSupabaseService } from '@/lib/core/supabase-client'
import { DIARY_PHOTO_BUCKET, POI_IMAGE_BUCKET, REVIEW_PHOTO_URL_TTL_S } from '@/lib/routes/route-revisions'
import { authorPartners, notifyDecisionAuthor } from '@/lib/services/route-revision-service'
import {
  SUGGESTION_NAME_MAX,
  classifySuggestionError,
  parseApprovedCategory,
  parseCorrectedText,
  photoFormatOf,
  publicPhotoPath,
  type CreditLine,
  type DecisionOutcome,
  type PendingSuggestionRow,
  type PoiSuggestionKind,
  type QueueItem,
  type SuggestionActionError,
} from '@/lib/poi-suggestions/poi-suggestions'
import { reencodeWithoutMetadata } from '@/lib/poi-suggestions/photo-reencode'

type Db = SupabaseClient
type Fail = { ok: false; status: number; error: SuggestionActionError }
type Result<T> = { ok: true; data: T } | Fail

const TAG = 'poi-suggestions'

const fail = (error: { code?: string; details?: string | null } | null | undefined): Fail => {
  const e = classifySuggestionError(error?.code, error?.details)
  return { ok: false, status: e.status, error: e.error }
}

async function readPending(db: Db): Promise<Result<PendingSuggestionRow[]>> {
  const { data, error } = await db.schema('core').rpc('list_pending_poi_suggestions')
  if (error) {
    console.error(`[${TAG}] queue refused:`, error.code)
    return fail(error)
  }
  return { ok: true, data: (data ?? []) as PendingSuggestionRow[] }
}

/** The credit lines of the POIs of the queue, by POI. A failed read leaves the cards without them. */
async function creditLines(db: Db, attractionIds: string[]): Promise<Map<string, CreditLine[]>> {
  const out = new Map<string, CreditLine[]>()
  if (attractionIds.length === 0) return out
  const { data, error } = await db.schema('core').rpc('get_attraction_credit_lines', { p_attraction_ids: attractionIds })
  if (error) {
    console.error(`[${TAG}] credit lines refused:`, error.code)
    return out
  }
  for (const row of (data ?? []) as Array<CreditLine & { attraction_id: string }>) {
    const lines = out.get(row.attraction_id) ?? []
    lines.push({ role: row.role, handle: row.handle, handle_kind: row.handle_kind })
    out.set(row.attraction_id, lines.sort((a, b) => (a.role === b.role ? 0 : a.role === 'discovered' ? -1 : 1)))
  }
  return out
}

/** Every pending suggestion, oldest first (BR-ROTA-010 item 3), with what the card shows beside it. */
export async function listQueue(db: Db, catalog: Db = getSupabaseService()): Promise<Result<QueueItem[]>> {
  const pending = await readPending(db)
  if (!pending.ok) return pending
  const rows = pending.data

  const keys = rows.map((r) => (r.kind === 'photo' ? r.storage_key : null)).filter((k): k is string => !!k)
  const photoUrls = new Map<string, string>()
  if (keys.length) {
    const signed = await db.storage.from(DIARY_PHOTO_BUCKET).createSignedUrls(keys, REVIEW_PHOTO_URL_TTL_S)
    if (signed.error) console.error(`[${TAG}] sign failed`)
    for (const s of signed.data ?? []) if (s.path && s.signedUrl) photoUrls.set(s.path, s.signedUrl)
  }

  const [partners, credits] = await Promise.all([
    authorPartners(catalog, rows),
    creditLines(db, [...new Set(rows.map((r) => r.attraction_id))]),
  ])

  return {
    ok: true,
    data: rows.map((r) => ({
      ...r,
      current_photos: Array.isArray(r.current_photos) ? r.current_photos : [],
      other_text_suggestion_ids: r.other_text_suggestion_ids ?? null,
      author_partner: (r.author_user_id && partners.get(r.author_user_id)) || null,
      photo_url: (r.storage_key && photoUrls.get(r.storage_key)) || null,
      credits: credits.get(r.attraction_id) ?? [],
    })),
  }
}

/** The re-encoding of the approved photo; a parameter so the tests drive the copy without sharp. */
export type PhotoEncoder = typeof reencodeWithoutMetadata

/**
 * The copy the database asks for before a photo approval (contract, Parte 34, `photo`): the private
 * object, decoded and encoded again without metadata (`photo-reencode.ts`), written to
 * `travel-app-images` at `suggestions/<attraction_id>/<suggestion_id>.<ext>`, a name without the
 * author's id. `upsert`: a retried approval writes the same object again, and the approval is
 * idempotent. Returns the public path, or the error; nothing is approved without it.
 */
async function publishPhoto(
  db: Db,
  row: PendingSuggestionRow,
  publicStore: Db,
  encode: PhotoEncoder,
): Promise<{ ok: true; path: string } | Fail> {
  const target = publicPhotoPath(row.attraction_id, row.suggestion_id, row.storage_key)
  if (!target || !row.storage_key) return { ok: false, status: 409, error: 'photo_missing' }
  const file = await db.storage.from(DIARY_PHOTO_BUCKET).download(row.storage_key)
  if (file.error || !file.data) {
    console.error(`[${TAG}] photo download failed:`, row.suggestion_id)
    return { ok: false, status: 502, error: 'photo_publish_failed' }
  }
  let encoded: { body: Buffer; contentType: string }
  try {
    encoded = await encode(new Uint8Array(await file.data.arrayBuffer()), photoFormatOf(target))
  } catch (error) {
    console.error(`[${TAG}] photo re-encode failed:`, row.suggestion_id, (error as Error)?.name ?? 'Error')
    return { ok: false, status: 422, error: 'photo_publish_failed' }
  }
  const up = await publicStore.storage.from(POI_IMAGE_BUCKET).upload(target, encoded.body, { upsert: true, contentType: encoded.contentType })
  if (up.error) {
    console.error(`[${TAG}] photo publish failed:`, row.suggestion_id)
    return { ok: false, status: 502, error: 'photo_publish_failed' }
  }
  return { ok: true, path: target }
}

function decision(data: unknown, fallbackKind: PoiSuggestionKind | null): DecisionOutcome | null {
  const row = (Array.isArray(data) ? data[0] : data) as { outcome?: string; kind?: PoiSuggestionKind } | null
  if (!row?.outcome) return null
  return { outcome: row.outcome, kind: row.kind ?? fallbackKind ?? 'text' }
}

/**
 * The push of an approved category (#1495) or name (#1496) answers 409 `no_copy` until the copy
 * writes its variant (notificacoes.md §22): expected, so it is not logged as a failure.
 */
const PUSH_WITHOUT_COPY = 409
const KINDS_WITHOUT_PUSH_COPY: ReadonlySet<PoiSuggestionKind> = new Set(['category', 'name'])

/**
 * BR-ROTA-010 item 4: approves one suggestion, with the curator's correction of a text (`text`,
 * BR-ROTA-009 item 2) or as sent (`null`). A photo is copied first. A category suggestion is approved
 * with the one category the curator chose among its own (`category`, item 4.d, #1495), checked here
 * before any call. Then, only when the database answered `approved`, the push to the author (item 6),
 * whose failure changes nothing here.
 */
export async function approveSuggestion(
  db: Db,
  suggestionId: string,
  text: string | null,
  category: unknown,
  accessToken: string | null,
  publicStore: Db = getSupabaseService(),
  encode: PhotoEncoder = reencodeWithoutMetadata,
): Promise<Result<DecisionOutcome>> {
  const pending = await readPending(db)
  if (!pending.ok) return pending
  // Not pending any more: the database answers what happened (unchanged, TGQ07, TGQ01).
  const row = pending.data.find((r) => r.suggestion_id === suggestionId) ?? null

  // A suggestion that left the queue sends no category: the database answers what happened (unchanged, TGQ07).
  const chosen = row ? parseApprovedCategory(category, row) : { ok: true as const, category: null }
  if (!chosen.ok) return { ok: false, status: 400, error: chosen.error }

  // #1496, BR-ROTA-010 item 2.e: a name is 1 to 60, checked before any call; the database checks it again (TGQ04 DETAIL name).
  if (row?.kind === 'name' && !parseCorrectedText(text, null, SUGGESTION_NAME_MAX).ok) {
    return { ok: false, status: 400, error: 'name_invalid' }
  }

  let photoPath: string | null = null
  if (row?.kind === 'photo') {
    const published = await publishPhoto(db, row, publicStore, encode)
    if (!published.ok) return published
    photoPath = published.path
  }

  const { data, error } = await db.schema('core').rpc('approve_poi_suggestion', {
    p_suggestion_id: suggestionId,
    p_photo_object_path: photoPath,
    p_as_cover: false,
    // `p_text` corrects a text and, since #1496, a name; any other kind takes none (TGQ04 DETAIL text).
    p_text: row?.kind === 'text' || row?.kind === 'name' ? text : null,
    p_category: chosen.category,
  })
  if (error) {
    console.error(`[${TAG}] approve refused:`, error.code)
    return fail(error)
  }
  const outcome = decision(data, row?.kind ?? null)
  if (!outcome) return fail(undefined)
  if (outcome.outcome === 'approved') {
    const expected = KINDS_WITHOUT_PUSH_COPY.has(outcome.kind) ? PUSH_WITHOUT_COPY : undefined
    await notifyDecisionAuthor('poi-suggestion', { suggestionId }, accessToken, TAG, expected)
  }
  return { ok: true, data: outcome }
}

/**
 * BR-ROTA-010 items 3 and 5: refuses with the reason the author reads as written. Nothing changes in
 * the POI. Then the generic push (item 6), which never carries the reason; a second refusal answers
 * `unchanged` and sends nothing.
 *
 * `reason` null closes a route suggestion that is not promoted (item 10.c, #1495): the database
 * answers `closed`, keeps no reason and the author is not told, so no push. On a suggestion of the
 * app or of the list of places (#1496, item 11.b) the database refuses the missing reason (`TGQ08`).
 */
export async function rejectSuggestion(
  db: Db,
  suggestionId: string,
  reason: string | null,
  accessToken: string | null,
): Promise<Result<DecisionOutcome>> {
  const { data, error } = await db.schema('core').rpc('reject_poi_suggestion', { p_suggestion_id: suggestionId, p_reason: reason })
  if (error) {
    console.error(`[${TAG}] reject refused:`, error.code)
    return fail(error)
  }
  const outcome = decision(data, null)
  if (!outcome) return fail(undefined)
  if (outcome.outcome === 'rejected') await notifyDecisionAuthor('poi-suggestion', { suggestionId }, accessToken, TAG)
  return { ok: true, data: outcome }
}
