/**
 * The text of every automatic push, read from the campaign model (epic #1312, card #1316).
 *
 * The operator edits each push campaign in the CMS: on or off, the variants and their texts per
 * language. The database answers one campaign as a bundle, `drive.push_campaign_bundle(p_push_kind)`;
 * a sender reads it once per run and builds each person's push from it. No text of a push lives in
 * code any more: a variant or a language the bundle does not have is a push that does not leave.
 *
 *   bundle = { campaign_id, is_active, module, variant_order, audience,
 *              texts: { <variant>: { <language>: { other: {title, body}, one?: {title, body} } } } }
 *
 * - `is_active = false`: the sender sends no push (`campaign_off`). The gate does not know campaigns.
 *   Switching a campaign off takes only the push (12.j): the Correio row a rule writes always
 *   (`account_welcome` 3.r.4, `route_revision` 3.o.6) is still written, with the campaign's text
 *   (`resolveVariantCopy`), and marked `CAMPAIGN_OFF`.
 * - Language: the person's, else English, else Portuguese (`campaignLanguages`). None: `no_text`.
 * - Variables: `{{name}}`, and nothing else. A variable the sender does not supply, or supplies empty,
 *   is `missing_variable`: the push does not leave rather than show a hole.
 * - Singular and plural: where the sender counts something, `one` is read when that count is 1 and
 *   exists, `other` in every other case. Title and body may follow different counts.
 *
 * Skips are logged by kind and reason, never with a user id, token or e-mail.
 *
 * Pure: no remote import and no `Deno` global, so the Deno tests and `tests/api` load it.
 */
import type { DriveRpc, PushCampaignSend } from './push-gate.ts';
import { normalizeCopyLang, type RankingCopyLang } from './ranking-comm-i18n.ts';

export type CampaignLanguage = RankingCopyLang;

export interface CampaignText {
  title: string;
  body: string;
}

/** The two CLDR categories the counts reach. `other` always exists; `one` only where there is a count. */
export interface CampaignForms {
  other?: CampaignText;
  one?: CampaignText;
}

export interface PushCampaignBundle {
  campaignId: string;
  pushKind: string;
  isActive: boolean;
  module: string;
  variantOrder: string[];
  texts: Record<string, Partial<Record<string, CampaignForms>>>;
}

export type CampaignSkipReason =
  | 'campaign_off'
  | 'unknown_kind'
  | 'bundle_unreadable'
  | 'no_text'
  | 'missing_variable';

