/**
 * Registration of one diary photo behind the Edge Function `register-diary-photo` (#1116,
 * BR-ROTA-008 item 4): an improper photo is refused at upload, before its row exists.
 *
 * The app uploads the object to the private bucket first, then calls here instead of the RPC. This
 * module reads the object with the service role, screens it with the rule of
 * `_shared/photo-moderation.ts` (`SAFE_SEARCH_FLAG_AT`, one owner) and only then registers it, by
 * an RPC only the service role may execute. The body names exactly one owner of the photo:
 *
 * - `annotationId`: a photo of a stop, `drive.add_annotation_photo_as`.
 * - `diaryId`: the diary's own cover (#1393, BR-ROTA-008 item 5), `drive.add_diary_cover_photo_as`.
 *   One cover per diary: the RPC answers the keys of the covers the new one replaced, and the
 *   handler deletes them from the bucket (`removeReplaced`). A failed delete does not fail the
 *   answer: the row is already the new cover, and the orphan sweep takes the object.
 * - `draftId` (#1417, contract `portal-roteiros.md` §8.2): a photo of a route draft of the portal,
 *   `drive.add_route_draft_photo_as`. `pointId` names the point; `pointId` null or absent is the
 *   draft's own cover, which replaces the earlier one like the diary cover. The key must live in
 *   `<user>/route-drafts/<draftId>/`. The 200 also carries `replacedStorageKeys`, the covers the
 *   handler deleted (the portal may delete them again; the second delete is a no-op).
 *   `attractionId` (#1495, BR-ROTA-009 item 7.a) names a POI stop of the draft instead of a point:
 *   at most one of `pointId` and `attractionId`, and neither is the cover. The database refuses a
 *   POI that is not a stop of the draft (TGW19) and a 4th photo of the stop (TGW16).
 *
 * Answers, the same for the three:
 *
 * - 200 `{ photoId, created }` (`replacedStorageKeys` too for a draft): clean, and the row exists.
 * - 400 `{ error: 'invalid_body' }`: ids, time or key out of shape, a key outside the caller's
 *   folder (the draft's folder for a draft), not exactly one of `annotationId`, `diaryId` and
 *   `draftId`, or a draft body with both `pointId` and `attractionId`.
 * - 401 `{ error: 'unauthorized' }`: no user behind the token.
 * - 409 `{ error: 'rpc_refused', code }`: the SQLSTATE of the RPC (TGW16, TGW19), and TGW16 for an
 *   object that is not in the bucket, the code the app already reads as "upload again". The RPC
 *   also gives TGW16 when the object was written after `screenedAt`: bytes nobody screened.
 * - 422 `{ error: 'photo_refused', categories }`: improper. The object is deleted and no row is
 *   written. Answered only after the delete worked.
 * - 422 `{ error: 'photo_unsupported' }`: not a format the provider reads, or past
 *   `PHOTO_MODERATION_MAX_BYTES`. For good; nothing is written or deleted.
 * - 503: the provider, the bucket or the RPC failed. FAIL CLOSED: nothing is registered, nothing
 *   is deleted, and the app tries again on its next sync.
 *
 * Deno module whose only import is a sibling `.ts`, so `tests/api` loads it through a path built
 * at run time.
 */

import {
  answer,
  PHOTO_NOT_UPLOADED_CODE,
  type PhotoScreeningDeps,
  type RegistrationAnswer,
  screenUploadedPhoto,
} from './photo-screening.ts'

export { PHOTO_NOT_UPLOADED_CODE }
export type { PhotoRead, RegistrationAnswer, RegistrationOutcome } from './photo-screening.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** ISO 8601 with date, time and zone, the shape `Date.toISOString` and Postgres both write. */
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})$/
const STORAGE_KEY_MAX = 512

/**
 * SQLSTATEs of `drive.add_annotation_photo_as`, `drive.add_diary_cover_photo_as` and
 * `drive.add_route_draft_photo_as` the app and the portal act on (contracts `diario-de-bordo.md`,
 * `portal-roteiros.md` §8.2).
 */
export const REFUSED_RPC_CODES: ReadonlySet<string> = new Set(['TGW16', 'TGW19'])

export interface DiaryPhotoRegistration {
  photoId: string
  annotationId: string
  storageKey: string
  takenAt: string
}

/** The diary's own cover (#1393). Same key shape as a stop photo: `<user_id>/<diary_id>/<photo_id>.jpg`. */
export interface DiaryCoverRegistration {
  photoId: string
  diaryId: string
  storageKey: string
  takenAt: string
}

/**
 * A photo of a route draft of the portal (#1417): a point's (`pointId`), a POI stop's
 * (`attractionId`, #1495) or the draft's own cover (both null). Key
 * `<user_id>/route-drafts/<draft_id>/<photo_id>.jpg`.
 */
export interface DraftPhotoRegistration {
  photoId: string
  draftId: string
  pointId: string | null
  attractionId: string | null
  storageKey: string
  takenAt: string
}

