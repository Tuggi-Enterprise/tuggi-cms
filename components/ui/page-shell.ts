/**
 * The classes of a CMS work page, one owner for each string of docs/design/padrao-paginas-cms.md
 * (#1319): the list frame (section 1), the record drawer (section 2) and what every page shares
 * (section 0). The strings are copied from the reference pages as they are, with the three changes
 * the document names (gray-500 text, `accent-tuggi-blue`, `text-primary-800` on light ground) and
 * the `dark:` pair §0 asks of every color, which the section title, label, hint and error of the
 * record lacked: `gray-500` on the dark card measures 3.6:1 (axe, #1319).
 *
 * Born with what the push campaigns use; the next page that migrates adds what it needs, copied
 * from the reference, instead of writing the string by hand. The dense table stays in
 * `dense-table.tsx` (DS-COMPONENTE-081) and the drawer frame in `RecordShell` and `RecordTabs`.
 */

/**
 * The layout of a page group (`pois/layout.tsx`): the window does not scroll, `main` does, so the
 * `sticky top-0` summary bar sticks under the `Header` instead of sliding behind it.
 */
export const GROUP_FRAME = 'flex flex-col h-screen bg-tuggi-background dark:bg-gray-900'
export const GROUP_MAIN = 'flex-1 overflow-auto'

/** List frame: the page, the row of rail and content, the rail and the content (`pois/page.tsx`, `lg:` from `FinancePageContent`). */
export const PAGE = 'cms-width flex min-h-screen flex-col bg-gray-50 p-6 dark:bg-gray-950 lg:p-8'
export const PAGE_ROW = 'flex flex-1 flex-col gap-8 pt-6 lg:flex-row'
export const SIDEBAR = 'w-full flex-shrink-0 lg:w-[18%]'
export const MAIN = 'w-full min-w-0 lg:w-[82%]'
/**
 * Full-width frame (section 1.1): the one child of `PAGE` on a page with no rail, `PAGE_ROW`
 * without the row. A rail exists only with filters or navigation inside; title, description,
 * figures and links go in the summary bar ("Escolha da moldura pelo contexto").
 */
export const PAGE_COLUMN = 'flex flex-1 flex-col pt-6'

/**
 * Report frame (section 3, `CatalogReportPage`): the dashboard spacing, 1392 px of content at
 * 1440. The `h1` stands alone above the numbers with the menu icon loose beside it, not in a box,
 * and the subtitle under it.
 */
export const REPORT_PAGE = 'cms-width min-h-screen space-y-4 bg-gray-50 p-4 dark:bg-gray-950 lg:p-6'
export const REPORT_TITLE = 'flex items-center text-2xl font-bold text-gray-900 dark:text-white'
export const REPORT_ICON = 'mr-3 h-8 w-8 text-tuggi-blue'
export const REPORT_SUBTITLE = 'text-gray-500 dark:text-gray-400'
/**
 * Dashboard frame (section 4, `DashboardPage`): the report frame with the rows in a flex column.
 * Its own string because `space-y-4` and `gap-4` together would add up to twice the gap.
 */
export const DASHBOARD_PAGE = 'cms-width flex min-h-screen flex-col gap-4 bg-gray-50 p-4 dark:bg-gray-950 lg:p-6'
/**
 * Tool frame (section 3: importer, map of points, visualizer): the report frame and header, and
 * the tool in one `WidgetCard padded={false}` of the height of the realtime map card. On a
 * monitor the card is a row of 620 px that the tool's own rail and its map fill; below `lg` the
 * rail stacks and the map keeps 460 px in `TOOL_MAP`. A map drawn at `height="100%"` needs that
 * height written somewhere, or it collapses to nothing.
 */
export const TOOL_CANVAS = 'overflow-hidden lg:h-[620px]'
export const TOOL_MAP = 'relative h-[460px] min-w-0 lg:h-auto lg:flex-1'

/**
 * The glass card of the rail, with its own scroll on a monitor (`FinancePageContent`). Every page
 * with a rail sits in `GROUP_FRAME`, where `main` scrolls under the `Header`, so the rail sticks at
 * `top-0` like `TOOLBAR` and both start on the same line (#1320). The height is the window less
 * what sits above the rail at rest (the 56 px `Header`, the `lg:p-8` of `PAGE` and the `pt-6` of
 * `PAGE_ROW`, 7rem) and 2rem of air below it, so the foot of the rail is on screen before scrolling.
 */
export const SIDEBAR_PANEL =
  'custom-scrollbar rounded-3xl border border-gray-200 bg-white/70 shadow-2xl shadow-black/5 backdrop-blur-xl dark:border-gray-800 dark:bg-gray-900/70 lg:sticky lg:top-0 lg:max-h-[calc(100vh-9rem)] lg:overflow-y-auto'

/**
 * Inside the rail card (`events/page.tsx`): the "Filtros" title, the icon-only reset that needs an
 * `aria-label`, the search field, the heading of a filter block and its select.
 */
