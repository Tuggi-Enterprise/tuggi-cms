/**
 * Where a `generateContent` call goes: the Gemini Developer API (today) or Vertex AI (#1403).
 *
 * The switch is one environment variable, so going back is a secret change, not a deploy:
 *   - `GEMINI_USE_VERTEX`: `true` or `1` turns Vertex on. Absent or anything else keeps the Developer API.
 *   - `VERTEX_SERVICE_ACCOUNT_JSON`: the service account key file, as one JSON string. The project id comes
 *     from it (`project_id`), so there is no second variable to drift.
 *   - `VERTEX_LOCATION`: optional, `global` by default. A region host costs 10% more on the price page.
 *
 * Vertex on but no usable credential: the call falls back to the Developer API and says so in the log
 * (never the credential). A missing credential must not stop a generation.
 *
 * Official sources, checked on 2026-12-10:
 *  - endpoint `https://{host}/v1/projects/{p}/locations/{l}/publishers/google/models/{m}:generateContent`, host
 *    `aiplatform.googleapis.com` for `global` (docs.cloud.google.com/vertex-ai/docs/reference/rest/v1/projects.locations.publishers.models/generateContent
 *    and the inference page, which shows the global host);
 *  - token: service account JWT (RS256) exchanged at `https://oauth2.googleapis.com/token`, scope
 *    `https://www.googleapis.com/auth/cloud-platform` (docs.cloud.google.com/vertex-ai/generative-ai/docs/model-reference/inference).
 */

export type GeminiVia = 'vertex' | 'api';

export interface GeminiTarget {
    url: string;
    headers: Record<string, string>;
    via: GeminiVia;
}

export type GeminiEnv = (name: string) => string | undefined;

const defaultEnv: GeminiEnv = (name) => Deno.env.get(name);

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const CLOUD_SCOPE = 'https://www.googleapis.com/auth/cloud-platform';
const TOKEN_SKEW_MS = 60_000;

interface ServiceAccount {
    project_id: string;
    client_email: string;
    private_key: string;
}

const tokenCache = new Map<string, { token: string; expiresAt: number }>();

/** Test hook: the cache is module state, and a test that changes the key must start clean. */
export const resetGeminiTokenCache = (): void => tokenCache.clear();

const parseServiceAccount = (raw: string | undefined): ServiceAccount | null => {
    if (!raw) return null;
    try {
        const sa = JSON.parse(raw);
        if (typeof sa?.project_id === 'string' && typeof sa?.client_email === 'string' && typeof sa?.private_key === 'string') {
            return sa as ServiceAccount;
        }
    } catch { /* falls through: the caller logs the reason without the content */ }
    return null;
};

export const isVertexRequested = (env: GeminiEnv = defaultEnv): boolean => {
    const v = (env('GEMINI_USE_VERTEX') ?? '').trim().toLowerCase();
    return v === 'true' || v === '1';
};

const b64url = (input: ArrayBuffer | string): string => {
    const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const pemToDer = (pem: string): ArrayBuffer => {
    const body = pem.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\s+/g, '');
    const bin = atob(body);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.buffer;
};

const mintAccessToken = async (sa: ServiceAccount): Promise<string> => {
    const cached = tokenCache.get(sa.client_email);
    if (cached && cached.expiresAt - TOKEN_SKEW_MS > Date.now()) return cached.token;

    const iat = Math.floor(Date.now() / 1000);
    const claims = { iss: sa.client_email, scope: CLOUD_SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 };
    const unsigned = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify(claims))}`;
    const key = await crypto.subtle.importKey(
        'pkcs8',
        pemToDer(sa.private_key),
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['sign'],
    );
    const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned));
    const assertion = `${unsigned}.${b64url(signature)}`;

    const r = await fetch(TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
    });
    if (!r.ok) throw new Error(`token exchange HTTP ${r.status}`);
    const data = await r.json();
    if (typeof data?.access_token !== 'string') throw new Error('token exchange without access_token');
    const ttlMs = (typeof data.expires_in === 'number' ? data.expires_in : 3600) * 1000;
    tokenCache.set(sa.client_email, { token: data.access_token, expiresAt: Date.now() + ttlMs });
    return data.access_token;
};

const apiTarget = (model: string, apiKey: string): GeminiTarget => ({
    url: `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
    headers: { 'Content-Type': 'application/json' },
    via: 'api',
});

/**
 * Address and auth for one call. Never throws: any failure to reach Vertex becomes the Developer API
 * target, with a log line that carries the reason and no secret.
 */
export const resolveGeminiTarget = async (
    model: string,
    apiKey: string,
    env: GeminiEnv = defaultEnv,
): Promise<GeminiTarget> => {
    if (!isVertexRequested(env)) return apiTarget(model, apiKey);

    const sa = parseServiceAccount(env('VERTEX_SERVICE_ACCOUNT_JSON'));
    if (!sa) {
        console.warn('[GeminiTransport] GEMINI_USE_VERTEX is on but VERTEX_SERVICE_ACCOUNT_JSON is missing or not valid: using the Developer API.');
        return apiTarget(model, apiKey);
    }

    try {
        const token = await mintAccessToken(sa);
        const location = (env('VERTEX_LOCATION') ?? '').trim() || 'global';
        const host = location === 'global' ? 'aiplatform.googleapis.com' : `${location}-aiplatform.googleapis.com`;
        return {
            url: `https://${host}/v1/projects/${sa.project_id}/locations/${location}/publishers/google/models/${model}:generateContent`,
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            via: 'vertex',
        };
    } catch (e) {
        console.warn(`[GeminiTransport] Vertex token failed (${e instanceof Error ? e.message : 'unknown'}): using the Developer API.`);
        return apiTarget(model, apiKey);
    }
};
