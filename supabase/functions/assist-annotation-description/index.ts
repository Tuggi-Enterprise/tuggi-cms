// Edge Function: assist-annotation-description (#1394)
//
// A draft of the description of one diary stop, in the first person, from what the author told:
// the current description and up to three short answers (what, how, tip). The app drops the draft
// in the field; the author edits, accepts or throws it away. BR-ROTA-009 item 2: the text is the
// author's, so the model tells the experience and never the history of the place. The rules of
// the prompt, the answers and the limits are in `_shared/annotation-description-assist.ts`.
//
// Who calls: the app, with the user's session JWT. `verify_jwt` stays on, and it is not enough:
// it also accepts the `sb_publishable_` key, which is no user (#1367). The user id comes from
// `auth.getUser(token)`, never from the body; our own machine keys are not a user and get 401.
//
// The budget is the database's: `drive.claim_description_assist_as` (service role only) says
// whether the account may (`can_publish_routes`, and an annotation already in the database must
// be the caller's), counts the use (5 per annotation, 30 a day), says the kind of the place (the
// annotation's `point_type`, else `p_place_kind`) and, on an attraction, hands the Tuggi story of
// an approved POI within 30 m. Nothing else is written here.
//
// Gemini by the CMS path (`runGeminiPromptWithUsage`), one pinned model, no Google Search and no
// grounding. Key: `GEMINI_API_KEY` (or `GOOGLE_GEMINI_API_KEY`), the same secret of
// `places-story-preview`. No text of the user, no prompt and no answer of the model goes to the
// log: the status, the outcome and the token counts only.
//
// Deploy: npx supabase functions deploy assist-annotation-description (verify_jwt stays on), after
// the migration that creates `drive.claim_description_assist_as`.

import { createAdminClient } from '../_shared/supabase-client.ts';
import { isOwnMachineKey } from '../_shared/auth-middleware.ts';
import { checkRateLimit, RATE_LIMIT_CONFIG } from '../_shared/rate-limiter.ts';
import { runGeminiPromptWithUsage } from '../_shared/translationUtility.ts';
import {
  ASSIST_BODY_MAX_BYTES,
  ASSIST_DESCRIPTION_MODEL,
  ASSIST_DESCRIPTION_PROMPT_VERSION,
  ASSIST_MAX_OUTPUT_TOKENS,
  ASSIST_TEMPERATURE,
  handleDescriptionAssist,
  parseClaimAnswer,
} from '../_shared/annotation-description-assist.ts';

const FUNCTION_NAME = 'assist-annotation-description';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const GEMINI_API_KEY = Deno.env.get('GEMINI_API_KEY') || Deno.env.get('GOOGLE_GEMINI_API_KEY') || '';

Deno.serve(async (req) => {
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
    const rate = checkRateLimit(req, FUNCTION_NAME, limit.maxRequests, limit.windowSeconds, userId);
    if (!rate.allowed) {
      console.warn(`[${FUNCTION_NAME}] status=429 outcome=rate_limited`);
      return json(429, { error: 'rate_limited' });
    }
  }

  const raw = await req.text().catch(() => '');
  let body: unknown = null;
  if (raw.length <= ASSIST_BODY_MAX_BYTES) {
    try {
      body = JSON.parse(raw);
    } catch {
      body = null;
    }
  }

  let tokens = '';
  const result = await handleDescriptionAssist(body, userId, {
    hasApiKey: Boolean(GEMINI_API_KEY),
    claim: async (uid, request) => {
      const { data, error } = await db.schema('drive').rpc('claim_description_assist_as', {
        p_user_id: uid,
        p_annotation_id: request.annotationId,
        p_lat: request.lat,
        p_lng: request.lng,
        p_language: request.language,
        p_place_kind: request.placeKind,
      });
      if (error) return { ok: false, code: typeof error.code === 'string' ? error.code : null };
      return parseClaimAnswer(data) ?? { ok: false, code: null };
    },
    generate: async (prompt) => {
      const out = await runGeminiPromptWithUsage(
        prompt,
        GEMINI_API_KEY,
        ASSIST_MAX_OUTPUT_TOKENS,
        ASSIST_TEMPERATURE,
        [ASSIST_DESCRIPTION_MODEL],
      );
      tokens = ` in=${out.usage?.input_tokens ?? 0} out=${out.usage?.output_tokens ?? 0}`;
      return out.text;
    },
  });

  const reason = typeof result.body.reason === 'string' ? ` reason=${result.body.reason}` : '';
  console.log(
    `[${FUNCTION_NAME}] status=${result.status} outcome=${result.outcome}${reason}` +
      ` model=${ASSIST_DESCRIPTION_MODEL} prompt=${ASSIST_DESCRIPTION_PROMPT_VERSION}${tokens}`,
  );
  return json(result.status, result.body);
});
