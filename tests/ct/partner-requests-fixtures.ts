/**
 * #1139 — rows of `drive.list_partner_requests_as()` as the RPC answers them (snake case), and the
 * same rows parsed. Invented people; the CPFs and the CNPJ pass the check digits.
 */

import { parsePartnerRequestRows, type PartnerRequestRow } from '@/lib/partner-requests/queue'

export const RPC_ROWS = [
  {
    request_id: 12,
    user_id: '11111111-1111-4111-8111-111111111111',
    nickname: 'ana.souza',
    display_name: 'Ana',
    partner_type: 'creator',
    document_type: 'cpf',
    document: '52998224725',
    full_name: 'Ana Souza',
    legal_name: null,
    representative_cpf: null,
    whatsapp: '5524999998888',
    contact_email: 'ana@example.com',
    publishes_at: '@ana.souza',
    region: 'Paraty',
    accepted_at: '2026-11-08T14:32:00.000+00:00',
    acceptance_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    terms_version: 'parceiros-sem-local-2026-11-v2',
    document_in_use: false,
    existing_client_id: '33333333-3333-4333-8333-333333333333',
    record_shared: false,
  },
  {
    request_id: 13,
    user_id: '22222222-2222-4222-8222-222222222222',
    nickname: 'viaja.rio',
    display_name: null,
    partner_type: 'influencer',
    document_type: 'cnpj',
    document: '11222333000181',
    full_name: 'Bruno Lima',
    legal_name: 'Viaja Rio Conteúdo LTDA',
    representative_cpf: '11144477735',
    whatsapp: '5521988887777',
    contact_email: 'contato@viajario.com.br',
    publishes_at: 'https://www.instagram.com/viaja.rio',
    region: 'Rio de Janeiro',
    accepted_at: '2026-11-08T16:05:00.000+00:00',
    acceptance_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    terms_version: 'parceiros-sem-local-2026-11-v2',
    document_in_use: true,
    existing_client_id: null,
    record_shared: false,
  },
  {
    request_id: 14,
    user_id: '44444444-4444-4444-8444-444444444444',
    nickname: 'ze.transfer',
    display_name: 'Zé',
    partner_type: 'driver',
    document_type: 'cpf',
    document: '39053344705',
    full_name: 'José Pereira',
    legal_name: null,
    representative_cpf: null,
    whatsapp: '5522999997777',
    contact_email: 'ze@example.com',
    publishes_at: null,
    region: 'Búzios',
    accepted_at: '2026-11-09T09:10:00.000+00:00',
    acceptance_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    terms_version: 'parceiros-sem-local-2026-11-v2',
    document_in_use: false,
    existing_client_id: null,
    record_shared: false,
  },
]

export const REQUESTS: PartnerRequestRow[] = parsePartnerRequestRows(RPC_ROWS) ?? []

/**
 * #1297 — requests of the new builds (v2): country and content block. Row 21 has the six channels,
 * row 22 is a guide without the block. The v1 rows above keep `publishes_at` and none of these
 * columns, as the build in the field sends them (BR-USUARIO-052 item 4.a.ii).
 */
const V2_BASE = {
  ...RPC_ROWS[0],
  existing_client_id: null,
  publishes_at: null,
}

export const V2_RPC_ROWS = [
  {
    ...V2_BASE,
    request_id: 21,
    user_id: '55555555-5555-4555-8555-555555555555',
    nickname: 'carla.viaja',
    partner_type: 'creator',
    document: '52998224725',
    full_name: 'Carla Mendes',
    region: 'Paraty',
    country: 'BR',
    creates_content: true,
    channels: [
      { network: 'instagram', value: 'carla.viaja', audience: '10k_100k' },
      { network: 'tiktok', value: 'carla_viaja', audience: '1k_10k' },
      { network: 'youtube', value: 'carla-viaja', audience: 'up_to_1k' },
      { network: 'facebook', value: '100012345678', audience: 'over_1m' },
      { network: 'site', value: 'https://carlaviaja.com.br/blog', audience: null },
      { network: 'other', value: 'https://kwai.com/carla e newsletter', audience: null },
    ],
    content_languages: ['pt', 'en'],
    content_topics: ['travel', 'food', 'budget_travel'],
  },
  {
    ...V2_BASE,
    request_id: 22,
    user_id: '66666666-6666-4666-8666-666666666666',
    nickname: 'guia.lu',
    partner_type: 'tour_guide',
    document: '39053344705',
    full_name: 'Luana Costa',
    region: 'Mendoza',
    country: 'AR',
    creates_content: false,
    channels: [],
    content_languages: [],
    content_topics: [],
  },
]

export const V2_REQUESTS: PartnerRequestRow[] = parsePartnerRequestRows(V2_RPC_ROWS) ?? []

