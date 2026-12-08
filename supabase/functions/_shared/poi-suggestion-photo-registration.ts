/**
 * Registration of the photo of a POI suggestion behind the Edge Function
 * `submit-poi-suggestion-photo` (#1338, epic #1322, BR-ROTA-010 item 2.b): one photo per suggestion,
 * no metadata, and the filter of BR-ROTA-008 item 4 with FAIL CLOSED. A photo refused or without a
 * verdict never reaches the queue.
 *
 * The app removes the EXIF, uploads the object to the private bucket `travel-diary-photos` at
 * `<user_id>/poi-suggestions/<suggestion_id>.jpg` and calls here. This module reads the object with
 * the service role through `screenUploadedPhoto` (the same screening as the diary photo), refuses a
 * file that still says where, when or with what it was taken (`findPhotoMetadataProblem`: the CMS
 * copies these bytes as they are to a public bucket, security review of #1331), and only then
 * calls `drive.submit_poi_suggestion_photo_as`, which only the service role may execute
 * (`docs/contracts/app-para-banco.md` §13b). Answers:
 *
 * - 200 `{ suggestionId, status, created }`: clean, and the suggestion exists. Sending the same
 *   `suggestionId` again answers the same row with `created: false` (the id is the app's, the
 *   dedup key of the RPC), so a retry after a lost answer never makes a second suggestion.
 * - 400 `{ error: 'invalid_body' }`: ids out of shape, or a key other than the one the contract
 *   fixes for this caller and this suggestion, or an origin other than `app` (the default) and
 *   `places`, or `places` without its `editId` (#1496, `parceiro-sem-local.md` §9.6.4).
 * - 401 `{ error: 'unauthorized' }`: no user behind the token. The user id is the token's `sub`,
 *   never the body's.
 * - 403 `{ error: 'rpc_refused', code: 'TGQ11' }` (#1496): the caller did not discover the place, or
 *   it is locked (partner place, the place of 1.e, an event).
 * - 409 `{ error: 'rpc_refused', code }`: a SQLSTATE of `REFUSED_RPC_CODES` (§13e), TGQ13 for a
 *   fourth photo of one edit (#1496), or TGQ06 for an object that is not in the bucket or was written
 *   after `screenedAt`.
 * - 422 `{ error: 'photo_metadata', problem }`: the file carries place, date or device, or cannot be
 *   walked. The object is deleted first.
 * - 422 `{ error: 'photo_refused', categories }`: improper. The object is deleted first.
 * - 422 `{ error: 'photo_unsupported' }`: not a JPEG, or past `PHOTO_MODERATION_MAX_BYTES`.
 * - 503: the provider, the bucket or the RPC failed. Nothing is registered and nothing is deleted.
 *
 * Deno module whose only imports are sibling `.ts` files.
 */

import { findPhotoMetadataProblem } from './photo-metadata.ts'
import { answer, type PhotoScreeningDeps, type RegistrationAnswer, screenUploadedPhoto } from './photo-screening.ts'

export type { PhotoRead, RegistrationAnswer } from './photo-screening.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The folder of the suggestion photos inside the caller's folder (§13b). */
export const POI_SUGGESTION_PHOTO_FOLDER = 'poi-suggestions'

/**
 * SQLSTATEs of `drive.submit_poi_suggestion_photo_as` the app acts on (§13e): the id belongs to
 * someone else (TGQ01), no `can_publish_routes` (TGQ02), the POI takes no suggestion (TGQ03), out of
 * shape (TGQ04), ten pending (TGQ05), the object missing or newer than the screening (TGQ06).
 */
export const REFUSED_RPC_CODES: ReadonlySet<string> = new Set(['TGQ01', 'TGQ02', 'TGQ03', 'TGQ04', 'TGQ05', 'TGQ06', 'TGQ13'])

/** #1496: the place is not the caller's to edit from the list of places, or it is locked. 403, not 409. */
export const FORBIDDEN_RPC_CODES: ReadonlySet<string> = new Set(['TGQ11'])

/** Where the photo comes from: the app's sheet, or an edit of the list of places of the portal (#1496). */
export type PoiSuggestionPhotoOrigin = 'app' | 'places'

/** The code of an object that is not in the bucket, the one the RPC gives for it. */
export const SUGGESTION_PHOTO_NOT_UPLOADED_CODE = 'TGQ06'

