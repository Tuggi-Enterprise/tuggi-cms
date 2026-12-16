/**
 * #1479 (BR-ROTA-006 item 2.h.i): reads a public Instagram or TikTok post by its link, for the route import
 * (`import-route-draft`). One interface, two providers, picked by `SOCIAL_FETCH_PROVIDER`:
 *
 * - `open` (the default): no account and no key. Instagram by `instagram-url-direct` 2.0.7 (MIT, by esm.sh), injected as
 *   `instagramGetUrl` so this module stays free of npm and of the network in tests. TikTok by the JSON the public
 *   video page carries (`__UNIVERSAL_DATA_FOR_REHYDRATION__`): `@tobyg74/tiktok-api-dl` pulls jsdom and cheerio,
 *   too heavy for an Edge Function, and reads the same page.
 * - `apify`: the reserve, `apify/instagram-scraper` and `clockworks/tiktok-scraper` on the Free plan, secret
 *   `APIFY_TOKEN` (never logged).
 *
 * Isolation (study C4, decision 11): nothing here touches the Meta app of the Tuggi, `META_PAGE_TOKEN`,
 * `META_IG_USER_ID` or `social-collect/`, and `social-collect` never imports this module (a test pins both ways).
 *
 * What comes back is only what the import needs: the `@` of the owner, the caption, the kind of media, the seconds
 * of the video when the provider knows them, and where to read the video or the images. Nothing is stored here.
 *
 * #1594: `fetchProfile` reads the public profile behind a post (or a profile link) for the creator activation of the
 * CMS (`creator-profile`), through the Apify reserve only.
 */

export type SocialPlatform = 'instagram' | 'tiktok';
export type SocialProvider = 'open' | 'apify';
export type MediaKind = 'video' | 'image' | 'carousel' | 'caption_only';

/** A media file to read, with the headers its host asks for (the TikTok CDN wants the cookies of the page). */
export interface MediaRef {
  url: string;
  headers: Record<string, string>;
}

export interface SocialPost {
  platform: SocialPlatform;
  /** The `@` of the owner of the post, without `@`, lower case. The database checks it (`set_route_import_state_as`). */
  handle: string;
  caption: string;
  mediaKind: MediaKind;
  /** Known before the download, or `null` (then `probeMp4Seconds` reads the header of the file). */
  mediaSeconds: number | null;
  video: MediaRef | null;
  images: MediaRef[];
  provider: SocialProvider;
  /** `open:instagram`, `open:tiktok`, or the Apify actor. */
  actor: string;
  /** What the provider charged, in dollars, when it says; `0` for `open`. */
  costUsd: number | null;
}

/** `post_unavailable`: private, deleted, restricted. `scraper`: the provider failed, timed out or changed its answer. */
export type SocialFetchCode = 'post_unavailable' | 'scraper';

export class SocialFetchError extends Error {
  constructor(readonly code: SocialFetchCode, readonly detail: string) {
    super(`${code}: ${detail}`);
    this.name = 'SocialFetchError';
  }
}

export interface SocialFetcher {
  readonly provider: SocialProvider;
  fetchPost(url: string, platform: SocialPlatform): Promise<SocialPost>;
}

type Fetch = typeof fetch;

/** A browser of today; the public pages answer an empty shell to unknown agents. */
export const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

/** Engineering bounds: a post page is far below this, and a slow provider must not eat the 400 s of the function. */
export const SOCIAL_PAGE_MAX_BYTES = 4 * 1024 * 1024;
export const SOCIAL_PAGE_TIMEOUT_MS = 20_000;
/** The run of an Apify actor: two waits of 60 s (the API caps `waitForFinish` at 60). */
export const APIFY_WAIT_S = 60;
/** At most this many images of a carousel go to the model (the Instagram carousel has up to 20). */
export const SOCIAL_IMAGES_MAX = 10;

const lowerHandle = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const h = value.trim().replace(/^@/, '').toLowerCase();
  return /^[a-z0-9._]{1,30}$/.test(h) ? h : null;
};

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

const positiveSeconds = (value: unknown): number | null => {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.ceil(n) : null;
};

/** The body as text, cut at `max` bytes (a bigger page is not a post page). */
async function readCapped(res: Response, max: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < max) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  await reader.cancel().catch(() => {});
  const all = new Uint8Array(Math.min(size, max));
  let at = 0;
  for (const c of chunks) {
    const part = c.subarray(0, Math.min(c.length, all.length - at));
    all.set(part, at);
    at += part.length;
    if (at >= all.length) break;
  }
  return new TextDecoder().decode(all);
}

