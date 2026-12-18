/**
 * Types for the Clients feature
 */

export type ClientStatus = 'pending' | 'approved' | 'rejected'
export type ClientRole = 'owner' | 'manager' | 'viewer'

/**
 * Relationship category — the SINGLE vocabulary of `partner.clients.client_type`.
 *
 * THIS LIST IS THE MIRROR OF `clients_client_type_check`, and the database is the owner.
 * Measured on the live constraint on 2026-08-16, after `20260816150000`:
 *
 *   CHECK (client_type = ANY (ARRAY['business','influencer','hotel','partner','creator',
 *                                   'driver','venue']))
 *
 * The order is the constraint's, so a `diff` against the next measurement reads straight.
 *
 * Two of them are here because leaving them out was a lie the screens told in silence:
 *  · `driver`  — the app writes it through `drive.register_partner_v1`, and the app has no
 *                OTA: a type that refuses the value the published app already stores is the
 *                type that is wrong, not the data;
 *  · `venue`   — the merchant with an address, BR-B2B-020 item 5. Declared by the operator on
 *                2026-08-14 (*"será tipo locais"*); the identifier is English by CLAUDE.md §6.
 *
 * Adding a value here without the migration that widens the CHECK produces a row the database
 * refuses at write time. The two go together, in this order: migration first.
 */
/**
 * The commission percentage a NEW registration STARTS at — decided by the operator on
 * 2026-08-18: *"a % padrão será de 10%"*, *"é um valor de inicio e pode mudar"*.
 *
 * IT IS A STARTING VALUE, NOT A TABLE PRICE, and the distinction is the operator's own: it
 * pre-fills the field so a contract can be produced quickly, and whoever is registering the
 * partner may change or clear it before saving. Keeping it in the CMS rather than in the
 * contract template is what makes it editable per partner at all.
 *
 * WHAT BR-MONETIZACAO-039, item 2, was written against is a different thing: `0.200` sitting in
 * three files with no decision behind it — the create route, the editor seed and the form's
 * display fallback — which is the `kRetryDelayMs` defect CLAUDE.md §6 names. The day somebody
 * changed one, the other two would go on lying. That is why the number lives here and nowhere
 * else, and why it carries the date it was decided on.
 *
 * BR-B2B-017 and BR-MONETIZACAO-039 are being revised by `produto` to match; until they are,
 * cite this constant and not an ID.
 *
 * ONE CONSEQUENCE, and it is deliberate: with a pre-filled value, `commission_rate` is never
 * absent on a new registration, so the contract checklist's pendency for it never fires. The
 * gate that forced somebody to decide the percentage consciously is gone, traded for the speed
 * of producing the contract. A stored `0` remains a different decision from absent.
 *
 * It is a FLOAT and not a percentage: the column stores the rate, and the form multiplies by
 * 100 so the operator types `10`.
 */
export const DEFAULT_COMMISSION_RATE = 0.1

export const CLIENT_TYPES = [
  'business',
  'influencer',
  'hotel',
  'partner',
  'creator',
  'driver',
  'venue',
  // BR-B2B-064 item 1 (#933): the tour guide, a partner without a place.
  'tour_guide',
] as const

export type ClientType = (typeof CLIENT_TYPES)[number]

/**
 * The types a registration that is BEING BORN may choose from — BR-B2B-020, item 8, decided by
 * `produto` on 2026-08-16.
 *
 * This is the OFFERED set, and it is deliberately smaller than the ACCEPTED set above. The
 * distinction is the whole point of the item: *sair da oferta não é sair do `CHECK`*.
 *  · `business`            — generic, it names no role at all (`partner` came back on 2026-12-18, #1621, as the institutional Parceiro);
 *  · `hotel`               — a subset of `venue` since item 5.
 * The legacy ones stay valid in `clients_client_type_check` and in `drive.register_partner_v1`, the
 * rows already written stay valid, and NOBODY reclassifies them — reading, display and badge
 * go on accepting the seven.
 *
 * `hotel` in particular keeps being written: the published app offers
 * `driver | hotel | influencer | creator` (`PartnerRegistrationScreen`, `PARTNER_TYPES`) and
 * there is no OTA (BR-OPERACAO-002), so a row born there is expected, valid, and means the
 * same as `venue` — item 9. Treating it as an error is the defect.
 */
export const REGISTRABLE_CLIENT_TYPES = [
  'venue',
  'driver',
  'influencer',
  'creator',
  // #1621, BR-B2B-070 item 2: the institutional Parceiro, a partner without a place.
  'partner',
] as const satisfies readonly ClientType[]

export type RegistrableClientType = (typeof REGISTRABLE_CLIENT_TYPES)[number]

/**
 * What a client that is being CREATED is born as when nobody chose — BR-B2B-020, item 8.
 *
 * It was `'business'` until 2026-08-16, mirroring the column default; the column keeps that
 * default and the CMS never relies on it, because every insert here writes the value out. A
 * registration cannot be born with a type the rule no longer offers, and `venue` is the value
 * both the promotion (`PROMOTED_CLIENT_TYPE`) and the operator's manual registration mean by
 * "merchant with an address".
 *
 * The annotation is the guarantee: typing a value that left the offer stops compiling here.
 *
 * It used to be typed out at four call sites — two POST routes and two modals — which is the
 * same decision declared four times (CLAUDE.md §6, SSOT). Whoever changes it changes this
 * line, and the call sites follow without being found again.
 */
