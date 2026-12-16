/**
 * #1594 (epic #1592): `fetchProfile` and the Edge Function `creator-profile`. The CMS pastes the link of a public post
 * of a creator (or of the profile) and gets the @, the display name and the photo of the owner, through the Apify
 * reserve. The Apify answers are fixtures in the shape the actors document on their store pages (read 2026-12-16:
 * `apify/instagram-scraper` posts and `resultsType: 'details'`, `clockworks/tiktok-scraper` `authorMeta`); no call
 * leaves the process. The token never goes in a URL; nothing of the profile reaches the log.
 *
 * Run (in supabase/functions): ~/.deno/bin/deno test --allow-all --no-check \
 *   --import-map=_tests/import_map.json _tests/creator-profile.test.ts
 */
import { assert, assertEquals } from './assert.ts';
import { fetchCalls, loadHandler, network } from './harness.ts';
import {
  apifyTikTokProfileInput,
  fetchProfile,
  ProfileFetchError,
  profileFromApifyInstagram,
  profileFromApifyTikTok,
  profileLinkOf,
} from '../_shared/social-fetch.ts';

const fixtureJson = (name: string) =>
  JSON.parse(Deno.readTextFileSync(new URL(`./fixtures/creator-profile/${name}`, import.meta.url)));

const TOKEN = 'apify-test-token';
const IG_POST = 'https://www.instagram.com/reel/DCx1594abc/';
const TT_POST = 'https://www.tiktok.com/@ana_tt/video/7301000000000000001';

/** A fake Apify: each run answers SUCCEEDED and its dataset is the item chosen by the input the run was started with. */
function fakeApify(itemFor: (input: Record<string, unknown>) => unknown[] | Response) {
  const calls: Array<{ url: string; auth: string; input: Record<string, unknown> | null }> = [];
  let runs = 0;
  const datasets = new Map<string, unknown[] | Response>();
  const fetchFn = (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    calls.push({ url, auth: headers.get('Authorization') ?? '', input: body });
    if (url.includes('/runs?')) {
      runs += 1;
      const ds = `ds${runs}`;
      datasets.set(ds, itemFor(body));
      return Promise.resolve(Response.json({ data: { id: `run${runs}`, status: 'SUCCEEDED', defaultDatasetId: ds, usageTotalUsd: 0.0023 } }));
    }
    const m = /datasets\/([^/]+)\/items/.exec(url);
    const answer = m ? datasets.get(m[1]) : undefined;
    if (answer instanceof Response) return Promise.resolve(answer);
    return Promise.resolve(Response.json(answer ?? []));
  };
  return { calls, fetch: fetchFn as typeof fetch };
}

async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    assert(err instanceof ProfileFetchError, `a typed error, got ${String(err)}`);
    return (err as ProfileFetchError).code;
  }
  throw new Error('expected a refusal');
}

Deno.test('#1594: an Instagram post gives its owner, and the details of the account give the HD photo, in two runs', async () => {
  const apify = fakeApify((input) =>
    input.resultsType === 'details' ? fixtureJson('apify-instagram-details.json') : fixtureJson('apify-instagram-post.json')
  );
  const profile = await fetchProfile({ kind: 'post', platform: 'instagram', url: IG_POST }, { fetch: apify.fetch, token: TOKEN });
  assertEquals(profile, {
    platform: 'instagram',
    handle: 'ana.viaja',
    fullName: 'Ana Viaja',
    bio: 'Roteiros curtos pelo litoral do Rio.\nParaty, Búzios, Ilha Grande.',
    photoUrl: 'https://scontent-gru2-1.cdninstagram.com/v/t51.2885-19/1594_s320x320.jpg?oh=c&oe=D',
  });
  const runs = apify.calls.filter((c) => c.url.includes('/runs?'));
  assertEquals(runs.length, 2);
  assertEquals(runs[0].url, 'https://api.apify.com/v2/actors/apify~instagram-scraper/runs?waitForFinish=60&maxItems=1');
  assertEquals(runs[0].input?.directUrls, [IG_POST]);
  assertEquals(runs[1].input, {
    directUrls: ['https://www.instagram.com/ana.viaja/'],
    resultsType: 'details',
    resultsLimit: 1,
    addParentData: false,
  }, 'the owner of the post, lower case, is the account whose details are read');
  assert(apify.calls.every((c) => !c.url.includes(TOKEN)), 'the token never goes in a URL');
  assert(apify.calls.every((c) => c.auth === `Bearer ${TOKEN}`));
});