// ── open: Instagram ─────────────────────────────────────────────────────────────────────────────

/** The answer of `instagramGetUrl` (instagram-url-direct 2.0.7, `dist/types/instagram.d.ts`), the keys we read. */
export interface InstagramUrlDirectResult {
  post_info?: { owner_username?: string; is_private?: boolean; caption?: string };
  media_details?: Array<{ type?: string; url?: string; thumbnail?: string }>;
}

export type InstagramGetUrl = (url: string) => Promise<InstagramUrlDirectResult>;

/**
 * The library by esm.sh, like every other package of these functions (none resolves `npm:`, and the repo's
 * package.json would send Deno to node_modules). Loaded on the first Instagram link only, with no retry of its own
 * (its default waits up to 31 s on a 429).
 */
export const INSTAGRAM_URL_DIRECT = 'https://esm.sh/instagram-url-direct@2.0.7';
export const instagramUrlDirect: InstagramGetUrl = async (url) => {
  const lib = await import(INSTAGRAM_URL_DIRECT);
  return await lib.instagramGetUrl(url, { retries: 0, delay: 0 });
};

export function postFromInstagramUrlDirect(raw: InstagramUrlDirectResult): SocialPost {
  const handle = lowerHandle(raw.post_info?.owner_username);
  if (!handle) throw new SocialFetchError('scraper', 'instagram owner');
  if (raw.post_info?.is_private) throw new SocialFetchError('post_unavailable', 'instagram private');
  const media = (raw.media_details ?? []).filter((m) => typeof m?.url === 'string' && m.url.startsWith('https://'));
  const ref = (url: string): MediaRef => ({ url, headers: { 'User-Agent': BROWSER_UA } });
  let mediaKind: MediaKind = 'caption_only';
  let video: MediaRef | null = null;
  let images: MediaRef[] = [];
  if (media.length > 1) {
    mediaKind = 'carousel';
    // a video inside a carousel is read by its cover: the model sees every slide, the speech of one is not worth a download
    images = media.map((m) => ref(m.type === 'video' && m.thumbnail ? m.thumbnail : m.url!)).slice(0, SOCIAL_IMAGES_MAX);
  } else if (media.length === 1 && media[0].type === 'video') {
    mediaKind = 'video';
    video = ref(media[0].url!);
  } else if (media.length === 1) {
    mediaKind = 'image';
    images = [ref(media[0].url!)];
  }
  return {
    platform: 'instagram',
    handle,
    caption: text(raw.post_info?.caption),
    mediaKind,
    mediaSeconds: null,
    video,
    images,
    provider: 'open',
    actor: 'open:instagram',
    costUsd: 0,
  };
}

// ── open: TikTok ────────────────────────────────────────────────────────────────────────────────

const TIKTOK_DATA_RE = /<script[^>]+id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/;

/** The cookies a response set, as one `Cookie` header (the video CDN answers 403 without them). */
export function cookieHeader(res: Response): string {
  const all = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  return all
    .map((c) => c.split(';')[0].trim())
    .filter((c) => /^[^=\s]+=/.test(c))
    .join('; ');
}