export type BundleRead = { ok: true; bundle: PushCampaignBundle } | { ok: false; reason: CampaignSkipReason; code?: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function readText(value: unknown): CampaignText | undefined {
  if (!isObject(value)) return undefined;
  const { title, body } = value;
  return typeof title === 'string' && typeof body === 'string' ? { title, body } : undefined;
}

/** The bundle as the database answers it, or `null` when it is not that shape. */
export function parsePushCampaignBundle(pushKind: string, raw: unknown): PushCampaignBundle | null {
  if (!isObject(raw)) return null;
  const { campaign_id, is_active, module, variant_order, texts } = raw;
  if (typeof campaign_id !== 'string' || !UUID_RE.test(campaign_id) || typeof is_active !== 'boolean') return null;
  const parsed: PushCampaignBundle['texts'] = {};
  for (const [variant, byLanguage] of Object.entries(isObject(texts) ? texts : {})) {
    if (!isObject(byLanguage)) continue;
    const languages: Partial<Record<string, CampaignForms>> = {};
    for (const [language, forms] of Object.entries(byLanguage)) {
      if (!isObject(forms)) continue;
      languages[language] = { other: readText(forms.other), one: readText(forms.one) };
    }
    parsed[variant] = languages;
  }
  return {
    campaignId: campaign_id,
    pushKind,
    isActive: is_active,
    module: typeof module === 'string' ? module : '',
    variantOrder: Array.isArray(variant_order) ? variant_order.filter((v): v is string => typeof v === 'string') : [],
    texts: parsed,
  };
}

/**
 * One call of `drive.push_campaign_bundle` for a kind. `unknown_kind` when the database answers
 * `null` (no campaign of that kind), `bundle_unreadable` on an error or a shape it does not know.
 */
export async function readPushCampaignBundle(drive: DriveRpc, pushKind: string): Promise<BundleRead> {
  let answer: { data: unknown; error: { code?: string } | null };
  try {
    answer = await drive.rpc('push_campaign_bundle', { p_push_kind: pushKind });
  } catch (error) {
    return { ok: false, reason: 'bundle_unreadable', code: (error as Error)?.name ?? 'Error' };
  }
  if (answer.error) return { ok: false, reason: 'bundle_unreadable', code: answer.error.code ?? 'unknown' };
  if (answer.data === null || answer.data === undefined) return { ok: false, reason: 'unknown_kind' };
  const bundle = parsePushCampaignBundle(pushKind, answer.data);
  return bundle ? { ok: true, bundle } : { ok: false, reason: 'bundle_unreadable', code: 'shape' };
}

/**
 * The bundle a run may send with, or the reason it may not: unreadable, unknown, or switched off.
 * Logs the reason by kind, once.
 */
export async function readActiveCampaign(
  drive: DriveRpc,
  pushKind: string,
  log: (line: string) => void
): Promise<BundleRead> {
  const read = await readPushCampaignBundle(drive, pushKind);
  if (!read.ok) {
    log(`[push-campaign] ${pushKind} not sent: ${read.reason}${read.code ? ` code=${read.code}` : ''}`);
    return read;
  }
  if (!read.bundle.isActive) {
    log(`[push-campaign] ${pushKind} not sent: campaign_off`);
    return { ok: false, reason: 'campaign_off' };
  }
  return read;
}

/** The person's language, then English, then Portuguese, without repeats. */
export function campaignLanguages(personLanguage: unknown): CampaignLanguage[] {
  const raw = typeof personLanguage === 'string' ? personLanguage : '';
  const own = raw.trim() === '' ? null : normalizeCopyLang(raw);
  return [...new Set<CampaignLanguage>([...(own ? [own] : []), 'en', 'pt'])];
}

function usable(text: CampaignText | undefined): text is CampaignText {
  return !!text && text.title.trim() !== '' && text.body.trim() !== '';
}

/**
 * The language a variant will leave in for this person, or `null` when it has text in none of
 * `campaignLanguages`. A sender that formats a variable by language (an ordinal, a month, a date)
 * formats it in this one, so the number and the sentence agree.
 */
export function pickCampaignLanguage(
  bundle: PushCampaignBundle,
  variant: string,
  personLanguage: unknown
): CampaignLanguage | null {
  const byLanguage = bundle.texts[variant];
  if (!byLanguage) return null;
  return campaignLanguages(personLanguage).find((language) => usable(byLanguage[language]?.other)) ?? null;
}

const PLACEHOLDER = /\{\{\s*([a-z_]+)\s*\}\}/g;

/** `{{name}}` replaced from `vars`; `null` when a name is absent or empty in `vars`. */
export function fillCampaignText(text: string, vars: Readonly<Record<string, string | number>>): string | null {
  let missing = false;
  const filled = text.replace(PLACEHOLDER, (_match, name: string) => {
    const value = vars[name];
    if (value === undefined || value === null || String(value) === '') {
      missing = true;
      return '';
    }
    return String(value);
  });
  return missing ? null : filled;
}

/** The variables a text names, for the CMS and the tests. */
export function campaignTextVariables(text: string): string[] {
  return [...new Set([...text.matchAll(PLACEHOLDER)].map((m) => m[1]))];
}

export interface CampaignCopy {
  title: string;
  body: string;
  /** What `/send` carries as `campaign`, for `drive.record_campaign_send`. */
  campaign: PushCampaignSend;
}

export type CampaignCopyResult = { ok: true; copy: CampaignCopy } | { ok: false; reason: CampaignSkipReason };

export interface CampaignCounts {
  /** The count the title speaks of; `one` when it is 1. */
  title?: number;
  /** The count the body speaks of; `one` when it is 1. Absent reads the title's. */
  body?: number;
}

/**
 * One person's push of one variant: the first language of `campaignLanguages` whose `other` has
 * title and body, the form each count calls for, the variables filled. `campaign_off` when the
 * campaign is switched off.
 */
export function resolveCampaignCopy(
  bundle: PushCampaignBundle,
  variant: string,
  personLanguage: unknown,
  vars: Readonly<Record<string, string | number>> = {},
  counts: CampaignCounts = {}
): CampaignCopyResult {
  if (!bundle.isActive) return { ok: false, reason: 'campaign_off' };
  return resolveVariantCopy(bundle, variant, personLanguage, vars, counts);
}

/**
 * The same text whether the campaign is on or off: only for the Correio row that a rule writes with
 * push or without (12.j). Every push asks `resolveCampaignCopy`.
 */
export function resolveVariantCopy(
  bundle: PushCampaignBundle,
  variant: string,
  personLanguage: unknown,
  vars: Readonly<Record<string, string | number>> = {},
  counts: CampaignCounts = {}
): CampaignCopyResult {
  const language = pickCampaignLanguage(bundle, variant, personLanguage);
  const forms = language ? bundle.texts[variant]?.[language] : undefined;
  if (!language || !forms || !usable(forms.other)) return { ok: false, reason: 'no_text' };
  const bodyCount = counts.body ?? counts.title;
  const one = usable(forms.one) ? forms.one : null;
  const title = fillCampaignText(counts.title === 1 && one ? one.title : forms.other.title, vars);
  const body = fillCampaignText(bodyCount === 1 && one ? one.body : forms.other.body, vars);
  if (title === null || body === null) return { ok: false, reason: 'missing_variable' };
  return { ok: true, copy: { title, body, campaign: { campaignId: bundle.campaignId, variant, language } } };
}

/** The `campaign` field of a `/send` body, as `parsePushCampaign` reads it. */
export function campaignSendField(campaign: PushCampaignSend): { campaign_id: string; variant: string; language: string } {
  return { campaign_id: campaign.campaignId, variant: campaign.variant, language: campaign.language };
}

/**
 * `delivery_error` of a Correio row written without a push because the campaign is off (12.j), as
 * `PUSH_NOT_ALLOWED` is the one the gate refused (`docs/contracts/notificacoes.md` §17, §21).
 */
export const CAMPAIGN_OFF_DELIVERY_ERROR = 'CAMPAIGN_OFF';

/** The one log line of a push that did not leave for lack of text: kind and reason, nobody's id. */
export function logCampaignSkip(log: (line: string) => void, pushKind: string, reason: CampaignSkipReason): void {
  log(`[push-campaign] ${pushKind} not sent: ${reason}`);
}