Deno.test('#1594: a TikTok post gives the authorMeta of one run, the original avatar first, and downloads no file', async () => {
  const apify = fakeApify(() => fixtureJson('apify-tiktok-post.json'));
  const profile = await fetchProfile({ kind: 'post', platform: 'tiktok', url: TT_POST }, { fetch: apify.fetch, token: TOKEN });
  assertEquals(profile.handle, 'ana_tt');
  assertEquals(profile.fullName, 'Ana no Mapa');
  assertEquals(profile.bio, 'litoral do Rio em 60 s\nroteiros de um dia');
  assert(profile.photoUrl!.includes('cropcenter:1080:1080'), 'originalAvatarUrl wins over avatar');
  const runs = apify.calls.filter((c) => c.url.includes('/runs?'));
  assertEquals(runs.length, 1);
  assertEquals(runs[0].url, 'https://api.apify.com/v2/actors/clockworks~tiktok-scraper/runs?waitForFinish=60&maxItems=1');
  assertEquals(runs[0].input, {
    postURLs: [TT_POST],
    resultsPerPage: 1,
    shouldDownloadVideos: false,
    shouldDownloadSlideshowImages: false,
    shouldDownloadCovers: false,
    shouldDownloadSubtitles: false,
  });
});

Deno.test('#1594: a profile link skips the post: Instagram reads the details at once, TikTok reads the profile', async () => {
  const ig = fakeApify(() => fixtureJson('apify-instagram-details.json'));
  const igProfile = await fetchProfile({ kind: 'profile', platform: 'instagram', handle: 'ana.viaja' }, { fetch: ig.fetch, token: TOKEN });
  assertEquals(igProfile.handle, 'ana.viaja');
  assertEquals(ig.calls.filter((c) => c.url.includes('/runs?')).length, 1);
  assertEquals(apifyTikTokProfileInput({ kind: 'profile', platform: 'tiktok', handle: 'ana_tt' }).profiles, ['ana_tt']);
});

Deno.test('#1594: the profile link is read, and anything that is not an account is refused', () => {
  assertEquals(profileLinkOf('https://www.instagram.com/Ana.Viaja/?hl=pt'), { kind: 'profile', platform: 'instagram', handle: 'ana.viaja' });
  assertEquals(profileLinkOf('https://www.tiktok.com/@ana_tt'), { kind: 'profile', platform: 'tiktok', handle: 'ana_tt' });
  for (const bad of [
    'https://www.instagram.com/explore/',
    'https://www.instagram.com/p/DCx1594abc/',
    'https://www.instagram.com/ana/viaja/',
    'https://www.tiktok.com/ana_tt',
    'https://instagram.com.evil.test/ana',
    'https://www.instagram.com:8443/ana',
    'javascript:alert(1)',
    'https://www.instagram.com/ana viaja',
  ]) {
    assertEquals(profileLinkOf(bad), null, bad);
  }
});

Deno.test('#1594: refusals are typed: private or gone is not_found, a post without owner is no_owner, a failing Apify is scraper', async () => {
  const deps = (f: ReturnType<typeof fakeApify>) => ({ fetch: f.fetch, token: TOKEN });
  const privateIg = fakeApify((input) =>
    input.resultsType === 'details'
      ? [{ ...fixtureJson('apify-instagram-details.json')[0], private: true }]
      : fixtureJson('apify-instagram-post.json')
  );
  assertEquals(await refusal(fetchProfile({ kind: 'post', platform: 'instagram', url: IG_POST }, deps(privateIg))), 'not_found');

  const noOwner = fakeApify(() => [{ ...fixtureJson('apify-instagram-post.json')[0], ownerUsername: undefined }]);
  assertEquals(await refusal(fetchProfile({ kind: 'post', platform: 'instagram', url: IG_POST }, deps(noOwner))), 'no_owner');

  const gone = fakeApify(() => [{ error: 'not_found', errorDescription: 'Post does not exist' }]);
  assertEquals(await refusal(fetchProfile({ kind: 'post', platform: 'instagram', url: IG_POST }, deps(gone))), 'not_found');

  const empty = fakeApify(() => []);
  assertEquals(await refusal(fetchProfile({ kind: 'post', platform: 'tiktok', url: TT_POST }, deps(empty))), 'not_found');

  const broken = fakeApify(() => new Response('boom', { status: 500 }));
  assertEquals(await refusal(fetchProfile({ kind: 'post', platform: 'tiktok', url: TT_POST }, deps(broken))), 'scraper');

  assertEquals(await refusal(fetchProfile({ kind: 'post', platform: 'tiktok', url: TT_POST }, { fetch: empty.fetch, token: '' })), 'scraper');

  // a photo that is not https is no photo
  const plain = profileFromApifyTikTok({ authorMeta: { name: 'ana_tt', originalAvatarUrl: 'http://x.test/a.jpg', avatar: '' } });
  assertEquals(plain.photoUrl, null);
  const noHd = profileFromApifyInstagram({ username: 'ana.viaja', profilePicUrl: 'https://scontent.cdninstagram.com/s.jpg' });
  assertEquals(noHd.photoUrl, 'https://scontent.cdninstagram.com/s.jpg');
});

