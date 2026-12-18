/**
 * #1612: the gateway the screens use. It calls `app/api/tips/` with the curator's cookie; every route there is admin
 * only and runs the contract's functions on the curator's session. A network failure and an answer out of shape are
 * `generic`: the screens show their load error with the retry, never a made-up success.
 */

import type { TipsError, TipsGateway, TipsResult } from './tips-gateway'

const KNOWN: readonly TipsError[] = ['not_available', 'already_decided', 'not_found', 'reason_required', 'invalid']

async function call<T>(url: string, init?: RequestInit, pick: (body: Record<string, unknown>) => T = (b) => b.data as T): Promise<TipsResult<T>> {
  try {
    const res = await fetch(url, {
      ...init,
      headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
    })
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (res.ok && body) return { ok: true, data: pick(body) }
    const error = KNOWN.find((e) => e === body?.error) ?? 'generic'
    return { ok: false, error, ...(typeof body?.field === 'string' ? { field: body.field } : {}) }
  } catch {
    return { ok: false, error: 'generic' }
  }
}

const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) })

export const httpTipsGateway: TipsGateway = {
  listQueue: () => call('/api/tips/queue'),
  approve: (revisionId, choices) =>
    call(`/api/tips/revisions/${revisionId}/approve`, post({ decisions: choices }), (b) => ({ posters: (b.posters as 'none' | 'copied' | 'failed') ?? 'none' })),
  reject: (revisionId, reason) => call(`/api/tips/revisions/${revisionId}/reject`, post({ reason }), () => null),
  listPackages: (f) => {
    const q = new URLSearchParams({ search: f.search, state: f.state, ...(f.withOffer ? { withOffer: '1' } : {}) })
    return call(`/api/tips/packages?${q}`)
  },
  takeDown: (packageId) => call(`/api/routes/${packageId}/moderation`, post({ action: 'remove' }), () => null),
  listTuggiOffers: () => call('/api/tips/offers'),
  createTuggiOffer: (offer) => call('/api/tips/offers', post(offer)),
  retireTuggiOffer: (offerId) => call(`/api/tips/offers/${offerId}/retire`, post({}), () => null),
  listOfferQueue: () => call('/api/tips/offers/queue'),
  decideOffer: (versionId, approve, reason) => call(`/api/tips/offers/versions/${versionId}/decide`, post({ approve, reason }), () => null),
}