/** The post inside the HTML of a public TikTok video page, or a typed error. */
export function postFromTikTokPage(html: string, cookie: string): SocialPost {
  const m = TIKTOK_DATA_RE.exec(html);
  if (!m) throw new SocialFetchError('scraper', 'tiktok page without data');
  let data: unknown;
  try {
    data = JSON.parse(m[1]);
  } catch {
    throw new SocialFetchError('scraper', 'tiktok data not json');
  }
  const scope = (data as Record<string, unknown>)?.['__DEFAULT_SCOPE__'] as Record<string, unknown> | undefined;
  const detail = scope?.['webapp.video-detail'] as Record<string, unknown> | undefined;
  if (!detail) throw new SocialFetchError('scraper', 'tiktok page without video detail');
  if (detail.statusCode !== 0 && detail.statusCode !== undefined) {
    throw new SocialFetchError('post_unavailable', `tiktok status ${String(detail.statusCode)}`);
  }
  const item = (detail.itemInfo as Record<string, unknown> | undefined)?.itemStruct as Record<string, unknown> | undefined;
  if (!item) throw new SocialFetchError('post_unavailable', 'tiktok item missing');
  if (item.privateItem === true || item.secret === true) throw new SocialFetchError('post_unavailable', 'tiktok private');
  const handle = lowerHandle((item.author as Record<string, unknown> | undefined)?.uniqueId);
  if (!handle) throw new SocialFetchError('scraper', 'tiktok author');
  const headers: Record<string, string> = { 'User-Agent': BROWSER_UA, Referer: 'https://www.tiktok.com/' };
  if (cookie) headers.Cookie = cookie;
  const imagePost = item.imagePost as { images?: Array<{ imageURL?: { urlList?: string[] } }> } | undefined;
  const imageUrls = (imagePost?.images ?? [])
    .map((i) => i?.imageURL?.urlList?.[0])
    .filter((u): u is string => typeof u === 'string' && u.startsWith('https://'));
  const video = item.video as Record<string, unknown> | undefined;
  const play = text(video?.playAddr) || text(video?.downloadAddr);
  let mediaKind: MediaKind = 'caption_only';
  let videoRef: MediaRef | null = null;
  let images: MediaRef[] = [];
  if (imageUrls.length > 0) {
    mediaKind = imageUrls.length > 1 ? 'carousel' : 'image';
    images = imageUrls.slice(0, SOCIAL_IMAGES_MAX).map((url) => ({ url, headers }));
  } else if (play.startsWith('https://')) {
    mediaKind = 'video';
    videoRef = { url: play, headers };
  }
  return {
    platform: 'tiktok',
    handle,
    caption: text(item.desc),
    mediaKind,
    mediaSeconds: mediaKind === 'video' ? positiveSeconds(video?.duration) : null,
    video: videoRef,
    images,
    provider: 'open',
    actor: 'open:tiktok',
    costUsd: 0,
  };
}

export function openFetcher(deps: { fetch: Fetch; instagramGetUrl: InstagramGetUrl }): SocialFetcher {
  return {
    provider: 'open',
    async fetchPost(url, platform) {
      if (platform === 'instagram') {
        let raw: InstagramUrlDirectResult;
        try {
          raw = await deps.instagramGetUrl(url);
        } catch (err) {
          // the library throws one message for a deleted post, a login wall and a block alike
          const msg = err instanceof Error ? err.message : '';
          throw new SocialFetchError(/only posts\/reels supported/i.test(msg) ? 'post_unavailable' : 'scraper', 'instagram request');
        }
        return postFromInstagramUrlDirect(raw);
      }
      let res: Response;
      try {
        // the short links (vm., vt., /t/) redirect to the video page; fetch follows and the page comes in the same answer
        res = await deps.fetch(url, {
          redirect: 'follow',
          headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'en-US,en;q=0.9' },
          signal: AbortSignal.timeout(SOCIAL_PAGE_TIMEOUT_MS),
        });
      } catch {
        throw new SocialFetchError('scraper', 'tiktok page fetch');
      }
      if (res.status === 404) throw new SocialFetchError('post_unavailable', 'tiktok 404');
      if (!res.ok) throw new SocialFetchError('scraper', `tiktok page ${res.status}`);
      const html = await readCapped(res, SOCIAL_PAGE_MAX_BYTES);
      return postFromTikTokPage(html, cookieHeader(res));
    },
  };
}

// ── apify ───────────────────────────────────────────────────────────────────────────────────────

const APIFY_API = 'https://api.apify.com/v2';
export const APIFY_INSTAGRAM_ACTOR = 'apify/instagram-scraper';
export const APIFY_TIKTOK_ACTOR = 'clockworks/tiktok-scraper';

/** The input of each actor for one link (store pages of the actors, read 2026-12-07). */
export function apifyInput(url: string, platform: SocialPlatform): Record<string, unknown> {
  return platform === 'instagram'
    ? { directUrls: [url], resultsType: 'posts', resultsLimit: 1, addParentData: false }
    : {
      postURLs: [url],
      resultsPerPage: 1,
      shouldDownloadVideos: true,
      shouldDownloadSlideshowImages: true,
      shouldDownloadCovers: false,
      shouldDownloadSubtitles: false,
    };
}