// ── the Edge Function ─────────────────────────────────────────────────────────────────────────

const MACHINE_KEY = 'test-service-role-key';
const handler = await loadHandler('creator-profile');

function call(body: unknown, token: string | null = MACHINE_KEY): Request {
  fetchCalls.length = 0;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  return new Request('http://edge.test/creator-profile', { method: 'POST', headers, body: JSON.stringify(body) });
}

/** The console of one call, to prove what reaches the log. */
async function logged(run: () => Response | Promise<Response>): Promise<{ res: Response; lines: string }> {
  const lines: string[] = [];
  const keep = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = (...a: unknown[]) => void lines.push(a.map(String).join(' '));
  try {
    return { res: await run(), lines: lines.join('\n') };
  } finally {
    Object.assign(console, keep);
  }
}

Deno.test('#1594: only our machine key reaches the paid run; a user token or nothing is 401 before Apify', async () => {
  Deno.env.set('APIFY_TOKEN', TOKEN);
  for (const token of [null, 'user-session-token', 'sb_publishable_x']) {
    const res = await handler(call({ url: TT_POST }, token));
    assertEquals(res.status, 401, String(token));
    assertEquals(fetchCalls.length, 0);
  }
});

Deno.test('#1594: a link that is no post nor profile is 400 invalid_link, with no run', async () => {
  for (const url of ['https://example.com/blog/paraty', 'not a link', '', 'https://www.youtube.com/watch?v=1']) {
    const res = await handler(call({ url }));
    assertEquals(res.status, 400, url);
    assertEquals(await res.json(), { error: 'invalid_link' });
  }
  const big = await handler(call({ url: `${TT_POST}?${'x'.repeat(5000)}` }));
  assertEquals(big.status, 400);
  assertEquals(fetchCalls.length, 0);
});

Deno.test('#1594: without APIFY_TOKEN the function says not_configured and runs nothing', async () => {
  Deno.env.delete('APIFY_TOKEN');
  const res = await handler(call({ url: TT_POST }));
  assertEquals(res.status, 503);
  assertEquals(await res.json(), { error: 'not_configured' });
  assertEquals(fetchCalls.length, 0);
  Deno.env.set('APIFY_TOKEN', TOKEN);
});

Deno.test('#1594: the profile comes back without the bio, and the log carries no @, name, photo or link', async () => {
  Deno.env.set('APIFY_TOKEN', TOKEN);
  network.reply = (url) =>
    url.includes('/runs?')
      ? Response.json({ data: { id: 'r1', status: 'SUCCEEDED', defaultDatasetId: 'ds1', usageTotalUsd: 0.002 } })
      : Response.json(fixtureJson('apify-tiktok-post.json'));
  const { res, lines } = await logged(() => handler(call({ url: TT_POST })));
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(Object.keys(body).sort(), ['fullName', 'handle', 'photoUrl', 'platform']);
  assertEquals([body.platform, body.handle, body.fullName], ['tiktok', 'ana_tt', 'Ana no Mapa']);
  assert(lines.includes('status=200'));
  for (const pii of ['ana_tt', 'Ana no Mapa', 'tiktokcdn', 'tiktok.com/@', TOKEN]) assert(!lines.includes(pii), `log leaks ${pii}`);
});

Deno.test('#1594: a private or gone profile is 422 profile_not_found; a broken provider is 502 scraper', async () => {
  network.reply = (url) =>
    url.includes('/runs?')
      ? Response.json({ data: { id: 'r1', status: 'SUCCEEDED', defaultDatasetId: 'ds1' } })
      : Response.json([{ authorMeta: { name: 'ana_tt', privateAccount: true } }]);
  const gone = await handler(call({ url: TT_POST }));
  assertEquals([gone.status, await gone.json()], [422, { error: 'profile_not_found' }]);

  network.reply = () => new Response('down', { status: 503 });
  const down = await handler(call({ url: 'https://www.tiktok.com/@ana_tt' }));
  assertEquals([down.status, await down.json()], [502, { error: 'scraper' }]);
});
