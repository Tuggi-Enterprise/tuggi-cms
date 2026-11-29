/**
 * The classes of a CMS list table (docs/design/padrao-paginas-cms.md §2, #1319): a register list
 * whose row opens a record. The dense table of `dense-table.tsx` (DS-COMPONENTE-081) stays for wide
 * numeric tables that scroll; a list does not need its sticky heads nor its vertical rules.
 */

export const LIST_WRAP = 'overflow-x-auto rounded-lg border border-gray-200 bg-white dark:border-gray-800 dark:bg-gray-900'
export const LIST_TABLE = 'min-w-full divide-y divide-gray-200 text-sm dark:divide-gray-800'
export const LIST_THEAD = 'bg-gray-50 text-xs uppercase tracking-wider text-gray-500 dark:bg-gray-800/50 dark:text-gray-400'
export const LIST_TH = 'px-4 py-3 text-left font-semibold'
export const LIST_TH_NUM = `${LIST_TH} text-right whitespace-nowrap`
export const LIST_TBODY = 'divide-y divide-gray-100 dark:divide-gray-800'
export const LIST_TD = 'px-4 py-3 text-gray-700 dark:text-gray-300'
export const LIST_TD_NUM = `${LIST_TD} text-right tabular-nums whitespace-nowrap`
export const LIST_ROW_LINK = 'cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800/50'
export const LIST_EMPTY = 'px-4 py-10 text-center text-gray-500 dark:text-gray-400'