export const SIDEBAR_TITLE = 'text-xl font-semibold text-gray-900 dark:text-white tracking-tight'
export const CLEAR_FILTERS = 'p-2 text-gray-500 hover:text-tuggi-blue hover:bg-tuggi-blue/5 rounded-lg transition-all'
export const SEARCH_INPUT =
  'w-full pl-10 pr-4 py-3 bg-gray-50/50 dark:bg-gray-800/50 border border-gray-200 dark:border-gray-700 rounded-xl text-sm focus:ring-2 focus:ring-tuggi-blue focus:border-transparent transition-all outline-none dark:text-white'
export const SIDEBAR_HEADING = 'text-[10px] font-bold text-gray-500 dark:text-gray-400 uppercase tracking-widest mb-3 px-1'
export const SIDEBAR_SELECT =
  'w-full px-3 py-2.5 bg-gray-50/50 dark:bg-gray-900/50 border border-gray-200 dark:border-gray-700 rounded-xl text-sm outline-none focus:ring-2 focus:ring-tuggi-blue transition-all dark:text-white'

/**
 * The side navigation of a page whose sections live in the rail (section 5), in the drawing of
 * `RecordTabs`: the active item is filled, not tinted.
 */
export const NAV_ITEM = 'flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left text-sm font-bold transition-all duration-300'
export const NAV_ITEM_ACTIVE = 'bg-tuggi-blue text-white'
export const NAV_ITEM_IDLE = 'text-gray-500 hover:bg-tuggi-blue/5 hover:text-tuggi-blue dark:text-gray-400'

/** The panel around a dense table (`ClientProfitabilityTable`); the caller adds `overflow-hidden`. */
export const PANEL =
  'rounded-3xl border border-gray-200 bg-white/70 shadow-2xl shadow-black/5 backdrop-blur-xl dark:border-gray-800 dark:bg-gray-900/70'

/** A body row of a dense table, the line and the hover of the audit log and the cancellations. */
export const TABLE_ROW = 'border-t border-gray-100 hover:bg-gray-50 dark:border-gray-800 dark:hover:bg-gray-800/50'

/**
 * The bar on top of the open section of a page of sections (section 5, `FinancePageContent`): the
 * summary bar without `sticky`, its label the page title and its `h2` the section.
 */
export const SECTION_BAR =
  'mb-6 rounded-3xl border border-gray-200 bg-white/80 shadow-2xl shadow-black/5 backdrop-blur-xl dark:border-gray-800 dark:bg-gray-900/80'
export const SECTION_BAR_ROW = 'flex flex-wrap items-center justify-between gap-4 p-4 pl-6'
export const SECTION_BAR_TITLE = 'truncate text-lg font-bold leading-none text-gray-900 dark:text-white'

/** The summary bar on top of the content (`events/page.tsx`), its small label and its total. */
export const TOOLBAR =
  'mb-8 rounded-3xl border border-gray-200 bg-white/80 shadow-2xl shadow-black/5 backdrop-blur-xl dark:border-gray-800 dark:bg-gray-900/80 lg:sticky lg:top-0 lg:z-30'
export const TOOLBAR_LABEL = 'mb-1 block text-[10px] font-bold uppercase leading-none tracking-widest text-gray-500 dark:text-gray-400'
export const TOOLBAR_COUNT = 'text-2xl font-bold leading-none text-gray-900 dark:text-white'
/** The row inside the bar; it wraps at 390 instead of pushing the action off the screen. */
export const TOOLBAR_ROW = 'p-4 flex flex-wrap items-center justify-between gap-3'

/** The blue square around the menu icon of the page (`FinancePageContent`). */
export const ICON_BOX = 'rounded-xl bg-tuggi-blue/10 p-2'

/** Title and description of a page whose `h1` sits in the rail (`FinancePageContent`). */
export const PAGE_TITLE = 'min-w-0 text-xl font-semibold tracking-tight text-gray-900 dark:text-white'
export const PAGE_SUBTITLE = 'mt-3 text-[11px] leading-relaxed text-gray-600 dark:text-gray-400'

/** A tag on a card or a row (`events/page.tsx` `renderCard`), dark blue ink on light ground (DS-COR-002). */
export const TAG =
  'rounded-full border border-tuggi-blue/10 bg-tuggi-blue/5 px-2.5 py-1 text-[10px] font-bold uppercase tracking-widest text-primary-800 dark:text-tuggi-blue'

/** The state pill (`events/page.tsx` `statusPill`): `base` plus one tone, joined with `cn`. */
export const STATUS_PILL = {
  base: 'rounded-lg border px-2 py-0.5 text-[10px] font-bold uppercase tracking-widest',
  on: 'border-green-500/20 bg-green-500/10 text-green-700 dark:text-green-400',
  pending: 'border-orange-500/20 bg-orange-500/10 text-orange-700 dark:text-orange-400',
  scheduled: 'border-tuggi-blue/20 bg-tuggi-blue/10 text-primary-800 dark:text-tuggi-blue',
  off: 'border-gray-200 bg-gray-100 text-gray-600 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300',
  /** A send that failed (marketing history, #1320 lote 9): the error ink of `ERROR_PANEL`. */
  failed: 'border-red-500/20 bg-red-500/10 text-red-700 dark:text-red-400',
} as const

