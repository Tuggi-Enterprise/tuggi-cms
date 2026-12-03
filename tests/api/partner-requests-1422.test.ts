/**
 * #1422: the queue of partner requests with the WhatsApp of any country.
 * BR-COMUNICACAO-024 item 2 (the number with the country code, any country) and BR-B2B-066 item 2.a.
 * Contract `docs/contracts/parceiro-sem-local.md` §4.1: the queue returns digits with the country
 * code, never a national number.
 *
 * Mutations that turn this suite red:
 *  · a 55 put in front of an 11-digit number (the Belgian of request 13 would open a Brazilian chat);
 *  · the link built from anything but the E.164 digits, or from a country code that starts with 0.
 *
 * Run with: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --test tests/api/partner-requests-1422.test.ts
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { whatsappHref } from '@/lib/partner-requests/queue'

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
