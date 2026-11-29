/**
 * #1320 lote 2: the list pages of POIs, events and places sit in the list frame of
 * docs/design/padrao-paginas-cms.md section 1, read from `components/ui/page-shell.ts`. The pages
 * with nothing to filter in a rail (push campaigns, the material board, the CMS team) sit in the
 * full-width frame of section 1.1 instead ("Escolha da moldura pelo contexto": a rail exists only
 * with filters or navigation inside). Most of these pages have no component test (they read
 * Supabase at mount), so the frame is held here by source.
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
]
const FULL_WIDTH = [
  'components/admin/push-campaigns/PushCampaignListContent.tsx',
  'components/admin/materials/MaterialBoard.tsx',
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

test('the full-width frame is the row frame without the row: a column, the same top gap', () => {
  assert.match(shell.PAGE_COLUMN, /(^| )flex-col( |$)/)
  assert.match(shell.PAGE_COLUMN, /(^| )pt-6( |$)/)
  assert.doesNotMatch(shell.PAGE_COLUMN, /flex-row/)
})

for (const file of FULL_WIDTH) {
  test(`${file}: full width, no rail, h1 in the bar beside the page icon`, () => {
    const source = read(file)
    assert.match(source, /className=\{(cn\()?PAGE_COLUMN/, 'PAGE_COLUMN not used')
    assert.doesNotMatch(source, /\bSIDEBAR\b|\bSIDEBAR_PANEL\b|\bPAGE_ROW\b|\bMAIN\b/, 'a rail or the rail row is still here')
    assert.doesNotMatch(source, /w-\[(18|82)%\]/, 'a rail width written by hand')
    assert.match(source, /className=\{(cn\()?TOOLBAR[,}]/)
    assert.match(source, /<h1 className=\{TOOLBAR_LABEL\}>/)
    assert.match(source, /<div className=\{ICON_BOX\}>/)
  })
}

test('the CMS team filters in a row under the bar: search, two labelled selects, a named reset', () => {
  const source = read('components/admin/UsersListAdmin.tsx')
  assert.match(source, /className=\{SEARCH_INPUT\}/)
  assert.equal(source.match(/cn\(SIDEBAR_SELECT, 'w-auto min-w-\[160px\]'\)/g)?.length, 2)
  assert.match(source, /htmlFor="cms-users-role"/)
  assert.match(source, /htmlFor="cms-users-status"/)
  const reset = source.match(/<button\b[^>]*CLEAR_FILTERS[^>]*>/)?.[0] ?? ''
  assert.match(reset, /aria-label=/, 'icon-only reset without an accessible name')
})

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

/**
 * #1320 lote 3: the reports sit in the report frame of section 3 (`REPORT_PAGE`, the `h1` with the
 * loose blue icon) and the dashboards in the frame of section 4 (`DASHBOARD_PAGE`), read from
 * `page-shell.ts`. The file is the one that renders the root of the page.
 */
