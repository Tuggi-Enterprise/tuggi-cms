/**
 * The pure half of `assist-annotation-description` (#1394, #1402): a draft of the description of a
 * diary stop, written from what the author told, that the author edits, accepts or throws away in
 * the app. Nothing is written here but the use, counted by `drive.claim_description_assist_as`.
 * What both drafts share (model, facts, escaping, cleaning, order of the answers) is in
 * `description-assist.ts`.
 *
 * BR-ROTA-009 item 2.a.i: the model reads the facts the author marked (BR-ROTA-008 item 4.a, of
 * the kind of the place, without `unknown`) and the description already written, and tells the
 * author's own experience, in the first person: no history of the place, no fact the author did
 * not tell, no price, no hours, no invented superlative. On an establishment it never describes
 * the business itself, because the story of the place is what the place pays for (BR-B2B-016 item
 * 10), and only the 9 fields of its kind reach the prompt (BR-ROTA-008 item 4.c). On an attraction
 * the Tuggi story of an approved POI nearby enters only as background, so the draft does not
 * contradict the catalogue, never as a new fact. No Google Search, no grounding.
 *
 * The kind of the place is the one the claim says (BR-ROTA-008 item 4.c): the `point_type` of the
 * annotation when it is already in the database, else the `placeKind` of the body. The app always
 * sends `attraction`, because the kind is not on the device; without the claim's kind, an
 * establishment would get the nearby POI as background. A database before the claim learned the
 * kind answers without `place_kind`, and then the body's kind is used.
 *
 * Specific answers: 422 when there is no current description and no fact marked; 429 reasons
 * `annotation_limit` and `daily_limit`. The rest is in `description-assist.ts`.
 *
 * The portal (#1493) names an own point of its route draft (`draftId` and `pointId`) in place of the app's
 * `annotationId`. The draft must be the session's and have that point (`drive.get_my_route_draft` with the user's own
 * token, else 403 `not_allowed`); the point's own `point_type` is the kind sent to the claim, over the body's. The use
 * is counted by the same claim under the point's id: the server mints it, so it never meets an annotation's, and the
 * claim counts an id it does not find among the annotations as one not synced yet.
 *
 * Deno module; its imports are siblings without imports, so `_tests` runs it as is.
 */

import { getLanguageName } from './translationUtility.ts';
import {
  asPromptData,
  type AssistAnswer,
  type ClaimResultOf,
  commonRules,
  establishmentFacts,
  factSentences,
  hasAnyFact,
  draftPointOf,
  isPlainObject,
  type MyDraftRead,
  oneUuidOf,
  optionalText,
  parseLanguage,
  parsePlaceFacts,
  type PlaceFacts,
  runDescriptionAssist,
  UUID_RE,
} from './description-assist.ts';

/** v2 since #1402: the facts the author marked replace the three typed answers. */
export const ASSIST_DESCRIPTION_PROMPT_VERSION = 'annotation-description-assist-v2';

/** The description and the note of an annotation (BR-ROTA-008 item 4). */
export const ASSIST_DESCRIPTION_MAX_CHARS = 500;
export const ASSIST_PLACE_NAME_MAX_CHARS = 60;
/** The raw body, in bytes; anything longer is not a request the app sends. */
export const ASSIST_BODY_MAX_BYTES = 8192;
/** The Tuggi story of a nearby POI, read from our own catalogue, trimmed before the prompt. */
const NEARBY_TEXT_MAX_CHARS = 1200;

export type PlaceKind = 'attraction' | 'establishment';

export interface AssistRequest {
  /** The app's annotation, or `null` when the portal's point is named. */
  annotationId: string | null;
  /** #1493: the portal's route draft and its own point, both or neither. */
  draftId: string | null;
  pointId: string | null;
  language: string;
  placeKind: PlaceKind;
  lat: number;
  lng: number;
  placeName: string;
  currentDescription: string;
  facts: PlaceFacts;
}

