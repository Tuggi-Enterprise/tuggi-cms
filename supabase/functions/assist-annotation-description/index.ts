// Edge Function: assist-annotation-description (#1394, #1402)
//
// A draft of the description of one diary stop, in the first person, from what the author told:
// the current description and the facts marked in the chips of the stop (`facts`, BR-ROTA-008
// item 4.a). The app drops the draft in the field; the author edits, accepts or throws it away.
// BR-ROTA-009 item 2.a.i: the text is the author's, so the model tells the experience and never
// the history of the place. The prompt, the body and the answers are in
// `_shared/annotation-description-assist.ts`; the token, the rate limit, Gemini and the log are in
// `_shared/description-assist-runtime.ts`.
//
// The budget is the database's: `drive.claim_description_assist_as` (service role only) says
// whether the account may (`can_publish_routes`, and an annotation already in the database must
// be the caller's), counts the use (BR-ROTA-009 item 2.a), says the kind of the place (the
// annotation's `point_type`, else `p_place_kind`) and, on an attraction, hands the Tuggi story of
// an approved POI within 30 m. Nothing else is written here.
//
// Deploy: npx supabase functions deploy assist-annotation-description (verify_jwt stays on), after
// the migration that creates `drive.claim_description_assist_as`.

import { serveDescriptionAssist } from '../_shared/description-assist-runtime.ts';
import {
  ASSIST_BODY_MAX_BYTES,
  ASSIST_DESCRIPTION_PROMPT_VERSION,
  handleDescriptionAssist,
  parseClaimAnswer,
} from '../_shared/annotation-description-assist.ts';

Deno.serve(serveDescriptionAssist({
  functionName: 'assist-annotation-description',
  promptVersion: ASSIST_DESCRIPTION_PROMPT_VERSION,
  bodyMaxBytes: ASSIST_BODY_MAX_BYTES,
  handle: (body, userId, { db, hasApiKey, generate }) =>
    handleDescriptionAssist(body, userId, {
      hasApiKey,
      generate,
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
    }),
}));