export type ParsedRegistration =
  | { target: 'annotation'; photo: DiaryPhotoRegistration }
  | { target: 'cover'; photo: DiaryCoverRegistration }
  | { target: 'draft'; photo: DraftPhotoRegistration }

export type RegisterResult =
  | { ok: true; photoId: string; created: boolean }
  | { ok: false; code: string | null }

export type RegisterCoverResult =
  | { ok: true; photoId: string; created: boolean; replacedStorageKeys: string[] }
  | { ok: false; code: string | null }

export interface DiaryPhotoRegistrationDeps extends PhotoScreeningDeps {
  /**
   * `drive.add_annotation_photo_as` with the user id of the token. `screenedAt` goes as
   * `p_screened_at`: the database refuses with TGW16 an object created or updated after it.
   */
  register: (userId: string, photo: DiaryPhotoRegistration, screenedAt: string) => Promise<RegisterResult>
  /** `drive.add_diary_cover_photo_as`, same `screenedAt` and same refusals as `register`. */
  registerCover: (userId: string, photo: DiaryCoverRegistration, screenedAt: string) => Promise<RegisterCoverResult>
  /**
   * `drive.add_route_draft_photo_as` (#1417), same `screenedAt` and same refusals. The arguments are
   * `draftPhotoRpcArgs`; `replacedStorageKeys` is empty for a point's photo.
   */
  registerDraftPhoto: (userId: string, photo: DraftPhotoRegistration, screenedAt: string) => Promise<RegisterCoverResult>
  /**
   * Storage API delete of the covers the new one replaced. `true` only when they are gone. Called
   * after the row exists; its failure is logged by the caller and never changes the answer.
   */
  removeReplaced: (keys: string[]) => Promise<boolean>
}

function isIsoTime(value: unknown): value is string {
  return typeof value === 'string' && ISO_RE.test(value) && !Number.isNaN(Date.parse(value))
}

/** `storageKey` is inside `folder` (which ends in `/`), with a name after it and no way out. */
function isUnder(storageKey: string, folder: string): boolean {
  const rest = storageKey.slice(folder.length)
  if (!storageKey.startsWith(folder) || !rest) return false
  return !(rest.includes('..') || rest.includes('\\') || rest.startsWith('/') || rest.includes('//'))
}

function isInFolder(storageKey: string, userId: string): boolean {
  return isUnder(storageKey, `${userId}/`)
}

/** The folder of a draft's photos (contract `portal-roteiros.md` §8.1). */
export function draftPhotoFolder(userId: string, draftId: string): string {
  return `${userId}/route-drafts/${draftId}/`
}

const present = (v: unknown) => v !== undefined && v !== null

/**
 * The body as the contract fixes it, or `null`. The key must live in the caller's folder, and
 * exactly one of `annotationId`, `diaryId` and `draftId` names the owner: two or none is out of
 * shape. `pointId` and `attractionId` go only with `draftId`, never together, and a draft's key
 * lives in that draft's folder.
 */
export function parseRegistrationBody(body: unknown, userId: string): ParsedRegistration | null {
  const b = body as Record<string, unknown> | null
  if (!b || typeof b !== 'object' || Array.isArray(b)) return null
  const { photoId, annotationId, diaryId, draftId, pointId, attractionId, storageKey, takenAt } = b
  if (typeof photoId !== 'string' || !UUID_RE.test(photoId)) return null
  if (!isIsoTime(takenAt)) return null
  if (typeof storageKey !== 'string' || storageKey.length > STORAGE_KEY_MAX) return null
  if (!isInFolder(storageKey, userId)) return null
  const hasAnnotation = present(annotationId)
  const hasDiary = present(diaryId)
  const hasDraft = present(draftId)
  if (Number(hasAnnotation) + Number(hasDiary) + Number(hasDraft) !== 1) return null
  if ((present(pointId) || present(attractionId)) && !hasDraft) return null
  if (hasDraft) {
    if (typeof draftId !== 'string' || !UUID_RE.test(draftId)) return null
    // #1495: a photo belongs to one stop, a point or a POI; the database refuses the two as well (TGW16)
    if (present(pointId) && present(attractionId)) return null
    if (present(pointId) && (typeof pointId !== 'string' || !UUID_RE.test(pointId))) return null
    if (present(attractionId) && (typeof attractionId !== 'string' || !UUID_RE.test(attractionId))) return null
    if (!isUnder(storageKey, draftPhotoFolder(userId, draftId))) return null
    return {
      target: 'draft',
      photo: {
        photoId,
        draftId,
        pointId: present(pointId) ? (pointId as string) : null,
        attractionId: present(attractionId) ? (attractionId as string) : null,
        storageKey,
        takenAt,
      },
    }
  }
  if (hasAnnotation) {
    if (typeof annotationId !== 'string' || !UUID_RE.test(annotationId)) return null
    return { target: 'annotation', photo: { photoId, annotationId, storageKey, takenAt } }
  }
  if (typeof diaryId !== 'string' || !UUID_RE.test(diaryId)) return null
  return { target: 'cover', photo: { photoId, diaryId, storageKey, takenAt } }
}

