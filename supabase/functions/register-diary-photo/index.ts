// Edge Function: register-diary-photo (#1116, epic #1102)
//
// The one way a diary photo gets its row. The app uploads the object to the private bucket
// `travel-diary-photos`, then calls here; this function screens the object with Google Cloud
// Vision SafeSearch (the rule of `_shared/photo-moderation.ts`) and only a clean photo reaches
// `drive.add_annotation_photo_as` (a stop photo, body with `annotationId`) or
// `drive.add_diary_cover_photo_as` (the diary's own cover, body with `diaryId`, #1393) or
// `drive.add_route_draft_photo_as` (a photo of a route draft of the portal, body with `draftId` and
// `pointId`, null for the draft's own cover, #1417; or `attractionId`, a POI stop of the draft, #1495,
// never with `pointId`), which only the service role may execute.
// Exactly one of the three ids. A cover replaces the previous one:
// the RPC answers the replaced keys and this function deletes them from the bucket; a failed delete
// is logged by count only and the object stays for the orphan sweep. An improper photo is
// deleted from the bucket and never registered (BR-ROTA-008 item 4). The time read right before the
// object is read goes to the RPC as `p_screened_at`, and the database refuses (TGW16) an object
// written after it, so bytes swapped during the provider call are never registered. The provider down, the bucket
// or the RPC failing: nothing is written or deleted, and the app tries again (fail closed). The
// answers are in `_shared/diary-photo-registration.ts` and in `docs/contracts/diario-de-bordo.md`.
//
// Who calls: the app, and the places portal for a draft (#1417), with the user's session JWT. The user id comes from the token
// (`auth.getUser`), never from the body, and the header below is ignored on that path.
// #1433 (BR-B2B-062 item 4.b): the CMS server, for the admin's "Ver como o parceiro", calls with one of our own
// machine keys and `x-tuggi-view-as: <owner uuid>` (`_shared/view-as.ts`), which the CMS resolved from its signed
// view session and audited before the call. That entry registers a route draft's photo only (a `draftId` body),
// with the same screening and the same `drive.add_route_draft_photo_as`; the app's diary bodies get 400 there.
// A machine key without a valid header is no one: 401.
//
// The key `GOOGLE_VISION_API_KEY` (its own key: `GOOGLE_CLOUD_API_KEY` does not reach Vision) lives only in the Edge Function secrets. Nothing of the photo, its
// key (which carries the user id), the user id or the provider answer goes to the log: the status
// and the outcome only.
//
// Deploy: supabase functions deploy register-diary-photo --no-verify-jwt (#1433: the gateway would refuse the CMS's
// server key; the code checks the user's JWT itself with `auth.getUser`), after the migrations
// that create `drive.add_annotation_photo_as`, `drive.add_diary_cover_photo_as` and
// `drive.add_route_draft_photo_as` (db-tuggiApp 20261203100000; the eighth argument `p_attraction_id`
// since 20261208110000, #1495). Before that last one, a draft body gets 503 (the RPC does not exist)
// and nothing is written; the two app bodies are unchanged.

import { corsHeaders } from '../_shared/cors.ts';
import { createAdminClient } from '../_shared/supabase-client.ts';
import { isOwnMachineKey } from '../_shared/auth-middleware.ts';
import { VIEW_AS_HEADER, viewAsUserId } from '../_shared/view-as.ts';
import { checkRateLimit, RATE_LIMIT_CONFIG } from '../_shared/rate-limiter.ts';
import { classifyWithSafeSearch, DIARY_PHOTO_BUCKET } from '../_shared/photo-moderation.ts';
import {
  draftPhotoRpcArgs,
  handleDiaryPhotoRegistration,
  type PhotoRead,
  type RegisterCoverResult,
  registeredPhotoRow,
} from '../_shared/diary-photo-registration.ts';
import { isNotFound } from '../_shared/photo-screening.ts';

const FUNCTION_NAME = 'register-diary-photo';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

const VISION_API_KEY = Deno.env.get('GOOGLE_VISION_API_KEY') ?? '';

/** A body that names a route draft (`draftId`), the only one the view's entry registers. */
const isDraftBody = (body: unknown): boolean =>
  typeof body === 'object' && body !== null && !Array.isArray(body) && typeof (body as Record<string, unknown>).draftId === 'string';