/** A card of a list or a queue (`events/page.tsx` `renderCard`); the caller adds the padding. */
export const CARD =
  'bg-white/80 dark:bg-gray-900/80 backdrop-blur-xl border border-gray-200/60 dark:border-gray-800/60 rounded-[1.5rem]'

/** The main action of the summary bar (`events/page.tsx`, "Novo evento"). */
export const PRIMARY_ACTION =
  'flex items-center gap-2 px-5 py-2.5 rounded-2xl font-semibold text-xs bg-tuggi-blue text-white hover:bg-tuggi-blue/90 shadow-lg shadow-tuggi-blue/20 transition-all duration-300'
/** Save in a form (`EntityManagementDrawer`). */
export const SAVE_ACTION =
  'inline-flex items-center gap-2 px-5 py-2 text-sm font-semibold rounded-xl text-white bg-tuggi-blue hover:bg-tuggi-blue/90 shadow-lg shadow-tuggi-blue/20 disabled:opacity-50 transition-all'
/** Cancel, discard, retry (`EntityManagementDrawer`). */
export const SECONDARY_ACTION =
  'px-4 py-2 border border-gray-300 dark:border-gray-600 text-sm font-medium rounded-xl text-gray-700 dark:text-gray-200 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors'

/** A pager button of a list, chevron only, so it needs an `aria-label` (`events/page.tsx` `pagerBtn`). */
export const PAGER_BUTTON =
  'p-3 rounded-2xl bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 text-gray-600 dark:text-gray-300 enabled:hover:bg-tuggi-blue enabled:hover:text-white enabled:hover:border-tuggi-blue disabled:opacity-40 transition-all'

/** Empty and loading in a list (`pois/page.tsx`), and the spinner inside it. */
export const STATE_PANEL =
  'bg-white/80 dark:bg-gray-900/80 backdrop-blur-xl rounded-3xl border border-gray-200 dark:border-gray-800 p-16 text-center'
export const SPINNER = 'animate-spin rounded-full h-12 w-12 border-b-2 border-tuggi-blue'
/** A read that failed, with `role="alert"` and a retry (`FinancePageContent` shape). */
export const ERROR_PANEL = 'rounded-3xl border border-red-200 bg-red-50 px-5 py-6 dark:border-red-900 dark:bg-red-950/40'

/** The record drawer: the veil and the panel (`AppUserDrawer`). Dialogs open inside the veil. */
export const DRAWER_OVERLAY = 'fixed inset-0 z-[100] flex justify-end bg-black/50 backdrop-blur-sm'
export const DRAWER_PANEL = 'w-full lg:w-[85vw] shadow-2xl animate-in slide-in-from-right duration-300'

/** A section of a record and its title (`PlaceFormModal` `sectionCard`, `sectionTitle`). */
export const SECTION_CARD = 'bg-white dark:bg-gray-800/40 rounded-2xl p-6 border border-gray-100 dark:border-gray-700/50 shadow-sm'
export const SECTION_TITLE = 'text-xs font-black text-gray-500 dark:text-gray-400 uppercase tracking-widest mb-5 flex items-center gap-2'

/**
 * The field of a record (`PlaceFormModal` `fieldLabel`, `fieldInput`). The invalid look is added
 * with `cn(FIELD_INPUT, FIELD_INPUT_INVALID)`, never by string concatenation: the order of the CSS
 * would decide which border wins.
 */
export const FIELD_LABEL = 'block text-[10px] font-black text-gray-500 dark:text-gray-400 uppercase tracking-tighter mb-1.5 ml-1'
export const FIELD_INPUT =
  'w-full px-4 py-3 bg-gray-50 dark:bg-gray-900/50 border border-transparent rounded-xl focus:bg-white dark:focus:bg-gray-900 focus:ring-2 focus:ring-tuggi-blue transition-all dark:text-white font-medium outline-none'
export const FIELD_INPUT_INVALID = 'border-red-600 bg-red-50/50 focus:ring-red-600'
export const FIELD_HINT = 'mt-1 ml-1 text-xs text-gray-500 dark:text-gray-400'
export const FIELD_ERROR = 'mt-1 ml-1 text-xs text-red-700 dark:text-red-400'
/**
 * A value the record shows and does not edit, in the drawing of the field without the input
 * (`PlaceFormModal`, the address; the read-only facts of the POI record, #1320).
 */
export const FIELD_VALUE = 'rounded-xl bg-gray-50 px-4 py-3 dark:bg-gray-900/50'
/** The ` *` of a required label (section 2, Campos). */
export const FIELD_REQUIRED = 'text-red-700 dark:text-red-400'
/** A warning inside a record, amber with its dark pair (`AppCampaignFormDrawer`). */
export const FIELD_WARNING =
  'flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300'

/** Native checkbox and radio, painted blue without a forms plugin. */
export const CHECKBOX = 'h-4 w-4 rounded border-gray-300 accent-tuggi-blue'