export const DEFAULT_CLIENT_TYPE: RegistrableClientType = 'venue'

/**
 * Whether a value coming from outside is one of the seven the database accepts.
 *
 * This is the READING guard: badge, list and editor of an existing client go through it, and
 * a legacy row must not be refused by the screen that shows it.
 */
export function isClientType(value: unknown): value is ClientType {
  return typeof value === 'string' && (CLIENT_TYPES as readonly string[]).includes(value)
}

/**
 * Whether a value coming from outside may START a registration — BR-B2B-020, item 8.
 *
 * This is the WRITING guard of the POST routes, and it is stricter than `isClientType` on
 * purpose. Those routes hold `service_role`, which ignores RLS: the route is the only barrier
 * left, and the CHECK cannot answer for it here — the CHECK accepts the three legacy values,
 * so a client born `business` through the API would be a row the rule does not offer and that
 * nobody would ever be told about.
 *
 * It is NOT the guard for editing: saving a legacy client without touching the field must not
 * reclassify anyone (edge case written into item 8).
 */
export function isRegistrableClientType(value: unknown): value is RegistrableClientType {
  return typeof value === 'string' && (REGISTRABLE_CLIENT_TYPES as readonly string[]).includes(value)
}

/**
 * Client entity - represents a business/organization client
 */
export interface Client {
  id: string
  name: string
  email: string
  phone?: string
  company_name?: string
  address?: string
  city?: string
  state?: string
  country?: string
  postal_code?: string
  industry?: string
  website?: string
  status: ClientStatus
  rejection_reason?: string
  approved_by?: string
  cms_user_id?: string
  /** The portal account that owns the record (`partner.clients.owner_user_id`); `null` until linked (#1624). */
  owner_user_id?: string | null
  created_at: string
  updated_at: string
  approved_at?: string
  metadata?: Record<string, any>
  notes?: string
  // URL-friendly identifier for the public /d/<slug> download page
  slug?: string
  // Legal & Fiscal
  tax_id?: string
  tax_id_type?: TaxIdType
  legal_representative_name?: string
  legal_representative_role?: string
  // Banking
  billing_email?: string
  iban?: string
  bic_swift?: string
  bank_account_number?: string
  bank_routing_number?: string
  bank_name?: string
  // Commission
  commission_rate?: number
  /**
   * The monthly fee of the paid tier, in cents (BR-B2B-017, item 4). It is the value for
   * the NEXT contract or amendment — a signed contract carries its own frozen value and
   * does not follow this field (item 5).
   *
   * `null`/absent is an incomplete registration, and it is NOT zero: a partner with no fee
   * is a decision that has to be recorded as `is_courtesy` with a reason (item 6).
   */
  monthly_fee_cents?: number | null
  is_courtesy?: boolean | null
  courtesy_reason?: string | null
  is_platform_owner?: boolean
  welcome_poi_id?: string
  // Partner / consumer-facing attribution (20260528125114_clients_supports_partners)
  client_type?: ClientType
  avatar_url?: string
  social_handle?: string
  bio_one_line?: string
  // Afiliados (20260717_06_client_hierarchy): coordenador gerencia empresas-filhas.
  is_coordinator?: boolean
  parent_client_id?: string | null
  /** #1054, read only (`GET /api/admin/clients/[id]`): the pre-portal plan of each place of the client. */
  legacy_plans?: ClientLegacyPlan[]
}

/**
 * The pre-portal plan of one place (`partner.place_submissions` with `legacy_client_id`): when the
 * fee ended (null = still running) and the day its story leaves (`partner.place_legacy_paid_until`,
 * null when it could not be read). The Locais tab hides "Cancelar plano" once `fee_ended_at` is set.
 */
export interface ClientLegacyPlan {
  attraction_id: string
  fee_ended_at: string | null
  story_until: string | null
}

/** `cpf`: creator, influencer and driver of the app request (#1137, contract `parceiro-sem-local.md` §4.4). */
export type TaxIdType = 'cpf' | 'cnpj' | 'nipc' | 'nif' | 'vat' | 'ein' | 'other'

/**
 * Link between a Client and a CMS User
 */
export interface ClientCmsUser {
  id: string
  client_id: string
  cms_user_id: string
  client_role: ClientRole
  created_at: string
  linked_by?: string
}

/**
 * Extended Client with related data
 */
export interface ClientWithUsers extends Client {
  cms_users?: ClientCmsUser[]
  pois_count?: number
}

/**
 * Request/Response DTOs
 */

export interface RegisterClientRequest {
  name: string
  full_name?: string
  email: string
  phone?: string
  company_name?: string
  address?: string
  city?: string
  state?: string
  country?: string
  postal_code?: string
  industry?: string
  website?: string
}

export interface ApproveClientRequest {
  clientId: string
  cmsUserEmail: string
  cmsUserName: string
}

export interface LinkCmsUserRequest {
  clientId: string
  cmsUserId: string
  clientRole?: ClientRole
}



/**
 * UI Component Props
 */

export interface ClientRegistrationFormProps {
  onSuccess?: (clientId: string) => void
  onError?: (error: string) => void
}

export interface ClientDashboardProps {
  clientId?: string
}