/** The answer of an RPC that returns `(photo_id, created, replaced_storage_keys)`. */
function coverResult(data: unknown, error: { code?: unknown } | null): RegisterCoverResult {
  if (error) return { ok: false, code: typeof error.code === 'string' ? error.code : null };
  const row = registeredPhotoRow(data);
  return row ? { ok: true, ...row } : { ok: false, code: null };
}

Deno.serve(async (req) => {
  // The partner portal calls from the browser (#1492): the preflight needs an answer.
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });

  const db = createAdminClient();
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  let userId: string | null = null;
  const viaView = Boolean(token) && isOwnMachineKey(token);
  if (viaView) {
    userId = viewAsUserId(req.headers.get(VIEW_AS_HEADER));
  } else if (token) {
    const { data, error } = await db.auth.getUser(token);
    userId = error ? null : data.user?.id ?? null;
  }

  if (userId) {
    const limit = RATE_LIMIT_CONFIG[FUNCTION_NAME];
    // keyed by the account getUser just verified, never by a value the caller chose (#1343)
    const rate = checkRateLimit(req, FUNCTION_NAME, limit.maxRequests, limit.windowSeconds, userId);
    if (!rate.allowed) {
      console.warn(`[${FUNCTION_NAME}] status=429`);
      return json(429, { error: 'rate_limited' });
    }
  }

  const body = await req.json().catch(() => null);
  // #1433: the view saves what the portal panel saves, a route draft's photo; the app's diary is not the panel's.
  if (viaView && userId && !isDraftBody(body)) {
    console.log(`[${FUNCTION_NAME}] status=400 outcome=view_not_draft`);
    return json(400, { error: 'invalid_body' });
  }
  const result = await handleDiaryPhotoRegistration(body, userId, {
    hasApiKey: Boolean(VISION_API_KEY),
    now: () => new Date(),
    readPhoto: async (key): Promise<PhotoRead> => {
      const { data, error } = await db.storage.from(DIARY_PHOTO_BUCKET).download(key);
      if (error) {
        if (isNotFound(error)) return { kind: 'missing' };
        throw new Error('storage read failed');
      }
      if (!data) throw new Error('storage read empty');
      return { kind: 'found', bytes: new Uint8Array(await data.arrayBuffer()) };
    },
    classify: async (bytes) => {
      try {
        return await classifyWithSafeSearch(bytes, VISION_API_KEY);
      } catch (e) {
        console.warn(`[${FUNCTION_NAME}] provider_error ${e instanceof Error ? e.message : 'unknown'}`);
        throw e;
      }
    },
    removePhoto: async (key) => {
      const { error } = await db.storage.from(DIARY_PHOTO_BUCKET).remove([key]);
      return !error;
    },
    register: async (uid, photo, screenedAt) => {
      const { data, error } = await db.schema('drive').rpc('add_annotation_photo_as', {
        p_user_id: uid,
        p_photo_id: photo.photoId,
        p_annotation_id: photo.annotationId,
        p_storage_key: photo.storageKey,
        p_taken_at: photo.takenAt,
        p_screened_at: screenedAt,
      });
      if (error) return { ok: false, code: typeof error.code === 'string' ? error.code : null };
      const row = registeredPhotoRow(data);
      if (!row) return { ok: false, code: null };
      return { ok: true, photoId: row.photoId, created: row.created };
    },
    registerCover: async (uid, photo, screenedAt) => {
      const { data, error } = await db.schema('drive').rpc('add_diary_cover_photo_as', {
        p_user_id: uid,
        p_photo_id: photo.photoId,
        p_diary_id: photo.diaryId,
        p_storage_key: photo.storageKey,
        p_taken_at: photo.takenAt,
        p_screened_at: screenedAt,
      });
      return coverResult(data, error);
    },
    registerDraftPhoto: async (uid, photo, screenedAt) => {
      const { data, error } = await db.schema('drive').rpc('add_route_draft_photo_as', draftPhotoRpcArgs(uid, photo, screenedAt));
      return coverResult(data, error);
    },
    removeReplaced: async (keys) => {
      const { error } = await db.storage.from(DIARY_PHOTO_BUCKET).remove(keys);
      if (error) console.warn(`[${FUNCTION_NAME}] replaced_remove_failed count=${keys.length}`);
      return !error;
    },
  });

  const code = typeof result.body.code === 'string' ? ` code=${result.body.code}` : '';
  console.log(`[${FUNCTION_NAME}] status=${result.status} outcome=${result.outcome}${code}`);
  return json(result.status, result.body);
});