/** One dataset item of `apify/instagram-scraper` as a post. */
export function postFromApifyInstagram(item: Record<string, unknown>, costUsd: number | null): SocialPost {
  if (typeof item.error === 'string') {
    throw new SocialFetchError(/not.?found|private|restricted|unavailable/i.test(item.error) ? 'post_unavailable' : 'scraper', 'apify instagram item');
  }
  const handle = lowerHandle(item.ownerUsername);
  if (!handle) throw new SocialFetchError('scraper', 'apify instagram owner');
  const ref = (url: string): MediaRef => ({ url, headers: { 'User-Agent': BROWSER_UA } });
  const type = text(item.type);
  const videoUrl = text(item.videoUrl);
  const imgs = (Array.isArray(item.images) ? item.images : [])
    .filter((u): u is string => typeof u === 'string' && u.startsWith('https://'));
  const display = text(item.displayUrl);
  let mediaKind: MediaKind = 'caption_only';
  let video: MediaRef | null = null;
  let images: MediaRef[] = [];
  if (type === 'Sidecar') {
    mediaKind = 'carousel';
    images = (imgs.length ? imgs : display ? [display] : []).slice(0, SOCIAL_IMAGES_MAX).map(ref);
  } else if (type === 'Video' && videoUrl.startsWith('https://')) {
    mediaKind = 'video';
    video = ref(videoUrl);
  } else if (display.startsWith('https://')) {
    mediaKind = 'image';
    images = [ref(display)];
  }
  return {
    platform: 'instagram',
    handle,
    caption: text(item.caption),
    mediaKind,
    mediaSeconds: mediaKind === 'video' ? positiveSeconds(item.videoDuration) : null,
    video,
    images,
    provider: 'apify',
    actor: APIFY_INSTAGRAM_ACTOR,
    costUsd,
  };
}

/** One dataset item of `clockworks/tiktok-scraper` as a post. The files it downloaded live in the run's store. */
export function postFromApifyTikTok(item: Record<string, unknown>, costUsd: number | null, token: string): SocialPost {
  if (typeof item.error === 'string' || item.errorCode !== undefined) {
    throw new SocialFetchError('post_unavailable', 'apify tiktok item');
  }
  const author = item.authorMeta as Record<string, unknown> | undefined;
  const handle = lowerHandle(author?.name);
  if (!handle) throw new SocialFetchError('scraper', 'apify tiktok author');
  // a file in the Apify store is read with our token, never put in a URL
  const ref = (url: string): MediaRef => ({
    url,
    headers: new URL(url).hostname === 'api.apify.com' ? { Authorization: `Bearer ${token}` } : { 'User-Agent': BROWSER_UA },
  });
  const media = (Array.isArray(item.mediaUrls) ? item.mediaUrls : [])
    .filter((u): u is string => typeof u === 'string' && u.startsWith('https://'));
  const slides = (Array.isArray(item.slideshowImageLinks) ? item.slideshowImageLinks : [])
    .map((s) => (s as Record<string, unknown>)?.downloadLink)
    .filter((u): u is string => typeof u === 'string' && u.startsWith('https://'));
  let mediaKind: MediaKind = 'caption_only';
  let video: MediaRef | null = null;
  let images: MediaRef[] = [];
  if (item.isSlideshow === true && slides.length > 0) {
    mediaKind = slides.length > 1 ? 'carousel' : 'image';
    images = slides.slice(0, SOCIAL_IMAGES_MAX).map(ref);
  } else if (media.length > 0) {
    mediaKind = 'video';
    video = ref(media[0]);
  }
  return {
    platform: 'tiktok',
    handle,
    caption: text(item.text),
    mediaKind,
    mediaSeconds: mediaKind === 'video' ? positiveSeconds((item.videoMeta as Record<string, unknown> | undefined)?.duration) : null,
    video,
    images,
    provider: 'apify',
    actor: APIFY_TIKTOK_ACTOR,
    costUsd,
  };
}

