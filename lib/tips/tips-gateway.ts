/**
 * #1612 (W4 of #1607): the one door of the tips screens to the server. Every read and write of the packages, the queue
 * and the offers passes here, with the UI types of `tips.ts`; `tips-http-gateway.ts` is the one that calls `app/api/tips/`.
 * The screens take the gateway as a prop, so a test or a capture mounts them with a fake one.
 */

import type {
  EventDecision, NewTuggiOffer, OfferQueueItem, PackageState, TipsPackageRow, TipsQueueItem, TuggiOffer,
} from './tips'

/** What every call can answer. `not_available` is a migration of the contract that is not applied. */
export type TipsError = 'not_available' | 'already_decided' | 'not_found' | 'reason_required' | 'invalid' | 'generic'

export type TipsResult<T> = { ok: true; data: T } | { ok: false; error: TipsError; field?: string }

export interface PackagesFilter {
  search: string
  state: PackageState | 'all'
  withOffer: boolean
}

/** The choice of the curator for one event tip (BR-EVENTO-010 items 4.a and 5.a). */
export interface EventChoice extends EventDecision {
  itemRef: string
}

/** What the approval did besides approving: the posters of the events it made (BR-EVENTO-010 item 4). */
export interface ApproveOutcome {
  posters: 'none' | 'copied' | 'failed'
}

export interface TipsGateway {
  /** The versions waiting, oldest first, each with what the approval does per item and the contact of every offer. */
  listQueue(): Promise<TipsResult<TipsQueueItem[]>>
  /** Approves the version and, with it, the events of its tips (BR-EVENTO-010 item 5), after recording the choice per event. */
  approve(revisionId: string, choices: EventChoice[]): Promise<TipsResult<ApproveOutcome>>
  /** Rejects with the reason the author reads (BR-ROTA-006 item 3), up to 1,000 characters. */
  reject(revisionId: string, reason: string): Promise<TipsResult<null>>
  /** The list of packages, apart from the routes. */
  listPackages(filter: PackagesFilter): Promise<TipsResult<TipsPackageRow[]>>
  /** Takes the package off the air, without deleting (BR-ROTA-006 item 5). */
  takeDown(packageId: string): Promise<TipsResult<null>>
  /** The offers of the Tuggi (BR-B2B-079 item 2.c). */
  listTuggiOffers(): Promise<TipsResult<TuggiOffer[]>>
  /** Creates an offer of the Tuggi, born approved; the server refuses what BR-B2B-079 item 7 forbids. */
  createTuggiOffer(offer: NewTuggiOffer): Promise<TipsResult<TuggiOffer>>
  /** Takes an offer of the Tuggi off the air. */
  retireTuggiOffer(offerId: string): Promise<TipsResult<null>>
  /** The offer versions of creators and places waiting for a person (BR-B2B-079 item 8). */
  listOfferQueue(): Promise<TipsResult<OfferQueueItem[]>>
  /** Approves, or refuses with the reason the owner reads. */
  decideOffer(versionId: string, approve: boolean, reason: string | null): Promise<TipsResult<null>>
}
