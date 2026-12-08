/**
 * The push to the author when a curator decides a suggestion for a POI: BR-ROTA-010 item 6 (#1336).
 * Copy: `docs/design/copy/sugerir-melhoria-poi-2026-11.md`, "Push ao autor"; contract
 * `docs/contracts/notificacoes.md` §22.
 *
 * Same shape as the decision of a route version (`route-revision-push.ts`, BR-ROTA-006 item 3): the
 * decision is the database's (`core.approve_poi_suggestion`, `core.reject_poi_suggestion`) and
 * happens first, on the curator's session in the CMS route. Only after it answered `approved` or a
 * refusal does the CMS call `firebase-push-notification/poi-suggestion` with the suggestion id, and
 * everything the push says is read back from the rows with the machine key: the state, the kind,
 * the POI and its name, the author and the author's language.
 *
 * A failed push does not undo the decision (item 6). The refusal is generic: it never carries the
 * curator's reason, which the author reads in the Studio. The Correio row is written with push on
 * or off (`PUSH_KINDS.poi_suggestion.inboxAlways`); with the campaign switched off this module
 * writes it itself, as the route version does (3.o.6).
 *
 * Pure: no remote import and no `Deno` global, so `_tests/poi-suggestion-push.test.ts` drives it.
 * Logs carry outcomes and error codes, never a user id, the POI name or the reason.
 */
import type { DriveRpc } from './push-gate.ts';
import {
  campaignSendField,
  type CampaignSkipReason,
  logCampaignSkip,
  type PushCampaignBundle,
  readPushCampaignBundle,
  resolveVariantCopy,
} from './push-campaign.ts';
import {
  isRevisionId as isUuid,
  type RouteRevisionDb,
  type RouteRevisionDeps,
  routeNameForPush,
  sendDecisionPush,
  writeCampaignOffRow,
} from './route-revision-push.ts';

export { isUuid as isSuggestionId };

/** `push_kind` of the gate (`PUSH_KINDS.poi_suggestion`) and of `drive.push_campaign_bundle`. */
export const POI_SUGGESTION_PUSH_KIND = 'poi_suggestion';

const TAG = 'poi-suggestion-push';

/** `data.type`: the app names the opening by it. */
export const POI_SUGGESTION_TYPE = {
  approved: 'poi_suggestion_approved',
  rejected: 'poi_suggestion_rejected',
} as const;

/**
 * `core.poi_suggestions.kind`; `category` since db-tuggiApp 20261208120000 (#1495, BR-ROTA-010 item
 * 2.d); `name` since 20261208160000 (#1496, item 2.e), only from the list of places of the portal.
 */
export type PoiSuggestionKind = 'text' | 'photo' | 'attributes' | 'category' | 'name';

/**
 * The four variants of the campaign (copy, "Push ao autor"): the approval says what was gained, by
 * kind; the refusal is one, without the reason. "O que tem no local" is `facts` in the copy.
 */
export type PoiSuggestionPiece = 'approved_text' | 'approved_photo' | 'approved_facts' | 'approved_name' | 'rejected';

export function poiSuggestionPiece(decision: 'approved' | 'rejected', kind: PoiSuggestionKind): PoiSuggestionPiece | null {
  if (decision === 'rejected') return 'rejected';
  // #1495 (notificacoes.md §22): an approved category has no variant until the copy writes one
  if (kind === 'category') return null;
  return kind === 'attributes' ? 'approved_facts' : `approved_${kind}`;
}

/**
 * #1496: `approved_name` enters the campaign by a later migration of the `data`. Until the bundle
 * carries it, an approved name answers `no_copy` (409) like an approved category: never another
 * variant's text, which would tell the author something else was approved.
 */
export function pieceMissingFromBundle(piece: PoiSuggestionPiece, bundle: PushCampaignBundle): boolean {
  return piece === 'approved_name' && !bundle.texts[piece];
}

/**
 * Approved opens the POI sheet (`tuggi://poi?id=`, #1050, every app in the field). Rejected opens
 * the suggestion in the Studio, where the reason is (phase 2c); an app before 2c does not know the
 * path and the tap falls to the Correio (`notificacoes.md` §2). The Correio row carries the same link.
 */
export function poiSuggestionDeeplink(decision: 'approved' | 'rejected', attractionId: string, suggestionId: string): string {
  return decision === 'approved'
    ? `tuggi://poi?id=${encodeURIComponent(attractionId)}`
    : `tuggi://my-suggestions?suggestion_id=${encodeURIComponent(suggestionId)}`;
}

/** What the rows say about one decided suggestion. */
export interface PoiSuggestionFacts {
  decision: 'approved' | 'rejected';
  kind: PoiSuggestionKind;
  suggestionId: string;
  attractionId: string;
  poiName: string;
  authorId: string;
  /** `drive.profiles.language` as stored. */
  language: unknown;
}

/** The one-person `/send` body with the campaign's text of the piece and `{{name}}`, or why there is none. */
export function poiSuggestionSendBody(
  facts: PoiSuggestionFacts,
  bundle: PushCampaignBundle
): { body: Record<string, unknown> } | { skip: CampaignSkipReason } {
  const piece = poiSuggestionPiece(facts.decision, facts.kind);
  if (!piece) return { skip: 'no_text' };
  const resolved = resolveVariantCopy(bundle, piece, facts.language, {
    // The POI name is cut like the route name (copy: 40 characters, `…` included).
    name: routeNameForPush(facts.poiName),
  });
  if (!resolved.ok) return { skip: resolved.reason };
  return {
    body: {
      type: 'user',
      userIds: [facts.authorId],
      push_kind: POI_SUGGESTION_PUSH_KIND,
      campaign: campaignSendField(resolved.copy.campaign),
      notification: {
        title: resolved.copy.title,
        body: resolved.copy.body,
        data: {
          type: POI_SUGGESTION_TYPE[facts.decision],
          deeplink: poiSuggestionDeeplink(facts.decision, facts.attractionId, facts.suggestionId),
        },
      },
      priority: 'high',
      // A phone switched off for the night still gets it in the morning.
      ttl: 86400,
    },
  };
}