/** The first dataset item of one finished run of an Apify actor, and what the run cost (`null` when unsaid). */
async function runApifyActor(
  deps: { fetch: Fetch; token: string },
  actor: string,
  input: Record<string, unknown>,
): Promise<{ item: Record<string, unknown>; costUsd: number | null }> {
  if (!deps.token) throw new SocialFetchError('scraper', 'apify token missing');
  const auth = { Authorization: `Bearer ${deps.token}` };
  const call = async (url: string, init: RequestInit = {}): Promise<Record<string, unknown> | unknown[]> => {
    let res: Response;
    try {
      res = await deps.fetch(url, {
        ...init,
        headers: { ...auth, ...(init.headers ?? {}) },
        signal: AbortSignal.timeout((APIFY_WAIT_S + 15) * 1000),
      });
    } catch {
      throw new SocialFetchError('scraper', 'apify unreachable');
    }
    if (!res.ok) throw new SocialFetchError('scraper', `apify ${res.status}`);
    try {
      return await res.json();
    } catch {
      throw new SocialFetchError('scraper', 'apify not json');
    }
  };
  const started = await call(
    `${APIFY_API}/actors/${actor.replace('/', '~')}/runs?waitForFinish=${APIFY_WAIT_S}&maxItems=1`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) },
  ) as Record<string, unknown>;
  let run = (started.data ?? {}) as Record<string, unknown>;
  if (run.status === 'READY' || run.status === 'RUNNING') {
    const again = await call(`${APIFY_API}/actor-runs/${encodeURIComponent(text(run.id))}?waitForFinish=${APIFY_WAIT_S}`) as Record<string, unknown>;
    run = (again.data ?? {}) as Record<string, unknown>;
  }
  if (run.status !== 'SUCCEEDED') throw new SocialFetchError('scraper', `apify run ${text(run.status) || 'unknown'}`);
  const costUsd = typeof run.usageTotalUsd === 'number' ? run.usageTotalUsd : null;
  const items = await call(`${APIFY_API}/datasets/${encodeURIComponent(text(run.defaultDatasetId))}/items?clean=true&limit=1`);
  const item = Array.isArray(items) ? items[0] : null;
  if (!item || typeof item !== 'object') throw new SocialFetchError('post_unavailable', 'apify no item');
  return { item: item as Record<string, unknown>, costUsd };
}

export function apifyFetcher(deps: { fetch: Fetch; token: string }): SocialFetcher {
  return {
    provider: 'apify',
    async fetchPost(url, platform) {
      const actor = platform === 'instagram' ? APIFY_INSTAGRAM_ACTOR : APIFY_TIKTOK_ACTOR;
      const { item, costUsd } = await runApifyActor(deps, actor, apifyInput(url, platform));
      return platform === 'instagram' ? postFromApifyInstagram(item, costUsd) : postFromApifyTikTok(item, costUsd, deps.token);
    },
  };
}

// ── the profile of a creator (#1594) ───────────────────────────────────────────────────────────

/**
 * #1594 (epic #1592): the public profile behind a post, for the creator activation of the CMS (`creator-profile`).
 * What comes back is what the network shows to anyone; the CMS keeps only the @ and the photo (no name without
 * `public_contact_consent`, #1592). Nothing is stored or logged here.
 */
export interface SocialProfile {
  platform: SocialPlatform;
  /** Without `@`, lower case. */
  handle: string;
  /** The display name; `''` when the network shows none. */
  fullName: string;
  bio: string;
  /** The photo as the network serves it now. The link is signed and expires: the caller downloads it at once. */
  photoUrl: string | null;
}

/** `not_found`: private, deleted or unknown. `no_owner`: the post does not say whose it is. `scraper`: the provider failed. */
export type ProfileFetchCode = 'not_found' | 'no_owner' | 'scraper';

export class ProfileFetchError extends Error {
  constructor(readonly code: ProfileFetchCode, readonly detail: string) {
    super(`${code}: ${detail}`);
    this.name = 'ProfileFetchError';
  }
}

/** Where the profile is read from: a post (its owner) or the profile link itself. */
export type ProfileSource =
  | { kind: 'post'; platform: SocialPlatform; url: string }
  | { kind: 'profile'; platform: SocialPlatform; handle: string };

/** Paths of instagram.com that are not an account. */
const INSTAGRAM_NOT_ACCOUNTS = new Set(['p', 'reel', 'reels', 'tv', 'explore', 'accounts', 'stories', 'direct', 'about', 'legal']);

/**
 * A link to a profile, `instagram.com/<handle>/` or `tiktok.com/@<handle>`, as a source; `null` for anything else
 * (a post goes through `classifySourceUrl` of `route-import.ts`). The query and the fragment are ignored.
 */
