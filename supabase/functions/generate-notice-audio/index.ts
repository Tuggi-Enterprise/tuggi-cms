/**
 * generate-notice-audio (#1539): a spoken notice in the tourist's language, made once on demand.
 * The request itself is `run.ts`; this file binds the HTTP shell, the clients and the environment.
 * Deployed with `verify_jwt` on: the gateway refuses a request without a JWT before this runs.
 */
import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { corsHeaders } from '../_shared/cors.ts';
import { getSecretKey } from '../_shared/secret-key.ts';
import { validateAuthHeader } from '../_shared/auth-middleware.ts';
import { checkRateLimit } from '../_shared/rate-limiter.ts';
import { produceSystemAudioMp3, resolveSystemAudioText } from '../_shared/system-audio-production.ts';
import { NOTICE_FOLDER, NOTICE_GENDER, NOTICE_RATE_LIMIT_PER_HOUR, runNoticeAudio } from './run.ts';

const BUCKET = 'travel-app-audios';
const PROJECT_URL = Deno.env.get('PROJECT_URL') || Deno.env.get('SUPABASE_URL') || '';
const GOOGLE_CLOUD_API_KEY = Deno.env.get('GOOGLE_TTS_API_KEY') || Deno.env.get('GOOGLE_CLOUD_API_KEY') || '';
const GEMINI_API_KEY = Deno.env.get('GOOGLE_GEMINI_API_KEY') || Deno.env.get('GEMINI_API_KEY') || '';

const supabaseAdmin = createClient(PROJECT_URL, getSecretKey());

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  const { status, body } = await runNoticeAudio(req, {
    authenticate: async (request) => {
      const auth = await validateAuthHeader(request);
      return auth.valid && auth.userId ? auth.userId : null;
    },
    withinRateLimit: (request, userId) =>
      checkRateLimit(request, 'generate-notice-audio', NOTICE_RATE_LIMIT_PER_HOUR, 3600, userId).allowed,
    exists: async (path) => {
      const fileName = path.slice(NOTICE_FOLDER.length + 1);
      const { data, error } = await supabaseAdmin.storage
        .from(BUCKET)
        .list(NOTICE_FOLDER, { limit: 100, search: fileName });
      if (error) throw new Error('storage list failed');
      return (data ?? []).some((entry: { name: string }) => entry.name === fileName);
    },
    produce: async (key, locale) => {
      if (!GOOGLE_CLOUD_API_KEY) throw new Error('GOOGLE_TTS_API_KEY not configured');
      const { text } = await resolveSystemAudioText(key, locale, GEMINI_API_KEY);
      const { mp3 } = await produceSystemAudioMp3(text, locale, NOTICE_GENDER, GOOGLE_CLOUD_API_KEY);
      return mp3;
    },
    upload: async (path, mp3) => {
      const { error } = await supabaseAdmin.storage
        .from(BUCKET)
        .upload(path, mp3, { contentType: 'audio/mpeg', upsert: false });
      return { error };
    },
    publicUrl: (path) => supabaseAdmin.storage.from(BUCKET).getPublicUrl(path).data.publicUrl,
  });

  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
});
