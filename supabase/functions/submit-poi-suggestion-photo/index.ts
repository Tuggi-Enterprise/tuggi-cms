// Edge Function: submit-poi-suggestion-photo (#1338, epic #1322, BR-ROTA-010 item 2.b)
//
// The one way the photo of a POI suggestion enters the curation queue. The app removes the EXIF,
// uploads the object to the private bucket `travel-diary-photos` at
// `<user_id>/poi-suggestions/<suggestion_id>.jpg`, then calls here. This function refuses a file that
// still carries place, date or device, screens it with Google Cloud Vision SafeSearch (the rule of
// `_shared/photo-moderation.ts`), and only a clean photo reaches `drive.submit_poi_suggestion_photo_as`,
// which only the service role may execute. A refused photo is deleted and never registered. The
// provider down, the bucket or the RPC failing: nothing is written or deleted (fail closed). The
// answers are in `_shared/poi-suggestion-photo-registration.ts` and in
// `docs/contracts/app-para-banco.md` §13b.
//
// Who calls: the app, with the user's session JWT, and since #1496 the portal for an edit of the list
// "Lugares com o seu nome" (`origin: 'places'` with `editId`, docs/contracts/parceiro-sem-local.md
// §9.6.4). The user id comes from the token (`auth.getUser`), never from the body. Our own machine
// keys are not a user and get 401.
//
// Retry: the suggestion id is the app's. Sending it again answers the same row with
// `created: false`, so a retry after a lost answer is safe.
//
// The key `GOOGLE_VISION_API_KEY` lives only in the Edge Function secrets. Nothing of the photo, its
// key (which carries the user id), the user id or the provider answer goes to the log: the status
// and the outcome only.
//
// Deploy: npx supabase functions deploy submit-poi-suggestion-photo (verify_jwt stays on), after the
// migration that creates `drive.submit_poi_suggestion_photo_as` (20261130100000).

import { corsHeaders } from '../_shared/cors.ts';
import { createAdminClient } from '../_shared/supabase-client.ts';
import { isOwnMachineKey } from '../_shared/auth-middleware.ts';
import { checkRateLimit, RATE_LIMIT_CONFIG } from '../_shared/rate-limiter.ts';
import { classifyWithSafeSearch, DIARY_PHOTO_BUCKET } from '../_shared/photo-moderation.ts';
import { isNotFound } from '../_shared/photo-screening.ts';
import { handlePoiSuggestionPhoto, type PhotoRead } from '../_shared/poi-suggestion-photo-registration.ts';

const FUNCTION_NAME = 'submit-poi-suggestion-photo';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

const VISION_API_KEY = Deno.env.get('GOOGLE_VISION_API_KEY') ?? '';

Deno.serve(async (req) => {
  // #1496: the portal calls from the browser (parceiro-sem-local.md §9.6.4); the preflight needs an answer.
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });

  const db = createAdminClient();
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  let userId: string | null = null;
  if (token && !isOwnMachineKey(token)) {
    const { data, error } = await db.auth.getUser(token);
    userId = error ? null : data.user?.id ?? null;
  }

  if (userId) {
    const limit = RATE_LIMIT_CONFIG[FUNCTION_NAME];
    const rate = checkRateLimit(req, FUNCTION_NAME, limit.maxRequests, limit.windowSeconds);
    if (!rate.allowed) {
      console.warn(`[${FUNCTION_NAME}] status=429`);
      return json(429, { error: 'rate_limited' });
    }
  }

  const body = await req.json().catch(() => null);
  const result = await handlePoiSuggestionPhoto(body, userId, {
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
    submit: async (uid, photo, screenedAt) => {
      const { data, error } = await db.schema('drive').rpc('submit_poi_suggestion_photo_as', {
        p_user_id: uid,
        p_suggestion_id: photo.suggestionId,
        p_attraction_id: photo.attractionId,
        p_storage_key: photo.storageKey,
        p_screened_at: screenedAt,
        // #1496 (20261208160000): app by default, places with the edit of the portal
        p_origin: photo.origin,
        p_edit_id: photo.editId,
      });
      if (error) return { ok: false, code: typeof error.code === 'string' ? error.code : null };
      const row = (Array.isArray(data) ? data[0] : data) as
        | { suggestion_id?: unknown; status?: unknown; created?: unknown }
        | null;
      if (!row || typeof row.suggestion_id !== 'string' || typeof row.status !== 'string') {
        return { ok: false, code: null };
      }
      return { ok: true, suggestionId: row.suggestion_id, status: row.status, created: row.created === true };
    },
  });

  const code = typeof result.body.code === 'string' ? ` code=${result.body.code}` : '';
  const problem = typeof result.body.problem === 'string' ? ` problem=${result.body.problem}` : '';
  console.log(`[${FUNCTION_NAME}] status=${result.status} outcome=${result.outcome}${code}${problem}`);
  return json(result.status, result.body);
});