export function profileLinkOf(raw: string): ProfileSource | null {
  // deno-lint-ignore no-control-regex
  if (raw.length > 2048 || /[\\\s\x00-\x1f\x7f]/.test(raw)) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase();
  if (host === 'instagram.com' || host === 'www.instagram.com') {
    const m = /^\/([A-Za-z0-9._]{1,30})\/?$/.exec(u.pathname);
    const handle = m ? lowerHandle(m[1]) : null;
    return handle && !INSTAGRAM_NOT_ACCOUNTS.has(handle) ? { kind: 'profile', platform: 'instagram', handle } : null;
  }
  if (host === 'tiktok.com' || host === 'www.tiktok.com' || host === 'm.tiktok.com') {
    const m = /^\/@([A-Za-z0-9._]{1,30})\/?$/.exec(u.pathname);
    const handle = m ? lowerHandle(m[1]) : null;
    return handle ? { kind: 'profile', platform: 'tiktok', handle } : null;
  }
  return null;
}

const httpsOrNull = (value: unknown): string | null => {
  const t = text(value);
  return t.startsWith('https://') ? t : null;
};

/** The input of `apify/instagram-scraper` for the details of one account (store page of the actor, read 2026-12-16). */
export function apifyInstagramProfileInput(handle: string): Record<string, unknown> {
  return { directUrls: [`https://www.instagram.com/${handle}/`], resultsType: 'details', resultsLimit: 1, addParentData: false };
}

/** The input of `clockworks/tiktok-scraper` that reads the author of a post or a profile, with no file downloaded. */
export function apifyTikTokProfileInput(source: ProfileSource): Record<string, unknown> {
  const noFiles = {
    resultsPerPage: 1,
    shouldDownloadVideos: false,
    shouldDownloadSlideshowImages: false,
    shouldDownloadCovers: false,
    shouldDownloadSubtitles: false,
  };
  return source.kind === 'post' ? { postURLs: [source.url], ...noFiles } : { profiles: [source.handle], ...noFiles };
}

/** One dataset item of `apify/instagram-scraper` with `resultsType: 'details'` as a profile. */
export function profileFromApifyInstagram(item: Record<string, unknown>): SocialProfile {
  if (typeof item.error === 'string') throw new ProfileFetchError('not_found', 'apify instagram details');
  const handle = lowerHandle(item.username);
  if (!handle) throw new ProfileFetchError('not_found', 'apify instagram username');
  if (item.private === true) throw new ProfileFetchError('not_found', 'apify instagram private');
  return {
    platform: 'instagram',
    handle,
    fullName: text(item.fullName).trim(),
    bio: text(item.biography).trim(),
    photoUrl: httpsOrNull(item.profilePicUrlHD) ?? httpsOrNull(item.profilePicUrl),
  };
}

/** The `authorMeta` of one dataset item of `clockworks/tiktok-scraper` as a profile. */
export function profileFromApifyTikTok(item: Record<string, unknown>): SocialProfile {
  if (typeof item.error === 'string' || item.errorCode !== undefined) throw new ProfileFetchError('not_found', 'apify tiktok item');
  const author = (item.authorMeta ?? {}) as Record<string, unknown>;
  const handle = lowerHandle(author.name);
  if (!handle) throw new ProfileFetchError('no_owner', 'apify tiktok author');
  if (author.privateAccount === true) throw new ProfileFetchError('not_found', 'apify tiktok private');
  return {
    platform: 'tiktok',
    handle,
    fullName: text(author.nickName).trim(),
    bio: text(author.signature).trim(),
    photoUrl: httpsOrNull(author.originalAvatarUrl) ?? httpsOrNull(author.avatar),
  };
}

const asProfileError = (err: unknown): ProfileFetchError => {
  if (err instanceof ProfileFetchError) return err;
  if (err instanceof SocialFetchError) return new ProfileFetchError(err.code === 'post_unavailable' ? 'not_found' : 'scraper', err.detail);
  return new ProfileFetchError('scraper', 'unexpected');
};

/**
 * #1594: the public profile of the owner of a post, or of a profile link, through the Apify reserve (secret
 * `APIFY_TOKEN`, never in a URL or a log). Instagram takes two runs, because the post names the owner and only the
 * details of the account carry the photo; TikTok takes one, the `authorMeta` of the post or of the profile's first video.
 */
