/**
 * The push to the author when a curator decides a version of a user route: BR-ROTA-006 item 3
 * (#1120). Contract: `docs/contracts/notificacoes.md` §17.
 *
 * The decision is the database's (`core.approve_route_revision`, `core.reject_route_revision`) and
 * happens first, on the curator's session in the CMS route. Only after it answered success does the
 * CMS call `firebase-push-notification/route-revision` with the version id, and that path calls
 * `runRouteRevisionPush`. Everything the push says is read back from the rows, never taken from the
 * request: the state of the version, its name, the author, the author's language.
 *
 * A failed push does not undo the decision (item 3): this module reports an outcome and never
 * throws past the read of the rows, and the CMS route answers the curator the same either way.
 *
 * The refusal is generic: it never carries the curator's reason, which the author reads in the app.
 *
 * The Correio row is written with push on or off (#1123, `PUSH_KINDS.route_revision.inboxAlways`):
 * `send` writes it before the gate, once, and the push still needs the author's consent. With the
 * campaign switched off there is no push and no `send` (12.j), so this module writes the same row
 * itself, from the same body, marked `CAMPAIGN_OFF` (3.o.6: Correio with push or without).
 *
 * Pure: no remote import and no `Deno` global, so `_tests/route-revision-push.test.ts` drives it.
 * Logs carry outcomes and error codes, never a user id, the route name or the reason.
 */
import { type DriveRpc, singleGateOutcome } from './push-gate.ts';
import {
  CAMPAIGN_OFF_DELIVERY_ERROR,
  campaignSendField,
  type CampaignSkipReason,
  logCampaignSkip,
  type PushCampaignBundle,
  readPushCampaignBundle,
  resolveVariantCopy,
} from './push-campaign.ts';
import { resolveDeeplink } from './notification-deeplink.ts';

/** `push_kind` of the gate (`PUSH_KINDS.route_revision`). */
export const ROUTE_REVISION_PUSH_KIND = 'route_revision';

/** `data.type`: the app names the opening by it, and `route_push_opened` (#1122) reads the same pair. */
export const ROUTE_REVISION_TYPE = {
  approved: 'route_revision_approved',
  rejected: 'route_revision_rejected',
} as const;

/** The four variants of the campaign (`drive.push_campaign_bundle('route_revision')`, epic #1312). */
export type RouteRevisionPiece = 'approved' | 'approved_edit' | 'rejected' | 'rejected_edit';

/** The route name is cut to this many characters, `…` included, before it enters the body. */
export const ROUTE_NAME_MAX = 40;

/** The name as the body shows it: trimmed, and cut at `ROUTE_NAME_MAX` with `…` when longer. */
export function routeNameForPush(name: unknown): string {
  const chars = [...String(name ?? '').trim()];
  if (chars.length <= ROUTE_NAME_MAX) return chars.join('');
  return `${chars.slice(0, ROUTE_NAME_MAX - 1).join('').trimEnd()}…`;
}

/**
 * Approved opens the route with `share=1` (#1220): the app opens the sheet and then the author's art,
 * only when the route is theirs; an app from before #1220 ignores the parameter and opens the sheet.
 * Rejected opens the author's routes, where the reason is (#1124). The Correio row carries the same
 * link in `data.deeplink`, so its tap opens the same thing.
 */
export function routeRevisionDeeplink(decision: 'approved' | 'rejected', routeId: string): string {
  const id = encodeURIComponent(routeId);
  return decision === 'approved' ? `tuggi://route?id=${id}&share=1` : `tuggi://my-routes?route_id=${id}`;
}

/** What the rows say about one decided version. */
export interface RouteRevisionFacts {
  decision: 'approved' | 'rejected';
  /** A version was already on the air before this one was decided. */
  edit: boolean;
  routeId: string;
  routeName: string;
  authorId: string;
  /** `drive.profiles.language` as stored. */
  language: unknown;
}

export function routeRevisionPiece(facts: Pick<RouteRevisionFacts, 'decision' | 'edit'>): RouteRevisionPiece {
  return facts.edit ? `${facts.decision}_edit` : facts.decision;
}

/**
 * The one-person `/send` body, as `firstStorySendBody`, with the campaign's text of the piece and
 * `{{name}}`; or why there is none. On or off is the caller's: the same body is the Correio row of
 * a switched-off campaign (`runRouteRevisionPush`).
 */
