// Edge Function: creator-profile (#1594, epic #1592)
//
// The creator activation of the CMS: the admin pastes the link of a public Instagram or TikTok post (or of the
// profile itself), and the CMS server asks this function whose profile it is. The answer is the @, the display name
// and where the photo is now; the CMS keeps only the @ and the photo (#1592: no name without consent) and downloads
// the photo at once, because the network signs the link and it expires. Nothing is stored here.
//
// Who calls: only the CMS server, with one of our machine keys (`isOwnMachineKey`). A user's JWT, the publishable key
// or nothing is 401 before the body is read. The Apify run is paid, so nobody else reaches it.
//
// Body: `{ "url": "<link>" }`, up to 4 KB. Answers:
//   200 { platform, handle, fullName, photoUrl }   the profile (photoUrl null when the network shows none)
//   400 { error: 'invalid_link' }                  not a post or a profile of Instagram or TikTok
//   401 { error: 'unauthorized' }
//   422 { error: 'profile_not_found' }             private, deleted or unknown
//   422 { error: 'no_profile' }                    the post does not say whose it is
//   502 { error: 'scraper' }                       the provider failed or timed out
//   503 { error: 'not_configured' }                no APIFY_TOKEN
//
// Secret: APIFY_TOKEN (the same of `import-route-draft`). Log without PII: the status, the outcome and the network,
// never the link, the @, the name or the photo.
//
// Deploy (the Tech Lead, after the security review):
//   npx supabase functions deploy creator-profile --no-verify-jwt
// (the gateway would refuse our server key, which is not a JWT; the code checks the key itself.)

import { isOwnMachineKey } from '../_shared/auth-middleware.ts';
import { classifySourceUrl } from '../_shared/route-import.ts';
import { fetchProfile, ProfileFetchError, profileLinkOf, type ProfileSource } from '../_shared/social-fetch.ts';

const TAG = '[creator-profile]';
/** A link and its JSON wrapper; anything bigger is not a link. */
export const CREATOR_PROFILE_BODY_MAX_BYTES = 4096;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

/** A post of either network (the same reading of the route import), else a profile link, else `null`. */
function sourceOf(raw: string): ProfileSource | null {
  const post = classifySourceUrl(raw);
  if (post && post.platform !== 'web') return { kind: 'post', platform: post.platform, url: post.url };
  return profileLinkOf(raw);
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!token || !isOwnMachineKey(token)) {
    console.warn(`${TAG} status=401 outcome=unauthorized`);
    return json(401, { error: 'unauthorized' });
  }

  const raw = await req.text().catch(() => '');
  let url = '';
  if (new TextEncoder().encode(raw).length <= CREATOR_PROFILE_BODY_MAX_BYTES) {
    try {
      const body = JSON.parse(raw) as { url?: unknown } | null;
      url = typeof body?.url === 'string' ? body.url.trim() : '';
    } catch { /* not json: invalid below */ }
  }
  const source = url ? sourceOf(url) : null;
  if (!source) {
    console.log(`${TAG} status=400 outcome=invalid_link`);
    return json(400, { error: 'invalid_link' });
  }

  const apifyToken = Deno.env.get('APIFY_TOKEN') ?? '';
  if (!apifyToken) {
    console.error(`${TAG} status=503 outcome=not_configured`);
    return json(503, { error: 'not_configured' });
  }

  try {
    const profile = await fetchProfile(source, { fetch, token: apifyToken });
    console.log(`${TAG} status=200 outcome=ok platform=${profile.platform} source=${source.kind} photo=${profile.photoUrl ? 1 : 0}`);
    return json(200, { platform: profile.platform, handle: profile.handle, fullName: profile.fullName, photoUrl: profile.photoUrl });
  } catch (err) {
    const code = err instanceof ProfileFetchError ? err.code : 'scraper';
    const [status, error] = code === 'not_found' ? [422, 'profile_not_found'] : code === 'no_owner' ? [422, 'no_profile'] : [502, 'scraper'];
    console.warn(`${TAG} status=${status} outcome=${error} platform=${source.platform} source=${source.kind}`);
    return json(status, { error });
  }
});
