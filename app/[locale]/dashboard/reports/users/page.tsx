'use client'

import { useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { Users, Crown } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { ReportTabs } from '@/components/dashboard/ReportTabs'
import { UsersAll } from '@/components/dashboard/reports/UsersAll'
import { UsersPremium } from '@/components/dashboard/reports/UsersPremium'
import { REPORT_ICON, REPORT_PAGE, REPORT_TITLE, REPORT_SUBTITLE } from '@/components/ui/page-shell'

export default function UsersReportPage() {
  const t = useTranslations('Pages.Dashboard')
  const initialTab = useSearchParams().get('tab') === 'premium' ? 'premium' : 'all'
  const [tab, setTab] = useState(initialTab)

  const tabs = [
    { key: 'all', label: t('tabs.all_users'), icon: Users },
    { key: 'premium', label: t('tabs.premium'), icon: Crown },
  ]

  return (
    <div className={REPORT_PAGE}>
      <div>
        <h1 className={REPORT_TITLE}>
          <Users className={REPORT_ICON} aria-hidden="true" />
          {t('reports.users.title')}
        </h1>
        <p className={REPORT_SUBTITLE}>{t('reports.users.subtitle')}</p>
      </div>

      <ReportTabs tabs={tabs} active={tab} onChange={setTab} />

      {tab === 'all' ? <UsersAll /> : <UsersPremium />}
    </div>
  )
}
