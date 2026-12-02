/**
 * The one gate of every push to a tourist: BR-COMUNICACAO-019 items 2, 5 and 9 (#955; no cap since
 * epic #1312, operator 2026-11-27).
 *
 * The decision itself is SQL and belongs to `data`: `drive.push_allowed` applies the consent
 * (`push_notifications_enabled` and `push_denied`) and, for a push the person did not ask for, the
 * quiet hours from 22h to 8h in the person's time zone; `drive.user_active_within_days` says
 * whether the person is using the app (item 2), with the window of
 * `drive.unrequested_push_policy()`. There is no cap: the operator answers for the volume of each
 * push campaign (`drive.push_campaigns`). "Using the app" is not a cap, it is who the push is for
 * (items 3.e, 3.j, 3.p, 3.q), and a campaign born unedited sends as before (12.h). This module is
 * the single place on the Edge side that asks, sends only on a yes, and records after the provider
 * accepted it: the send of a campaign in `drive.push_campaign_sends` (`drive.record_campaign_send`)
 * and, for the podium, the line of `drive.push_send_log` (`drive.record_push_sent`).
 *
 * Every push of both repositories reaches FCM through `firebase-push-notification`, which is why
 * the gate is called there and nowhere else: the senders of this repo and `referral-activation-push`
 * / `weekly-result-push` (tuggi-drive-v2, `_shared/user-push.ts`) only declare the `push_kind` and
 * the campaign. A second record in a caller would count the same push twice.
 *
 * Pure: no remote import and no `Deno` global, so `tests/api/push-gate.test.ts` executes it.
 */

/**
 * Every kind of push the gate knows. `p_kind` of the SQL must match `^[a-z0-9_]{1,64}$`.
 * The drive repo declares the ones it sends in `_shared/user-push.ts`; a new kind is born here.
 */
export type PushKind =
  | 'ranking_streak_at_risk'
  | 'referral_hours_credited'
  | 'ranking_rank_at_risk'
  | 'ranking_rank_drop'
  | 'weekly_podium'
  | 'cms_broadcast'
  | 'cms_direct'
  | 'cms_campaign'
  | 'weekly_thursday_local'
  | 'weekly_saturday_local'
  | 'weekly_first_sunday_local'
  | 'daily_summary'
  | 'first_story'
  | 'route_revision'
  | 'poi_suggestion'
  | 'account_welcome'
  | 'caravan_joined'
  | 'hours_gifted'
  | 'hours_expiring'
  | 'trip_reminder'
  | 'partner_message';

export interface PushKindPolicy {
  /**
   * The person asked for it, or it follows an act of theirs at that instant, so the quiet hours of
   * item 5 do not hold it: `drive.push_allowed` answers consent only (never outside consent).
   */
  requested: boolean;
  /**
   * BR-COMUNICACAO-019 item 2, 3.e, 3.j, 3.p and 3.q: push only for someone who opened the app or
   * had the guide on lately (`drive.user_active_within_days`). The audience of the push, not a cap.
   * Absent reads `false`. Ignored for a requested kind, which none of these is.
   */
  requiresActive?: true;
  /**
   * The send is written to `drive.push_send_log` (`drive.record_push_sent`) after the provider
   * accepted it. Only the podium: `drive.get_morning_push_candidates` reads its `weekly_podium`
   * rows so that the podium replaces the summary of 8h on Monday, never both (3.j.2). No other kind
   * is read from that log since the cap left (db-tuggiApp `20261127180000`). Absent reads `false`.
   */
  sendLog?: true;
  /**
   * The Correio row is written before the gate asks, so it exists with push on or off; the push
   * itself still needs the gate's yes (`push-send.ts`, `gatedSendToUsers`). `route_revision`
   * (#1123, operator 2026-11-08) and `account_welcome` (#1182, item 3.r.4, whose sender writes the
   * row itself and hands its id over). Absent reads `false`: every other kind writes the row after
   * the yes, because its inbox mirrors the pushes that left.
   */
  inboxAlways?: true;
}

