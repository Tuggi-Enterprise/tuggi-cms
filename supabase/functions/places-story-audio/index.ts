// Edge Function: places-story-audio (#1507, #1505)
//
// "Ouvir como fica" of the Portal Locais: the confirmed text, checked, in the voice of the app's pt-BR narration,
// kept in the private bucket `place-story-audios` and answered as a signed URL valid for 1 h. Since #1509 a
// `story_translation` row gets the same text in another language of the app, by the app's translation and voice.
// Contract:
// `docs/contracts/places-cms.md` (workspace), "História em dois passos". Rule: BR-B2B-051. The logic and the retry
// contract live in `_shared/places-story.ts` (`handleStoryAudio`); this file only wires Deno.
//
// Called server-to-server by the portal's Worker with `x-places-secret`. Deploy with `--no-verify-jwt`, like
// `places-story-preview`: the secret gates every call.

import { createAdminClient } from '../_shared/supabase-client.ts';
import { isPlacesSecret } from '../_shared/places-secret.ts';
import { runGeminiPromptWithUsage, translateWithGeminiWithUsage } from '../_shared/translationUtility.ts';
import { synthesizeSpeech } from '../_shared/ttsGenerator.ts';
import {
  handleStoryAudio,
  PLACE_STORY_AUDIO_BUCKET,
  PLACE_STORY_AUDIO_MIME,
  PLACE_STORY_AUDIO_URL_TTL_S,
  type StoryDb,
  type StoryDeps,
} from '../_shared/places-story.ts';

function deps(): StoryDeps {
  const admin = createAdminClient();
  const bucket = () => admin.storage.from(PLACE_STORY_AUDIO_BUCKET);
  return {
    isSecret: isPlacesSecret,
    partner: admin.schema('partner') as unknown as StoryDb,
    runGemini: runGeminiPromptWithUsage,
    // Four arguments, no options: the master audio's request (BR-B2B-051 item 4.b).
    synthesizeSpeech: (text, language, gender, apiKey) => synthesizeSpeech(text, language, gender, apiKey),
    // The app's translation prompt and model ladder, unchanged (#1509).
    translate: (text, language, apiKey) => translateWithGeminiWithUsage(text, language, apiKey),
    storage: {
      async upload(path, audio) {
        const { error } = await bucket().upload(path, audio, { contentType: PLACE_STORY_AUDIO_MIME, upsert: true });
        return !error;
      },
      async sign(path) {
        const { data, error } = await bucket().createSignedUrl(path, PLACE_STORY_AUDIO_URL_TTL_S);
        return error || !data?.signedUrl ? null : data.signedUrl;
      },
    },
    keys: {
      gemini: Deno.env.get('GEMINI_API_KEY') || Deno.env.get('GOOGLE_GEMINI_API_KEY') || '',
      tts: Deno.env.get('GOOGLE_TTS_API_KEY') || Deno.env.get('GOOGLE_CLOUD_API_KEY') || '',
    },
    now: () => new Date(),
  };
}

Deno.serve((req: Request) => handleStoryAudio(deps(), req));
