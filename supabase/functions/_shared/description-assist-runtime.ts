/**
 * The platform half of the two description drafts (BR-ROTA-009 item 2.a): `assist-annotation-description`
 * and `assist-route-description` serve with this, and only say their name, their body size, their
 * claim and their pure handler.
 *
 * Who calls: the app and (#1493) the portal's route editor, with the user's session JWT. `verify_jwt` stays on, and it is not enough:
 * it also accepts the `sb_publishable_` key, which is no user (#1367). The user id comes from
 * `auth.getUser(token)`, never from the body; our own machine keys are not a user and get 401.
 * The in-memory rate limit only stops a burst before the claim RPC; the real budget is the
 * database's.
 *
 * Gemini by the CMS path (`runGeminiPromptWithUsage`), one pinned model, no Google Search and no
 * grounding. Key: `GEMINI_API_KEY` (or `GOOGLE_GEMINI_API_KEY`), the same secret of
 * `places-story-preview`. No text of the user, no prompt and no answer of the model goes to the
 * log: the status, the outcome and the token counts only.
 *
 * #1493: a portal body names a route draft; `readMyRouteDraft` reads it with a client on the publishable key and the
 * caller's own token (`createUserClient`), so the database's `auth.uid()` check is what says
 * the draft is the session's. The service role never reads the draft.
 */

import { corsHeaders } from './cors.ts';
import { createAdminClient, createUserClient } from './supabase-client.ts';
import { isOwnMachineKey } from './auth-middleware.ts';
import { checkRateLimit, RATE_LIMIT_CONFIG } from './rate-limiter.ts';
import { runGeminiPromptWithUsage } from './translationUtility.ts';
import {
  ASSIST_DESCRIPTION_MODEL,
  ASSIST_MAX_OUTPUT_TOKENS,
  ASSIST_TEMPERATURE,
  type AssistAnswer,
  type MyDraftRead,
  readMyRouteDraft,
} from './description-assist.ts';

type AdminClient = ReturnType<typeof createAdminClient>;

export interface AssistIo {
  db: AdminClient;
  hasApiKey: boolean;
  generate: (prompt: string) => Promise<string>;
  /** #1493: the portal's route draft as the caller reads it, with the caller's own token. */
  readMyRouteDraft: (draftId: string) => Promise<MyDraftRead>;
}

export interface DescriptionAssistFunction {
  functionName: string;
  promptVersion: string;
  /** The raw body past this many bytes is not parsed, and the handler answers 400. */
  bodyMaxBytes: number;
  handle: (body: unknown, userId: string | null, io: AssistIo) => Promise<AssistAnswer>;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

/** The body, or `null` when it is past `maxBytes` or not JSON. */
async function readBody(req: Request, maxBytes: number): Promise<unknown> {
  const raw = await req.text().catch(() => '');
  if (new TextEncoder().encode(raw).length > maxBytes) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** The handler of `Deno.serve` for one draft function. */
export function serveDescriptionAssist(fn: DescriptionAssistFunction): (req: Request) => Promise<Response> {
  const apiKey = Deno.env.get('GEMINI_API_KEY') || Deno.env.get('GOOGLE_GEMINI_API_KEY') || '';
  const tag = `[${fn.functionName}]`;

  return async (req) => {
    // #1493: the portal calls from the browser, so the preflight needs an answer (as `register-diary-photo`, #1492).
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
      const limit = RATE_LIMIT_CONFIG[fn.functionName];
      const rate = checkRateLimit(req, fn.functionName, limit.maxRequests, limit.windowSeconds, userId);
      if (!rate.allowed) {
        console.warn(`${tag} status=429 outcome=rate_limited`);
        return json(429, { error: 'rate_limited' });
      }
    }

    const body = await readBody(req, fn.bodyMaxBytes);
    let tokens = '';
    const result = await fn.handle(body, userId, {
      db,
      hasApiKey: Boolean(apiKey),
      readMyRouteDraft: (draftId) => readMyRouteDraft(createUserClient(token), draftId),
      generate: async (prompt) => {
        const out = await runGeminiPromptWithUsage(
          prompt,
          apiKey,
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
      `${tag} status=${result.status} outcome=${result.outcome}${reason}` +
        ` model=${ASSIST_DESCRIPTION_MODEL} prompt=${fn.promptVersion}${tokens}`,
    );
    return json(result.status, result.body);
  };
}