const REPORTS = [
  'app/[locale]/dashboard/reports/catalog/page.tsx',
  'app/[locale]/dashboard/reports/geography/page.tsx',
  'app/[locale]/dashboard/reports/acquisition/page.tsx',
  'components/dashboard/reports/engagement/EngagementReport.tsx',
  'components/dashboard/reports/revenue/RevenueReport.tsx',
  'app/[locale]/dashboard/reports/users/page.tsx',
  'app/[locale]/dashboard/reports/push/page.tsx',
  'app/[locale]/dashboard/reports/ranking/page.tsx',
  'app/[locale]/dashboard/reports/route-progress/page.tsx',
  'components/admin/social/SocialPageContent.tsx',
]
const DASHBOARDS = ['app/[locale]/dashboard/page.tsx', 'components/clients/coordinator/CoordinatorOverview.tsx']
/** The classes section 0 and section 6 name as losers: the old ground, the dead purple, the list spacing. */
const LOSERS = /bg-\[#F0F2F5\]|text-tuggi-purple|text-tuggi-green|TUGGI_COLORS|p-6 lg:p-8 space-y-6/

test('the report frame is the dashboard spacing on the POIs ground, and the dashboard is the same in a column', () => {
  assert.equal(shell.REPORT_PAGE, 'cms-width min-h-screen space-y-4 bg-gray-50 p-4 dark:bg-gray-950 lg:p-6')
  assert.match(shell.REPORT_TITLE, /(^| )text-2xl font-bold( |$)/)
  assert.equal(shell.REPORT_ICON, 'mr-3 h-8 w-8 text-tuggi-blue')
  assert.match(shell.DASHBOARD_PAGE, /(^| )flex min-h-screen flex-col gap-4( |$)/)
  assert.doesNotMatch(shell.DASHBOARD_PAGE, /space-y-/, 'space-y and gap together double the gap')
  for (const cls of ['cms-width', 'bg-gray-50', 'dark:bg-gray-950', 'p-4', 'lg:p-6']) {
    assert.ok(shell.DASHBOARD_PAGE.split(' ').includes(cls), `${cls} missing from the dashboard frame`)
  }
})

for (const file of REPORTS) {
  test(`${file}: report frame, h1 in the report drawing with the loose blue icon`, () => {
    const source = read(file)
    assert.equal(source.match(/className=\{REPORT_PAGE\}/g)?.length, 1, 'REPORT_PAGE not on the root')
    assert.equal(source.match(/<h1 className=\{REPORT_TITLE\}>/g)?.length, 1)
    assert.match(source, /<h1 className=\{REPORT_TITLE\}>\s*<\w+ className=\{REPORT_ICON\} aria-hidden="true" \/>/)
    assert.doesNotMatch(source, /className=["'{`][^\n]*cms-width/, 'a frame written by hand')
    assert.doesNotMatch(source, /text-lg font-semibold/, 'the small h1 of the old report header')
    assert.doesNotMatch(source, LOSERS)
  })
}

for (const file of DASHBOARDS) {
  test(`${file}: dashboard frame from page-shell, no old ground`, () => {
    const source = read(file)
    assert.match(source, /className=\{(cn\()?DASHBOARD_PAGE[,}]/)
    assert.doesNotMatch(source, /className=["'{`][^\n]*cms-width/, 'a frame written by hand')
    assert.doesNotMatch(source, LOSERS)
  })
}

test('the catalog and the demand reports draw their cards with WidgetCard and their colours from CHART_COLORS', () => {
  for (const file of ['app/[locale]/dashboard/reports/catalog/page.tsx', 'components/dashboard/reports/GeoDemand.tsx']) {
    const source = read(file)
    assert.match(source, /from '@\/lib\/constants\/chart-colors'/)
    assert.doesNotMatch(source, /#[0-9A-Fa-f]{6}/, `${file}: a hex written in the component`)
    assert.doesNotMatch(source, /rounded-2xl|bg-white dark:bg-gray-900 rounded-xl border/, `${file}: a card written by hand`)
    assert.match(source, /<WidgetCard\b/)
    assert.match(source, /<SectionHeader as="h2"/, `${file}: the card under the h1 needs an h2`)
  }
})

test('an empty card says so at full contrast: no opacity on the empty state of the dashboard cards', () => {
  for (const file of [
    'app/[locale]/dashboard/page.tsx',
    'app/[locale]/dashboard/reports/catalog/page.tsx',
    'components/dashboard/UsageCards.tsx',
    'components/dashboard/PaidAccessCard.tsx',
    'components/dashboard/WaitlistDemandList.tsx',
  ]) {
    assert.doesNotMatch(read(file), /opacity-(20|30)\b/, `${file}: an empty state under opacity`)
  }
})

test('report and dashboard text is gray-500 on the light ground, never the bare gray-400', () => {
  for (const file of [...REPORTS, ...DASHBOARDS, 'components/dashboard/reports/GeoDemand.tsx']) {
    assert.doesNotMatch(read(file), /(?<![\w:/-])text-gray-400(?![\w/-])/, `${file}: bare text-gray-400`)
  }
})
