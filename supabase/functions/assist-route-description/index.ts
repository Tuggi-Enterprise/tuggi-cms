// Edge Function: assist-route-description (#1402, #1493)
//
// #1493: the portal's route editor calls it too, naming its route draft (`draftId`) in place of the diary; the draft
// must be the caller's (read with the caller's own token) and the use is counted under the draft's id.
//
// A draft of the description of a whole diary route, the one the send requires (BR-ROTA-008 item
// 5), in the first person, from what the author told: the route name, the current description,
// who it is good for, the best moment, the main tip and each stop with its name, description and
// facts. The app drops the draft in the field; the author edits, accepts or throws it away.
// BR-ROTA-009 item 2.a.ii: the text is the author's, so the model tells the experience of the route
// and never the history of a place, and never describes a business. The prompt, the body and the
// answers are in `_shared/route-description-assist.ts`; the token, the rate limit, Gemini and the
// log are in `_shared/description-assist-runtime.ts`.
//
// The budget is the database's: `drive.claim_route_description_assist_as` (service role only) says
// whether the account may (`can_publish_routes`, and the diary must be the caller's) and counts the
// use (BR-ROTA-009 item 2.a: per route and a daily ceiling summed with the stop drafts). The best
// moment and the main tip are not saved: they only feed the model. Nothing else is written here.
//
// Deploy: npx supabase functions deploy assist-route-description (verify_jwt stays on), after the
// migration that creates `drive.claim_route_description_assist_as` (20261203000000).

import { serveDescriptionAssist } from '../_shared/description-assist-runtime.ts';
import {
  handleRouteDescriptionAssist,
  parseRouteClaimAnswer,
  routeBudgetId,
  ROUTE_ASSIST_BODY_MAX_BYTES,
  ROUTE_ASSIST_PROMPT_VERSION,
} from '../_shared/route-description-assist.ts';

Deno.serve(serveDescriptionAssist({
  functionName: 'assist-route-description',
  promptVersion: ROUTE_ASSIST_PROMPT_VERSION,
  bodyMaxBytes: ROUTE_ASSIST_BODY_MAX_BYTES,
  handle: (body, userId, { db, hasApiKey, generate, readMyRouteDraft }) =>
    handleRouteDescriptionAssist(body, userId, {
      hasApiKey,
      generate,
      readMyDraft: readMyRouteDraft,
      claim: async (uid, request) => {
        const { data, error } = await db.schema('drive').rpc('claim_route_description_assist_as', {
          p_user_id: uid,
          // #1493: the portal's draft id when the body names one (see the header of the shared module).
          p_diary_id: routeBudgetId(request),
          p_language: request.language,
        });
        if (error) return { ok: false, code: typeof error.code === 'string' ? error.code : null };
        return parseRouteClaimAnswer(data) ?? { ok: false, code: null };
      },
    }),
}));