/**
 * #1422 — the two columns the queue returns after the migration of #1422: a driver from Belgium
 * without the content block (nationality, WhatsApp +32, the languages they speak), and the request
 * of an old build read after the migration (no nationality, the content languages kept as spoken).
 */
export const NATIONALITY_RPC_ROWS = [
  {
    ...V2_RPC_ROWS[1],
    request_id: 31,
    user_id: '77777777-7777-4777-8777-777777777777',
    nickname: 'lucas.bxl',
    partner_type: 'driver',
    full_name: 'Lucas Peeters',
    document: '11144477735',
    whatsapp: '32470123456',
    country: 'BE',
    region: 'Bruxelles',
    nationality: 'be',
    spoken_languages: ['fr', 'nl', 'en'],
  },
  { ...V2_RPC_ROWS[0], request_id: 32, nationality: null, spoken_languages: ['pt', 'en'] },
]

export const NATIONALITY_REQUESTS: PartnerRequestRow[] = parsePartnerRequestRows(NATIONALITY_RPC_ROWS) ?? []

/**
 * #1423 — the four columns the queue returns after the migration of #1423: a Belgian company whose
 * representative is French (passport), a Belgian person with the identity document of Belgium, and
 * a Portuguese person whose driver's license is another partner's (`document_in_use`).
 */
export const FOREIGN_RPC_ROWS = [
  {
    ...NATIONALITY_RPC_ROWS[0],
    request_id: 41,
    user_id: '88888888-8888-4888-8888-888888888888',
    nickname: 'dubois.media',
    partner_type: 'creator',
    document_type: 'company_number',
    document: 'BE0123456789',
    document_country: 'be',
    full_name: 'Anne Dubois',
    legal_name: 'Dubois Média SRL',
    representative_cpf: null,
    representative_document_type: 'passport',
    representative_document: 'AB1234567',
    representative_document_country: 'fr',
    nationality: 'fr',
  },
  {
    ...NATIONALITY_RPC_ROWS[0],
    request_id: 42,
    user_id: '99999999-9999-4999-8999-999999999999',
    nickname: 'lena.gent',
    document_type: 'national_id',
    document: '591123456789',
    document_country: 'BE',
    full_name: 'Lena Maes',
    representative_document_type: null,
    representative_document: null,
    representative_document_country: null,
  },
  {
    ...NATIONALITY_RPC_ROWS[0],
    request_id: 43,
    user_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    nickname: 'rui.porto',
    document_type: 'drivers_license',
    document: 'P1234567',
    document_country: 'PT',
    full_name: 'Rui Teixeira',
    nationality: 'pt',
    document_in_use: true,
  },
]

export const FOREIGN_REQUESTS: PartnerRequestRow[] = parsePartnerRequestRows(FOREIGN_RPC_ROWS) ?? []

/**
 * #1426 — two document changes in review as `GET /api/admin/document-changes` answers them: a
 * creator from CPF to CNPJ, and a driver whose new CPF is already another partner's.
 */
export const DOCUMENT_CHANGES = [
  {
    changeId: 7,
    clientId: '33333333-3333-4333-8333-333333333333',
    clientType: 'creator',
    ownerUserId: '11111111-1111-4111-8111-111111111111',
    displayName: 'ana.souza',
    requestedAt: '2026-12-05T10:00:00.000+00:00',
    termsVersion: 'parceiros-sem-local-2026-12-v6',
    current: { type: 'cpf', number: '52998224725', country: null },
    currentPartyName: 'Ana Souza',
    currentLegalRepresentativeName: null,
    next: { type: 'cnpj', number: '11222333000181', country: null },
    fullName: 'Ana Souza',
    legalName: 'Ana Souza Conteúdo ME',
    representativeCpf: '52998224725',
    representativeDocumentType: null,
    representativeDocument: null,
    representativeDocumentCountry: null,
    documentInUse: false,
  },
  {
    changeId: 8,
    clientId: '44444444-4444-4444-8444-444444444444',
    clientType: 'driver',
    ownerUserId: '22222222-2222-4222-8222-222222222222',
    displayName: 'rui.transfer',
    requestedAt: '2026-12-06T14:20:00.000+00:00',
    termsVersion: 'parceiros-sem-local-2026-12-v6',
    current: { type: 'cpf', number: '11144477735', country: null },
    currentPartyName: 'Rui Teixeira',
    currentLegalRepresentativeName: null,
    next: { type: 'cpf', number: '39053344705', country: null },
    fullName: 'Rui Teixeira',
    legalName: null,
    representativeCpf: null,
    representativeDocumentType: null,
    representativeDocument: null,
    representativeDocumentCountry: null,
    documentInUse: true,
  },
]
