/**
 * #1624 (BR-B2B-069 item 1): a client the CMS registered without a portal submission enters the portal with the
 * e-mail of the record. The first sign-in with that confirmed e-mail links the account (`portal_claim_my_partner_v1`).
 * This says what the record shows the operator: the account is linked, or the address and the e-mail to send.
 *
 * Pure: the screen reads it, and the test runs without the browser.
 */

export type PortalAccess = { linked: true } | { linked: false; address: string; email: string }

/** `null` when there is nothing to show: no record, no e-mail to send, or the record is not approved yet. */
export function portalAccessOf(
  client: { status?: string; email?: string | null; owner_user_id?: string | null } | null | undefined,
  portalOrigin: string
): PortalAccess | null {
  if (!client || client.status !== 'approved') return null
  if (client.owner_user_id) return { linked: true }
  const email = client.email?.trim()
  if (!email) return null
  return { linked: false, address: `${portalOrigin}/entrar`, email }
}
