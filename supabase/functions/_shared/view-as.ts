/**
 * #1431 (BR-B2B-062 item 4.b): the account an Edge Function acts for when the CMS server calls it for the
 * admin's "Ver como o parceiro". Only on the machine-key path (`isOwnMachineKey`): the CMS sends
 * `x-tuggi-view-as: <owner uuid>`, resolved from its signed view session and never from the browser. A
 * user's JWT never reads this header. Contract: `docs/contracts/places-cms.md` §11.1 (block #1431).
 *
 * No import, so `tests/api` can load it through a path built at run time.
 */

export const VIEW_AS_HEADER = 'x-tuggi-view-as';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The owner named by the header, lower case, or `null` when absent or not a uuid (then 401). */
export function viewAsUserId(raw: string | null): string | null {
  const value = (raw ?? '').trim();
  return UUID_RE.test(value) ? value.toLowerCase() : null;
}