export function routeRevisionSendBody(
  facts: RouteRevisionFacts,
  bundle: PushCampaignBundle
): { body: Record<string, unknown> } | { skip: CampaignSkipReason } {
  const resolved = resolveVariantCopy(bundle, routeRevisionPiece(facts), facts.language, {
    name: routeNameForPush(facts.routeName),
  });
  if (!resolved.ok) return { skip: resolved.reason };
  return {
    body: {
      type: 'user',
      userIds: [facts.authorId],
      push_kind: ROUTE_REVISION_PUSH_KIND,
      campaign: campaignSendField(resolved.copy.campaign),
      notification: {
        title: resolved.copy.title,
        body: resolved.copy.body,
        data: { type: ROUTE_REVISION_TYPE[facts.decision], deeplink: routeRevisionDeeplink(facts.decision, facts.routeId) },
      },
      priority: 'high',
      // A phone switched off for the night still gets it in the morning.
      ttl: 86400,
    },
  };
}

type Answer = { data: unknown; error: { code?: string } | null };

/** The slice of a supabase-js query builder this module uses. */
export interface RouteRevisionQuery extends PromiseLike<Answer> {
  select(columns: string): RouteRevisionQuery;
  insert(values: Record<string, unknown>): RouteRevisionQuery;
  eq(column: string, value: unknown): RouteRevisionQuery;
  neq(column: string, value: unknown): RouteRevisionQuery;
  limit(count: number): RouteRevisionQuery;
  maybeSingle(): PromiseLike<Answer>;
}

/** A supabase-js client holding the machine key: these rows are read past RLS. */
export interface RouteRevisionDb {
  schema(name: string): { from(table: string): RouteRevisionQuery };
}