export const PUSH_KINDS: Readonly<Record<PushKind, PushKindPolicy>> = {
  // Senders: `daily-gamification-orchestrator` (the three ranking pieces and the summary of
  // yesterday), `first-story-push`, `weekly-local-push` (the weekly pieces and `cms_campaign`),
  // `tourist-lifecycle-email/eve` (`hours_expiring`), and tuggi-drive-v2 `referral-activation-push`
  // (referral hours, gift, caravan) and `weekly-result-push` (podium). All inside the quiet hours.
  // Ranking and podium (3.j), referral hours (3.e), caravan (3.p) and gift (3.q): only for whoever
  // is using the app (item 2), as before epic #1312.
  ranking_streak_at_risk: { requested: false, requiresActive: true },
  referral_hours_credited: { requested: false, requiresActive: true },
  hours_gifted: { requested: false, requiresActive: true },
  ranking_rank_at_risk: { requested: false, requiresActive: true },
  ranking_rank_drop: { requested: false, requiresActive: true },
  weekly_podium: { requested: false, requiresActive: true, sendLog: true },
  caravan_joined: { requested: false, requiresActive: true },
  cms_broadcast: { requested: false },
  // Operator, 2026-11-24: a push typed in the CMS for named people is sent by hand, so it leaves
  // the quiet hours like a requested push. Consent still applies.
  cms_direct: { requested: true },
  // Epic #1312: a fixed-text campaign the operator created in the CMS, paged by
  // `drive.claim_campaign_push` at its local day and hour (8h to 21h), so inside the quiet hours.
  cms_campaign: { requested: false },
  weekly_thursday_local: { requested: false },
  weekly_saturday_local: { requested: false },
  weekly_first_sunday_local: { requested: false },
  daily_summary: { requested: false },
  first_story: { requested: false },
  // BR-ROTA-006 item 3 (#1120), BR-COMUNICACAO-019 item 3.o: the answer to a version the author
  // sent, once per decision, a push the person asked for: no quiet hours, consent only. Sender:
  // `firebase-push-notification/route-revision`. The Correio row is written with push on or off.
  route_revision: { requested: true, inboxAlways: true },
  // BR-ROTA-010 item 6 (#1336), BR-COMUNICACAO-019 3.o.7: the answer to a suggestion the author
  // sent for a POI, as the route version above. Sender: `firebase-push-notification/poi-suggestion`.
  poi_suggestion: { requested: true, inboxAlways: true },
  // Item 3.r (#1182): the founder's welcome, once in a life, a push the person asked for, as 3.o.
  // Sender: `firebase-push-notification/account-welcome`, which writes the row before the gate.
  account_welcome: { requested: true, inboxAlways: true },
  hours_expiring: { requested: false },
  // Item 3.s (#1231): the trip reminder the person asked for when giving the date. Sender:
  // `trip-reminder`.
  trip_reminder: { requested: true },
  // BR-COMUNICACAO-026 item 4.d (#1264): its own window in the person's zone and the yes of
  // BR-B2B-072 are applied by `drive.claim_partner_message_recipients`. Sender: `partner-message-send`.
  partner_message: { requested: false },
};

/** `null` for anything that is not a known kind: an unknown kind is refused, never defaulted. */
export function parsePushKind(value: unknown): PushKind | null {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(PUSH_KINDS, value)
    ? (value as PushKind)
    : null;
}

/** The slice of a supabase-js client already pinned to `.schema('drive')` that the gate uses. */
export interface DriveRpc {
  rpc(
    fn: string,
    args?: Record<string, unknown>
  ): PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>;
}

/**
 * `PGRST202`: PostgREST has no such function in its schema cache. `42883`: undefined function.
 * Both mean the migration is not applied yet (PostgREST error reference).
 */
export function isMissingFunction(error: { code?: string } | null | undefined): boolean {
  return error?.code === 'PGRST202' || error?.code === '42883';
}

