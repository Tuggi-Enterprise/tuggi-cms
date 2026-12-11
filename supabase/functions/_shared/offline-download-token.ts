/**
 * #1522, BR-CONTEUDO-010 item 1 (amended 2026-12-10): THE PROOF THAT A BATCH CAME FROM `get_offline_area`.
 *
 * The offline mark (`origin: 'offline'`) lets the batch of a paying account skip its daily slot. The mark alone came
 * from the body, so any paying account could forge it on every request and produce without the lock. Now the mark
 * counts only next to `offline_token`, an HMAC-SHA256 that `get_offline_area` (tuggi-drive-v2) signs for each batch it
 * sends, server to server. The app never sees the token: it travels from one Edge Function to the other.
 *
 * The token carries only its expiry and the signature. What it signs is rebuilt here from the request itself: the
 * `sub` of the JWT that `generate-description` validated, the language and the POI ids of the body. Another account,
 * another language, another set of ids or a changed expiry give another signature, and the comparison fails.
 *
 * The format is a contract between two repositories (`docs/contracts/edge-functions.md`, "offline_token"). The
 * signing side is `tuggi-drive-v2/supabase/functions/get_offline_area/offline-token.ts`; both test the same vector,
 * so a change on one side without the other turns red.
 *
 * A missing secret proves nothing: nobody is exempt, and the log says the secret is missing, never its value.
 */
import { constantTimeEqual } from './constant-time.ts';

/** The environment variable of the shared secret. Set once in the project, read by both functions. */
export const OFFLINE_DOWNLOAD_SECRET_ENV = 'OFFLINE_DOWNLOAD_SECRET';

/** The life of a token. `get_offline_area` signs and sends in the same second; five minutes cover a slow queue. */
export const OFFLINE_TOKEN_TTL_SECONDS = 300;

const TOKEN_VERSION = 'v1';
const MESSAGE_DOMAIN = 'tuggi-offline-download';
/** `v1.` + up to 12 digits + `.` + 43 characters of base64url: anything longer is not a token. */
const MAX_TOKEN_LENGTH = 64;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const EXPIRY_PATTERN = /^[0-9]{1,12}$/;

export interface OfflineTokenClaims {
  /** `sub` of the JWT of the request: the account the batch is for. */
  sub: string;
  language: string;
  poiIds: string[];
  /** Seconds since the epoch. */
  exp: number;
}

/**
 * The signed message. JSON, so no id or language can shift a separator; the language trimmed and lower-cased, the way
 * both functions read it; the ids sorted by code unit (`Array.prototype.sort` without a comparator), so the order of
 * the batch does not matter.
 */
export function offlineTokenMessage(claims: OfflineTokenClaims): string {
  return JSON.stringify([
    MESSAGE_DOMAIN,
    TOKEN_VERSION,
    claims.sub,
    claims.language.trim().toLowerCase(),
    claims.exp,
    [...claims.poiIds].sort(),
  ]);
}

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function signature(secret: string, claims: OfflineTokenClaims): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(offlineTokenMessage(claims)));
  return base64Url(new Uint8Array(mac));
}

/** `v1.<exp>.<signature>`. The signing side of production is in tuggi-drive-v2; this one serves the tests. */
export async function signOfflineToken(secret: string, claims: OfflineTokenClaims): Promise<string> {
  return `${TOKEN_VERSION}.${claims.exp}.${await signature(secret, claims)}`;
}

export type OfflineTokenCheck = 'valid' | 'missing' | 'malformed' | 'mismatch' | 'expired' | 'no_secret';

/**
 * Checks `token` against the request it came with. `valid` is the only answer that exempts. The signature is compared
 * in constant time (`constantTimeEqual`) and before the expiry, so an expired guess says nothing about its signature.
 */
export async function checkOfflineToken(
  token: unknown,
  expected: { sub: string; language: string; poiIds: string[] },
  secret: string | undefined,
  nowSeconds: number,
): Promise<OfflineTokenCheck> {
  if (!secret) return 'no_secret';
  if (token === undefined || token === null) return 'missing';
  if (typeof token !== 'string' || token.length > MAX_TOKEN_LENGTH) return 'malformed';

  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== TOKEN_VERSION) return 'malformed';
  const [, expiry, signed] = parts;
  if (!EXPIRY_PATTERN.test(expiry) || !SIGNATURE_PATTERN.test(signed)) return 'malformed';
  const exp = Number(expiry);

  const computed = await signature(secret, { ...expected, exp });
  if (!constantTimeEqual(computed, signed)) return 'mismatch';
  return exp > nowSeconds ? 'valid' : 'expired';
}