export type PoiSuggestionRead =
  | { ok: true; facts: PoiSuggestionFacts }
  | { ok: false; reason: 'not_found' | 'not_decided' | 'no_copy' | 'read_failed'; code?: string };

const KINDS: ReadonlySet<string> = new Set(['text', 'photo', 'attributes', 'category', 'name']);

/** Reads the suggestion, its POI name and the author's language, past RLS. */
export async function readPoiSuggestionFacts(db: RouteRevisionDb, suggestionId: string): Promise<PoiSuggestionRead> {
  const failed = (error: { code?: string }): PoiSuggestionRead => ({ ok: false, reason: 'read_failed', code: error.code ?? 'unknown' });

  const row = await db.schema('core').from('poi_suggestions')
    .select('id, status, kind, attraction_id, author_user_id').eq('id', suggestionId).maybeSingle();
  if (row.error) return failed(row.error);
  const s = row.data as { status?: string; kind?: string; attraction_id?: string; author_user_id?: string } | null;
  if (!s || !isUuid(s.attraction_id) || !isUuid(s.author_user_id) || !KINDS.has(String(s.kind))) {
    return { ok: false, reason: 'not_found' };
  }
  // `closed` (a route suggestion not promoted, #1495) is no decision the author hears of (BR-ROTA-010 item 10.c)
  if (s.status !== 'approved' && s.status !== 'rejected') return { ok: false, reason: 'not_decided' };
  // #1495: an approved category has no text in the campaign yet; 409 instead of a wrong variant (§22)
  if (poiSuggestionPiece(s.status, s.kind as PoiSuggestionKind) === null) return { ok: false, reason: 'no_copy' };

  const poi = await db.schema('core').from('attractions').select('name').eq('id', s.attraction_id).maybeSingle();
  if (poi.error) return failed(poi.error);

  const profile = await db.schema('drive').from('profiles').select('language').eq('id', s.author_user_id).maybeSingle();
  // No language is English (BR-IDIOMA-001 item 3); a failed read is not a reason to lose the push.
  const language = profile.error ? null : (profile.data as { language?: unknown } | null)?.language ?? null;

  return {
    ok: true,
    facts: {
      decision: s.status,
      kind: s.kind as PoiSuggestionKind,
      suggestionId,
      attractionId: s.attraction_id,
      poiName: String((poi.data as { name?: unknown } | null)?.name ?? ''),
      authorId: s.author_user_id,
      language,
    },
  };
}

export type PoiSuggestionOutcome =
  | 'sent'
  | 'denied'
  | 'not_delivered'
  | 'failed'
  | 'not_found'
  | 'not_decided'
  | 'no_copy'
  | 'read_failed'
  /** The campaign is off and the Correio row could not be written either. */
  | 'inbox_failed'
  | CampaignSkipReason;

export type PoiSuggestionDeps = Pick<RouteRevisionDeps, 'db' | 'send' | 'log'> & { drive: DriveRpc };

/** Reads the decided suggestion and sends the one push to its author. Never throws. */
export async function runPoiSuggestionPush(deps: PoiSuggestionDeps, suggestionId: string): Promise<PoiSuggestionOutcome> {
  let read: PoiSuggestionRead;
  try {
    read = await readPoiSuggestionFacts(deps.db, suggestionId);
  } catch (error) {
    deps.log(`[${TAG}] read threw: ${(error as Error)?.name ?? 'Error'}`);
    return 'read_failed';
  }
  if (!read.ok) {
    deps.log(`[${TAG}] not sent: ${read.reason}${read.code ? ` code=${read.code}` : ''}`);
    return read.reason;
  }

  // Epic #1312: unreadable or without the text of the piece, nothing is written. Switched off, the
  // row is written and the push is not (12.j, 3.o.6).
  const campaign = await readPushCampaignBundle(deps.drive, POI_SUGGESTION_PUSH_KIND);
  if (!campaign.ok) {
    deps.log(`[push-campaign] ${POI_SUGGESTION_PUSH_KIND} not sent: ${campaign.reason}${campaign.code ? ` code=${campaign.code}` : ''}`);
    return campaign.reason;
  }
  const piece = poiSuggestionPiece(read.facts.decision, read.facts.kind);
  if (piece && pieceMissingFromBundle(piece, campaign.bundle)) {
    deps.log(`[${TAG}] not sent: no_copy`);
    return 'no_copy';
  }
  const built = poiSuggestionSendBody(read.facts, campaign.bundle);
  if ('skip' in built) {
    logCampaignSkip(deps.log, POI_SUGGESTION_PUSH_KIND, built.skip);
    return built.skip;
  }
  if (!campaign.bundle.isActive) {
    logCampaignSkip(deps.log, POI_SUGGESTION_PUSH_KIND, 'campaign_off');
    const written = await writeCampaignOffRow(deps.db, read.facts.authorId, built.body, deps.log, TAG);
    return written ? 'campaign_off' : 'inbox_failed';
  }

  const outcome = await sendDecisionPush(deps.send, built.body, deps.log, TAG);
  deps.log(`[${TAG}] ${poiSuggestionPiece(read.facts.decision, read.facts.kind)}: ${outcome}`);
  return outcome;
}
