// scripts/measure-social-fetch.ts (#1479)
//
// The measurement of the social provider of `import-route-draft` (plan of #1479): of 10 public posts of each
// network, at least 9 must give the caption and the @. What decides is the run from inside the published function
// (a data center IP); `--local` runs the same module from this machine, as a preliminary sign.
//
//   After the deploy (the function reads the posts; answers booleans and counts only):
//     ~/.deno/bin/deno run --allow-net --allow-env --allow-read --env-file=.env scripts/measure-social-fetch.ts
//   From this machine:
//     ~/.deno/bin/deno run --allow-net --allow-env --allow-read scripts/measure-social-fetch.ts --local
//   Options: --provider open|apify forces one provider for both networks (default: each network's own, as an
//   import picks it, SOCIAL_FETCH_PROVIDER_<NETWORK> or SOCIAL_FETCH_PROVIDER; apify locally needs APIFY_TOKEN), and a list file (default scripts/measure-social-fetch.links).
//
// Remote mode reads NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY (the CMS server key, which the function accepts
// as ours for the probe only). No value is printed. It never runs on a server.

import {
  apifyFetcher,
  instagramUrlDirect,
  openFetcher,
  pickSocialProvider,
  probeMp4Seconds,
  providerFor,
  type SocialPlatform,
  SocialFetchError,
} from '../supabase/functions/_shared/social-fetch.ts';
import { classifySourceUrl } from '../supabase/functions/_shared/route-import.ts';

interface Row {
  index: number;
  platform?: string;
  provider?: string;
  ok: boolean;
  caption?: boolean;
  handle?: boolean;
  media_kind?: string;
  media_seconds?: number | null;
  ms?: number;
  error?: string;
}

const args = Deno.args;
const local = args.includes('--local');
const providerArg = args.includes('--provider') ? args[args.indexOf('--provider') + 1] : undefined;
const listPath = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--provider') ??
  new URL('./measure-social-fetch.links', import.meta.url).pathname;
const links = (await Deno.readTextFile(listPath)).split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));

async function runLocal(): Promise<{ provider: string; results: Row[] }> {
  const fetcherOf = (platform: SocialPlatform) =>
    (providerArg ? pickSocialProvider(providerArg) : providerFor(platform, (n) => Deno.env.get(n))) === 'apify'
      ? apifyFetcher({ fetch, token: Deno.env.get('APIFY_TOKEN') ?? '' })
      : openFetcher({ fetch, instagramGetUrl: instagramUrlDirect });
  const results: Row[] = [];
  for (const [index, link] of links.entries()) {
    const known = classifySourceUrl(link);
    if (!known || known.platform === 'web') {
      results.push({ index, ok: false, error: 'unsupported_url' });
      continue;
    }
    const t0 = Date.now();
    try {
      const post = await fetcherOf(known.platform).fetchPost(known.url, known.platform);
      const seconds = post.mediaSeconds ?? (post.video ? await probeMp4Seconds(fetch, post.video) : null);
      results.push({
        index,
        platform: known.platform,
        provider: post.provider,
        ok: post.caption.length > 0 && post.handle.length > 0,
        caption: post.caption.length > 0,
        handle: post.handle.length > 0,
        media_kind: post.mediaKind,
        media_seconds: seconds,
        ms: Date.now() - t0,
      });
    } catch (err) {
      results.push({ index, platform: known.platform, ok: false, error: err instanceof SocialFetchError ? err.code : 'unexpected', ms: Date.now() - t0 });
    }
  }
  return { provider: providerArg ?? 'per_network', results };
}

async function runRemote(): Promise<{ provider: string; results: Row[] }> {
  const base = Deno.env.get('NEXT_PUBLIC_SUPABASE_URL') ?? Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SECRET_KEY');
  if (!base || !key) throw new Error('NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY are needed (--env-file=.env)');
  const res = await fetch(`${base}/functions/v1/import-route-draft`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: key, Authorization: `Bearer ${key}` },
    body: JSON.stringify({ probe: links, ...(providerArg ? { provider: providerArg } : {}) }),
  });
  if (!res.ok) throw new Error(`the function answered ${res.status}`);
  return await res.json();
}

const { provider, results } = local ? await runLocal() : await runRemote();
console.log(`provider=${provider} from=${local ? 'this machine' : 'the published function'}`);
for (const r of results) {
  const id = links[r.index]?.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
  const parts = [
    r.ok ? 'OK  ' : 'FAIL',
    id,
    r.provider ? `via=${r.provider}` : '',
    r.media_kind ? `kind=${r.media_kind}` : '',
    r.media_seconds ? `s=${r.media_seconds}` : '',
    r.caption === false ? 'no-caption' : '',
    r.handle === false ? 'no-handle' : '',
    r.error ? `error=${r.error}` : '',
    r.ms !== undefined ? `${r.ms}ms` : '',
  ];
  console.log(parts.filter(Boolean).join(' '));
}
let pass = true;
for (const platform of ['instagram', 'tiktok']) {
  const mine = results.filter((r) => r.platform === platform);
  if (mine.length === 0) continue;
  const ok = mine.filter((r) => r.ok).length;
  const verdict = ok * 10 >= mine.length * 9;
  pass &&= verdict;
  console.log(`${platform}: ${ok}/${mine.length} ${verdict ? 'meets' : 'misses'} the 9 of 10`);
}
Deno.exit(pass ? 0 : 1);