export interface NearbyPoi {
  name: string;
  text: string;
}

export type ClaimReason = 'not_allowed' | 'annotation_limit' | 'daily_limit';

/** `placeKind`: the effective kind of the place, `null` when the claim did not say it. */
export type ClaimResult = ClaimResultOf<{ nearbyPoi: NearbyPoi | null; placeKind: PlaceKind | null }, ClaimReason>;

export interface AssistDeps {
  hasApiKey: boolean;
  /** `drive.claim_description_assist_as` with the user id of the token. Counts the use when allowed. */
  claim: (userId: string, request: AssistRequest) => Promise<ClaimResult>;
  /** #1493: the portal's draft as the session reads it (`readMyRouteDraft`); asked only when the body names one. */
  readMyDraft: (draftId: string) => Promise<MyDraftRead>;
  /** One Gemini call with the prompt; the raw text. Throws on any failure. */
  generate: (prompt: string) => Promise<string>;
}

/** The body as the contract fixes it, or `null`. Keys the contract does not name are ignored. */
export function parseAssistRequest(body: unknown): AssistRequest | null {
  if (!isPlainObject(body)) return null;
  const { placeKind, lat, lng, placeName, currentDescription } = body;
  // The app's annotation, or (#1493) the portal's draft with its point: one of the two, never both.
  const target = oneUuidOf(body.annotationId, body.draftId);
  if (!target) return null;
  const pointId = body.pointId;
  if (target.second !== null ? typeof pointId !== 'string' || !UUID_RE.test(pointId) : pointId !== undefined && pointId !== null) return null;
  const language = parseLanguage(body.language);
  if (!language) return null;
  if (placeKind !== 'attraction' && placeKind !== 'establishment') return null;
  if (typeof lat !== 'number' || !Number.isFinite(lat) || lat < -90 || lat > 90) return null;
  if (typeof lng !== 'number' || !Number.isFinite(lng) || lng < -180 || lng > 180) return null;
  if (typeof placeName !== 'string' || placeName.length > ASSIST_PLACE_NAME_MAX_CHARS) return null;
  const description = optionalText(currentDescription, ASSIST_DESCRIPTION_MAX_CHARS);
  if (description === null) return null;
  const facts = parsePlaceFacts(body.facts);
  if (facts === null) return null;
  return {
    annotationId: target.first,
    draftId: target.second,
    pointId: target.second !== null ? (pointId as string).toLowerCase() : null,
    language,
    placeKind,
    lat,
    lng,
    placeName,
    currentDescription: description,
    facts,
  };
}

/** The id the claim counts the use under: the annotation's, or the portal point's (#1493). */
export function annotationBudgetId(request: AssistRequest): string {
  return (request.annotationId ?? request.pointId) as string;
}

/** True when the author told nothing the model could tell back: no description and no fact. */
export function hasNothingToEnrich(request: AssistRequest): boolean {
  return !request.currentDescription.trim() && !hasAnyFact(request.facts);
}

/**
 * `drive.claim_description_assist_as`'s jsonb, or `null` when it is out of shape. `place_kind` may
 * be absent (a database before the claim learned the kind) or null; any other value is out of shape.
 */
export function parseClaimAnswer(data: unknown): ClaimResult | null {
  if (!isPlainObject(data) || typeof data.allowed !== 'boolean') return null;
  const kind = data.place_kind;
  if (kind !== undefined && kind !== null && kind !== 'attraction' && kind !== 'establishment') return null;
  if (!data.allowed) {
    const reason = data.reason;
    if (reason !== 'not_allowed' && reason !== 'annotation_limit' && reason !== 'daily_limit') return null;
    return { ok: true, allowed: false, reason };
  }
  const poi = data.nearby_poi;
  const nearbyPoi =
    isPlainObject(poi) && typeof poi.name === 'string' && typeof poi.text === 'string' && poi.text.trim()
      ? { name: poi.name, text: poi.text }
      : null;
  return { ok: true, allowed: true, nearbyPoi, placeKind: kind ?? null };
}

