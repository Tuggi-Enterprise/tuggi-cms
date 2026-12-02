/**
 * The founder's welcome when a permanent account is born or a guest converts: BR-COMUNICACAO-019
 * item 3.r (#1182). Contract: `docs/contracts/notificacoes.md` §18.
 *
 * The database decides when (a trigger on `auth.users`, owned by `data`) and posts
 * `{ "user_id": "<uuid>" }` to `firebase-push-notification/account-welcome` with the machine key.
 * That path calls `runAccountWelcomePush`, which:
 *
 * 1. writes the Correio row first, with push on or off (3.r.4). A plain insert: the unique partial
 *    index `drive.user_notifications (user_id) where type = 'account_welcome'` is the once-in-a-life
 *    guard (3.r.2), and PostgREST cannot name a partial index in `on conflict`, so `23505` reads
 *    "already welcomed" and nothing is pushed;
 * 2. pushes through the one sender (`send`, item 9) with the id of that row, so push and row stay
 *    one message: consent only, outside the quiet hours (3.r.5). The two texts are the campaign's.
 *
 * The campaign switched off takes only the push (12.j): the row is still written, with the `inbox`
 * text, and marked `CAMPAIGN_OFF` in `delivery_failed_at`/`delivery_error`, as a row whose push the
 * gate refused is marked `PUSH_NOT_ALLOWED`. Turning it on later sends no late push (3.r.4).
 *
 * The push carries no `data.deeplink`: the app opens the Correio, where the letter is. The row
 * carries `tuggi://map`, which the reading screen shows as its button (3.r.7).
 *
 * A failed push keeps the row (3.r.6): `send` marks it in `delivery_failed_at`/`delivery_error`
 * and writes `marketing.notification_logs`. Never throws. Logs carry outcomes and error codes,
 * never the user id.
 *
 * Pure: no remote import and no `Deno` global, so `_tests/account-welcome-push.test.ts` drives it.
 */
import { type DriveRpc, singleGateOutcome } from './push-gate.ts';
import {
  CAMPAIGN_OFF_DELIVERY_ERROR,
  type CampaignCopy,
  campaignSendField,
  type CampaignSkipReason,
  logCampaignSkip,
  readPushCampaignBundle,
  resolveCampaignCopy,
  resolveVariantCopy,
} from './push-campaign.ts';

/** `push_kind` of the gate and `type` of the row and of `data.type` (BR-COMUNICACAO-016). */
export const ACCOUNT_WELCOME_KIND = 'account_welcome';

/** The row's button: the map, free in every tier (BR-MONETIZACAO-056). */
export const ACCOUNT_WELCOME_INBOX_DEEPLINK = 'tuggi://map';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

type Answer = { data: unknown; error: { code?: string } | null };

/** The slice of a supabase-js query builder this module uses. */
export interface AccountWelcomeQuery extends PromiseLike<Answer> {
  select(columns: string): AccountWelcomeQuery;
  insert(values: Record<string, unknown>): AccountWelcomeQuery;
  eq(column: string, value: unknown): AccountWelcomeQuery;
  maybeSingle(): PromiseLike<Answer>;
  single(): PromiseLike<Answer>;
}

/** A supabase-js client holding the machine key: the row is written past RLS. */
export interface AccountWelcomeDb {
  schema(name: string): { from(table: string): AccountWelcomeQuery };
}

export interface AccountWelcomeDeps {
  db: AccountWelcomeDb;
  /** A client pinned to the `drive` schema, for `drive.push_campaign_bundle`. */
  drive: DriveRpc;
  /** `createPushSender(...).send` with the row handed over, or a stand-in in the tests. */
  send: (body: Record<string, unknown>, internal: { inboxRowId: string }) => Promise<{ status: number; body: unknown }>;
  log: (line: string) => void;
}

/**
 * - `sent`, `denied`, `not_delivered`, `failed`: the row was written; what happened to the push.
 * - `campaign_off`: the row was written; the campaign is off, so no push.
 * - `already_welcomed`: the row existed (`23505`); nothing written, nothing pushed.
 * - `no_user`: no such person (`23503`, the row's foreign key).
 * - `inbox_failed`: the row could not be written; nothing pushed, so a push never stands alone.
 */
export type AccountWelcomeOutcome =
  | 'sent'
  | 'denied'
  | 'not_delivered'
  | 'failed'
  | 'already_welcomed'
  | 'no_user'
  | 'inbox_failed'
  | CampaignSkipReason;

/**
 * The two variants of the campaign (`drive.push_campaign_bundle('account_welcome')`, epic #1312,
 * item 3.r.7): `push` says a message is waiting, `inbox` is the letter of the Correio row, with
 * paragraphs (`\n`, blank line `\n\n`). One message, two texts.
 */
export const ACCOUNT_WELCOME_VARIANTS = { push: 'push', inbox: 'inbox' } as const;