/**
 * `active_window_days` of `drive.unrequested_push_policy()`, read once per run. `null` when it
 * cannot be read: then nobody passes the "using the app" test, because unknown is not active.
 * Read by the sender for a kind with `requiresActive`, and by the daily orchestrator to choose the
 * channel of a ranking piece, push for whoever uses the app, e-mail for the rest (BR-COMUNICACAO-017).
 */
export async function readActiveWindowDays(client: DriveRpc): Promise<number | null> {
  const { data, error } = await client.rpc('unrequested_push_policy');
  if (error) return null;
  const row = Array.isArray(data) ? data[0] : data;
  const days = Number((row as { active_window_days?: unknown } | null)?.active_window_days);
  return Number.isInteger(days) && days >= 1 ? days : null;
}

/** BR-COMUNICACAO-019 item 2 for one person. `null` = not measured (any error), never "inactive". */
export async function readUserActive(client: DriveRpc, userId: string, days: number): Promise<boolean | null> {
  const { data, error } = await client.rpc('user_active_within_days', { p_user_id: userId, p_days: days });
  return error ? null : data === true;
}

export interface PushGateRequest {
  userId: string;
  kind: PushKind;
  requested: boolean;
  /** `PushKindPolicy.requiresActive`. Absent reads `false`. */
  requiresActive?: boolean;
  /** `readActiveWindowDays` of the run; `null` or absent fails a `requiresActive` kind as `gate_error`. */
  activeWindowDays?: number | null;
  /** `PushKindPolicy.sendLog`. Absent reads `false`. */
  sendLog?: boolean;
}

export function pushGateRequest(userId: string, kind: PushKind, activeWindowDays: number | null = null): PushGateRequest {
  const { requested, requiresActive, sendLog } = PUSH_KINDS[kind];
  return { userId, kind, requested, requiresActive: requiresActive === true, activeWindowDays, sendLog: sendLog === true };
}

/**
 * The campaign a push belongs to, for `drive.record_campaign_send` (epic #1312): the régua
 * (`drive.push_campaigns.id`), the variant whose text left and the language it left in.
 */
export interface PushCampaignSend {
  campaignId: string;
  variant: string;
  language: string;
}

const CAMPAIGN_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CAMPAIGN_KEY_RE = /^[a-z0-9_]{1,64}$/;
const CAMPAIGN_LANGS = new Set(['pt', 'en', 'es', 'fr', 'it', 'de']);

/**
 * The `campaign` field of a `/send` body, `{ campaign_id, variant, language }` (the tuggi-drive-v2
 * senders send the same, `_shared/user-push.ts`); `null` when it is not exactly
 * that shape. Nothing else of the body reaches the record.
 */
export function parsePushCampaign(value: unknown): PushCampaignSend | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { campaign_id: id, variant, language } = value as Record<string, unknown>;
  if (typeof id !== 'string' || !CAMPAIGN_ID_RE.test(id)) return null;
  if (typeof variant !== 'string' || !CAMPAIGN_KEY_RE.test(variant)) return null;
  if (typeof language !== 'string' || !CAMPAIGN_LANGS.has(language)) return null;
  return { campaignId: id, variant, language };
}

/**
 * What happened to one push. Counted in the logs and in the response, never with the user id.
 *
 * - `sent`: the provider accepted it.
 * - `not_delivered`: the gate said yes and the provider took nothing (no device, every token refused).
 * - `denied`: `push_allowed` said no: consent off, or the quiet hours for a push nobody asked for.
 *   The SQL answers a boolean, so which of the two is not known here.
 * - `inactive`: a kind that needs "using the app" (item 2) and the person is not.
 * - `gate_missing`: the SQL function does not exist yet. An unrequested push is NOT sent.
 * - `gate_error`: the gate could not answer. Nothing is sent: unknown is not a yes.
 * - `failed`: the delivery threw.
 */
