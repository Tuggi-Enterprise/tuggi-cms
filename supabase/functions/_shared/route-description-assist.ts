/**
 * The pure half of `assist-route-description` (#1402): a draft of the description of a whole
 * diary route, the one the send requires (BR-ROTA-008 item 5, #1398), written from what the author
 * told, that the author edits, accepts or throws away in the app. Nothing is written here but the
 * use, counted by `drive.claim_route_description_assist_as`. What both drafts share is in
 * `description-assist.ts`.
 *
 * BR-ROTA-009 item 2.a.ii: the model reads the route name, who it is good for (`good_for`), the best
 * moment (one of morning, afternoon, sunset, all day), the short main tip, and each stop with its
 * name, description and the facts the author marked; and the route description already written
 * (from the card #1402). The best moment and the main tip only feed the model: they are not
 * saved anywhere. It tells the author's experience of the route, in the first person, with no
 * history of any place, no fact the author did not tell and no search.
 *
 * A stop may be an establishment (BR-ROTA-008 item 4.c), and its kind is not in the body (the
 * app does not have it): so the prompt forbids describing any business of the route, on every
 * stop (BR-ROTA-009 item 2.a, "nem na do roteiro que passa por ele").
 *
 * Specific answers: 422 when there is no description, no tip, no best moment, no "good for" and no
 * stop with a name, a description or a fact; 429 reasons `route_limit` and `daily_limit`. The rest
 * is in `description-assist.ts`.
 *
 * The portal (#1493) names its route draft (`draftId`) in place of the app's diary (`diaryId`); exactly one of the
 * two. The draft must be the session's (`drive.get_my_route_draft` with the user's own token, else 403 `not_allowed`),
 * and its use is counted by the same claim under the draft's id: the claim counts an id it does not find among the
 * diaries as a diary not synced yet, and a draft id is minted by the portal, so it never meets a diary's.
 *
 * Deno module; its imports are siblings without imports, so `_tests` runs it as is.
 */

import { getLanguageName } from './translationUtility.ts';
import {
  asPromptData,
  type AssistAnswer,
  type ClaimResultOf,
  commonRules,
  type MyDraftRead,
  oneUuidOf,
  factSentences,
  GOOD_FOR_LABELS,
  hasAnyFact,
  isPlainObject,
  knownValues,
  optionalText,
  parseLanguage,
  parsePlaceFacts,
  type PlaceFacts,
  runDescriptionAssist,
} from './description-assist.ts';

export const ROUTE_ASSIST_PROMPT_VERSION = 'route-description-assist-v1';

/**
 * The route description field of the app (`ROUTE_DESCRIPTION_MAX` in tuggi-drive-v2
 * `CustomRouteService.ts`): the draft fills it, so it is its ceiling. The database takes up to
 * 2000 (`core.assert_user_route_text`), and that is what the body may carry.
 */
export const ROUTE_ASSIST_DESCRIPTION_MAX_CHARS = 500;
export const ROUTE_ASSIST_CURRENT_DESCRIPTION_MAX_CHARS = 2000;
/** The route name the database takes (`core.assert_user_route_text`, 3 to 80; may be empty here). */
export const ROUTE_ASSIST_NAME_MAX_CHARS = 80;
/** BR-ROTA-009 item 2.a.ii: the main tip is short. */
export const ROUTE_ASSIST_MAIN_TIP_MAX_CHARS = 120;
/** A stop name: an annotation name (60) or the name of a Tuggi story in the route. */
export const ROUTE_ASSIST_STOP_NAME_MAX_CHARS = 120;
/** A stop description: the annotation description (BR-ROTA-008 item 4). */
export const ROUTE_ASSIST_STOP_DESCRIPTION_MAX_CHARS = 500;
/** The raw body, in bytes; anything longer is not a request the app sends. */
export const ROUTE_ASSIST_BODY_MAX_BYTES = 16384;

/** BR-ROTA-009 item 2.a.ii: one best moment; not the `best_time` of a stop, which has another list. */
const BEST_MOMENT_TEXT: Readonly<Record<string, string>> = {
  morning: 'in the morning',
  afternoon: 'in the afternoon',
  sunset: 'at sunset',
  all_day: 'any time of the day',
};
export type BestMoment = 'morning' | 'afternoon' | 'sunset' | 'all_day';

