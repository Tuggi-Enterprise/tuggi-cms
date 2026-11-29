'use client'

import { Globe } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { GeoDemand } from '@/components/dashboard/reports/GeoDemand'
import { REPORT_ICON, REPORT_PAGE, REPORT_SUBTITLE, REPORT_TITLE } from '@/components/ui/page-shell'

export default function GeographyReportPage() {
  const t = useTranslations('Pages.Dashboard')

  return (
    <div className={REPORT_PAGE}>
      <div>
        <h1 className={REPORT_TITLE}>
          <Globe className={REPORT_ICON} aria-hidden="true" />
          {t('reports.geography.title')}
        </h1>
        <p className={REPORT_SUBTITLE}>{t('reports.geography.subtitle')}</p>
      </div>

      <GeoDemand />
    </div>
  )
}