export type PushGateOutcome =
  | 'sent'
  | 'not_delivered'
  | 'denied'
  | 'inactive'
  | 'gate_missing'
  | 'gate_error'
  | 'failed';

export const PUSH_GATE_OUTCOMES: readonly PushGateOutcome[] = [
  'sent',
  'not_delivered',
  'denied',
  'inactive',
  'gate_missing',
  'gate_error',
  'failed',
];

export interface PushGateResult {
  outcome: PushGateOutcome;
  /**
   * `drive.record_campaign_send` succeeded for a sent push of a campaign. `false` on a sent push
   * means the campaign report and its limit per person did not see it. `null` when the push
   * carries no campaign or did not leave: there is nothing to record.
   */
  campaignRecorded: boolean | null;
  /**
   * `drive.record_push_sent` succeeded for a sent push of a `sendLog` kind. `false` on a sent podium
   * means the morning summary does not see it and may also leave (3.j.2). `null` for any other kind
   * or a push that did not leave.
   */
  sendLogged: boolean | null;
}

/**
 * Asks, sends on a yes, records after the provider accepted. `deliver` resolves `true` when the
 * provider accepted the push for at least one device of this person.
 *
 * A requested push survives a missing gate (the migration ships before the functions, but the
 * order can slip): the person asked for it. An unrequested one does not.
 */
export async function sendThroughPushGate(
  client: DriveRpc,
  request: PushGateRequest,
  deliver: () => Promise<boolean>,
  campaign: PushCampaignSend | null = null
): Promise<PushGateResult> {
  const held = (outcome: PushGateOutcome): PushGateResult => ({ outcome, campaignRecorded: null, sendLogged: null });
  const args = { p_user_id: request.userId, p_kind: request.kind, p_requested: request.requested };

  if (request.requiresActive === true && !request.requested) {
    const days = request.activeWindowDays ?? null;
    if (days === null) return held('gate_error');
    const { data, error } = await client.rpc('user_active_within_days', { p_user_id: request.userId, p_days: days });
    if (error) return held(isMissingFunction(error) ? 'gate_missing' : 'gate_error');
    if (data !== true) return held('inactive');
  }

  const { data: allowed, error: gateError } = await client.rpc('push_allowed', args);
  const gateMissing = isMissingFunction(gateError);
  if (gateError && !(gateMissing && request.requested)) return held(gateMissing ? 'gate_missing' : 'gate_error');
  if (!gateError && allowed !== true) return held('denied');

  let accepted: boolean;
  try {
    accepted = await deliver();
  } catch {
    return held('failed');
  }
  if (!accepted) return held('not_delivered');

  let campaignRecorded: boolean | null = null;
  if (campaign) {
    const { error: recordError } = await client.rpc('record_campaign_send', {
      p_campaign_id: campaign.campaignId,
      p_user_id: request.userId,
      p_variant: campaign.variant,
      p_language: campaign.language,
    });
    campaignRecorded = !recordError;
  }
  let sendLogged: boolean | null = null;
  if (request.sendLog === true) {
    const { error: logError } = await client.rpc('record_push_sent', args);
    sendLogged = !logError;
  }
  return { outcome: 'sent', campaignRecorded, sendLogged };
}

/**
 * The outcome of a one-person `/send`, read from its `gate` tally. `null` when the answer carries
 * no tally (a `firebase-push-notification` deployed before #955) or names nobody.
 */
export function singleGateOutcome(body: unknown): PushGateOutcome | null {
  const gate = (body as { gate?: Record<string, unknown> } | null)?.gate;
  if (!gate || typeof gate !== 'object') return null;
  for (const outcome of PUSH_GATE_OUTCOMES) {
    if (Number(gate[outcome]) > 0) return outcome;
  }
  return null;
}

/** A zeroed tally, one key per outcome, for logs and responses. */
export function emptyGateTally(): Record<PushGateOutcome, number> {
  return Object.fromEntries(PUSH_GATE_OUTCOMES.map((o) => [o, 0])) as Record<PushGateOutcome, number>;
}