export async function fetchProfile(source: ProfileSource, deps: { fetch: Fetch; token: string }): Promise<SocialProfile> {
  try {
    if (source.platform === 'tiktok') {
      const { item } = await runApifyActor(deps, APIFY_TIKTOK_ACTOR, apifyTikTokProfileInput(source));
      return profileFromApifyTikTok(item);
    }
    let handle = source.kind === 'profile' ? source.handle : null;
    if (source.kind === 'post') {
      const { item } = await runApifyActor(deps, APIFY_INSTAGRAM_ACTOR, apifyInput(source.url, 'instagram'));
      if (typeof item.error === 'string') throw new ProfileFetchError('not_found', 'apify instagram post');
      handle = lowerHandle(item.ownerUsername);
      if (!handle) throw new ProfileFetchError('no_owner', 'apify instagram owner');
    }
    const { item } = await runApifyActor(deps, APIFY_INSTAGRAM_ACTOR, apifyInstagramProfileInput(handle!));
    return profileFromApifyInstagram(item);
  } catch (err) {
    throw asProfileError(err);
  }
}

// ── choice and the duration of a video ─────────────────────────────────────────────────────────

/** `apify` picks the reserve; anything else, or nothing, is `open`. */
export function pickSocialProvider(value: string | undefined): SocialProvider {
  return value?.trim().toLowerCase() === 'apify' ? 'apify' : 'open';
}

/**
 * The provider of one network: `SOCIAL_FETCH_PROVIDER_INSTAGRAM` or `SOCIAL_FETCH_PROVIDER_TIKTOK` when set, else
 * `SOCIAL_FETCH_PROVIDER`. Per network because the first measurement (#1479) split them: the open Instagram read
 * answered 401 (login wall) on 10 of 10 posts, the open TikTok read gave caption and @ on 10 of 10.
 */
export function providerFor(platform: SocialPlatform, env: (name: string) => string | undefined): SocialProvider {
  return pickSocialProvider(env(`SOCIAL_FETCH_PROVIDER_${platform.toUpperCase()}`) || env('SOCIAL_FETCH_PROVIDER'));
}

/** Bytes of the head of an MP4 asked to find its `moov` box; the reels of both networks put it first. */
export const MP4_PROBE_BYTES = 256 * 1024;

/**
 * The seconds of an MP4 from its `mvhd` box, or `null`. BR-ROTA-006 item 2.h.v: the length is known before the
 * download, so when the provider does not say it, only the head of the file is asked (`Range`).
 */
export function mp4SecondsFromHead(bytes: Uint8Array): number | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const find = (from: number, to: number, type: string): [number, number] | null => {
    let at = from;
    while (at + 8 <= to) {
      let size = view.getUint32(at);
      const name = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
      let header = 8;
      if (size === 1) {
        if (at + 16 > to) return null;
        size = Number(view.getBigUint64(at + 8));
        header = 16;
      } else if (size === 0) {
        size = to - at;
      }
      if (size < header) return null;
      if (name === type) return [at + header, Math.min(at + size, to)];
      at += size;
    }
    return null;
  };
  const moov = find(0, bytes.length, 'moov');
  if (!moov) return null;
  const mvhd = find(moov[0], moov[1], 'mvhd');
  if (!mvhd) return null;
  const [start, end] = mvhd;
  const version = bytes[start];
  if (version === 1) {
    if (start + 32 > end) return null;
    const scale = view.getUint32(start + 20);
    const duration = Number(view.getBigUint64(start + 24));
    return scale > 0 ? Math.ceil(duration / scale) : null;
  }
  if (start + 20 > end) return null;
  const scale = view.getUint32(start + 12);
  const duration = view.getUint32(start + 16);
  return scale > 0 ? Math.ceil(duration / scale) : null;
}

/** Asks only the head of the video and reads its length; `null` when the host does not answer a range or hides it. */
export async function probeMp4Seconds(fetchFn: Fetch, media: MediaRef): Promise<number | null> {
  try {
    const res = await fetchFn(media.url, {
      headers: { ...media.headers, Range: `bytes=0-${MP4_PROBE_BYTES - 1}` },
      signal: AbortSignal.timeout(SOCIAL_PAGE_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    return mp4SecondsFromHead(await readCappedBytes(res, MP4_PROBE_BYTES));
  } catch {
    return null;
  }
}

async function readCappedBytes(res: Response, max: number): Promise<Uint8Array> {
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array();
  const out = new Uint8Array(max);
  let at = 0;
  while (at < max) {
    const { done, value } = await reader.read();
    if (done) break;
    const part = value.subarray(0, Math.min(value.length, max - at));
    out.set(part, at);
    at += part.length;
  }
  await reader.cancel().catch(() => {});
  return out.subarray(0, at);
}
