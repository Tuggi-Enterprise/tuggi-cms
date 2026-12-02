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
  'app/[locale]/routes/page.tsx',
  // #1323: four filters and a search over the whole base, the rail frame of section 1.
  'app/[locale]/users/app/page.tsx',
  // #1320 lote 5: five filters over a base that only grows, a page of 20.
  'components/admin/AdminAuditLogsPageContent.tsx',
  // #1320 lote 6: kind, language and reason over a base paged by 50.
  'components/admin/AdminStoryFeedbackPageContent.tsx',
]
const FULL_WIDTH = [
  'components/admin/push-campaigns/PushCampaignListContent.tsx',
  'components/admin/materials/MaterialBoard.tsx',
  'components/admin/UsersListAdmin.tsx',
  // #1320 lote 7a: the same team by URL, one search in the browser.
  'app/[locale]/users/cms/page.tsx',
  // #1320 lote 7b: the POIs of one client, no filter (line 6).
  'app/[locale]/clients/my-pois/page.tsx',
  // #1320 lote 7b: the clients of one coordinator, no filter (line 6).
  'components/clients/ClientDashboard.tsx',
]
const GROUPS = [
  'app/[locale]/pois/layout.tsx',
  'app/[locale]/events/layout.tsx',
  'app/[locale]/places/layout.tsx',
  'app/[locale]/routes/layout.tsx',
  // #1320 lote 5: every admin page sits in this group.
  'app/[locale]/admin/layout.tsx',
  // #1320 lote 7a: the users group (`users/app`, `users/cms`).
  'app/[locale]/users/layout.tsx',
  // #1320 lote 7a: the client group (`clients/dashboard`, `coordinator`, `my-pois`).
  'app/[locale]/clients/layout.tsx',
  // #1320 lote 7b: the dashboard group (`my-clients`, `marketing/*`, the reports).
  'app/[locale]/dashboard/layout.tsx',
  // #1320 lote 10: the last rail page whose window scrolled; now the rail sticks like the others.
  'app/[locale]/finance/layout.tsx',
]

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
const DASHBOARDS = [
  'app/[locale]/dashboard/page.tsx',
  'components/clients/coordinator/CoordinatorOverview.tsx',
  'app/[locale]/dashboard/realtime/page.tsx',
  // #1320 lote 7a: the client's panel of POIs.
  'app/[locale]/clients/dashboard/page.tsx',
]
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

/**
 * #1320 lote 4a. Routes leaves the flat full-screen frame for the list frame (section 1) and its
 * hand-written table for the dense table. The radar is a dashboard: its map and feed are
 * `WidgetCard`s. Partner brand and the trip reminder are pages of several sections (section 5):
 * title and section navigation in the rail. Earned hours and system audio configure one thing
 * (section 5.1): full width, title in the bar, no rail.
 */
