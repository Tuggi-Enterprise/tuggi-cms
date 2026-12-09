// Edge Function: places-story-text (#1507, #1505)
//
// "Gerar história" of the Portal Locais: the story text from the registration, which the owner then edits at will.
// Contract: `docs/contracts/places-cms.md` (workspace), "História em dois passos". Rule: BR-B2B-051. The logic and
// the retry contract live in `_shared/places-story.ts` (`handleStoryText`); this file only wires Deno.
//
// Called server-to-server by the portal's Worker with `x-places-secret`. Deploy with `--no-verify-jwt`, like
// `places-story-preview`: the secret gates every call.

import { createAdminClient } from '../_shared/supabase-client.ts';
import { isPlacesSecret } from '../_shared/places-secret.ts';
import { runGeminiPromptWithUsage } from '../_shared/translationUtility.ts';
import { handleStoryText, type StoryDb, type StoryDeps } from '../_shared/places-story.ts';

function deps(): StoryDeps {
  return {
    isSecret: isPlacesSecret,
    partner: createAdminClient().schema('partner') as unknown as StoryDb,
    runGemini: runGeminiPromptWithUsage,
    // The text function never speaks nor stores.
    synthesizeSpeech: () => Promise.reject(new Error('places-story-text does not speak')),
    storage: { upload: () => Promise.resolve(false), sign: () => Promise.resolve(null) },
    keys: {
      gemini: Deno.env.get('GEMINI_API_KEY') || Deno.env.get('GOOGLE_GEMINI_API_KEY') || '',
      tts: '',
    },
    now: () => new Date(),
  };
}

Deno.serve((req: Request) => handleStoryText(deps(), req));
