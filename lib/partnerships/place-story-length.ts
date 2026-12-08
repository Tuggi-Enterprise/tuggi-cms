/**
 * BR-B2B-044 item 3: the Experiência story lasts up to 30 s, about 80 words (#1503, operator,
 * 2026-12-08; until 2026-12-07, 15 s and 40 words). The one home of both numbers in the CMS: the
 * validation screen counts the words (`STORY_WORD_LIMIT` of `portal-review.ts`) and the generator
 * aims under the seconds (`PARTNER_AUDIO_SECONDS` of `place-description-policy.ts`).
 *
 * Import-free on purpose: `place-description-policy.ts` already reaches `portal-review.ts` through
 * `lib/clients/partner-plan.ts`, so the number living in either one would close an import cycle,
 * and a constant read at load time across a cycle is a ReferenceError. The Deno twin is `supabase/functions/_shared/place-story-preview.ts`, which the
 * Next build cannot import; `tests/api/edge-places-portal.test.ts` proves the two equal.
 */
export const PLACE_STORY_MAX_SECONDS = 30
export const PLACE_STORY_MAX_WORDS = 80