const SECTION_RAIL = [
  'components/finance/FinancePageContent.tsx',
  'components/admin/partner-brand/PartnerBrandPageContent.tsx',
  'components/admin/trip-reminder/TripReminderPageContent.tsx',
  // #1320 lote 7b: write, preview and history; broadcast, direct, templates, history and partner.
  'components/marketing/newsletter/NewsletterManager.tsx',
  'components/marketing/notifications/NotificationManager.tsx',
]
const ONE_THING = ['components/admin/rewards/RewardSettingsPageContent.tsx', 'components/system-audio/SystemAudioManager.tsx']
/** The frames that leave: the admin container (P3), the flat full screen (P4) and the legacy card. */
const OLD_FRAMES = /<Container\b|ui\/Container'|h-\[calc\(100vh|components\/ui\/card'|className=["'{`][^\n]*cms-width/

test('routes: the dense table of DS-COMPONENTE-081 in its panel, no table classes of its own', () => {
  const source = read('app/[locale]/routes/page.tsx')
  assert.match(source, /from '@\/components\/ui\/dense-table'/)
  assert.match(source, /<DenseTableScroller>/)
  assert.match(source, /className=\{`\$\{PANEL\} overflow-hidden`\}/)
  assert.match(source, /<th scope="row" className=\{cn\(ROW_HEAD,/)
  assert.doesNotMatch(source, /px-6 py-(3\.5|4)/, 'a cell of the old hand-written table')
  assert.doesNotMatch(source, OLD_FRAMES)
  assert.doesNotMatch(source, /aside className="w-72/, 'the flat rail glued to the edge')
})

test('routes: the scenic profile is a native box the keyboard reaches, and the pager buttons are named', () => {
  const source = read('app/[locale]/routes/page.tsx')
  assert.match(source, /<input type="checkbox" checked=\{filters\.scenic\.includes\(id\)\}[^\n]*className=\{CHECKBOX\}/)
  const pagers = source.match(/<button\b(?:(?!<button)[\s\S])*?className=\{PAGER_BUTTON\}/g) ?? []
  assert.equal(pagers.length, 2)
  for (const pager of pagers) assert.match(pager, /aria-label=/)
})

test('the radar puts its map and its feed in WidgetCard, the h1 in the report drawing', () => {
  const source = read('app/[locale]/dashboard/realtime/page.tsx')
  assert.equal(source.match(/<WidgetCard\b/g)?.length, 2)
  assert.equal(source.match(/<SectionHeader\b[^>]*\n?\s*as="h2"/g)?.length, 2, 'the cards under the h1 need an h2')
  assert.match(source, /<h1 className=\{REPORT_TITLE\}>\s*<Activity className=\{REPORT_ICON\} aria-hidden="true" \/>/)
  assert.doesNotMatch(source, OLD_FRAMES)
  assert.doesNotMatch(source, /opacity-(20|30)\b/)
})

for (const file of SECTION_RAIL) {
  test(`${file}: sections in the rail, h1 in the rail, the active entry filled`, () => {
    const source = read(file)
    for (const name of ['PAGE', 'PAGE_ROW', 'SIDEBAR', 'SIDEBAR_PANEL', 'MAIN', 'ICON_BOX']) {
      assert.match(source, new RegExp(`className=\\{${name}\\}`), `${name} not used`)
    }
    assert.match(source, /<h1 className=\{PAGE_TITLE\}>/)
    assert.match(source, /className=\{PAGE_SUBTITLE\}/)
    assert.match(source, /cn\(NAV_ITEM, \w+ === [\w.]+ \? NAV_ITEM_ACTIVE : NAV_ITEM_IDLE\)/)
    assert.doesNotMatch(source, OLD_FRAMES)
  })
}

test('the trip reminder tabs stay a tablist in the rail, vertical, and the arrows up and down move', () => {
  const source = read('components/admin/trip-reminder/TripReminderPageContent.tsx')
  assert.match(source, /role="tablist"[^>]*aria-orientation="vertical"/)
  assert.match(source, /ArrowDown/)
  assert.match(source, /ArrowUp/)
})

for (const file of ONE_THING) {
  test(`${file}: one thing to configure, full width with the title in the bar, no rail`, () => {
    const source = read(file)
    assert.match(source, /className=\{PAGE\}/)
    assert.match(source, /className=\{PAGE_COLUMN\}/)
    assert.match(source, /className=\{TOOLBAR\}/)
    assert.match(source, /<h1 className=\{PAGE_TITLE\}>/)
    assert.match(source, /<div className=\{ICON_BOX\}>/)
    assert.doesNotMatch(source, /\bSIDEBAR\b|\bSIDEBAR_PANEL\b|\bPAGE_ROW\b|\bMAIN\b/, 'a rail in a page of one thing')
    assert.doesNotMatch(source, OLD_FRAMES)
  })
}

test('the earned hours table and the gift packages sit in the panel of a dense table', () => {
  for (const file of ['components/admin/rewards/RewardSettingsTable.tsx', 'components/admin/partner-brand/PartnerBrandPageContent.tsx']) {
    const source = read(file)
    assert.match(source, /className=\{`\$\{PANEL\} overflow-x-auto`\}/, `${file}: no dense table panel`)
    assert.match(source, /HEAD_SOLO/)
    assert.doesNotMatch(source, /rounded-lg border border-gray-200 bg-white/, `${file}: the old hand-written card`)
  }
})

test('system audio draws its sections in SECTION_CARD, never the legacy Card', () => {
  const source = read('components/system-audio/SystemAudioManager.tsx')
  assert.ok((source.match(/SECTION_CARD/g)?.length ?? 0) >= 4)
  assert.doesNotMatch(source, /<Card\b|<CardContent\b|<CardTitle\b/)
  assert.equal(read('app/[locale]/dashboard/system-audio/page.tsx').includes('cms-width'), false)
})

/**
 * The leftovers of the pattern (section 9.1). The fields of system audio are the record's own
 * (section 2, Campos): `FIELD_LABEL` with `htmlFor` over `FIELD_INPUT`, native boxes in `CHECKBOX`,
 * never the third field drawing of `components/ui`. Every label points at a control that exists.
 */
test('system audio: its fields in FIELD_* and CHECKBOX, every label tied to its control by htmlFor', () => {
  const source = read('components/system-audio/SystemAudioManager.tsx')
  assert.doesNotMatch(source, /components\/ui\/(input|select|checkbox|label|textarea)'/)
  assert.doesNotMatch(source, /<(Input|Select|Checkbox|Label|Textarea)\b/)
  const labelFor = [...source.matchAll(/<label htmlFor=(?:"([^"]+)"|\{`([^`]+)`\})/g)].map((m) => m[1] ?? m[2])
  assert.equal(labelFor.length, 10, 'a field lost its label')
  for (const id of labelFor) {
    const quoted = id.includes('${') ? `id={\`${id}\`}` : `id="${id}"`
    assert.ok(source.includes(quoted), `label for ${id} points at no control`)
  }
  assert.ok((source.match(/className=\{(cn\()?FIELD_INPUT\b/g)?.length ?? 0) >= 6, 'a select or text field left the record drawing')
  assert.equal(source.match(/type="checkbox"\s*checked=\{[^}]+\}\s*onChange=[\s\S]*?className=\{CHECKBOX\}/g)?.length, 3)
  assert.match(source, /onChange=\{\(e\) => setEffectsProfile\(e\.target\.checked\)\}/)
  assert.match(source, /onChange=\{\(e\) => setOverwrite\(e\.target\.checked\)\}/)
})

test('the audit log and the two campaign lists draw their rows with TABLE_ROW, not a local copy of it', () => {
  for (const file of [
    'components/admin/AdminAuditLogsPageContent.tsx',
    'components/admin/app-campaigns/AppCampaignsList.tsx',
    'components/admin/push-campaigns/PushCampaignListContent.tsx',
  ]) {
    const source = read(file)
    assert.doesNotMatch(source, /const ROW\b/, `${file}: a local ROW is back`)
    assert.doesNotMatch(source, new RegExp(shell.TABLE_ROW.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')), `${file}: the row string is written by hand`)
    assert.match(source, /^\s+TABLE_ROW,$/m, `${file}: TABLE_ROW not imported from page-shell`)
  }
  assert.match(read('components/admin/AdminAuditLogsPageContent.tsx'), /<tr key=\{log\.id\} className=\{TABLE_ROW\}>/)
  // The campaign rows open the record, so they add the pointer and the group of the hover.
  for (const file of ['components/admin/app-campaigns/AppCampaignsList.tsx', 'components/admin/push-campaigns/PushCampaignListContent.tsx']) {
    assert.match(read(file), /className=\{cn\(TABLE_ROW, 'group cursor-pointer'\)\}/)
  }
})

/**
 * #1320 lote 4b. The tools (map of points, visualizers) sit in the tool frame of
 * section 3: the report frame and `h1`, the tool's own content. The ones with a map at
 * `height="100%"` put it in `TOOL_CANVAS` / `TOOL_MAP`, which write the height down: without
 * it the map collapses to nothing. The contract and the proposal conference are records
 * (section 2): `RecordShell` from the first paint, loading and errors inside its body.
 */
const TOOLS = [
  'app/[locale]/admin/poi-trigger-map/page.tsx',
  'app/[locale]/trail-visualization/page.tsx',
  'app/[locale]/trigger-points-single/page.tsx',
]
const TOOL_GROUPS = [
  'app/[locale]/trail-visualization/layout.tsx',
  'app/[locale]/trigger-points-single/layout.tsx',
]
/** The legacy frames the tools leave: the old grounds, the 3xl title, the container, the legacy card. */
const TOOL_LOSERS =
  /bg-\[#fafafa\]|bg-tuggi-background|text-3xl|container mx-auto|tuggi-card|className=["'{`][^\n]*cms-width|<Header\b[^>]*\/>\s*<main/

test('the tool canvas writes the map height down: 460 px below lg, the 620 px row on a monitor', () => {
  assert.match(shell.TOOL_CANVAS, /(^| )lg:h-\[620px\]( |$)/)
  assert.match(shell.TOOL_CANVAS, /(^| )overflow-hidden( |$)/)
  assert.match(shell.TOOL_MAP, /(^| )h-\[460px\]( |$)/)
  assert.match(shell.TOOL_MAP, /(^| )lg:flex-1( |$)/)
  assert.match(shell.TOOL_MAP, /(^| )relative( |$)/)
})

for (const file of TOOLS) {
  test(`${file}: tool frame, h1 in the report drawing with the loose blue icon`, () => {
    const source = read(file)
    assert.match(source, /className=\{(cn\()?REPORT_PAGE[,}]/, 'REPORT_PAGE not on the root')
    assert.equal(source.match(/<h1 className=\{REPORT_TITLE\}>/g)?.length, 1)
    assert.match(source, /<h1 className=\{REPORT_TITLE\}>\s*<\w+ className=\{REPORT_ICON\} aria-hidden="true" \/>/)
    assert.match(source, /className=\{REPORT_SUBTITLE\}/)
    assert.doesNotMatch(source, TOOL_LOSERS)
    assert.doesNotMatch(source, LOSERS)
  })
}

test('the tools whose map fills its box have a height written for it', () => {
  const file = 'app/[locale]/admin/poi-trigger-map/page.tsx'
  const source = read(file)
  assert.match(source, /<WidgetCard padded=\{false\} className=\{(cn\()?TOOL_CANVAS/, `${file}: no tool canvas`)
  assert.match(source, /className=\{(cn\()?TOOL_MAP/, `${file}: the map has no height of its own below lg`)
  // The two with a fixed map height keep it: TrailMap at 600 px, TriggerPointsMap in its own h-96.
  assert.match(read('app/[locale]/trail-visualization/page.tsx'), /height="600px"/)
  assert.match(read('components/trigger-points/TriggerPointsMap.tsx'), /className="h-96 /)
})

for (const file of TOOL_GROUPS) {
  test(`${file}: the tool group scrolls in main under a full-width Header`, () => {
    const source = read(file)
    assert.match(source, /className=\{GROUP_FRAME\}/)
    assert.match(source, /<main className=\{GROUP_MAIN\}>/)
    assert.doesNotMatch(source, /min-h-screen|pt-16/)
  })
}

const RECORDS = [
  'components/admin/contract/ContractManager.tsx',
  'components/admin/partner-proposals/ProposalReview.tsx',
  // #1320 lote 7a: creating and editing a CMS team member, one page for both.
  'components/admin/CmsUserRecordPage.tsx',
]

for (const file of RECORDS) {
  test(`${file}: the record frame from the first paint, h1 in RecordShell, no bare page around it`, () => {
    const source = read(file)
    assert.match(source, /import \{ RecordShell \} from '@\/components\/admin\/clients\/shared\/RecordShell'/)
    assert.match(source, /titleAs: 'h1'/)
    // Loading, not found and failure render the shell too: every return of the screen is one.
    assert.ok((source.match(/<RecordShell \{\.\.\.frame\}/g)?.length ?? 0) >= 2, 'a state outside the shell')
    assert.doesNotMatch(source, /min-h-screen|bg-gray-50 p-8/, 'the bare page of the old states')
    assert.doesNotMatch(source, /<h1\b/, 'an h1 of its own next to the shell title')
    assert.doesNotMatch(source, /<main\b/, 'a second main inside the layout main')
    assert.doesNotMatch(source, OLD_FRAMES)
  })
}

test('the proposal reads its failure in the error panel with a retry, not a bare line', () => {
  const source = read('components/admin/partner-proposals/ProposalReview.tsx')
  assert.match(source, /<div role="alert" className=\{ERROR_PANEL\}>/)
  assert.match(source, /className=\{`mt-3 \$\{SECONDARY_ACTION\}`\} onClick=\{load\}/)
})

test('the contract keeps the named way back inside the frame (DS-LAYOUT-006, point 2)', () => {
  const source = read('components/admin/contract/ContractManager.tsx')
  assert.match(source, /closeHref: returnTo \?\? /)
  assert.match(source, /\{returnTo \? \(\s*<a\s+href=\{returnTo\}/)
})

/**
 * #1323: the app users list. Besides the list frame above, the table is the dense table, the
 * nickname is stuck to the left at 390 px, the orderable headers are buttons (`SortHead`), every
 * filter has a label, and no cell prints a fixed "N/A": unknown is `UNKNOWN_VALUE`, as in the record.
 */
test('users/app: dense table with the nickname stuck left, sortable headers by keyboard, labelled filters', () => {
  const source = read('app/[locale]/users/app/page.tsx')
  assert.match(source, /from '@\/components\/ui\/dense-table'/)
  assert.match(source, /<DenseTableScroller>/)
  assert.match(source, /className=\{`\$\{PANEL\} overflow-hidden`\}/)
  assert.match(source, /<th scope="row" className=\{cn\(ROW_HEAD,/)
  assert.ok((source.match(/<SortHead\b/g) ?? []).length >= 3, 'the orderable columns are SortHead buttons')
  assert.doesNotMatch(source, /<th\b[^>]*onClick=/, 'a header that orders on click is out of reach of the keyboard')
  assert.match(source, /<label htmlFor="app-users-search"/)
  assert.match(source, /<label htmlFor=\{id\}>/)
  assert.match(source, /<select id=\{id\}/)
  for (const id of ['app-users-country', 'app-users-platform', 'app-users-access', 'app-users-kind']) {
    assert.match(source, new RegExp(`filterSelect\\('${id}'`), `${id} is not drawn by the labelled filter`)
  }
  assert.doesNotMatch(source, /'N\/A'/)
  assert.doesNotMatch(source, /text-3xl|<Container\b/)
  const refresh = source.match(/<button\b[^>]*onClick=\{refreshAll\}[\s\S]*?>/)?.[0] ?? ''
  assert.match(refresh, /aria-label=/, 'icon-only refresh without an accessible name')
})

test('users/app: a failed read of the list or of the numbers is an error panel with a retry', () => {
  const source = read('app/[locale]/users/app/page.tsx')
  assert.equal(source.match(/role="alert" className=\{(cn\()?ERROR_PANEL/g)?.length, 2)
  assert.doesNotMatch(source, /isLoading \|\| !stats/, 'the numbers wait on the list, or on a stats read that failed')
  assert.match(source, /setStatsFailed\(true\)/)
})

/**
 * #1323: the tourist's record in the record frame of section 2: the drawer strings of page-shell,
 * `RecordShell` and `RecordTabs`, sections in `SECTION_CARD`, one set of tabs, and the fields of
 * the grant and revoke dialogs in `FIELD_*` instead of the `components/ui` inputs (section 7).
 */
test('the app user record: drawer strings, one set of tabs, sections in cards, an error panel to load', () => {
  const drawer = read('components/dashboard/AppUserDrawer.tsx')
  assert.match(drawer, /className=\{DRAWER_OVERLAY\}/)
  assert.match(drawer, /className=\{DRAWER_PANEL\}/)
  assert.match(drawer, /<RecordShell\b/)
  assert.match(drawer, /<RecordTabs\b/)
  assert.match(drawer, /<main className="flex-1 overflow-y-auto p-4 lg:p-8">/)
  assert.match(drawer, /role="alert" className=\{ERROR_PANEL\}/)
  assert.ok((drawer.match(/className=\{SECTION_CARD\}/g) ?? []).length >= 2)
  assert.doesNotMatch(drawer, /bg-red-100 text-red-700/, 'a legitimate history action painted as an error')

  const panel = read('components/admin/credit/CreditPanel.tsx')
  assert.doesNotMatch(panel, /role="tablist"|role="tab"/, 'a second, hand-written tab bar inside the record')
  assert.ok((panel.match(/className=\{SECTION_CARD\}/g) ?? []).length >= 2)
  // Since #1320 lote 10 the own scroll is the dense table's scroll box (`overflow-auto`).
  assert.equal(panel.match(/<DenseTableScroller\b[^>]*>\s*<table/g)?.length, 2, 'a ledger table without its own scroll at 390 px')
})

/**
 * #1323 item 10: the Usage, Value and Content tabs live inside the same record, so they use its
 * strings: sections in `SECTION_CARD`, a failed read in `ERROR_PANEL` with a retry, and every list
 * in the dense table's scroll box, which scrolls at 390 px instead of the record.
 */
test('the insight tabs of the app user record: page-shell sections, error panel, dense tables that scroll', () => {
  const tabs = read('components/dashboard/AppUserInsightTabs.tsx')
  assert.match(tabs, /className=\{SECTION_CARD\}/)
  assert.match(tabs, /role="alert" className=\{ERROR_PANEL\}/)
  assert.equal(tabs.match(/<DenseTableScroller label=/g)?.length, 4, 'a list of the tabs without its own scroll box')
  assert.equal(tabs.match(/<table\b/g)?.length, 4)
  assert.doesNotMatch(tabs, /dangerouslySetInnerHTML=/, 'the tourist comment rendered as HTML')
  assert.doesNotMatch(tabs, /@\/components\/ui\/(input|label|textarea|Container|PageHeader)'/)
})

test('the grant and revoke dialogs: page-shell fields and actions, a footer that wraps at 390 px', () => {
  for (const file of [
    'components/admin/credit/GrantCreditForm.tsx',
    'components/admin/credit/GrantCreditDialog.tsx',
    'components/admin/credit/CreditPanel.tsx',
  ]) {
    const source = read(file)
    assert.doesNotMatch(source, /@\/components\/ui\/(input|label|textarea)'/, `${file}: a third drawing of the field`)
    assert.match(source, /FIELD_(INPUT|LABEL)/, `${file}: no page-shell field`)
    assert.doesNotMatch(source, /border-primary|bg-primary\b/, `${file}: the primary token is not the Tuggi blue`)
  }
  assert.match(read('components/admin/credit/GrantCreditDialog.tsx'), /className=\{SAVE_ACTION\}/)
  assert.match(read('components/admin/credit/DialogShell.tsx'), /mt-6 flex flex-wrap justify-end gap-3/)
})

/**
 * #1320 lote 5: the big pages of the admin container (P3). Each leaves `<Container>` for the
 * frame the context picks ("Escolha da moldura pelo contexto"): app campaigns is a short list
 * with no filter (line 6), so full width with the bar on top, the dense table, and the record in
 * `RecordShell` over the list.
 */
test('app campaigns: full width, h1 in the bar, the dense table in its panel, no Container', () => {
  const page = read('components/admin/app-campaigns/AppCampaignsPageContent.tsx')
  assert.match(page, /className=\{PAGE\}/)
  assert.match(page, /className=\{PAGE_COLUMN\}/)
  assert.doesNotMatch(page, OLD_FRAMES)

  const list = read('components/admin/app-campaigns/AppCampaignsList.tsx')
  assert.match(list, /className=\{TOOLBAR\}/)
  assert.match(list, /<h1 className=\{TOOLBAR_LABEL\}>/)
  assert.match(list, /<div className=\{ICON_BOX\}>/)
  assert.match(list, /className=\{TOOLBAR_COUNT\}/)
  assert.match(list, /className=\{`\$\{PANEL\} overflow-hidden`\}/)
  assert.match(list, /<DenseTableScroller>/)
  assert.match(list, /<th\s+scope="row"\s+className=\{cn\(ROW_HEAD,/)
  assert.match(list, /role="alert" className=\{cn\(ERROR_PANEL/)
  assert.match(list, /cn\(STATUS_PILL\.base, [^)]*STATUS_TONE\[status\]\)/)
  assert.doesNotMatch(list, /\bSIDEBAR\b|\bPAGE_ROW\b|text-tuggi-orange|<h1 className="text-2xl/)
  assert.doesNotMatch(list, /(?<![\w:/-])text-gray-400(?![\w/-])/, 'bare text-gray-400')
  // The name opens the record by keyboard too, not only the click on the row.
  assert.match(list, /<button\s+type="button"\s+onClick=\{\(e\) => \{\s+e\.stopPropagation\(\)\s+onEdit\(c\)/)
})

test('app campaigns: the record is RecordShell in the drawer strings, Esc and focus by useDialogShell', () => {
  const drawer = read('components/admin/app-campaigns/AppCampaignFormDrawer.tsx')
  assert.match(drawer, /className=\{DRAWER_OVERLAY\}/)
  assert.match(drawer, /className=\{DRAWER_PANEL\}/)
  assert.match(drawer, /<RecordShell\b/)
  assert.match(drawer, /useDialogShell\(true, requestClose\)/)
  assert.match(drawer, /<main className="flex-1 overflow-y-auto p-4 lg:p-8">/)
  assert.match(drawer, /className=\{SAVE_ACTION\}/)
  assert.ok((drawer.match(/className=\{FIELD_LABEL\}/g) ?? []).length >= 8)
  assert.doesNotMatch(drawer, /const (INPUT|LABEL|HELP) =/, 'a field drawing of its own')
  assert.doesNotMatch(drawer, /max-w-3xl|fixed inset-0 z-50/, 'the old hand-written drawer')
})

/**
 * #1320 lote 8: the coupon drawer is a record drawer of section 2. It opens over the client record
 * too (#911), so it needs `useDialogShell` and the Escape stack: one key closes only the coupon
 * (`tests/ct/client-record-911.spec.tsx`). The writes are the ones it had; no rule of the coupon moved.
 */
test('coupons: the drawer is RecordShell in the drawer strings, fields of page-shell, the writes as they were', () => {
  const drawer = read('components/admin/CouponFormDrawer.tsx')
  assert.match(drawer, /className=\{DRAWER_OVERLAY\}/)
  assert.match(drawer, /className=\{DRAWER_PANEL\}/)
  assert.match(drawer, /<RecordShell\b[\s\S]*?role="dialog"[\s\S]*?aria-modal="true"/)
  assert.match(drawer, /useDialogShell\(isOpen, requestClose\)/)
  assert.match(drawer, /<main className="flex-1 overflow-y-auto p-4 lg:p-8">/)
  assert.match(drawer, /className=\{SAVE_ACTION\}/)
  assert.match(drawer, /className=\{cn\(SECONDARY_ACTION, /)
  assert.match(drawer, /className=\{CHECKBOX\}/)
  const labels = drawer.match(/<label htmlFor="coupon-[\w-]+" className=\{FIELD_LABEL\}>/g) ?? []
  assert.ok(labels.length >= 10, `${labels.length} labelled fields`)
  assert.doesNotMatch(drawer, /fixed inset-0 z-50|max-w-xl|focus:ring-tuggi-blue\/30/, 'the old hand-written drawer')
  assert.doesNotMatch(drawer, /(?<![\w:/-])text-gray-400(?![\w/-])/, 'bare text-gray-400')
  assert.match(drawer, /fetch\(`\/api\/admin\/coupons\/\$\{coupon\.id\}`, \{\s+method: 'PATCH'/)
  assert.match(drawer, /fetch\('\/api\/admin\/coupons', \{\s+method: 'POST'/)
  assert.match(drawer, /grant_kind === 'minutes'\s+\? \{ grant_kind: form\.grant_kind, grant_minutes: form\.grant_minutes, duration_days: null \}/)
})

/**
 * #1320 lote 8: the drawer of places and events is a record drawer of section 2, the third hand
 * written copy of the header gone. Publication stays at the foot of the rail on a monitor and goes
 * under the form on a phone, where the rail is a strip.
 */
test('places and events: the drawer is RecordShell with RecordTabs, Esc by useDialogShell, the footer of the pattern', () => {
  const drawer = read('components/entity-management/EntityManagementDrawer.tsx')
  assert.match(drawer, /className=\{DRAWER_OVERLAY\}/)
  assert.match(drawer, /className=\{DRAWER_PANEL\}/)
  assert.match(drawer, /<RecordShell\b[\s\S]*?role="dialog"[\s\S]*?aria-modal="true"[\s\S]*?aria-labelledby="entity-drawer-title"/)
  assert.match(drawer, /useDialogShell\(isOpen, onClose\)/)
  assert.match(drawer, /<RecordTabs\b[\s\S]*?footer=\{isDesktop \? railFooter : null\}/)
  assert.match(drawer, /\{!isDesktop && railFooter \? /, 'publication lost below lg')
  assert.match(drawer, /<div className="p-4 lg:p-8 space-y-6">/)
  assert.match(drawer, /className=\{SAVE_ACTION\}/)
  assert.match(drawer, /className=\{SECONDARY_ACTION\}/)
  assert.doesNotMatch(drawer, /<header\b|<aside\b|text-2xl font-extrabold|animate-pulse/, 'the old hand-written header and rail')
  assert.doesNotMatch(drawer, /(?<![\w:/-])text-gray-400(?![\w/-])/, 'bare text-gray-400')
})

/**
 * #1320 lote 8: the POI drawer is the record drawer of section 2, the last hand-written header of
 * the CMS gone. The state and the active switch go to the header controls; the confirmation it
 * asks before a destructive act answers "no" on Escape instead of closing the drawer under it.
 */
test('POIs: the drawer is RecordShell with RecordTabs, Esc by useDialogShell, state in the header controls', () => {
  const drawer = read('components/poi-management/POIDetailsModal.tsx')
  assert.match(drawer, /cn\(DRAWER_OVERLAY, /)
  assert.match(drawer, /className=\{cn\(DRAWER_PANEL, /)
  assert.match(drawer, /<RecordShell\b[\s\S]*?role="dialog"[\s\S]*?aria-modal="true"[\s\S]*?aria-labelledby="poi-drawer-title"/)
  assert.match(drawer, /useDialogShell\(isOpen, requestClose\)/)
  assert.match(drawer, /if \(confirmState\) resolveConfirm\(false\)/)
  assert.match(drawer, /<RecordTabs\b/)
  assert.match(drawer, /cn\(STATUS_PILL\.base, currentPoi\.approved \? STATUS_PILL\.on : STATUS_PILL\.pending\)/)
  assert.doesNotMatch(drawer, /<header\b|<aside\b|text-2xl font-extrabold|animate-pulse/, 'the old hand-written header and rail')
})

/**
 * #1320 lote 9: the route editor is the record drawer of section 2, the third hand-written header
 * of section 2 ("Casca") gone. Opened over the client record (coupons), it joins the stack of
 * `useDialogShell` and Escape closes only it. Map, stops, order and save are the ones they were.
 */
test('routes: the editor is RecordShell with RecordTabs, Esc by useDialogShell, save at the foot of the rail', () => {
  const drawer = read('components/routes/RouteEditorModal.tsx')
  assert.match(drawer, /className=\{cn\(DRAWER_OVERLAY, /)
  assert.match(drawer, /className=\{cn\(DRAWER_PANEL, /)
  assert.match(drawer, /<RecordShell\b[\s\S]*?role="dialog"[\s\S]*?aria-modal="true"[\s\S]*?aria-labelledby="route-drawer-title"/)
  assert.match(drawer, /useDialogShell\(true, handleClose\)/)
  assert.match(drawer, /closeRef=\{closeRef\}/)
  assert.match(drawer, /if \(event\.target === event\.currentTarget\) handleClose\(\)/, 'a click inside the panel closes it')
  assert.match(drawer, /<RecordTabs\b[\s\S]*?footer=\{isDesktop \? railFooter : null\}/)
  assert.match(drawer, /\{!isDesktop && \(\s*<footer\b[\s\S]*?\{railFooter\}<\/footer>/, 'save lost below lg')
  assert.match(drawer, /className=\{cn\(SAVE_ACTION, 'w-full justify-center/)
  assert.match(drawer, /aria-pressed=\{isActive\}/)
  // The loading and failure of the maps loader are drawers too, full width at 390 px.
  assert.equal(drawer.match(/className=\{cn\(DRAWER_PANEL, 'bg-white dark:bg-gray-900 h-full/g)?.length, 2)
  assert.doesNotMatch(drawer, /<aside\b|w-\[85vw\]|fixed inset-0|animate-pulse|Iniciando Editor|Erro ao carregar mapas|parada\{/, 'the old hand-written frame')
  assert.doesNotMatch(drawer, /(?<![\w:/-])text-gray-400(?![\w/-])/, 'bare text-gray-400')
  // What the frame did not touch: the reads and the writes of the editor.
  assert.match(drawer, /fetch\('\/api\/routes\/partners', \{\s+method: 'POST'/)
  assert.match(drawer, /\/api\/pois\/map-bbox/)
  assert.match(drawer, /\/api\/attractions\/coordinates/)
  assert.match(drawer, /waypoints, snap_to_roads: snapToRoads, is_active: isActive,/)
})

test('audit logs: the filters in the rail, the dense table, named pagers, the entry in a record drawer', () => {
  const source = read('components/admin/AdminAuditLogsPageContent.tsx')
  assert.doesNotMatch(source, OLD_FRAMES)
  assert.doesNotMatch(source, /ChevronRight className="w-4 h-4|text-blue-600/, 'the breadcrumb of the old container')
  assert.match(source, /className=\{`\$\{PANEL\} overflow-hidden`\}/)
  assert.match(source, /<DenseTableScroller>/)
  assert.match(source, /<th scope="row" className=\{cn\(ROW_HEAD,/)
  for (const id of ['audit-user-email', 'audit-action', 'audit-entity']) {
    assert.match(source, new RegExp(`<label htmlFor="${id}"`), `${id} without a label`)
  }
  const pagers = source.match(/<button\b(?:(?!<button)[\s\S])*?className=\{PAGER_BUTTON\}/g) ?? []
  assert.equal(pagers.length, 2)
  for (const pager of pagers) assert.match(pager, /aria-label=/)
  assert.match(source, /className=\{DRAWER_OVERLAY\}/)
  assert.match(source, /<RecordShell\b/)
  assert.match(source, /useDialogShell\(true, onClose\)/)
  assert.doesNotMatch(source, /max-w-2xl mx-4/, 'the old centered modal')
  assert.doesNotMatch(source, /(?<![\w:/-])text-gray-400(?![\w/-])/, 'bare text-gray-400')
})

/** Two selects (line 5): full width with the row of filters under the bar, both in the URL. */
test('cancellations: full width with a row of filters, the dense table, named pagers, no Container', () => {
  const source = read('components/admin/AdminCancellationsPageContent.tsx')
  assert.match(source, /className=\{PAGE\}/)
  assert.match(source, /className=\{PAGE_COLUMN\}/)
  assert.match(source, /className=\{TOOLBAR\}/)
  assert.match(source, /<h1 className=\{TOOLBAR_LABEL\}>/)
  assert.match(source, /<div className=\{ICON_BOX\}>/)
  assert.equal(source.match(/cn\(SIDEBAR_SELECT, 'w-auto min-w-\[160px\]'\)/g)?.length, 2)
  const reset = source.match(/<button\b[^>]*CLEAR_FILTERS[^>]*>/)?.[0] ?? ''
  assert.match(reset, /aria-label=/, 'icon-only reset without an accessible name')
  assert.match(source, /className=\{`\$\{PANEL\} overflow-hidden`\}/)
  assert.match(source, /<DenseTableScroller>/)
  assert.match(source, /<th scope="row" className=\{cn\(ROW_HEAD,/)
  assert.match(source, /role="alert" className=\{cn\(ERROR_PANEL/)
  const pagers = source.match(/<button\b(?:(?!<button)[\s\S])*?className=\{PAGER_BUTTON\}/g) ?? []
  assert.equal(pagers.length, 2)
  for (const pager of pagers) assert.match(pager, /aria-label=/)
  assert.doesNotMatch(source, OLD_FRAMES)
  assert.doesNotMatch(source, /\bSIDEBAR\b|\bSIDEBAR_PANEL\b|\bPAGE_ROW\b|text-tuggi-orange/)
  assert.doesNotMatch(source, /(?<![\w:/-])text-gray-400(?![\w/-])/, 'bare text-gray-400')
})

/** A queue (line 7): full width, the total of the bar is what waits, one card per decision. */
test('place changes: a full-width queue, pending total in the bar, cards and fields of the pattern', () => {
  const source = read('components/admin/AdminPlaceChangesPageContent.tsx')
  assert.match(source, /className=\{PAGE\}/)
  assert.match(source, /className=\{PAGE_COLUMN\}/)
  assert.match(source, /className=\{TOOLBAR\}/)
  assert.match(source, /<h1 className=\{TOOLBAR_LABEL\}>/)
  assert.match(source, /<div className=\{ICON_BOX\}>/)
  assert.match(source, /<span className=\{TOOLBAR_COUNT\}>\{loading \? ' ' : rows\.length\}<\/span>/)
  assert.match(source, /<li data-change=\{row\.requestId\} className=\{cn\(CARD,/)
  assert.match(source, /<span className=\{TAG\}>/)
  assert.match(source, /cn\(FIELD_INPUT, 'resize-none text-sm', noteMissing && FIELD_INPUT_INVALID\)/)
  assert.match(source, /role="alert" className=\{cn\(ERROR_PANEL/)
  assert.doesNotMatch(source, OLD_FRAMES)
  assert.doesNotMatch(source, /\bSIDEBAR\b|\bPAGE_ROW\b|text-tuggi-orange|rounded-md/)
  assert.doesNotMatch(source, /(?<![\w:/-])text-gray-400(?![\w/-])/, 'bare text-gray-400')
})

/**
 * Public names, a queue (line 7): the select of the lists picks a list inside its block and does
 * not filter the page (§9), so full width, the open reports in the total of the bar.
 */
test('public names: a full-width queue, open reports in the bar, the blocks in the panel, a dense table', () => {
  const page = read('components/admin/public-names/PublicNamesPageContent.tsx')
  assert.match(page, /className=\{PAGE\}/)
  assert.match(page, /className=\{PAGE_COLUMN\}/)
  assert.match(page, /className=\{TOOLBAR\}/)
  assert.match(page, /<h1 className=\{TOOLBAR_LABEL\}>/)
  assert.match(page, /<div className=\{ICON_BOX\}>/)
  assert.match(page, /<IdentityReportsBand onTotal=\{setOpen\} \/>/)
  assert.doesNotMatch(page, OLD_FRAMES)
  assert.doesNotMatch(page, /\bSIDEBAR\b|\bPAGE_ROW\b|text-tuggi-orange/)

  const queue = read('components/admin/public-names/ReportsQueue.tsx')
  assert.match(queue, /className=\{cn\(PANEL, /)
  assert.match(queue, /<DenseTableScroller>/)
  assert.equal(queue.match(/className=\{HEAD_SOLO\}/g)?.length, 6)
  assert.match(queue, /role="alert" className=\{cn\(ERROR_PANEL/)
  const lists = read('components/admin/public-names/FilterLists.tsx')
  assert.match(lists, /className=\{cn\(PANEL, /)
  assert.match(lists, /role="alert" className=\{cn\(ERROR_PANEL/)
  for (const source of [queue, lists]) assert.doesNotMatch(source, /rounded-3xl border border-gray-200 bg-white p-4/, 'the hand-written block')
})

test('the bare /admin/audit-logs only redirects: no intl tree prerendered without its provider', () => {
  const source = read('app/admin/audit-logs/page.tsx')
  assert.match(source, /redirect\('\/en\/admin\/audit-logs'\)/)
  assert.doesNotMatch(source, /from 'next-intl'|^'use client'/m)
  assert.match(read('app/[locale]/admin/audit-logs/page.tsx'), /from '@\/components\/admin\/AdminAuditLogsPageContent'/)
})

/**
 * #1320 lote 6. Coupons, a search and one select of state over a page of 20 (line 5): full width
 * with the row of filters under the bar. The list is shared with the client record, which mounts it
 * without the bar and keeps its own button (#911).
 */
test('coupons: full width, the bar with the links and the main action, a row of filters, the dense table', () => {
  const page = read('components/admin/AdminCouponsPageContent.tsx')
  assert.match(page, /className=\{PAGE\}/)
  assert.match(page, /className=\{PAGE_COLUMN\}/)
  assert.doesNotMatch(page, OLD_FRAMES)

  const list = read('components/admin/CouponsListAdmin.tsx')
  assert.match(list, /className=\{TOOLBAR\}/)
  assert.match(list, /<h1 className=\{TOOLBAR_LABEL\}>/)
  assert.match(list, /<div className=\{ICON_BOX\}>/)
  assert.match(list, /className=\{TOOLBAR_COUNT\}/)
  assert.match(list, /className=\{PRIMARY_ACTION\}/)
  assert.match(list, /className=\{cn\(SEARCH_INPUT,/)
  assert.equal(list.match(/cn\(SIDEBAR_SELECT, 'w-auto min-w-\[160px\]'\)/g)?.length, 1)
  const reset = list.match(/<button\b[^>]*CLEAR_FILTERS[^>]*>/)?.[0] ?? ''
  assert.match(reset, /aria-label=/, 'icon-only reset without an accessible name')
  assert.match(list, /className=\{`\$\{PANEL\} overflow-hidden`\}/)
  assert.match(list, /<DenseTableScroller>/)
  assert.match(list, /<th scope="row" className=\{cn\(ROW_HEAD,/)
  assert.match(list, /role="alert" className=\{cn\(ERROR_PANEL/)
  assert.match(list, /cn\(STATUS_PILL\.base, c\.is_active \? STATUS_PILL\.on : STATUS_PILL\.off\)/)
  const pagers = list.match(/<button\b(?:(?!<button)[\s\S])*?className=\{PAGER_BUTTON\}/g) ?? []
  assert.equal(pagers.length, 2)
  for (const pager of pagers) assert.match(pager, /aria-label=/)
  assert.doesNotMatch(list, /\bSIDEBAR\b|\bPAGE_ROW\b|text-tuggi-orange|<h1 className="text-2xl|<table className="min-w-full/)
  assert.doesNotMatch(list, /(?<![\w:/-])text-gray-400(?![\w/-])/, 'bare text-gray-400')
})

/** Coupon owners, one table and no filter (line 6): full width, the totals are facts of the bar. */
test('coupon owners: full width, the totals in the bar and not in cards, the dense table, no Container', () => {
  const source = read('components/admin/AdminCouponOwnersPageContent.tsx')
  assert.match(source, /className=\{PAGE\}/)
  assert.match(source, /className=\{PAGE_COLUMN\}/)
  assert.match(source, /className=\{TOOLBAR\}/)
  assert.match(source, /<h1 className=\{TOOLBAR_LABEL\}>/)
  assert.match(source, /<div className=\{ICON_BOX\}>/)
  assert.match(source, /<span className=\{TOOLBAR_COUNT\}>\{loading \? ' ' : owners\.length\}<\/span>/)
  for (const key of ['totalRedemptions', 'convertedToPaid', 'daysGranted', 'hoursGranted']) {
    assert.match(source, new RegExp(`fact\\(t\\('${key}'\\)`), `${key} is not a fact of the bar`)
  }
  assert.match(source, /className=\{`\$\{PANEL\} overflow-hidden`\}/)
  assert.match(source, /<DenseTableScroller>/)
  assert.match(source, /<th scope="row" className=\{cn\(ROW_HEAD,/)
  assert.match(source, /role="alert" className=\{cn\(ERROR_PANEL/)
  assert.doesNotMatch(source, OLD_FRAMES)
  assert.doesNotMatch(source, /\bSIDEBAR\b|\bPAGE_ROW\b|text-tuggi-orange|rounded-lg border border-gray-200 bg-white p-4/)
  assert.doesNotMatch(source, /(?<![\w:/-])text-gray-400(?![\w/-])/, 'bare text-gray-400')
})

/** Coupon redemptions, the code and one select of owner (line 5): full width, the totals in the bar. */
test('coupon redemptions: full width, a row of filters, hours and days as two facts of the bar, the dense table', () => {
  const source = read('components/admin/AdminCouponRedemptionsPageContent.tsx')
  assert.match(source, /className=\{PAGE\}/)
  assert.match(source, /className=\{PAGE_COLUMN\}/)
  assert.match(source, /className=\{TOOLBAR\}/)
  assert.match(source, /<h1 className=\{TOOLBAR_LABEL\}>/)
  assert.match(source, /<div className=\{ICON_BOX\}>/)
  assert.match(source, /data-testid="total-hours"/)
  assert.match(source, /data-testid="total-days"/)
  assert.match(source, /className=\{cn\(SEARCH_INPUT,/)
  assert.equal(source.match(/cn\(SIDEBAR_SELECT, 'w-auto min-w-\[160px\]'\)/g)?.length, 1)
  const reset = source.match(/<button\b[^>]*CLEAR_FILTERS[^>]*>/)?.[0] ?? ''
  assert.match(reset, /aria-label=/, 'icon-only reset without an accessible name')
  assert.match(source, /className=\{`\$\{PANEL\} overflow-hidden`\}/)
  assert.match(source, /<DenseTableScroller>/)
  assert.match(source, /<th scope="row" className=\{cn\(ROW_HEAD,/)
  assert.match(source, /role="alert" className=\{cn\(ERROR_PANEL/)
  const pagers = source.match(/<button\b(?:(?!<button)[\s\S])*?className=\{PAGER_BUTTON\}/g) ?? []
  assert.equal(pagers.length, 2)
  for (const pager of pagers) assert.match(pager, /aria-label=/)
  assert.doesNotMatch(source, OLD_FRAMES)
  assert.doesNotMatch(source, /\bSIDEBAR\b|\bPAGE_ROW\b|text-tuggi-orange|rounded-lg border border-gray-200 bg-white p-4/)
  assert.doesNotMatch(source, /(?<![\w:/-])text-gray-400(?![\w/-])/, 'bare text-gray-400')
})

/**
 * Route review, a queue with no filter (line 7, BR-ROTA-006 item 3: no priority by rule): full
 * width, the total of the bar is what waits, and a version opens in a record drawer over the queue.
 */
test('route review: a full-width queue, pending total in the bar, the dense table, the version in RecordShell', () => {
  const source = read('components/admin/route-review/RouteReviewPageContent.tsx')
  assert.match(source, /className=\{PAGE\}/)
  assert.match(source, /className=\{PAGE_COLUMN\}/)
  assert.match(source, /className=\{TOOLBAR\}/)
  assert.match(source, /<h1 className=\{TOOLBAR_LABEL\}>/)
  assert.match(source, /<div className=\{ICON_BOX\}>/)
  assert.match(source, /<span className=\{TOOLBAR_COUNT\}>\{loading \|\| listError \? ' ' : items\.length\}<\/span>/)
  assert.match(source, /className=\{`\$\{PANEL\} overflow-hidden`\}/)
  assert.match(source, /<DenseTableScroller>/)
  assert.match(source, /<th scope="row" className=\{cn\(ROW_HEAD,/)
  assert.match(source, /role="alert" className=\{ERROR_PANEL\}/)
  assert.match(source, /className=\{DRAWER_OVERLAY\}/)
  assert.match(source, /className=\{DRAWER_PANEL\}/)
  assert.match(source, /<RecordShell\b/)
  assert.match(source, /useDialogShell\(true, onClose\)/)
  assert.match(source, /<section aria-labelledby="rr-stops" className=\{SECTION_CARD\}>/)
  assert.match(source, /className=\{SAVE_ACTION\}/)
  assert.doesNotMatch(source, OLD_FRAMES)
  assert.doesNotMatch(source, /variant="cta"|\bSIDEBAR\b|\bPAGE_ROW\b|text-tuggi-orange|lg:grid-cols-\[minmax/)
  assert.doesNotMatch(source, /(?<![\w:/-])text-gray-400(?![\w/-])/, 'bare text-gray-400')
})

/** Story feedback (line 4): three selects in the URL over a paged base, the order in the headers. */
test('story feedback: labelled filters in the rail, sortable headers of the dense table, named pagers', () => {
  const source = read('components/admin/AdminStoryFeedbackPageContent.tsx')
  for (const id of ['story-feedback-kind', 'story-feedback-lang', 'story-feedback-reason']) {
    assert.match(source, new RegExp(`<label htmlFor="${id}"`), `${id} without a label`)
  }
  assert.equal(source.match(/className=\{SIDEBAR_SELECT\}/g)?.length, 3)
  assert.match(source, /<SortHead column=\{key\}/)
  assert.match(source, /className=\{`\$\{PANEL\} overflow-hidden`\}/)
  assert.match(source, /<DenseTableScroller>/)
  assert.match(source, /<th scope="row" className=\{cn\(ROW_HEAD,/)
  assert.match(source, /role="alert" className=\{ERROR_PANEL\}/)
  const pagers = source.match(/<button\b(?:(?!<button)[\s\S])*?className=\{PAGER_BUTTON\}/g) ?? []
  assert.equal(pagers.length, 2)
  for (const pager of pagers) assert.match(pager, /aria-label=/)
  assert.doesNotMatch(source, OLD_FRAMES)
  assert.doesNotMatch(source, /text-tuggi-orange|<table className="min-w-full|rounded-md border/)
  assert.doesNotMatch(source, /(?<![\w:/-])text-gray-400(?![\w/-])/, 'bare text-gray-400')
})

/**
 * #1320 lote 7a. The CMS team member is a record in a page (line 2): `RecordShell` with the `h1`,
 * closing back to the team list. The form keeps its writes as they were (#969: the e-mail and the
 * role are fixed after creation, the PATCH sends only name, state and modules) and wears the record
 * fields, sections and footer of section 2.
 */
test('CMS user record: closes to the team list, the localized new and edit routes render it', () => {
  const source = read('components/admin/CmsUserRecordPage.tsx')
  assert.match(source, /closeHref: '\/admin\/users'/)
  assert.match(source, /cmsUser\?\.role !== 'admin'/, 'the role check left the page')
  assert.match(read('app/[locale]/admin/users/new/page.tsx'), /<CmsUserRecordPage \/>/)
  assert.match(read('app/[locale]/admin/users/[userId]/edit/page.tsx'), /<CmsUserRecordPage userId=\{userId\} \/>/)
})

test('CMS user record: after creating, the page goes to the team list, never to /admin/users/<id>', () => {
  // `/admin/users/<id>` is the app user record: with the id of a CMS user it opened an empty drawer.
  const source = read('components/admin/CmsUserRecordPage.tsx')
  assert.doesNotMatch(source, /window\.location\.href|`\/admin\/users\/\$\{/, 'a destination built from the new id')
  const pushes = source.match(/onSubmit=\{\(\) => \{\s*router\.push\('([^']+)'\)/g) ?? []
  assert.equal(pushes.length, 2, 'create and edit both close with router.push')
  for (const push of pushes) assert.match(push, /router\.push\('\/admin\/users'\)/)
})

test('CMS user form: page-shell fields with a label each, sections, the footer with Cancel and Save', () => {
  const source = read('components/admin/UserFormAdmin.tsx')
  for (const id of ['email', 'full_name', 'password', 'role', 'client_id']) {
    assert.match(source, new RegExp(`<label htmlFor="cms-user-${id}" className=\\{FIELD_LABEL\\}>`), `${id} without a label`)
    assert.match(source, new RegExp(`id="cms-user-${id}"[\\s\\S]*?className=\\{fieldClass\\('${id}'\\)\\}`), `${id} not in FIELD_INPUT`)
  }
  assert.match(source, /cn\(FIELD_INPUT, '[^']*', errors\[name\] && FIELD_INPUT_INVALID\)/)
  assert.match(source, /'aria-invalid': true, 'aria-describedby'/)
  assert.equal(source.match(/<section className=\{SECTION_CARD\}/g)?.length, 2)
  assert.match(source, /className=\{SECTION_TITLE\}/)
  assert.equal(source.match(/className=\{CHECKBOX\}/g)?.length, 2)
  assert.match(source, /<footer className="flex flex-wrap items-center justify-between gap-3 border-t/)
  assert.match(source, /<button type="submit" disabled=\{isLoading\} className=\{SAVE_ACTION\}>/)
  assert.match(source, /className=\{cn\(SECONDARY_ACTION, 'disabled:opacity-50'\)\}/)
  assert.doesNotMatch(source, /bg-blue-600|focus:ring-blue-500|rounded-lg border border-gray-300|bg-gray-200 text-gray-800/, 'the old form classes')
  assert.doesNotMatch(source, /(?<![\w:/-])text-gray-400(?![\w/-])/, 'bare text-gray-400')
})

test('CMS user form: the writes are the ones of #969, the frame did not touch them', () => {
  const source = read('components/admin/UserFormAdmin.tsx')
  assert.match(source, /const endpoint = user\s*\? `\/api\/admin\/users\/\$\{user\.id\}`\s*: '\/api\/admin\/users'/)
  assert.match(source, /const method = user \? 'PATCH' : 'POST'/)
  assert.match(source, /const payload = user \? \{\s*full_name: formData\.full_name,\s*is_active: formData\.is_active,\s*enabled_modules:/)
  assert.match(source, /fetch\(`\/api\/admin\/users\/\$\{user\.id\}\/password-link`, \{ method: 'POST' \}\)/)
  assert.match(source, /disabled=\{isLoading \|\| !!user\}\s*readOnly=\{!!user\}/, 'the e-mail is editable again')
})

test('the bare /admin/users/new and /admin/users/[userId]/edit only redirect to the localized record', () => {
  const created = read('app/admin/users/new/page.tsx')
  assert.match(created, /redirect\('\/en\/admin\/users\/new'\)/)
  const edited = read('app/admin/users/[userId]/edit/page.tsx')
  assert.match(edited, /redirect\(`\/en\/admin\/users\/\$\{encodeURIComponent\(userId\)\}\/edit`\)/)
  for (const source of [created, edited]) {
    assert.doesNotMatch(source, /from 'next-intl'|^'use client'|UserFormAdmin/m)
  }
})

/**
 * #1320 lote 7a. `/users/cms`, the CMS team by URL: one search over a team that fits in one screen
 * (line 5). The numbers are facts of the bar, the table is the dense table, and the invite is a
 * record drawer whose call stays `POST /api/admin/cms-users` (#941).
 */
test('users/cms: the numbers in the bar, one search, the dense table, the invite in a record drawer', () => {
  const source = read('app/[locale]/users/cms/page.tsx')
  assert.match(source, /className=\{PAGE\}/)
  assert.doesNotMatch(source, /StatCard/, 'numbers in cards that repeat the bar')
  for (const label of ['Ativos', 'Admins', 'Editors']) {
    assert.match(source, new RegExp(`fact\\('${label}', stats\\.`), `${label} is not a fact of the bar`)
  }
  assert.match(source, /className=\{SEARCH_INPUT\}/)
  assert.match(source, /<button\b[^>]*onClick=\{fetchUsers\}[^>]*aria-label=\{t\('actions\.update'\)\}/)
  assert.match(source, /className=\{`\$\{PANEL\} overflow-hidden`\}/)
  assert.match(source, /<DenseTableScroller>/)
  assert.match(source, /<th scope="row" className=\{cn\(ROW_HEAD,/)
  assert.match(source, /role="alert" className=\{cn\(ERROR_PANEL/)
  assert.doesNotMatch(source, /MoreVertical/, 'the action button that did nothing')
  assert.match(source, /className=\{DRAWER_OVERLAY\}/)
  assert.match(source, /className=\{DRAWER_PANEL\}/)
  assert.match(source, /<RecordShell\b/)
  assert.match(source, /useDialogShell\(isOpen, requestClose\)/)
  assert.equal(source.match(/className=\{FIELD_INPUT\}/g)?.length, 3)
  assert.match(source, /fetch\('\/api\/admin\/cms-users', \{\s*method: 'POST',/)
  assert.match(source, /fetch\(`\/api\/admin\/users\/\$\{user\.id\}`, \{\s*method: 'PATCH',[\s\S]*?body: JSON\.stringify\(\{ is_active: !user\.is_active \}\)/)
  assert.doesNotMatch(source, OLD_FRAMES)
  assert.doesNotMatch(source, /<main\b/, 'a second main inside the group main')
  assert.doesNotMatch(source, /text-3xl|from-tuggi-blue to-purple-500|zoom-in-95|max-w-md mx-4/, 'the old header, avatar or centered modal')
  assert.doesNotMatch(source, /(?<![\w:/-])text-gray-400(?![\w/-])/, 'bare text-gray-400')
})

/**
 * #1320 lote 7a. The client's panel (line 1): the dashboard frame, the numbers in compact
 * `StatCard`, the distribution in a `WidgetCard`. Loading, empty and failure stay in the frame,
 * and the failure has a retry.
 */
test('clients/dashboard: numbers in StatCard, the distribution in WidgetCard, a failure with a retry', () => {
  const source = read('app/[locale]/clients/dashboard/page.tsx')
  assert.equal(source.match(/<StatCard size="compact"/g)?.length, 3)
  assert.match(source, /<WidgetCard>/)
  assert.match(source, /<SectionHeader as="h2"/)
  assert.match(source, /<h1 className=\{REPORT_TITLE\}>/)
  assert.match(source, /role="alert" className=\{ERROR_PANEL\}/)
  assert.match(source, /onClick=\{load\} className=\{`\$\{SECONDARY_ACTION\}/)
  assert.ok((source.match(/<div className=\{DASHBOARD_PAGE\}>/g)?.length ?? 0) >= 3, 'a state outside the frame')
  assert.match(source, /fetch\('\/api\/clients\/dashboard'\)/)
  assert.match(source, /router\.replace\('\/clients\/coordinator'\)/)
  assert.doesNotMatch(source, /tuggi-card|bg-blue-600|text-indigo-600|className="p-6"|animate-pulse/)
})

/**
 * #1320 lote 7b. `clients/my-pois`, the POIs one client created (line 6): full width, the total in
 * the bar, the cards of the pattern with the state pill. Loading, empty and failure keep the frame,
 * and the failure has a retry. The reads and writes are the ones the page had.
 */
test('clients/my-pois: cards of the pattern with the state pill, every state inside the frame', () => {
  const source = read('app/[locale]/clients/my-pois/page.tsx')
  assert.equal(source.match(/return \(/g)?.length, 1, 'a state returned outside the frame')
  assert.match(source, /className=\{cn\(CARD, /)
  assert.match(source, /STATUS_PILL\.base, p\.approved \? STATUS_PILL\.on : STATUS_PILL\.pending/)
  assert.match(source, /role="status" className=\{cn\(STATE_PANEL/)
  assert.match(source, /role="alert" className=\{ERROR_PANEL\}/)
  assert.match(source, /onClick=\{load\} className=\{cn\(SECONDARY_ACTION/)
  assert.match(source, /fetch\('\/api\/clients\/my-pois'\)/)
  assert.match(source, /fetch\(`\/api\/clients\/pois\/\$\{id\}`, \{ method: 'DELETE' \}\)/)
  assert.match(source, /fetch\(`\/api\/clients\/pois\/\$\{id\}`, \{\s*method: 'PATCH',/)
  assert.doesNotMatch(source, /border rounded-md bg-white|bg-blue-600|bg-red-600/, 'the old card and buttons')
  assert.doesNotMatch(source, /(?<![\w:/-])text-gray-400(?![\w/-])/, 'bare text-gray-400')
  assert.doesNotMatch(source, OLD_FRAMES)
})

/**
 * #1320 lote 7b. `dashboard/my-clients`, the clients of one coordinator (line 6): full width, the
 * total in the bar, each client a card that opens its record in a drawer (section 2) with the CMS
 * users linked to it. The reads are the ones the page had.
 */
test('dashboard/my-clients: the clients in cards, the client in a record drawer, the reads as they were', () => {
  const page = read('app/[locale]/dashboard/my-clients/page.tsx')
  assert.match(page, /await requireAccess\('\/dashboard\/my-clients', locale\)/, 'the access check left the page')
  assert.match(page, /return <ClientDashboard \/>/)
  assert.doesNotMatch(page, /text-3xl|space-y-6/, 'the old header around the list')
  const source = read('components/clients/ClientDashboard.tsx')
  assert.match(source, /onClick=\{\(\) => openClient\(client\)\}\s*className=\{cn\(CARD, /)
  assert.match(source, /className=\{DRAWER_OVERLAY\}/)
  assert.match(source, /className=\{DRAWER_PANEL\}/)
  assert.match(source, /<RecordShell\b[\s\S]*?role="dialog"[\s\S]*?aria-modal="true"/)
  assert.match(source, /useDialogShell\(selectedClient !== null, requestClose\)/)
  assert.match(source, /<section className=\{SECTION_CARD\}>/)
  assert.match(source, /className=\{cn\(TAG, /)
  assert.match(source, /role="status" className=\{cn\(STATE_PANEL/)
  assert.match(source, /fetch\('\/api\/clients\/my-clients'\)/)
  assert.match(source, /fetch\(`\/api\/clients\/\$\{clientId\}\/users`\)/)
  assert.doesNotMatch(source, /<main\b/, 'a second main inside the group main')
  assert.doesNotMatch(source, /bg-gradient-to-r|bg-yellow-50|bg-blue-50 border-blue-300/, 'the old panel, empty box or selection')
  assert.doesNotMatch(source, /(?<![\w:/-])text-gray-400(?![\w/-])/, 'bare text-gray-400')
})

/**
 * #1320 lote 7b. Newsletter and push are pages of sections (line 3): the title and the sections in
 * the rail, the open section under the bar of section 5, the legacy cards now `SECTION_CARD`. Both
 * send to users, so the frame is held to have left the send exactly where it was: the confirmation
 * dialog between the button and the call, the same guards, the same service calls.
 */
test('the section bar is one string: the summary bar without sticky, its title an h2', () => {
  assert.equal(shell.SECTION_BAR, shell.TOOLBAR.replace(' lg:sticky lg:top-0 lg:z-30', '').replace('mb-8', 'mb-6'))
  for (const file of ['components/marketing/newsletter/NewsletterManager.tsx', 'components/marketing/notifications/NotificationManager.tsx']) {
    const source = read(file)
    assert.match(source, /<div className=\{SECTION_BAR\}>\s*<div className=\{SECTION_BAR_ROW\}>/, `${file}: no section bar`)
    assert.match(source, /<h2 className=\{SECTION_BAR_TITLE\}>/, `${file}: the open section is not the h2 of the bar`)
    assert.match(source, /aria-current=\{\w+ === [\w.]+ \? 'page' : undefined\}/, `${file}: the open section is not marked`)
    assert.doesNotMatch(source, /<main\b/, `${file}: a second main inside the group main`)
    assert.doesNotMatch(source, /variant="cta"|text-3xl|tuggi-purple|tuggi-green/, `${file}: the old header, the cta or a dead colour`)
    assert.doesNotMatch(source, /(?<![\w:/-])text-gray-400(?![\w/-])/, `${file}: bare text-gray-400`)
  }
})

test('every page of sections reads its bar from page-shell, none writes the string by hand', () => {
  for (const file of SECTION_RAIL) {
    const source = read(file)
    assert.match(source, /<div className=\{SECTION_BAR\}>/, `${file}: the section bar written by hand`)
    assert.match(source, /className=\{SECTION_BAR_TITLE\}/, `${file}: the section title written by hand`)
    assert.equal(source.includes(shell.SECTION_BAR), false, `${file}: a copy of the SECTION_BAR string`)
  }
})

test('the marketing layout is the gate only: the page draws its own frame', () => {
  const source = read('app/[locale]/dashboard/marketing/layout.tsx')
  assert.match(source, /if \(!isLoading && !enabled\) router\.replace\('\/dashboard'\)/, 'the gate left the layout')
  assert.match(source, /return <>\{children\}<\/>;/)
  assert.doesNotMatch(source, /min-h-screen|p-6 lg:p-8/, 'a second frame around the page')
})

test('newsletter: the send and the schedule still open the confirmation, the calls are the ones they were', () => {
  const source = read('components/marketing/newsletter/NewsletterManager.tsx')
  assert.match(source, /onClick=\{\(\) => openConfirm\('send'\)\}\s*disabled=\{!canEdit \|\| locked \|\| busy !== null \|\| !contentReady \|\| !audienceReady\}/)
  assert.match(source, /onClick=\{\(\) => openConfirm\('schedule'\)\}\s*disabled=\{!canEdit \|\| locked \|\| !scheduleAt \|\| busy !== null \|\| !contentReady \|\| !audienceReady\}/)
  assert.match(source, /await NewsletterService\.send\(campaign\.id\)/)
  assert.match(source, /await NewsletterService\.schedule\(campaign\.id, new Date\(scheduleAt\)\.toISOString\(\)\)/)
  assert.match(source, /onConfirm=\{\(\) => \(confirm\?\.mode === 'schedule' \? handleSchedule\(\) : handleSend\(\)\)\}/)
  assert.equal(source.match(/<div className=\{SECTION_CARD\}>/g)?.length, 2)
  assert.match(source, /className=\{cn\(SAVE_ACTION, 'w-full justify-center'\)\}/)
})

test('push: the send still opens the confirmation under the same guard, the audience card is a section', () => {
  const source = read('components/marketing/notifications/NotificationManager.tsx')
  assert.match(source, /onClick=\{\(\) => setConfirmOpen\(true\)\}\s*disabled=\{!canOpenConfirm\}/)
  assert.match(source, /onConfirm=\{handleSend\}/)
  assert.ok((source.match(/<div className=\{SECTION_CARD\}>/g)?.length ?? 0) >= 5, 'a legacy card left in the composer')
  assert.match(source, /<h2 className=\{SECTION_TITLE\}>\s*<Sparkles\b/, 'the content card lost its h2')
  const audience = read('components/marketing/shared/AudienceFilter.tsx')
  assert.match(audience, /<section className=\{SECTION_CARD\}>/)
  assert.doesNotMatch(audience, /components\/ui\/card'|tuggi-purple/)
})

/**
 * #1320 lote 9: the two marketing histories leave the legacy `Card`. The queue is a section card,
 * the history a panel of one row per campaign (a row opens its numbers or carries chips, which no
 * column holds), the state a pill of page-shell. The cancel writes a status, as before.
 */
test('marketing histories: the queue in a section card, the history in a panel, pills and errors of page-shell', () => {
  for (const file of ['components/marketing/newsletter/NewsletterHistory.tsx', 'components/marketing/notifications/NotificationHistory.tsx']) {
    const source = read(file)
    assert.match(source, /<section className=\{SECTION_CARD\}>\s*<h2 className=\{SECTION_TITLE\}>/, `${file}: the queue is not a section`)
    assert.match(source, /<section className=\{cn\(PANEL, 'overflow-hidden'\)\}>/, `${file}: the history is not a panel`)
    assert.match(source, /STATUS_PILL\.base/, `${file}: a state without the pill`)
    assert.match(source, /role="alert" className=\{(?:cn\()?(?:ERROR_PANEL|FIELD_WARNING)/, `${file}: a failure outside the pattern`)
    assert.doesNotMatch(source, /components\/ui\/card'|<Card\b|tuggi-purple|tuggi-green|text-tuggi-orange/, `${file}: the legacy card or a dead colour`)
    assert.doesNotMatch(source, /(?<![\w:/-])text-gray-400(?![\w/-])/, `${file}: bare text-gray-400`)
  }
  const newsletter = read('components/marketing/newsletter/NewsletterHistory.tsx')
  assert.match(newsletter, /aria-expanded=\{open\}/)
  assert.match(newsletter, /await NewsletterService\.cancelCampaign\(id\)/)
  const push = read('components/marketing/notifications/NotificationHistory.tsx')
  assert.match(push, /className=\{SEARCH_INPUT\}/)
  assert.equal(push.match(/className=\{PAGER_BUTTON\}/g)?.length, 2)
  assert.match(push, /aria-label=\{t\('history\.next'\)\}/)
  assert.match(push, /await NotificationService\.cancelScheduled\(item\.id\)/)
  assert.match(push, /NotificationService\.getLogs\(\{\s+limit: PAGE_SIZE,\s+offset: page \* PAGE_SIZE,\s+search,/)
})

test('push templates: the form is a section card of labelled page-shell fields, each template a card of the list', () => {
  const source = read('components/marketing/notifications/TemplateManager.tsx')
  assert.match(source, /<section className=\{SECTION_CARD\}>/)
  for (const id of ['name', 'title', 'body', 'image']) {
    assert.match(source, new RegExp(`<label htmlFor="tpl-${id}" className=\\{FIELD_LABEL\\}>`), `${id} without its label`)
  }
  assert.equal(source.match(/className=\{FIELD_INPUT\}/g)?.length, 3)
  assert.match(source, /className=\{cn\(FIELD_INPUT, 'resize-none'\)\}/)
  assert.equal(source.match(/aria-required="true"/g)?.length, 3)
  assert.match(source, /className=\{cn\(CARD, /)
  assert.match(source, /className=\{SAVE_ACTION\} onClick=\{handleSave\}/)
  assert.match(source, /className=\{PRIMARY_ACTION\}/)
  assert.doesNotMatch(source, /components\/ui\/(card|input|textarea|label)'|bg-blue-600|bg-gray-900/, 'the legacy card, field or button')
  assert.doesNotMatch(source, /(?<![\w:/-])text-gray-400(?![\w/-])/, 'bare text-gray-400')
  assert.match(source, /await NotificationService\.createTemplate\(formData as any\)/)
  assert.match(source, /await NotificationService\.updateTemplate\(editingId, formData\)/)
  assert.match(source, /if \(!confirm\(t\('delete_confirm'\)\)\) return;/)
})

test('partner messages: the list in the dense table, the blocks in section cards, every field labelled in page-shell', () => {
  const source = read('components/marketing/notifications/PartnerMessagePanel.tsx')
  assert.match(source, /<section className=\{cn\(PANEL, 'overflow-hidden'\)\}>/)
  assert.match(source, /<DenseTableScroller>/)
  assert.equal(source.match(/<th scope="col" className=\{HEAD_SOLO(?:_NUM)?\}>/g)?.length, 8)
  assert.match(source, /<th scope="row" className=\{cn\(ROW_HEAD, /)
  assert.ok((source.match(/className=\{(?:cn\()?SECTION_CARD/g)?.length ?? 0) >= 6, 'a legacy card is left')
  for (const id of ['pm-client', 'pm-status', 'pm-sender', 'pm-requested-by', 'pm-requested-at', 'pm-button-kind', 'pm-button-ref', 'pm-send-at', 'pm-reason']) {
    assert.match(source, new RegExp(`<label htmlFor="${id}" className=\\{FIELD_LABEL\\}>`), `${id} without its label`)
  }
  assert.match(source, /<label htmlFor=\{id\} className=\{FIELD_LABEL\}>/)
  assert.match(source, /role="group" aria-labelledby="pm-languages"/)
  assert.doesNotMatch(source, /components\/ui\/(card|input|textarea|label|select)'/, 'the legacy card or field')
  assert.doesNotMatch(source, /(?<![\w:/-])text-gray-400(?![\w/-])/, 'bare text-gray-400')
  // The writes are the ones of #1264.
  assert.match(source, /call\(`\$\{API\}\/\$\{id\}\/decision`, \{\s+method: 'POST'/)
  assert.match(source, /action === 'refuse' \|\| action === 'cancel' \? \{ action, reason \} : action === 'schedule' \? \{ action, local_send_at: sendAt \} : \{ action \}/)
})

/**
 * #1320 lote 10: the six findings of the design's validation by image. Form only: the reads, the
 * writes and the routes are the ones they were.
 */
test('the rail sticks at top-0 like the summary bar, so both start on the same line in every rail page', () => {
  assert.match(shell.SIDEBAR_PANEL, /(^| )lg:sticky( |$)/)
  assert.match(shell.SIDEBAR_PANEL, /(^| )lg:top-0( |$)/)
  assert.match(shell.TOOLBAR, /(^| )lg:top-0( |$)/)
  assert.doesNotMatch(shell.SIDEBAR_PANEL, /lg:top-24/, 'the offset made for a window that scrolls')
  // What sits above the rail at rest (Header 3.5rem, PAGE lg:p-8 2rem, PAGE_ROW pt-6 1.5rem) plus 2rem of air.
  assert.match(shell.SIDEBAR_PANEL, /lg:max-h-\[calc\(100vh-9rem\)\]/)
  const finance = read('app/[locale]/finance/layout.tsx')
  assert.match(finance, /hasModule\(MODULES\.FINANCE\)/, 'the gate of the module is still there')
  assert.match(finance, /router\.replace\('\/dashboard'\)/)
})

test('app users: the eight numbers are compact StatCards, two to a row at 390 and four from md', () => {
  const source = read('app/[locale]/users/app/page.tsx')
  const row = source.match(/<StatCardRow columns=\{4\} className="mb-6">([\s\S]*?)<\/StatCardRow>/)?.[1] ?? ''
  assert.equal(row.match(/<StatCard\b/g)?.length, 8)
  assert.equal(row.match(/size="compact"/g)?.length, 8, 'a StatCard of the normal size is left')
  assert.match(read('components/ui/StatCard.tsx'), /4: 'grid-cols-2 md:grid-cols-4'/)
})

test('access and balance: three hours cards to a row, the grants and the usage in the dense table, Revoke secondary', () => {
  const drawer = read('components/dashboard/AppUserDrawer.tsx')
  assert.match(drawer, /<StatCardRow columns=\{3\} className="gap-3">/)
  assert.doesNotMatch(drawer, /columns=\{6\}/, 'six cards in one line of the record')
  assert.match(read('components/ui/StatCard.tsx'), /3: 'grid-cols-2 md:grid-cols-3'/)
  const panel = read('components/admin/credit/CreditPanel.tsx')
  assert.match(panel, /from '@\/components\/ui\/dense-table'/)
  assert.equal(panel.match(/<DenseTableScroller\b/g)?.length, 2)
  assert.equal(panel.match(/<th scope="col" className=\{HEAD_SOLO\}>/g)?.length, 11)
  assert.equal(panel.match(/<tr key=\{[\w.]+\} className=\{TABLE_ROW\}>/g)?.length, 2)
  assert.doesNotMatch(panel, /<thead className=|text-xs uppercase text-gray-700/, 'the hand-written black header')
  assert.match(panel, /onClick=\{\(\) => onRevoke\(grant\)\} className=\{cn\(SECONDARY_ACTION, /)
  assert.match(panel, /onClick=\{onLoadMore\} className=\{SECONDARY_ACTION\}/)
  assert.doesNotMatch(panel, /<Button size="sm" variant="outline"/, 'the outline button of the old table')
  // The writes are the ones they were.
  assert.match(panel, /fetch\(`\/api\/admin\/users\/\$\{userId\}\/credit\/revoke`/)
})

test('places and events, new record: the location notice sits left of Save in a polite live region', () => {
  const drawer = read('components/entity-management/EntityManagementDrawer.tsx')
  const rail = drawer.match(/const railFooter = [^\n]*/)?.[0] ?? ''
  assert.equal(rail, 'const railFooter = showPublishing ? sidebarFooter : null')
  const footer = drawer.match(/<footer className="flex flex-wrap items-center justify-between gap-3[^"]*">([\s\S]*?)<\/footer>/)?.[1] ?? ''
  assert.match(footer, /^\s*<p aria-live="polite"[^>]*>\s*\{!isEdit \? t\('validation\.location_required'\) : null\}\s*<\/p>/, 'the notice is not the first child of the save footer')
  assert.ok(footer.indexOf('aria-live') < footer.indexOf('SAVE_ACTION'), 'the notice is not left of Save')
  assert.equal(drawer.match(/validation\.location_required/g)?.length, 1, 'the notice is still in the rail')
})

test('POIs: the new record tab is Detalhes, the foot of the rail is empty, the tabs use page-shell sections and fields', () => {
  const drawer = read('components/poi-management/POIDetailsModal.tsx')
  assert.match(drawer, /\{ id: 'create', label: t\('tabs\.details'\), icon: Plus \}/)
  assert.doesNotMatch(drawer, /tabs\.create|engine_description|Tuggi Engine/)
  assert.match(drawer, /<RecordTabs\s+tabs=\{tabs\}\s+active=\{activeTab\}\s+onSelect=\{setActiveTab\}\s+heading=\{t\('sidebar\.navigation'\)\}\s+\/>/, 'a footer is left on the rail')
  for (const locale of ['pt', 'en', 'es']) {
    const poi = JSON.parse(read(`messages/${locale}.json`)).Modals.POIDetails
    assert.equal(poi.tabs.create, undefined, `${locale}: the orphan tab name`)
    assert.equal(poi.sidebar.engine_description, undefined, `${locale}: the orphan rail text`)
    assert.ok(poi.tabs.details, `${locale}: no Detalhes`)
  }
  const tabs: Record<string, string[]> = {
    'components/poi-management/tabs/CreateTab.tsx': ['name', 'record-type', 'category', 'priority-level', 'client-owner', 'trigger-behavior'],
    'components/poi-management/tabs/DetailsTab.tsx': ['name', 'city', 'state', 'country', 'record-type', 'category', 'priority-level', 'client-owner', 'trigger-behavior'],
    'components/poi-management/tabs/GroupPoisTab.tsx': ['name'],
  }
  const prefix: Record<string, string> = { CreateTab: 'create-poi', DetailsTab: 'poi-details', GroupPoisTab: 'poi-group' }
  for (const [file, ids] of Object.entries(tabs)) {
    const source = read(file)
    const p = prefix[path.basename(file, '.tsx')]
    assert.match(source, /from '@\/components\/ui\/page-shell'/, `${file}: page-shell not read`)
    assert.ok((source.match(/className=\{(?:cn\()?SECTION_CARD/g)?.length ?? 0) >= 1, `${file}: no section card`)
    assert.ok((source.match(/<h3 className=\{(?:cn\()?SECTION_TITLE/g)?.length ?? 0) >= 1, `${file}: no section title`)
    assert.doesNotMatch(source, /<h[345] className="text-lg|text-lg font-semibold/, `${file}: the old h3 text-lg section`)
    assert.doesNotMatch(source, /rounded-md focus:outline-none|border-gray-300 dark:border-gray-600 rounded-md|border-transparent rounded-xl focus:bg-white/, `${file}: a field drawn by hand`)
    assert.doesNotMatch(source, /block text-sm font-medium text-gray-700|font-black text-(gray|orange)-[45]00 uppercase tracking-tighter/, `${file}: a label drawn by hand`)
    for (const id of ids) {
      const field = `${p}-${id}`
      assert.match(source, new RegExp(`<label htmlFor="${field}" className=\\{FIELD_LABEL\\}>`), `${file}: ${field} without its label`)
      assert.match(source, new RegExp(`<(input|select) id="${field}"|id="${field}"`), `${file}: ${field} without its field`)
    }
  }
  const details = read('components/poi-management/tabs/DetailsTab.tsx')
  assert.doesNotMatch(details, /bg-white dark:bg-gray-800 rounded-md p-4 border/, 'a white-bordered value box')
  assert.ok((details.match(/className=\{FIELD_VALUE\}/g)?.length ?? 0) >= 20, 'the read-only facts left the field drawing')
  assert.match(shell.FIELD_VALUE, /bg-gray-50/)
  const create = read('components/poi-management/tabs/CreateTab.tsx')
  assert.match(create, /onClick=\{onClose\} className=\{SECONDARY_ACTION\}/)
  assert.match(create, /className=\{cn\(SAVE_ACTION, /)
  assert.match(create, /disabled=\{isCreating \|\| !createName\.trim\(\) \|\| !createCoordinates\}/, 'the create guard changed')
  for (const file of ['components/poi-management/tabs/CreateTab.tsx', 'components/poi-management/tabs/GroupPoisTab.tsx']) {
    assert.doesNotMatch(read(file), /(?<![\w:/-])text-gray-400(?![\w/-])/, `${file}: bare text-gray-400`)
  }
})

test('coupon over the client record: the drawer says whose coupon it is in the subtitle', () => {
  const drawer = read('components/admin/CouponFormDrawer.tsx')
  assert.match(drawer, /subtitle\?: string;/)
  assert.match(drawer, /<RecordShell\b[\s\S]*?subtitle=\{subtitle\}[\s\S]*?>/)
  const tab = read('components/admin/clients/tabs/CouponsTab.tsx')
  const mount = tab.match(/<CouponFormDrawer\b[\s\S]*?\/>/)?.[0] ?? ''
  assert.match(mount, /lockedOwnerClientId=\{editingCoupon \? undefined : clientId\}/)
  assert.match(mount, /subtitle=\{edited\.name \?\? client\?\.name\}/)
  // The global coupons page opens it over a list, not a record: no subtitle there.
  assert.doesNotMatch(read('components/admin/AdminCouponsPageContent.tsx').match(/<CouponFormDrawer\b[\s\S]*?\/>/)?.[0] ?? '', /subtitle=/)
})