/**
 * The replaced covers that may be deleted: only keys in the caller's own folder, never the key
 * just registered. The RPC is the source; this is the second fence, because the delete runs with
 * the service role and would take any object it is given.
 */
export function deletableReplacedKeys(keys: unknown, userId: string, keep: string, folder = `${userId}/`): string[] {
  if (!Array.isArray(keys) || !folder.startsWith(`${userId}/`)) return []
  const out: string[] = []
  for (const k of keys) {
    if (typeof k !== 'string' || k === keep || out.includes(k)) continue
    if (k.length <= STORAGE_KEY_MAX && isUnder(k, folder)) out.push(k)
  }
  return out
}

/**
 * The eight arguments of `drive.add_route_draft_photo_as` (contract `portal-roteiros.md` §8.2;
 * `p_attraction_id` since db-tuggiApp 20261208110000, #1495).
 */
export function draftPhotoRpcArgs(userId: string, photo: DraftPhotoRegistration, screenedAt: string) {
  return {
    p_user_id: userId,
    p_photo_id: photo.photoId,
    p_draft_id: photo.draftId,
    p_point_id: photo.pointId,
    p_storage_key: photo.storageKey,
    p_taken_at: photo.takenAt,
    p_screened_at: screenedAt,
    p_attraction_id: photo.attractionId,
  }
}

/**
 * One row of an RPC that answers `(photo_id, created, replaced_storage_keys)`, or `null` when the
 * answer has no photo id. `replaced_storage_keys` absent reads as none.
 */
export function registeredPhotoRow(data: unknown): { photoId: string; created: boolean; replacedStorageKeys: string[] } | null {
  const row = (Array.isArray(data) ? data[0] : data) as
    | { photo_id?: unknown; created?: unknown; replaced_storage_keys?: unknown }
    | null
    | undefined
  if (!row || typeof row.photo_id !== 'string') return null
  const replaced = Array.isArray(row.replaced_storage_keys)
    ? row.replaced_storage_keys.filter((k): k is string => typeof k === 'string')
    : []
  return { photoId: row.photo_id, created: row.created === true, replacedStorageKeys: replaced }
}

const refusedOrUnavailable = (code: string | null): RegistrationAnswer =>
  code && REFUSED_RPC_CODES.has(code)
    ? answer(409, { error: 'rpc_refused', code }, 'rpc_refused')
    : answer(503, { error: 'register_unavailable' }, 'rpc')

/** The whole request after the token was read, so the test runs it without Deno. */
export async function handleDiaryPhotoRegistration(
  body: unknown,
  userId: string | null,
  deps: DiaryPhotoRegistrationDeps,
): Promise<RegistrationAnswer> {
  if (!userId || !UUID_RE.test(userId)) return answer(401, { error: 'unauthorized' }, 'unauthorized')
  const parsed = parseRegistrationBody(body, userId)
  if (!parsed) return answer(400, { error: 'invalid_body' }, 'invalid_body')
  const screening = await screenUploadedPhoto(parsed.photo.storageKey, deps)
  if (!screening.clean) return screening.answer
  const { screenedAt } = screening

  if (parsed.target === 'annotation') {
    let result: RegisterResult
    try {
      result = await deps.register(userId, parsed.photo, screenedAt)
    } catch {
      return answer(503, { error: 'register_unavailable' }, 'rpc')
    }
    if (!result.ok) return refusedOrUnavailable(result.code)
    return answer(200, { photoId: result.photoId, created: result.created }, 'registered')
  }

  let cover: RegisterCoverResult
  try {
    cover = parsed.target === 'draft'
      ? await deps.registerDraftPhoto(userId, parsed.photo, screenedAt)
      : await deps.registerCover(userId, parsed.photo, screenedAt)
  } catch {
    return answer(503, { error: 'register_unavailable' }, 'rpc')
  }
  if (!cover.ok) return refusedOrUnavailable(cover.code)
  // A draft's replaced cover can only be in that draft's folder: the fence is the tighter one.
  const folder = parsed.target === 'draft' ? draftPhotoFolder(userId, parsed.photo.draftId) : `${userId}/`
  const replaced = deletableReplacedKeys(cover.replacedStorageKeys, userId, parsed.photo.storageKey, folder)
  if (replaced.length > 0) {
    try {
      await deps.removeReplaced(replaced)
    } catch {
      // The row is the new cover already; the orphan sweep takes what stayed in the bucket.
    }
  }
  const out: Record<string, unknown> = { photoId: cover.photoId, created: cover.created }
  if (parsed.target === 'draft') out.replacedStorageKeys = replaced
  return answer(200, out, 'registered')
}
