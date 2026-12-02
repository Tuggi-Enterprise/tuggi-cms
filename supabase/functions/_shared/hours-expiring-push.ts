/**
 * The push of the eve of a short concession's expiry: BR-COMUNICACAO-019 3.h.2, BR-MONETIZACAO-086
 * item 6.b, type `hours_expiring` (BR-COMUNICACAO-016). #1231.
 *
 * The text is the campaign's (`drive.push_campaign_bundle('hours_expiring')`, epic #1312), with the
 * variable `{{duration}}`. Each person gets one variant for good, drawn by the id among the
 * campaign's `variant_order` (`eveVariant`), and `data.variant` carries it for the measurement (no
 * new type, 016 item 3). The ceiling of what the text may say is 3.h.2.f; the operator answers for
 * the text in the CMS.
 *
 * Pure: no remote import and no `Deno` global.
 */
import {
  campaignSendField,
  type CampaignSkipReason,
  type PushCampaignBundle,
  resolveCampaignCopy,
} from './push-campaign.ts';
import { formatDuration } from './tourist-email.ts';

export const HOURS_EXPIRING_TYPE = 'hours_expiring';

/** BR-COMUNICACAO-008 item 4: the hours are used on the map. */
export const HOURS_EXPIRING_DEEPLINK = 'tuggi://map';

/** The variants in the draw: the campaign's order, else every variant it has text for. */
export function eveVariants(bundle: PushCampaignBundle): string[] {
  const withText = Object.keys(bundle.texts).sort();
  const ordered = bundle.variantOrder.filter((v) => withText.includes(v));
  return ordered.length > 0 ? ordered : withText;
}

/** One variant per person, for good: the last hex digit of the id, which is random in a v4 uuid. */
export function eveVariant(userId: string, variants: readonly string[]): string | null {
  if (variants.length === 0) return null;
  const digit = parseInt(userId.replace(/[^0-9a-f]/gi, '').slice(-1) || '0', 16);
  return variants[(Number.isNaN(digit) ? 0 : digit) % variants.length];
}

/**
 * The one-person `/send` body of `firebase-push-notification`, or why there is none: no positive
 * number of minutes (an hours push without hours is worse than none), or no text.
 */
export function hoursExpiringSendBody(
  userId: string,
  language: unknown,
  minutes: unknown,
  bundle: PushCampaignBundle
): { body: Record<string, unknown> } | { skip: CampaignSkipReason | 'no_minutes' } {
  const duration = formatDuration(minutes);
  if (!duration) return { skip: 'no_minutes' };
  const variant = eveVariant(userId, eveVariants(bundle));
  if (!variant) return { skip: 'no_text' };
  const resolved = resolveCampaignCopy(bundle, variant, language, { duration });
  if (!resolved.ok) return { skip: resolved.reason };
  return {
    body: {
      type: 'user',
      userIds: [userId],
      push_kind: HOURS_EXPIRING_TYPE,
      campaign: campaignSendField(resolved.copy.campaign),
      notification: {
        title: resolved.copy.title,
        body: resolved.copy.body,
        data: { type: HOURS_EXPIRING_TYPE, deeplink: HOURS_EXPIRING_DEEPLINK, variant },
      },
      priority: 'high',
      // Sent outside the quiet hours; a push held longer by a phone switched off could land in them.
      ttl: 3600,
    },
  };
}
