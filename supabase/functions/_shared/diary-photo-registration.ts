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
 *
 * Answers, the same for both:
 *
 * - 200 `{ photoId, created }`: clean, and the row exists.
 * - 400 `{ error: 'invalid_body' }`: ids, time or key out of shape, a key outside the caller's
 *   folder, or not exactly one of `annotationId` and `diaryId`.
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
 * SQLSTATEs of `drive.add_annotation_photo_as` and `drive.add_diary_cover_photo_as` the app acts on
 * (contract `diario-de-bordo.md`).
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

export type ParsedRegistration =
  | { target: 'annotation'; photo: DiaryPhotoRegistration }
  | { target: 'cover'; photo: DiaryCoverRegistration }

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
   * Storage API delete of the covers the new one replaced. `true` only when they are gone. Called
   * after the row exists; its failure is logged by the caller and never changes the answer.
   */
  removeReplaced: (keys: string[]) => Promise<boolean>
}

function isIsoTime(value: unknown): value is string {
  return typeof value === 'string' && ISO_RE.test(value) && !Number.isNaN(Date.parse(value))
}

function isInFolder(storageKey: string, userId: string): boolean {
  const rest = storageKey.slice(userId.length + 1)
  if (!storageKey.startsWith(`${userId}/`) || !rest) return false
  return !(rest.includes('..') || rest.includes('\\') || rest.startsWith('/') || rest.includes('//'))
}

/**
 * The body as the contract fixes it, or `null`. The key must live in the caller's folder, and
 * exactly one of `annotationId` and `diaryId` names the owner: both or neither is out of shape.
 */
export function parseRegistrationBody(body: unknown, userId: string): ParsedRegistration | null {
  const b = body as Record<string, unknown> | null
  if (!b || typeof b !== 'object' || Array.isArray(b)) return null
  const { photoId, annotationId, diaryId, storageKey, takenAt } = b
  if (typeof photoId !== 'string' || !UUID_RE.test(photoId)) return null
  if (!isIsoTime(takenAt)) return null
  if (typeof storageKey !== 'string' || storageKey.length > STORAGE_KEY_MAX) return null
  if (!isInFolder(storageKey, userId)) return null
  const hasAnnotation = annotationId !== undefined && annotationId !== null
  const hasDiary = diaryId !== undefined && diaryId !== null
  if (hasAnnotation === hasDiary) return null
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
export function deletableReplacedKeys(keys: unknown, userId: string, keep: string): string[] {
  if (!Array.isArray(keys)) return []
  const out: string[] = []
  for (const k of keys) {
    if (typeof k !== 'string' || k === keep || out.includes(k)) continue
    if (k.length <= STORAGE_KEY_MAX && isInFolder(k, userId)) out.push(k)
  }
  return out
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
    cover = await deps.registerCover(userId, parsed.photo, screenedAt)
  } catch {
    return answer(503, { error: 'register_unavailable' }, 'rpc')
  }
  if (!cover.ok) return refusedOrUnavailable(cover.code)
  const replaced = deletableReplacedKeys(cover.replacedStorageKeys, userId, parsed.photo.storageKey)
  if (replaced.length > 0) {
    try {
      await deps.removeReplaced(replaced)
    } catch {
      // The row is the new cover already; the orphan sweep takes what stayed in the bucket.
    }
  }
  return answer(200, { photoId: cover.photoId, created: cover.created }, 'registered')
}