export interface RouteStop {
  name: string;
  description: string;
  facts: PlaceFacts;
}

export interface RouteAssistRequest {
  /** The app's diary, or `null` when the portal's draft is named. */
  diaryId: string | null;
  /** The portal's route draft (#1493), or `null` when the app's diary is named. */
  draftId: string | null;
  language: string;
  routeName: string;
  currentDescription: string;
  /** `good_for` of the route, known values only, in the order of the list. */
  audience: string[];
  bestMoment: BestMoment | null;
  mainTip: string;
  stops: RouteStop[];
}

export type RouteClaimReason = 'not_allowed' | 'route_limit' | 'daily_limit';
export type RouteClaimResult = ClaimResultOf<Record<never, never>, RouteClaimReason>;

export interface RouteAssistDeps {
  hasApiKey: boolean;
  /** `drive.claim_route_description_assist_as` with the user id of the token. Counts the use when allowed. */
  claim: (userId: string, request: RouteAssistRequest) => Promise<RouteClaimResult>;
  /** #1493: the portal's draft as the session reads it (`readMyRouteDraft`); asked only when the body names one. */
  readMyDraft: (draftId: string) => Promise<MyDraftRead>;
  /** One Gemini call with the prompt; the raw text. Throws on any failure. */
  generate: (prompt: string) => Promise<string>;
}

function parseStop(value: unknown): RouteStop | null {
  if (!isPlainObject(value)) return null;
  const name = optionalText(value.name, ROUTE_ASSIST_STOP_NAME_MAX_CHARS);
  const description = optionalText(value.description, ROUTE_ASSIST_STOP_DESCRIPTION_MAX_CHARS);
  const facts = parsePlaceFacts(value.facts);
  if (name === null || description === null || facts === null) return null;
  return { name, description, facts };
}

/**
 * The body as the contract fixes it, or `null`. Keys the contract does not name are ignored; an
 * `audience` value outside the travel party list is dropped, like an unknown fact.
 */
export function parseRouteAssistRequest(body: unknown): RouteAssistRequest | null {
  if (!isPlainObject(body)) return null;
  const { audience, bestMoment, stops } = body;
  const target = oneUuidOf(body.diaryId, body.draftId);
  if (!target) return null;
  const language = parseLanguage(body.language);
  if (!language) return null;
  const routeName = optionalText(body.routeName, ROUTE_ASSIST_NAME_MAX_CHARS);
  const currentDescription = optionalText(body.currentDescription, ROUTE_ASSIST_CURRENT_DESCRIPTION_MAX_CHARS);
  const mainTip = optionalText(body.mainTip, ROUTE_ASSIST_MAIN_TIP_MAX_CHARS);
  if (routeName === null || currentDescription === null || mainTip === null) return null;
  if (audience !== undefined && audience !== null && !Array.isArray(audience)) return null;
  if (bestMoment !== undefined && bestMoment !== null && !(typeof bestMoment === 'string' && Object.hasOwn(BEST_MOMENT_TEXT, bestMoment))) {
    return null;
  }
  if (stops !== undefined && stops !== null && !Array.isArray(stops)) return null;
  const parsedStops: RouteStop[] = [];
  for (const stop of stops ?? []) {
    const parsed = parseStop(stop);
    if (!parsed) return null;
    parsedStops.push(parsed);
  }
  return {
    diaryId: target.first,
    draftId: target.second,
    language,
    routeName,
    currentDescription,
    audience: knownValues(audience, GOOD_FOR_LABELS),
    bestMoment: (bestMoment ?? null) as BestMoment | null,
    mainTip,
    stops: parsedStops,
  };
}

/** The id the claim counts the use under: the diary's, or the portal draft's (#1493). */
export function routeBudgetId(request: RouteAssistRequest): string {
  return (request.diaryId ?? request.draftId) as string;
}

