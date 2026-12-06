/**
 * The daily summary push: how one person's numbers pick the variant of the campaign `daily_summary`.
 * BR-COMUNICACAO-019 item 3.i (#1071), BR-COMUNICACAO-007, BR-COMUNICACAO-008, BR-IDIOMA-001 item 3.
 *
 * The text is the campaign's (epic #1312), edited in the CMS. The numbers come from
 * `drive.get_morning_push_candidates()` (rows of `drive.daily_user_fomo_stats`), and the database
 * decides who is a candidate and when. This module only decides which variant speaks:
 *
 *   heard >= 1, missed >= 1   `heard_and_missed`  title by {{heard}}, body by {{missed}}
 *   heard >= 1, missed = 0    `heard`             title and body by {{heard}}
 *   heard = 0,  missed >= 1   `missed`            title and body by {{missed}}
 *   heard = 0,  missed = 0    nothing is sent (no fact to tell)
 *
 * "By" is the plural form: `one` when that count is 1, `other` otherwise. Zero never renders as a
 * number: the zero case changes the variant.
 *
 * #1459 (BR-COMUNICACAO-019 3.i and 12.c, amendment of #1455): two variants tell one fact more and
 * are tried first, in this fixed order, before the counts' own variant above:
 *
 *   `goal`  when `goal_streak_days` is not null    {{goal_streak_days}}, and {{heard}}, {{km_yesterday}},
 *                                                  {{goal_minutes}} if facts
 *   `km`    when yesterday had a story (heard >= 1) {{km_yesterday}}, {{heard}}
 *
 * A variable is supplied only when it is a fact: `km_yesterday` only with heard >= 1 and a distance
 * that rounds above zero, `goal_streak_days` only when the database sent it, `goal_minutes` (the
 * minutes that step pays, #1458) only in the `goal` variant and only when the database sent it. A
 * variant whose text
 * names a variable the person lacks, or that has no text yet, gives way to the next (12.c), and the
 * counts' variant always closes the list. The database decides the goal: null for whoever may not
 * switch the guide on or is `unlimited` (BR-COMUNICACAO-008), so nothing here recomputes it.
 * A database without the two columns sends neither: the push is the one of before #1459. The minutes
 * are read, never derived from the step: a goal text that names {{goal_minutes}} while the column is
 * null or absent gives way like any other (12.c).
 *
 * Pure: no remote import and no `Deno` global, so `tests/api/daily-summary-push.test.ts` loads it.
 */
import {
  type CampaignCopy,
  type CampaignCopyResult,
  campaignSendField,
  pickCampaignLanguage,
  type PushCampaignBundle,
  resolveCampaignCopy,
} from './push-campaign.ts';

/** `data.type` of the piece, and the kind the gate knows (`_shared/push-gate.ts`). */
export const DAILY_SUMMARY_TYPE = 'daily_summary';

/** Free in every tier (BR-COMUNICACAO-008 item 4). */
export const DAILY_SUMMARY_DEEPLINK = 'tuggi://map';

export type DailySummaryVariant = 'heard_and_missed' | 'heard' | 'missed';

/** A whole number of 1 or more, or 0. A missing or broken count is no fact, so it reads 0. */
function count(raw: unknown): number {
  const n = Math.trunc(Number(raw));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** The variant the two counts call for, or `null` when both are zero. */
export function dailySummaryVariant(heardCount: unknown, missedCount: unknown): DailySummaryVariant | null {
  const heard = count(heardCount);
  const missed = count(missedCount);
  if (heard === 0 && missed === 0) return null;
  if (heard === 0) return 'missed';
  return missed === 0 ? 'heard' : 'heard_and_missed';
}

/** The variants that tell one fact more, in the order they are tried (12.c). */
export const DAILY_SUMMARY_FACT_VARIANTS = ['goal', 'km'] as const;

/** The facts of #1459 and #1458, as `drive.get_morning_push_candidates()` sends them; any may be absent. */
export interface DailySummaryFacts {
  kmYesterday?: unknown;
  goalStreakDays?: unknown;
  goalMinutes?: unknown;
}

/** A whole number above zero, or `null` when the value is no such fact. */
function positiveWhole(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Math.trunc(Number(raw));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Kilometres to one decimal, only after a day with a story; `null` when it is no fact. */
export function dailySummaryKm(raw: unknown, heardCount: unknown): number | null {
  if (count(heardCount) === 0 || raw === null || raw === undefined || raw === '') return null;
  const km = Math.round(Number(raw) * 10) / 10;
  return Number.isFinite(km) && km > 0 ? km : null;
}

/** The next step of the streak ladder as the database sent it; `null` when it is none. */
export function dailySummaryGoal(raw: unknown): number | null {
  return positiveWhole(raw);
}

/** The minutes the next step pays, as the database sent them (#1458); `null` when they are none. */
export function dailySummaryGoalMinutes(raw: unknown): number | null {
  return positiveWhole(raw);
}

/**
 * Title and body for one person, or `null` when both counts are zero. `language` is
 * `drive.profiles.language` as stored.
 */
export function composeDailySummaryPush(
  bundle: PushCampaignBundle,
  language: unknown,
  heardCount: unknown,
  missedCount: unknown,
  facts: DailySummaryFacts = {}
): CampaignCopyResult | null {
  const variant = dailySummaryVariant(heardCount, missedCount);
  if (!variant) return null;
  const heard = count(heardCount);
  const missed = count(missedCount);
  const km = dailySummaryKm(facts.kmYesterday, heard);
  const goal = dailySummaryGoal(facts.goalStreakDays);
  const goalMinutes = dailySummaryGoalMinutes(facts.goalMinutes);
  const reach = { goal: goal !== null, km: km !== null };
  for (const factVariant of DAILY_SUMMARY_FACT_VARIANTS) {
    if (!reach[factVariant]) continue;
    const textLanguage = pickCampaignLanguage(bundle, factVariant, language) ?? 'en';
    const vars: Record<string, string | number> = {};
    if (heard > 0) vars.heard = heard;
    if (missed > 0) vars.missed = missed;
    if (km !== null) vars.km_yesterday = new Intl.NumberFormat(textLanguage, { maximumFractionDigits: 1 }).format(km);
    if (goal !== null) vars.goal_streak_days = goal;
    if (factVariant === 'goal' && goalMinutes !== null) vars.goal_minutes = goalMinutes;
    const resolved = resolveCampaignCopy(bundle, factVariant, language, vars, heard > 0 ? { title: heard } : {});
    if (resolved.ok) return resolved;
  }
  const counts =
    variant === 'heard_and_missed' ? { title: heard, body: missed } : variant === 'heard' ? { title: heard } : { title: missed };
  return resolveCampaignCopy(bundle, variant, language, { heard, missed }, counts);
}

/** The one-person `/send` body of the piece, the same body `firebase-push-notification/send` takes. */
export function dailySummarySendBody(userId: string, copy: CampaignCopy, date: string) {
  return {
    type: 'user',
    userIds: [userId],
    push_kind: DAILY_SUMMARY_TYPE,
    campaign: campaignSendField(copy.campaign),
    notification: {
      title: copy.title,
      body: copy.body,
      data: { type: DAILY_SUMMARY_TYPE, deeplink: DAILY_SUMMARY_DEEPLINK, date },
    },
    priority: 'high',
    // The body speaks of today; a push that reaches a phone switched on tomorrow is wrong.
    ttl: 43200,
  };
}
