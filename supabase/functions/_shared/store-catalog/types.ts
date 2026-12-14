// _shared/store-catalog/types.ts
//
// The neutral catalog of products sold in the app stores, and the interface each store adapter implements. Nothing
// here speaks a store's vocabulary: the same `productId` goes to every store (so RevenueCat and
// `drive.product_grant_map` read one id), and each adapter translates language codes, prices and states to its store.
// Design: `docs/arquitetura/catalogo-de-produtos-nas-lojas.md` (workspace root).

/** The stores an adapter exists for. A new store is one entry here and one adapter wired in `store-catalog/index.ts`. */
export const STORE_IDS = ['google', 'apple'] as const;
export type StoreId = (typeof STORE_IDS)[number];

export type CatalogMode = 'list' | 'dry' | 'apply';
export type Currency = 'BRL' | 'USD' | 'EUR';
export const CURRENCIES: readonly Currency[] = ['BRL', 'USD', 'EUR'];

/** What the product grants, checked against `drive.product_grant_map` before any store is reached. */
export type ProductKind = 'day_pass';

export interface Listing {
  /** BCP-47, neutral: `pt-BR`, `zh-Hans`, `ko`. The adapter maps it to its store's code. */
  languageCode: string;
  title: string;
  description: string;
}

/** A screenshot for the store's review, decoded and checked (PNG or JPEG) by `parseCatalogRequest`. */
export interface ReviewScreenshot {
  fileName: string;
  bytes: Uint8Array<ArrayBuffer>;
}

/**
 * What a store's review needs besides the listing. Only the App Store reads it (review note and review screenshot of an
 * In-App Purchase); Play ignores it. Both fields are optional: a product without a screenshot is still created and
 * priced, and the store holds it until one arrives.
 */
export interface ProductReview {
  note?: string;
  screenshot?: ReviewScreenshot;
}

export interface CatalogProduct {
  productId: string;
  kind: ProductKind;
  durationDays: number;
  listings: Listing[];
  /** Decimal text, tax exclusive (`"9.90"`). The price is the store's (BR-MONETIZACAO-006): it lives in the body. */
  prices: Record<Currency, string>;
  /** The product's own `review`, or the request's when the product has none. */
  review?: ProductReview;
}

export type CatalogRequest =
  | { mode: 'list'; stores: StoreId[] }
  | { mode: 'dry' | 'apply'; stores: StoreId[]; products: CatalogProduct[] };

/**
 * What differs between the catalog and the store. Play: price, listing, activation. App Store: price, listing,
 * availability (a product with no territory set yet), review (the review note) and screenshot (one uploaded).
 */
export type Change = 'price' | 'listing' | 'activation' | 'availability' | 'review' | 'screenshot';
export type PlanAction = 'create' | 'update' | 'unchanged';

/** The diff of one product in one store. An adapter extends it with what its `apply` needs to write. */
export interface ProductPlan {
  productId: string;
  action: PlanAction;
  /** Empty for `create` and `unchanged`. */
  changes: Change[];
  /** What the answer shows of the store side (option id, regions, a price), store specific. */
  detail: Record<string, unknown>;
}

export type ProductResult =
  | { productId: string; ok: true; action: PlanAction; changes: Change[]; detail: Record<string, unknown> }
  | { productId: string; ok: false; error: string; action?: PlanAction; changes?: Change[] };

/** A product as the store lists it; besides the id, store specific. */
export interface ListedProduct {
  productId: string;
  [field: string]: unknown;
}

/**
 * One store. `plan` reads the store and diffs it against the catalog without writing; `apply` writes a `create` or an
 * `update` plan and answers the state the store holds afterwards. The orchestrator never hands it an `unchanged` plan.
 * `list`, `plan` and `apply` may throw; `errorDetail` turns what they threw into a line without key, e-mail or token.
 * Methods, not properties: a `StoreAdapter<GooglePlan>` is a `StoreAdapter`.
 */
export interface StoreAdapter<P extends ProductPlan = ProductPlan> {
  readonly store: StoreId;
  list(): Promise<ListedProduct[]>;
  plan(product: CatalogProduct): Promise<P>;
  apply(plan: P): Promise<ProductResult>;
  errorDetail(error: unknown): string;
}

export type StoreResult =
  | { store: StoreId; ok: true; products: ListedProduct[] }
  | { store: StoreId; ok: true; results: ProductResult[] }
  | { store: StoreId; ok: false; error: string };
