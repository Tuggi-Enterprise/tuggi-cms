/**
 * The answer of `drive.push_campaign_bundle` as the database gives it (epic #1312), for the tests
 * of the senders. Texts are written by the test; nothing here is product copy.
 */

export const CAMPAIGN_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

type Text = { title: string; body: string };
type Forms = { other: Text; one?: Text };

/** `{ other: { title, body } }`, and `one` when given. */
export function forms(title: string, body: string, one?: Text): Forms {
  return one ? { other: { title, body }, one } : { other: { title, body } };
}

/** A bundle of one kind: `texts` is `{ <variant>: { <language>: Forms } }`. */
export function bundleOf(
  pushKind: string,
  texts: Record<string, Record<string, Forms>>,
  over: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    campaign_id: CAMPAIGN_ID,
    is_active: true,
    module: pushKind,
    variant_order: Object.keys(texts),
    audience: {},
    texts,
    ...over,
  };
}

/** The `{ data, error }` of the RPC for that bundle. */
export function bundleAnswer(bundle: Record<string, unknown> | null): { data: unknown; error: null } {
  return { data: bundle, error: null };
}
