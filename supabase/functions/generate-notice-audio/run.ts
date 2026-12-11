/**
 * One request of `generate-notice-audio` (#1539), apart from the HTTP shell (`index.ts`) so a
 * test drives it with a simulated login, storage and production.
 *
 * The app's door to a spoken notice in the tourist's language. Nothing is generated ahead and
 * there is no translation routine (operator, 2026-12-11): when the clip of a notice does not
 * exist in the language of the session, the app asks here and the server makes it once, at the
 * path the app already builds (`buildNoticeAudioUrl` in tuggi-drive-v2, contract
 * `audios-de-sistema.md` §1). The second tourist in the same language finds the file.
 *
 *   POST { family: 'notice', key, locale, gender: 'male' }
 *   → 200 { status: 'exists' | 'generated', path, publicUrl }
 *   → 401 no valid session · 405 not POST · 429 rate limit
 *   → 400 { error: 'invalid_json' | 'unexpected_field' | 'invalid_family' | 'unknown_key'
 *                 | 'invalid_locale' | 'invalid_gender', field? }
 *   → 422 { error: 'no_source_text' } · 503 { error: 'storage_unavailable' }
 *   → 502 { error: 'generation_failed' } · 500 { error: 'upload_failed' }
 *
 * What the app may ask is closed on every axis: the notice family only, a key of the catalogue
 * the CMS already generates from (`SYSTEM_AUDIO_SCRIPTS`), a locale of the app's audio list
 * (`SYSTEM_AUDIO_LOCALES`) and the male voice (operator, 2026-12-11: the female voice is out).
 * No text of any kind: the line is the catalogue's pt-BR, translated. So what an account can
 * make exist is finite, 14 notices x 12 locales, each made once.
 *
 * The CMS door (`generate-system-audio`, admin only) is untouched: it alone takes a text, a
 * `finalText`, another family, another voice, and overwrites.
 */
import {
  buildSystemAudioPath,
  getScript,
  SYSTEM_AUDIO_FOLDER,
  SYSTEM_AUDIO_LOCALES,
} from '../_shared/systemAudioScripts.ts';

export const NOTICE_FAMILY = 'notice';
export const NOTICE_GENDER = 'male';

/**
 * Requests per account per hour (in-memory, per isolate, `_shared/rate-limiter.ts`). The whole
 * catalogue in one language is 14 notices, so 30 fits it twice over, with a retry for each; an
 * app that loops on one key is stopped within the hour.
 */
export const NOTICE_RATE_LIMIT_PER_HOUR = 30;

/** The only fields a request may carry. Any other, `finalText` and `text` included, is refused. */
const ALLOWED_FIELDS = new Set(['family', 'key', 'locale', 'gender']);

export interface NoticeAudioDeps {
  /** Id of the account of this request, or null when there is no valid session. */
  authenticate: (req: Request) => Promise<string | null>;
  /** True when the per-account limit still lets this request through. */
  withinRateLimit: (req: Request, userId: string) => boolean;
  /** Whether the file exists at `path`; throws when storage cannot answer. */
  exists: (path: string) => Promise<boolean>;
  /** The MP3 of the catalogue line of `key` in `locale`, male voice. Throws on any failure. */
  produce: (key: string, locale: string) => Promise<Uint8Array>;
  /** Uploads with `upsert: false`. `error` when it did not write, a duplicate included. */
  upload: (path: string, mp3: Uint8Array) => Promise<{ error: unknown | null }>;
  publicUrl: (path: string) => string;
}

export interface RunResult {
  status: number;
  body: Record<string, unknown>;
}

const LOG = '[generate-notice-audio]';

type Validated =
  | { ok: true; key: string; locale: string }
  | { ok: false; status: number; body: Record<string, unknown> };

export function validateNoticeRequest(input: unknown): Validated {
  const refuse = (error: string, field?: string): Validated => ({
    ok: false,
    status: 400,
    body: field ? { error, field } : { error },
  });
  if (!input || typeof input !== 'object' || Array.isArray(input)) return refuse('invalid_json');
  const asked = input as Record<string, unknown>;

  const unexpected = Object.keys(asked).find((field) => !ALLOWED_FIELDS.has(field));
  if (unexpected) return refuse('unexpected_field', unexpected);
  if (asked.family !== NOTICE_FAMILY) return refuse('invalid_family');
  if (asked.gender !== NOTICE_GENDER) return refuse('invalid_gender');

  const key = typeof asked.key === 'string' ? asked.key : '';
  const script = getScript(key);
  if (!script || script.family !== NOTICE_FAMILY) return refuse('unknown_key');

  const locale = typeof asked.locale === 'string' ? asked.locale : '';
  if (!SYSTEM_AUDIO_LOCALES.includes(locale)) return refuse('invalid_locale');

  if (!script.sourceText) return { ok: false, status: 422, body: { error: 'no_source_text' } };
  return { ok: true, key, locale };
}

export async function runNoticeAudio(req: Request, deps: NoticeAudioDeps): Promise<RunResult> {
  if (req.method !== 'POST') return { status: 405, body: { error: 'method_not_allowed' } };

  const userId = await deps.authenticate(req);
  if (!userId) return { status: 401, body: { error: 'Unauthorized' } };

  if (!deps.withinRateLimit(req, userId)) {
    console.warn(`${LOG} rate limit reached`);
    return { status: 429, body: { error: 'rate_limited' } };
  }

  let input: unknown;
  try {
    input = await req.json();
  } catch {
    return { status: 400, body: { error: 'invalid_json' } };
  }
  const valid = validateNoticeRequest(input);
  if (!valid.ok) return { status: valid.status, body: valid.body };

  const { key, locale } = valid;
  const path = buildSystemAudioPath(NOTICE_FAMILY, key, locale, NOTICE_GENDER);
  const answer = (status: 'exists' | 'generated'): RunResult => ({
    status: 200,
    body: { status, path, publicUrl: deps.publicUrl(path) },
  });

  try {
    if (await deps.exists(path)) return answer('exists');
  } catch (error) {
    console.error(`${LOG} ${key} ${locale}: existence unreadable (${(error as Error).name})`);
    return { status: 503, body: { error: 'storage_unavailable' } };
  }

  let mp3: Uint8Array;
  try {
    mp3 = await deps.produce(key, locale);
  } catch (error) {
    console.error(`${LOG} ${key} ${locale}: production failed: ${(error as Error).message}`);
    return { status: 502, body: { error: 'generation_failed' } };
  }

  const { error: uploadError } = await deps.upload(path, mp3);
  if (uploadError) {
    // A request that raced this one may have written first; `upsert: false` kept its file, and
    // that file is the answer. Anything else is a failure.
    try {
      if (await deps.exists(path)) {
        console.log(`${LOG} ${key} ${locale}: written by a concurrent request`);
        return answer('exists');
      }
    } catch {
      // Falls through to the failure below.
    }
    console.error(`${LOG} ${key} ${locale}: upload failed`);
    return { status: 500, body: { error: 'upload_failed' } };
  }

  console.log(`${LOG} ${key} ${locale}: generated`);
  return answer('generated');
}

/** The folder of the notices, for the existence check by listing. */
export const NOTICE_FOLDER = SYSTEM_AUDIO_FOLDER[NOTICE_FAMILY];
