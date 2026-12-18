/**
 * #1624: the record shows whether the account of the partner the CMS registered is already linked to the portal,
 * or the address and the e-mail the operator sends. Run with: npm run test:api
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { portalAccessOf } from '@/lib/partnerships/portal-access'
import { DEFAULT_PLACES_PORTAL_ORIGIN } from '@/lib/partnerships/acceptance-link'

const ORIGIN = DEFAULT_PLACES_PORTAL_ORIGIN

test('BR-B2B-069 item 1: an approved record with an owner reads as linked, whatever its type', () => {
  assert.deepEqual(portalAccessOf({ status: 'approved', email: 'a@b.com', owner_user_id: 'u1' }, ORIGIN), { linked: true })
})

test('BR-B2B-069 item 1: without an owner, the operator gets the portal address and the e-mail to sign in with', () => {
  assert.deepEqual(portalAccessOf({ status: 'approved', email: ' midas@x.com ', owner_user_id: null }, ORIGIN), {
    linked: false,
    address: `${ORIGIN}/entrar`,
    email: 'midas@x.com',
  })
})

test('BR-B2B-069 item 1: nothing to show for a record not approved, without e-mail, or not loaded', () => {
  assert.equal(portalAccessOf({ status: 'pending', email: 'a@b.com' }, ORIGIN), null)
  assert.equal(portalAccessOf({ status: 'approved', email: '  ' }, ORIGIN), null)
  assert.equal(portalAccessOf(null, ORIGIN), null)
})

test('BR-B2B-070 item 2: the line is shown only once the portal read answered with no submission, with text in the three locales', () => {
  const modal = readFileSync(resolve('components/admin/clients/ClientEditorModal.tsx'), 'utf8')
  assert.match(modal, /portalKnown && portalRecords\.length === 0 && portalAccess/)
  for (const l of ['pt', 'en', 'es']) {
    const p = JSON.parse(readFileSync(resolve(`messages/${l}.json`), 'utf8')).Clients.profile.fields.portalAccess
    assert.ok(p.linked && p.unlinked.includes('{address}') && p.unlinked.includes('{email}'), l)
  }
})
