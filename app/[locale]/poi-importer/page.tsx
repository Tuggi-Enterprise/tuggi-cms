'use client'

import { Suspense } from 'react'
import { Loader2, Upload } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { POIImporter } from '@/components/poi-importer/POIImporter'
import { WidgetCard } from '@/components/dashboard/WidgetCard'
import { REPORT_ICON, REPORT_PAGE, REPORT_SUBTITLE, REPORT_TITLE, TOOL_CANVAS } from '@/components/ui/page-shell'

/**
 * Tool frame (padrao-paginas-cms section 3): the report header and width; the settings rail and
 * the drawing map are the importer's own, in one card with the height the map needs.
 */
export default function POIImporterPage() {
  const t = useTranslations('Pages.POIImporter')

  return (
    <div className={REPORT_PAGE}>
      <div>
        <h1 className={REPORT_TITLE}>
          <Upload className={REPORT_ICON} aria-hidden="true" />
          {t('title')}
        </h1>
        <p className={REPORT_SUBTITLE}>{t('subtitle')}</p>
      </div>

      <WidgetCard padded={false} className={TOOL_CANVAS}>
        <Suspense
          fallback={
            <div className="flex h-[460px] items-center justify-center lg:h-full">
              <Loader2 className="w-8 h-8 animate-spin text-tuggi-blue" />
            </div>
          }
        >
          <POIImporter />
        </Suspense>
      </WidgetCard>
    </div>
  )
}