export type RouteRevisionRead =
  | { ok: true; facts: RouteRevisionFacts }
  | { ok: false; reason: 'not_found' | 'not_decided' | 'no_author' | 'read_failed'; code?: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isRevisionId(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

/**
 * Edit or first: a rejected version is an edit when the route has a version on the air (a refusal
 * does not move it); an approved one is an edit when another version of the route was approved
 * before it, because the approval itself has just made this one the version on the air. A route
 * published again is another route (BR-ROTA-006 item 11), so its first approval reads first.
 */
export async function readRouteRevisionFacts(db: RouteRevisionDb, revisionId: string): Promise<RouteRevisionRead> {
  const core = (table: string) => db.schema('core').from(table);
  const failed = (error: { code?: string }): RouteRevisionRead => ({ ok: false, reason: 'read_failed', code: error.code ?? 'unknown' });

  const rev = await core('custom_route_revisions').select('id, route_id, state, name').eq('id', revisionId).maybeSingle();
  if (rev.error) return failed(rev.error);
  const revision = rev.data as { route_id?: string; state?: string; name?: string } | null;
  if (!revision?.route_id) return { ok: false, reason: 'not_found' };
  if (revision.state !== 'approved' && revision.state !== 'rejected') return { ok: false, reason: 'not_decided' };
  const decision = revision.state;

  const route = await core('custom_routes').select('id, owner_user_id, live_revision_id').eq('id', revision.route_id).maybeSingle();
  if (route.error) return failed(route.error);
  const routeRow = route.data as { owner_user_id?: string | null; live_revision_id?: string | null } | null;
  if (!routeRow) return { ok: false, reason: 'not_found' };
  if (!isRevisionId(routeRow.owner_user_id)) return { ok: false, reason: 'no_author' };

  let edit: boolean;
  if (decision === 'rejected') {
    edit = Boolean(routeRow.live_revision_id);
  } else {
    const before = await core('custom_route_revisions')
      .select('id').eq('route_id', revision.route_id).eq('state', 'approved').neq('id', revisionId).limit(1);
    if (before.error) return failed(before.error);
    edit = Array.isArray(before.data) && before.data.length > 0;
  }

  const profile = await db.schema('drive').from('profiles').select('language').eq('id', routeRow.owner_user_id).maybeSingle();
  // No language is English (BR-IDIOMA-001 item 3); a failed read is not a reason to lose the push.
  const language = profile.error ? null : (profile.data as { language?: unknown } | null)?.language ?? null;

  return {
    ok: true,
    facts: { decision, edit, routeId: revision.route_id, routeName: String(revision.name ?? ''), authorId: routeRow.owner_user_id, language },
  };
}

export type RouteRevisionOutcome =
  | 'sent'
  | 'denied'
  | 'not_delivered'
  | 'failed'
  | 'not_found'
  | 'not_decided'
  | 'no_author'
  | 'read_failed'
  /** The campaign is off and the Correio row could not be written either. */
  | 'inbox_failed'
  | CampaignSkipReason;

export interface RouteRevisionDeps {
  db: RouteRevisionDb;
  /** A client pinned to the `drive` schema, for `drive.push_campaign_bundle`. */
  drive: DriveRpc;
  /** `createPushSender(...).send`, or a stand-in in the tests. */
  send: (body: Record<string, unknown>) => Promise<{ status: number; body: unknown }>;
  log: (line: string) => void;
}

/**
 * The Correio row of a decision whose campaign is off: what `send` writes before the gate (type,
 * title, body, `data` and `deeplink` of the push), marked as a push that did not leave. Never throws.
 * Shared with the decision of a POI suggestion (`poi-suggestion-push.ts`, #1336); `tag` names the
 * sender in the log.
 */
export async function writeCampaignOffRow(
  db: RouteRevisionDb,
  authorId: string,
  body: Record<string, unknown>,
  log: (line: string) => void,
  tag = 'route-revision-push'
): Promise<boolean> {
  const notification = body.notification as { title: string; body: string; data: Record<string, string> };
  try {
    const { error } = await db.schema('drive').from('user_notifications').insert({
      user_id: authorId,
      type: notification.data.type,
      title: notification.title,
      body: notification.body,
      data: notification.data,
      deeplink: resolveDeeplink(notification.data),
      delivery_failed_at: new Date().toISOString(),
      delivery_error: CAMPAIGN_OFF_DELIVERY_ERROR,
    });
    if (error) log(`[${tag}] inbox failed: code=${error.code ?? 'unknown'}`);
    else log(`[${tag}] row written, push campaign_off`);
    return !error;
  } catch (error) {
    log(`[${tag}] inbox failed: threw=${(error as Error)?.name ?? 'Error'}`);
    return false;
  }
}

/**
 * Sends one decision push to one person and reads what the gate said. Never throws. Shared with the
 * decision of a POI suggestion (#1336).
 */
export async function sendDecisionPush(
  send: RouteRevisionDeps['send'],
  body: Record<string, unknown>,
  log: (line: string) => void,
  tag: string
): Promise<'sent' | 'denied' | 'not_delivered' | 'failed'> {
  try {
    const answer = await send(body);
    const gate = singleGateOutcome(answer.body);
    if (answer.status >= 200 && answer.status < 300 && (gate === 'sent' || gate === 'denied' || gate === 'not_delivered')) {
      return gate;
    }
    log(`[${tag}] send failed: status=${answer.status} gate=${gate ?? 'none'}`);
  } catch (error) {
    log(`[${tag}] send failed: ${(error as Error)?.name ?? 'Error'}`);
  }
  return 'failed';
}

/** Reads the decided version and sends the one push to its author. Never throws. */
export async function runRouteRevisionPush(deps: RouteRevisionDeps, revisionId: string): Promise<RouteRevisionOutcome> {
  let read: RouteRevisionRead;
  try {
    read = await readRouteRevisionFacts(deps.db, revisionId);
  } catch (error) {
    deps.log(`[route-revision-push] read threw: ${(error as Error)?.name ?? 'Error'}`);
    return 'read_failed';
  }
  if (!read.ok) {
    deps.log(`[route-revision-push] not sent: ${read.reason}${read.code ? ` code=${read.code}` : ''}`);
    return read.reason;
  }

  // Epic #1312: unreadable or without the text of the piece, nothing is written. Switched off, the
  // row is written and the push is not (12.j, 3.o.6).
  const campaign = await readPushCampaignBundle(deps.drive, ROUTE_REVISION_PUSH_KIND);
  if (!campaign.ok) {
    deps.log(`[push-campaign] ${ROUTE_REVISION_PUSH_KIND} not sent: ${campaign.reason}${campaign.code ? ` code=${campaign.code}` : ''}`);
    return campaign.reason;
  }
  const built = routeRevisionSendBody(read.facts, campaign.bundle);
  if ('skip' in built) {
    logCampaignSkip(deps.log, ROUTE_REVISION_PUSH_KIND, built.skip);
    return built.skip;
  }
  if (!campaign.bundle.isActive) {
    logCampaignSkip(deps.log, ROUTE_REVISION_PUSH_KIND, 'campaign_off');
    const written = await writeCampaignOffRow(deps.db, read.facts.authorId, built.body, deps.log);
    return written ? 'campaign_off' : 'inbox_failed';
  }

  const outcome = await sendDecisionPush(deps.send, built.body, deps.log, 'route-revision-push');
  deps.log(`[route-revision-push] ${read.facts.decision}${read.facts.edit ? '_edit' : ''}: ${outcome}`);
  return outcome;
}