/** True when the author told nothing the model could tell back. The route name alone is not enough. */
export function hasNothingToEnrichRoute(request: RouteAssistRequest): boolean {
  return (
    !request.currentDescription.trim() &&
    !request.mainTip.trim() &&
    request.bestMoment === null &&
    request.audience.length === 0 &&
    request.stops.every((s) => !s.name.trim() && !s.description.trim() && !hasAnyFact(s.facts))
  );
}

/** `drive.claim_route_description_assist_as`'s jsonb, or `null` when it is out of shape. */
export function parseRouteClaimAnswer(data: unknown): RouteClaimResult | null {
  if (!isPlainObject(data) || typeof data.allowed !== 'boolean') return null;
  if (data.allowed) return { ok: true, allowed: true };
  const reason = data.reason;
  if (reason !== 'not_allowed' && reason !== 'route_limit' && reason !== 'daily_limit') return null;
  return { ok: true, allowed: false, reason };
}

export function buildRoutePrompt(request: RouteAssistRequest): string {
  const language = getLanguageName(request.language);
  const lines: string[] = [];
  const field = (label: string, value: string, max: number) => {
    const data = asPromptData(value, max);
    if (data) lines.push(`${label}: ${data}`);
  };
  field('Route name', request.routeName, ROUTE_ASSIST_NAME_MAX_CHARS);
  field('What I already wrote about the route', request.currentDescription, ROUTE_ASSIST_CURRENT_DESCRIPTION_MAX_CHARS);
  if (request.audience.length) {
    lines.push(`Good for: ${request.audience.map((v) => GOOD_FOR_LABELS[v]).join(', ')}.`);
  }
  if (request.bestMoment) lines.push(`Best moment to do it: ${BEST_MOMENT_TEXT[request.bestMoment]}.`);
  field('My main tip', request.mainTip, ROUTE_ASSIST_MAIN_TIP_MAX_CHARS);

  const stopLines: string[] = [];
  request.stops.forEach((stop, i) => {
    const name = asPromptData(stop.name, ROUTE_ASSIST_STOP_NAME_MAX_CHARS);
    const description = asPromptData(stop.description, ROUTE_ASSIST_STOP_DESCRIPTION_MAX_CHARS);
    const facts = factSentences(stop.facts);
    if (!name && !description && !facts.length) return;
    stopLines.push(`Stop ${i + 1}${name ? `: ${name}` : ''}`);
    if (description) stopLines.push(`  What I wrote: ${description}`);
    for (const fact of facts) stopLines.push(`  - ${fact}`);
  });
  if (stopLines.length) lines.push('The stops, in order:', ...stopLines);

  return `You help a traveler write the description of their own route, made of the stops of their travel diary.

Write in ${language}, in the first person, as the author, what it was like to do this route, using only what the author told inside <author_input>. Keep the author's tone and words wherever possible. The author will read and edit the draft.

Rules:
${commonRules(ROUTE_ASSIST_DESCRIPTION_MAX_CHARS)}
- Tell the route as a whole: what doing it is like, for whom and when, and the author's tip. Do not go through the stops one by one.
- Never write the history of any stop of the route.
- Some stops may be businesses (restaurant, bar, shop, lodging or similar). Never describe a business: not its food, menu, services, decoration, reputation or what it offers. Of any stop, write only what the author lived there.

<author_input>
${lines.join('\n')}
</author_input>

Answer with the draft only.`;
}

/** The whole request after the token was read, so the test runs it without the network. */
export function handleRouteDescriptionAssist(
  body: unknown,
  userId: string | null,
  deps: RouteAssistDeps,
): Promise<AssistAnswer> {
  return runDescriptionAssist(body, userId, {
    ...deps,
    // #1493: a draft of another account (or none) is refused before the claim, so it counts nothing.
    claim: async (uid, request) => {
      if (request.draftId) {
        const read = await deps.readMyDraft(request.draftId);
        if (!read.ok) return { ok: false, code: null };
        if (!read.doc) return { ok: true, allowed: false, reason: 'not_allowed' };
      }
      return deps.claim(uid, request);
    },
    parse: parseRouteAssistRequest,
    hasNothingToEnrich: hasNothingToEnrichRoute,
    maxChars: ROUTE_ASSIST_DESCRIPTION_MAX_CHARS,
    buildPrompt: (request) => buildRoutePrompt(request),
  });
}