/** `drive.profiles.language` as stored, or `null` when it cannot be read: the fallback then decides. */
export async function readWelcomeLanguage(db: AccountWelcomeDb, userId: string): Promise<string | null> {
  try {
    const { data, error } = await db.schema('drive').from('profiles').select('language').eq('id', userId).maybeSingle();
    const language = error ? null : (data as { language?: unknown } | null)?.language;
    return typeof language === 'string' ? language : null;
  } catch {
    return null;
  }
}

/** The one-person `/send` body. No `deeplink` in `data`: the tap opens the Correio. */
export function accountWelcomeSendBody(userId: string, push: CampaignCopy): Record<string, unknown> {
  return {
    type: 'user',
    userIds: [userId],
    push_kind: ACCOUNT_WELCOME_KIND,
    campaign: campaignSendField(push.campaign),
    notification: { title: push.title, body: push.body, data: { type: ACCOUNT_WELCOME_KIND } },
    priority: 'high',
    // A phone switched off for the night still gets it in the morning.
    ttl: 86400,
  };
}

/** Writes the row once in a life and pushes the welcome. Never throws. */
export async function runAccountWelcomePush(deps: AccountWelcomeDeps, userId: string): Promise<AccountWelcomeOutcome> {
  // Epic #1312: unreadable, or without the letter of the row, nothing is written, so a later welcome
  // is not refused by a row that carried nothing. Switched off, the row is still written (12.j).
  const read = await readPushCampaignBundle(deps.drive, ACCOUNT_WELCOME_KIND);
  if (!read.ok) {
    deps.log(`[push-campaign] ${ACCOUNT_WELCOME_KIND} not sent: ${read.reason}${read.code ? ` code=${read.code}` : ''}`);
    return read.reason;
  }
  const off = !read.bundle.isActive;
  const language = await readWelcomeLanguage(deps.db, userId);
  const inboxCopy = resolveVariantCopy(read.bundle, ACCOUNT_WELCOME_VARIANTS.inbox, language);
  if (!inboxCopy.ok) {
    logCampaignSkip(deps.log, ACCOUNT_WELCOME_KIND, inboxCopy.reason);
    return inboxCopy.reason;
  }
  let push: CampaignCopy | null = null;
  if (!off) {
    const resolved = resolveCampaignCopy(read.bundle, ACCOUNT_WELCOME_VARIANTS.push, language);
    if (!resolved.ok) {
      logCampaignSkip(deps.log, ACCOUNT_WELCOME_KIND, resolved.reason);
      return resolved.reason;
    }
    push = resolved.copy;
  }
  const inbox = inboxCopy.copy;
  const lang = inbox.campaign.language;

  let rowId: string;
  try {
    const { data, error } = await deps.db
      .schema('drive')
      .from('user_notifications')
      .insert({
        user_id: userId,
        type: ACCOUNT_WELCOME_KIND,
        title: inbox.title,
        body: inbox.body,
        data: { type: ACCOUNT_WELCOME_KIND },
        deeplink: ACCOUNT_WELCOME_INBOX_DEEPLINK,
        ...(off ? { delivery_failed_at: new Date().toISOString(), delivery_error: CAMPAIGN_OFF_DELIVERY_ERROR } : {}),
      })
      .select('id')
      .single();
    if (error) {
      if (error.code === '23505') {
        deps.log('[account-welcome] not sent: already_welcomed');
        return 'already_welcomed';
      }
      if (error.code === '23503') {
        deps.log('[account-welcome] not sent: no_user');
        return 'no_user';
      }
      deps.log(`[account-welcome] not sent: inbox_failed code=${error.code ?? 'unknown'}`);
      return 'inbox_failed';
    }
    const id = (data as { id?: unknown } | null)?.id;
    if (!isUuid(id)) {
      deps.log('[account-welcome] not sent: inbox_failed code=no_id');
      return 'inbox_failed';
    }
    rowId = id;
  } catch (error) {
    deps.log(`[account-welcome] not sent: inbox_failed threw=${(error as Error)?.name ?? 'Error'}`);
    return 'inbox_failed';
  }

  if (!push) {
    logCampaignSkip(deps.log, ACCOUNT_WELCOME_KIND, 'campaign_off');
    deps.log(`[account-welcome] ${lang}: row written, push campaign_off`);
    return 'campaign_off';
  }

  let outcome: AccountWelcomeOutcome;
  try {
    const { status, body } = await deps.send(accountWelcomeSendBody(userId, push), { inboxRowId: rowId });
    const gate = singleGateOutcome(body);
    if (status < 200 || status >= 300) outcome = 'failed';
    else if (gate === 'sent') outcome = 'sent';
    else if (gate === 'denied') outcome = 'denied';
    else if (gate === 'not_delivered') outcome = 'not_delivered';
    else outcome = 'failed';
    if (outcome === 'failed') deps.log(`[account-welcome] push failed: status=${status} gate=${gate ?? 'none'}`);
  } catch (error) {
    deps.log(`[account-welcome] push failed: ${(error as Error)?.name ?? 'Error'}`);
    outcome = 'failed';
  }
  deps.log(`[account-welcome] ${lang}: row written, push ${outcome}`);
  return outcome;
}
