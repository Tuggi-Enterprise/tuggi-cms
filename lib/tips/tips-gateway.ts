/**
 * #1612 (W4 of #1607): the one door of the tips screens to the database. Every read and write of the packages, the
 * queue and the offers of the Tuggi passes here, with the UI types of `tips.ts`.
 *
 * W3 is not written yet (#1610): no function, column or route of the contract is named in this repo. Each method below
 * carries the mark `// W3: ligar ao contrato` with the data it expects; until the connection, `unwiredGateway`
 * answers `TipsNotWired` and the screens show their load error with the retry. The screens take the gateway as a
 * prop, so a test or a capture mounts them with a fake one.
 */

import type { PackageState, TipsPackageRow, TipsQueueItem, TuggiOffer } from './tips'

/** What every call can answer. `not_wired` is the state before the W3. */
export type TipsError = 'not_wired' | 'already_decided' | 'not_found' | 'reason_required' | 'blocked' | 'generic'

export type TipsResult<T> = { ok: true; data: T } | { ok: false; error: TipsError }

export interface PackagesFilter {
  search: string
  state: PackageState | 'all'
  withOffer: boolean
}

export interface NewTuggiOffer {
  title: string
  redeem: TuggiOffer['redeem']
  instruction: string
  validUntil: string | null
}

export interface TipsGateway {
  /** Queue of versions waiting. W3: ligar ao contrato. Expects per version: package name, the author's @, submission time, edit or first, and every tip with anchor, text, photos, whether the POI exists, the event with its fields, the offer with its seal, and the photo-filter signal. */
  listQueue(): Promise<TipsResult<TipsQueueItem[]>>
  /** Approves the version, and with it the events of its tips (BR-EVENTO-010 item 5). W3: ligar ao contrato. Expects: version id; answers whether the translation ran, as the route approval does. */
  approve(revisionId: string): Promise<TipsResult<null>>
  /** Rejects with the reason the author reads (BR-ROTA-006 item 3), up to 1,000 characters. W3: ligar ao contrato. Expects: version id and reason. */
  reject(revisionId: string, reason: string): Promise<TipsResult<null>>
  /** The list of packages. W3: ligar ao contrato. Expects per package: id, name, the author's @, count of tips, count of offers, state, the public link when there is a version on the air. */
  listPackages(filter: PackagesFilter): Promise<TipsResult<TipsPackageRow[]>>
  /** Takes the package off the air, without deleting (BR-ROTA-006 item 5). W3: ligar ao contrato. Expects: package id. */
  takeDown(packageId: string): Promise<TipsResult<null>>
  /** The offers of the Tuggi (BR-B2B-079 item 2.c). W3: ligar ao contrato. Expects per offer: id, title, how it is redeemed, instruction, validity, whether active, in how many packages. */
  listTuggiOffers(): Promise<TipsResult<TuggiOffer[]>>
  /** Creates an offer of the Tuggi, always with the seal "own service". W3: ligar ao contrato. Expects: title, redeem way, instruction, validity; the server refuses a title that promises access (BR-B2B-079 item 7). */
  createTuggiOffer(offer: NewTuggiOffer): Promise<TipsResult<TuggiOffer>>
  /** Takes an offer of the Tuggi off the air. W3: ligar ao contrato. Expects: offer id. */
  retireTuggiOffer(offerId: string): Promise<TipsResult<null>>
}

const notWired = <T>(): Promise<TipsResult<T>> => Promise.resolve({ ok: false, error: 'not_wired' })

/** The gateway before the connection to W3. */
export const unwiredGateway: TipsGateway = {
  listQueue: () => notWired(), // W3: ligar ao contrato
  approve: () => notWired(), // W3: ligar ao contrato
  reject: () => notWired(), // W3: ligar ao contrato
  listPackages: () => notWired(), // W3: ligar ao contrato
  takeDown: () => notWired(), // W3: ligar ao contrato
  listTuggiOffers: () => notWired(), // W3: ligar ao contrato
  createTuggiOffer: () => notWired(), // W3: ligar ao contrato
  retireTuggiOffer: () => notWired(), // W3: ligar ao contrato
}
