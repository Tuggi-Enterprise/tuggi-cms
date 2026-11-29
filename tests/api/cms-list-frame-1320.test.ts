/**
 * #1320 lote 2: the list pages of POIs, events, places and CMS users sit in the list frame of
 * docs/design/padrao-paginas-cms.md section 1, read from `components/ui/page-shell.ts`. These
 * pages have no component test (they read Supabase at mount), so the frame is held here by source.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import * as shell from '../../components/ui/page-shell'

const root = path.resolve(__dirname, '../..')
const read = (file: string) => readFileSync(path.join(root, file), 'utf8')

const LISTS = [
  'app/[locale]/pois/page.tsx',
  'app/[locale]/events/page.tsx',
  'app/[locale]/places/page.tsx',
  'components/admin/UsersListAdmin.tsx',
]
const GROUPS = ['app/[locale]/pois/layout.tsx', 'app/[locale]/events/layout.tsx', 'app/[locale]/places/layout.tsx']

test('the rail and the content stack below lg: full width, the 18/82 split only from lg', () => {
  assert.match(shell.SIDEBAR, /(^| )w-full( |$)/)
  assert.match(shell.SIDEBAR, /lg:w-\[18%\]/)
  assert.match(shell.MAIN, /(^| )w-full( |$)/)
  assert.match(shell.MAIN, /lg:w-\[82%\]/)
  assert.match(shell.PAGE_ROW, /flex-col/)
  assert.match(shell.PAGE_ROW, /lg:flex-row/)
  assert.match(shell.TOOLBAR, /lg:sticky/)
  assert.doesNotMatch(shell.TOOLBAR, /(^| )sticky( |$)/)
})

for (const file of LISTS) {
  test(`${file}: list frame from page-shell, h1 in the bar, named reset, no fixed 18%`, () => {
    const source = read(file)
    for (const name of ['PAGE_ROW', 'SIDEBAR', 'SIDEBAR_PANEL', 'MAIN', 'TOOLBAR', 'TOOLBAR_LABEL', 'CLEAR_FILTERS']) {
      assert.match(source, new RegExp(`\\{${name}\\}|\\(${name},`), `${name} not used`)
    }
    assert.doesNotMatch(source, /(?<!lg:)w-\[(18|82)%\]/, 'rail or content with a fixed width at every size')
    assert.match(source, /<h1 className=\{TOOLBAR_LABEL\}>/)
    assert.match(source, /className=\{CLEAR_FILTERS\}/)
    const reset = source.match(/<button\b[^>]*CLEAR_FILTERS[^>]*>/)?.[0] ?? ''
    assert.match(reset, /aria-label=/, 'icon-only reset without an accessible name')
  })
}

for (const file of GROUPS) {
  test(`${file}: the window does not scroll, main does (the POIs group layout)`, () => {
    const source = read(file)
    assert.match(source, /className=\{GROUP_FRAME\}/)
    assert.match(source, /<main className=\{GROUP_MAIN\}>/)
    assert.doesNotMatch(source, /min-h-screen/)
  })
}

test('the users page has no Container around the list', () => {
  const source = read('app/admin/users/page.tsx')
  assert.doesNotMatch(source, /<Container|ui\/Container'/)
  assert.match(source, /className=\{PAGE\}/)
})