export interface PoiSuggestionPhoto {
  suggestionId: string
  attractionId: string
  storageKey: string
  origin: PoiSuggestionPhotoOrigin
  /** The edit of the portal (`p_edit_id`), present exactly when the origin is `places`. */
  editId: string | null
}

export type SubmitResult =
  | { ok: true; suggestionId: string; status: string; created: boolean }
  | { ok: false; code: string | null }

export interface PoiSuggestionPhotoDeps extends Omit<PhotoScreeningDeps, 'inspectBytes'> {
  /** `drive.submit_poi_suggestion_photo_as` with the user id of the token and `p_screened_at`. */
  submit: (userId: string, photo: PoiSuggestionPhoto, screenedAt: string) => Promise<SubmitResult>
}

/** The one key a caller may name for a suggestion: `<uid>/poi-suggestions/<id>.jpg` or `.jpeg`. */
export function suggestionPhotoKey(userId: string, suggestionId: string, extension: 'jpg' | 'jpeg' = 'jpg'): string {
  return `${userId}/${POI_SUGGESTION_PHOTO_FOLDER}/${suggestionId}.${extension}`
}

/**
 * The body as the contract fixes it, or `null`. The key is checked whole, not by prefix. `origin` is
 * `app` when absent; `places` needs `editId`, and `app` takes none (the database ties the two the
 * same way, TGQ04 DETAIL origin). Any user id in the body is ignored: the user is the token's.
 */
export function parsePoiSuggestionPhotoBody(body: unknown, userId: string): PoiSuggestionPhoto | null {
  const b = body as Record<string, unknown> | null
  if (!b || typeof b !== 'object') return null
  const { suggestionId, attractionId, storageKey } = b
  if (typeof suggestionId !== 'string' || !UUID_RE.test(suggestionId)) return null
  if (typeof attractionId !== 'string' || !UUID_RE.test(attractionId)) return null
  if (typeof storageKey !== 'string') return null
  const allowed = [suggestionPhotoKey(userId, suggestionId, 'jpg'), suggestionPhotoKey(userId, suggestionId, 'jpeg')]
  if (!allowed.includes(storageKey)) return null
  const origin = b.origin === undefined || b.origin === null ? 'app' : b.origin
  if (origin !== 'app' && origin !== 'places') return null
  const editId = b.editId === undefined || b.editId === null ? null : b.editId
  if (editId !== null && (typeof editId !== 'string' || !UUID_RE.test(editId))) return null
  if ((origin === 'places') !== (editId !== null)) return null
  return { suggestionId, attractionId, storageKey, origin, editId }
}

/** The whole request after the token was read, so the test runs it without the network. */
export async function handlePoiSuggestionPhoto(
  body: unknown,
  userId: string | null,
  deps: PoiSuggestionPhotoDeps,
): Promise<RegistrationAnswer> {
  if (!userId || !UUID_RE.test(userId)) return answer(401, { error: 'unauthorized' }, 'unauthorized')
  const photo = parsePoiSuggestionPhotoBody(body, userId)
  if (!photo) return answer(400, { error: 'invalid_body' }, 'invalid_body')

  const screening = await screenUploadedPhoto(photo.storageKey, {
    ...deps,
    inspectBytes: (bytes) => findPhotoMetadataProblem(bytes),
  })
  if (!screening.clean) {
    const a = screening.answer
    // The screening names a missing object with the diary's code; this RPC's is TGQ06.
    if (a.outcome === 'not_uploaded') {
      return answer(409, { error: 'rpc_refused', code: SUGGESTION_PHOTO_NOT_UPLOADED_CODE }, 'not_uploaded')
    }
    return a
  }

  let result: SubmitResult
  try {
    result = await deps.submit(userId, photo, screening.screenedAt)
  } catch {
    return answer(503, { error: 'register_unavailable' }, 'rpc')
  }
  if (!result.ok) {
    if (result.code && FORBIDDEN_RPC_CODES.has(result.code)) {
      return answer(403, { error: 'rpc_refused', code: result.code }, 'rpc_refused')
    }
    if (result.code && REFUSED_RPC_CODES.has(result.code)) {
      return answer(409, { error: 'rpc_refused', code: result.code }, 'rpc_refused')
    }
    return answer(503, { error: 'register_unavailable' }, 'rpc')
  }
  return answer(
    200,
    { suggestionId: result.suggestionId, status: result.status, created: result.created },
    'registered',
  )
}
