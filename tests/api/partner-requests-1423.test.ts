/**
 * #1423: the queue of partner requests with the document of another country.
 * BR-B2B-066 item 5.a (one document is type, number and country; a repeated one is marked, never
 * refused, and a person decides) and item 5.b (the number only on admin screens). Contract
 * `docs/contracts/parceiro-sem-local.md` §4.1 ("Desde o #1423") and §10.5.
 *
 * Mutations that turn this suite red:
 *  · a row of a foreign document type dropped by the parser (the curator would never see it);
 *  · the country read in lower case, or its code shown instead of the name;
 *  · the country line hidden when it equals the nationality;
 *  · the company of another country shown by the person's name, or with the CPF representative line;
 *  · the representative's document, type or country missing from the person cell;
 *  · the `document_in_use` mark lost on a foreign document.
 *
 * Run with: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --test tests/api/partner-requests-1423.test.ts
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { NextIntlClientProvider } from 'next-intl'

import { PartnerRequestsQueue } from '@/components/admin/clients/board/PartnerRequests'
import { formatDocument, isCompanyRequest, parsePartnerRequestRows, type PartnerRequestRow } from '@/lib/partner-requests/queue'
import { FOREIGN_REQUESTS, FOREIGN_RPC_ROWS, RPC_ROWS } from '../ct/partner-requests-fixtures'

const ROOT = resolve(import.meta.dirname, '../..')

function render(requests: PartnerRequestRow[]): string {
  const messages = JSON.parse(readFileSync(resolve(ROOT, 'messages/pt.json'), 'utf8'))
  return renderToStaticMarkup(
    // eslint-disable-next-line react/no-children-prop
    createElement(NextIntlClientProvider, {
      locale: 'pt',
      messages: { Clients: { board: { requests: messages.Clients.board.requests } } },
      timeZone: 'America/Sao_Paulo',
      children: createElement(PartnerRequestsQueue, {
        requests,
        status: 'ready',
        busyId: null,
        notice: null,
        onApprove: () => {},
        onRefuse: () => {},
      }),
    })
  )
}

/** The cells of the row that contains `marker`, by `<td`. */
const cellsOf = (html: string, marker: string) => {
  const row = html.split('<tr').find((r) => r.includes(marker)) ?? ''
  return row.split('<td').slice(1)
}

const [company, person, repeated] = FOREIGN_REQUESTS

test('#1423 BR-B2B-066 item 5.a: the four documents of another country are read, with the country in capitals', () => {
  assert.equal(FOREIGN_REQUESTS.length, FOREIGN_RPC_ROWS.length, 'no foreign row is dropped')
  assert.deepEqual(
    FOREIGN_REQUESTS.map((r) => [r.documentType, r.document, r.documentCountry]),
    [
      ['company_number', 'BE0123456789', 'BE'],
      ['national_id', '591123456789', 'BE'],
      ['drivers_license', 'P1234567', 'PT'],
    ]
  )
  assert.deepEqual([company.representativeDocumentType, company.representativeDocument, company.representativeDocumentCountry], ['passport', 'AB1234567', 'FR'])
  assert.equal(company.representativeCpf, null)
  assert.equal(isCompanyRequest(company), true)
  assert.equal(isCompanyRequest(person), false)
  // An unknown type is still refused, and the CPF and CNPJ rows carry no country.
  assert.deepEqual(parsePartnerRequestRows([{ ...FOREIGN_RPC_ROWS[1], document_type: 'ssn' }]), [])
  for (const r of parsePartnerRequestRows(RPC_ROWS) ?? []) {
    assert.deepEqual([r.documentCountry, r.representativeDocumentType, r.representativeDocument, r.representativeDocumentCountry], [null, null, null, null])
  }
  // A representative type outside the three of a person is not shown as one.
  const [odd] = parsePartnerRequestRows([{ ...FOREIGN_RPC_ROWS[0], representative_document_type: 'company_number' }]) ?? []
  assert.equal(odd.representativeDocumentType, null)
})

test('#1423 BR-B2B-066 item 5.b: the foreign number is shown whole and unmasked on the admin queue, like the CPF', () => {
  assert.equal(formatDocument('passport', 'AB1234567'), 'AB1234567')
  assert.equal(formatDocument('company_number', 'BE0123456789'), 'BE0123456789')
  const [, , documentCell] = cellsOf(render([person]), 'Lena Maes')
  assert.match(documentCell, /whitespace-nowrap font-mono text-xs">Documento de identidade 591123456789</)
})

test('#1423 BR-B2B-066 item 5.a: the company of another country shows its legal name and the representative of any country', () => {
  const [, personCell, documentCell] = cellsOf(render([company]), 'Dubois Média SRL')
  assert.match(personCell, /font-semibold">Dubois Média SRL</)
  assert.ok(personCell.includes('Representante: Anne Dubois, Passaporte AB1234567 (França)'), personCell)
  assert.ok(personCell.includes('max-w-[16rem]'), 'the representative line wraps')
  assert.ok(!personCell.includes('CPF'), 'no CPF representative line on the company of another country')
  assert.ok(documentCell.includes('Nacionalidade: França'), documentCell)
  assert.ok(documentCell.includes('Registro ou nº fiscal BE0123456789'), documentCell)
  assert.ok(documentCell.includes('País da empresa: Bélgica'), documentCell)
})

test('#1423 BR-B2B-066 item 5.a: the country of the document is shown always, even equal to the nationality', () => {
  assert.equal(person.nationality, person.documentCountry)
  const [, personCell, documentCell] = cellsOf(render([person]), 'Lena Maes')
  assert.match(personCell, /font-semibold">Lena Maes</)
  assert.ok(!personCell.includes('Representante'), personCell)
  assert.ok(documentCell.includes('Nacionalidade: Bélgica'), documentCell)
  assert.ok(documentCell.includes('País do documento: Bélgica'), documentCell)
  // CPF and CNPJ keep the cell of before: no country line.
  const html = render(parsePartnerRequestRows(RPC_ROWS) ?? [])
  assert.ok(!html.includes('País do documento') && !html.includes('País da empresa'))
  assert.ok(html.includes('Representante: Bruno Lima, CPF'), 'the CNPJ keeps the CPF representative line')
})

test('#1423 BR-B2B-066 item 5.a: a foreign document already in another partner keeps the same mark, and a person decides', () => {
  assert.equal(repeated.documentInUse, true)
  const [, , documentCell] = cellsOf(render([repeated]), 'Rui Teixeira')
  assert.ok(documentCell.includes('Carteira de motorista P1234567'), documentCell)
  assert.ok(documentCell.includes('País do documento: Portugal'), documentCell)
  assert.ok(documentCell.includes('Documento já está em outro parceiro'), documentCell)
  assert.ok(!cellsOf(render([person]), 'Lena Maes')[2].includes('Documento já está em outro parceiro'))
})
