'use client'

/**
 * /admin/public-names (#1144, epic #1127): the moderation of display name, @ and bio. The queue of
 * reports on top (BR-USUARIO-051 item 5) and the lists the filter reads underneath (BR-USUARIO-050
 * item 7, BR-USUARIO-051 items 2 and 2.d). The reset and the lock of one account live on its record,
 * the drawer over the app users list, which the account link of every report opens.
 *
 * A queue (padrao-paginas-cms 1.1, line 7): full width, the icon, the `h1` and the description in
 * the summary bar, and its total is the open reports. The select of the lists picks a list inside
 * its block; it does not filter the page, so there is no row of filters and no rail.
 */

import { useState } from 'react'
import { ShieldAlert } from 'lucide-react'
import { useTranslations } from 'next-intl'
import {
  ICON_BOX,
  PAGE,
  PAGE_COLUMN,
  TOOLBAR,
  TOOLBAR_COUNT,
  TOOLBAR_LABEL,
  TOOLBAR_ROW,
} from '@/components/ui/page-shell'
import { IdentityReportsBand } from './ReportsQueue'
import { FilterListsPanel } from './FilterLists'

export function PublicNamesPageContent() {
  const t = useTranslations('Pages.PublicNames')
  const [open, setOpen] = useState<number | null>(null)
  return (
    <div className={PAGE}>
      {/* A div, not a main: the layout of the admin group already has the page's main. */}
      <div className={PAGE_COLUMN}>
        <div className={TOOLBAR}>
          <div className={TOOLBAR_ROW}>
            <div className="flex flex-wrap items-center gap-x-8 gap-y-3 pl-2">
              <div className="flex items-center gap-3">
                <div className={ICON_BOX}>
                  <ShieldAlert className="h-5 w-5 text-tuggi-blue" aria-hidden="true" />
                </div>
                <div className="flex flex-col">
                  <h1 className={TOOLBAR_LABEL}>{t('title')}</h1>
                  <span className={TOOLBAR_COUNT}>{open ?? ' '}</span>
                </div>
              </div>
              <div className="hidden h-8 w-px bg-gray-200 dark:bg-gray-800 lg:block" aria-hidden="true" />
              <p className="max-w-md text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">{t('subtitle')}</p>
            </div>
          </div>
        </div>
        <IdentityReportsBand onTotal={setOpen} />
        <FilterListsPanel />
      </div>
    </div>
  )
}