/**
 * The prompt. `nearbyPoi` is read only on an attraction; on an establishment it never enters, and
 * only the facts of its kind do.
 */
export function buildAssistPrompt(request: AssistRequest, nearbyPoi: NearbyPoi | null): string {
  const language = getLanguageName(request.language);
  const establishment = request.placeKind === 'establishment';
  const lines: string[] = [];
  const field = (label: string, value: string, max: number) => {
    const data = asPromptData(value, max);
    if (data) lines.push(`${label}: ${data}`);
  };
  field('Place name', request.placeName, ASSIST_PLACE_NAME_MAX_CHARS);
  field('What I already wrote', request.currentDescription, ASSIST_DESCRIPTION_MAX_CHARS);
  const facts = factSentences(establishment ? establishmentFacts(request.facts) : request.facts);
  if (facts.length) lines.push('Facts I marked about the place:', ...facts.map((f) => `- ${f}`));

  const kindRule = establishment
    ? `- This place is a business (restaurant, bar, shop, lodging or similar). Do not describe the business itself: not its food, menu, services, decoration, reputation or what it offers. Write only what the author lived there.`
    : `- This place is an attraction. Write about what the author lived there, not about the place itself.`;

  const reference = !establishment && nearbyPoi
    ? `
Background from the Tuggi guide about a place within 30 meters. It is here ONLY so the draft does not contradict it. Do not copy, mention or add any fact from it to the draft.
<guide_background>
${asPromptData(nearbyPoi.name, ASSIST_PLACE_NAME_MAX_CHARS)}: ${asPromptData(nearbyPoi.text, NEARBY_TEXT_MAX_CHARS)}
</guide_background>
`
    : '';

  return `You help a traveler write the description of one stop in their own travel diary.

Write in ${language}, in the first person, as the author, the author's own experience at this place, using only what the author told inside <author_input>. Keep the author's tone and words wherever possible. The author will read and edit the draft.

Rules:
${commonRules(ASSIST_DESCRIPTION_MAX_CHARS)}
${kindRule}
${reference}
<author_input>
${lines.join('\n')}
</author_input>

Answer with the draft only.`;
}

/** The whole request after the token was read, so the test runs it without the network. */
export function handleDescriptionAssist(
  body: unknown,
  userId: string | null,
  deps: AssistDeps,
): Promise<AssistAnswer> {
  return runDescriptionAssist(body, userId, {
    ...deps,
    // #1493: a draft of another account, or without that point, is refused before the claim, so it counts nothing;
    // the point's own kind goes to the claim (BR-ROTA-008 item 4.c), so an establishment never gets the nearby POI.
    claim: async (uid, request) => {
      if (!request.draftId || !request.pointId) return deps.claim(uid, request);
      const read = await deps.readMyDraft(request.draftId);
      if (!read.ok) return { ok: false, code: null };
      const point = read.doc ? draftPointOf(read.doc, request.pointId) : null;
      if (!point) return { ok: true, allowed: false, reason: 'not_allowed' };
      if (!point.pointType) return deps.claim(uid, request);
      const claim = await deps.claim(uid, { ...request, placeKind: point.pointType });
      return claim.ok && claim.allowed ? { ...claim, placeKind: claim.placeKind ?? point.pointType } : claim;
    },
    parse: parseAssistRequest,
    hasNothingToEnrich,
    maxChars: ASSIST_DESCRIPTION_MAX_CHARS,
    buildPrompt: (request, grant) => {
      // BR-ROTA-008 item 4.c: the claim's kind wins over the body's (see the header).
      const placeKind = grant.placeKind ?? request.placeKind;
      return buildAssistPrompt({ ...request, placeKind }, placeKind === 'attraction' ? grant.nearbyPoi : null);
    },
  });
}
