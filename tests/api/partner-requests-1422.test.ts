/**
 * #1422: the queue of partner requests with the WhatsApp of any country.
 * BR-COMUNICACAO-024 item 2 (the number with the country code, any country) and BR-B2B-066 item 2.a.
 * Contract `docs/contracts/parceiro-sem-local.md` §4.1: the queue returns digits with the country
 * code, never a national number.
 *
 * The queue also shows the nationality (BR-B2B-066 item 2.c) and the languages the person speaks, for
 * every type (item 2.b). The two columns arrive only after the migration of #1422 is applied; until
 * then the screen shows no nationality and the content languages, as before.
 *
 * Mutations that turn this suite red:
 *  · a 55 put in front of an 11-digit number (the Belgian of request 13 would open a Brazilian chat);
 *  · the link built from anything but the E.164 digits, or from a country code that starts with 0;
 *  · the number shown without the + and the country code;
 *  · a nationality line for a request without it, or the code instead of the country name;
 *  · the languages kept inside the content block (a driver without it would show none).
 *
 * Run with: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --test tests/api/partner-requests-1422.test.ts
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { NextIntlClientProvider } from 'next-intl'

import { PartnerRequestsQueue } from '@/components/admin/clients/board/PartnerRequests'
import {
  parsePartnerRequestRows,
  spokenLanguagesOf,
  whatsappDisplay,
  whatsappHref,
  type PartnerRequestRow,
} from '@/lib/partner-requests/queue'
import { NATIONALITY_REQUESTS, RPC_ROWS, V2_RPC_ROWS } from '../ct/partner-requests-fixtures'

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

const [belgian, oldBuild] = NATIONALITY_REQUESTS
const [beforeMigration] = parsePartnerRequestRows(V2_RPC_ROWS) ?? []

test('BR-COMUNICACAO-024 item 2: the Brazilian number as stored links with its 55', () => {
  assert.equal(whatsappHref('5524999998888'), 'https://wa.me/5524999998888')
  assert.equal(whatsappHref('+55 (21) 98765-4321'), 'https://wa.me/5521987654321')
})

test('BR-COMUNICACAO-024 item 2: a number of another country links as it is, never read as Brazilian', () => {
  assert.equal(whatsappHref('32470123456'), 'https://wa.me/32470123456')
  assert.equal(whatsappHref('+32 470 12 34 56'), 'https://wa.me/32470123456')
  assert.equal(whatsappHref('12025550123'), 'https://wa.me/12025550123')
})

test('BR-COMUNICACAO-024 item 2: only E.164 becomes a link', () => {
  assert.equal(whatsappHref('3247012'), null)
  assert.equal(whatsappHref('3524701'), null)
  assert.equal(whatsappHref('35247012'), 'https://wa.me/35247012')
  assert.equal(whatsappHref('1234567890123456'), null)
  assert.equal(whatsappHref('0032470123456'), null)
  assert.equal(whatsappHref(''), null)
})

test('BR-COMUNICACAO-024 item 2: the number is shown international, with + and the country code', () => {
  assert.equal(whatsappDisplay('5524999998888'), '+5524999998888')
  assert.equal(whatsappDisplay('32470123456'), '+32470123456')
  assert.equal(whatsappDisplay('12'), null)

  const html = render([belgian, beforeMigration])
  assert.match(html, /<a href="https:\/\/wa\.me\/32470123456" target="_blank" rel="noopener noreferrer"[^>]*>\+32470123456<\/a>/)
  assert.match(html, /<a href="https:\/\/wa\.me\/5524999998888"[^>]*>\+5524999998888<\/a>/)
})

test('BR-B2B-066 item 2.c: the nationality is read upper case and shown by the country name in the document cell', () => {
  assert.equal(belgian.nationality, 'BE')
  const html = render([belgian])
  const documentCell = html.split('<td').find((cell) => cell.includes('CPF '))
  assert.ok(documentCell?.includes('Nacionalidade: Bélgica'), documentCell ?? 'no document cell')
})

test('BR-B2B-066 item 2.c: a request without the nationality, or a queue without the column, shows no line', () => {
  assert.equal(oldBuild.nationality, null)
  assert.equal(beforeMigration.nationality, null)
  const html = render([oldBuild, beforeMigration, ...(parsePartnerRequestRows(RPC_ROWS) ?? [])])
  assert.ok(!html.includes('Nacionalidade'))
})

test('BR-B2B-066 item 2.b: the languages the person speaks sit under the name, for a driver without the content block', () => {
  assert.deepEqual(belgian.spokenLanguages, ['fr', 'nl', 'en'])
  assert.equal(belgian.createsContent, false)
  const html = render([belgian])
  const personCell = html.split('<td').find((cell) => cell.includes('Lucas Peeters'))
  assert.ok(personCell?.includes('Idiomas que fala: francês, holandês, inglês'), personCell ?? 'no person cell')
  assert.ok(html.includes('Não cria conteúdo'))
})

test('BR-B2B-066 item 2.b: without the column the content languages stand in; the v1 request shows none', () => {
  assert.equal(beforeMigration.spokenLanguages, null)
  assert.deepEqual(spokenLanguagesOf(beforeMigration), ['pt', 'en'])
  assert.deepEqual(spokenLanguagesOf(oldBuild), ['pt', 'en'])
  const html = render([beforeMigration])
  const personCell = html.split('<td').find((cell) => cell.includes('Carla Mendes'))
  assert.ok(personCell?.includes('Idiomas que fala: português, inglês'), personCell ?? 'no person cell')
  assert.equal(html.split('Idiomas que fala:').length, 2, 'the line is shown once, not also in the content cell')
  assert.ok(!render(parsePartnerRequestRows(RPC_ROWS) ?? []).includes('Idiomas que fala:'))
})
