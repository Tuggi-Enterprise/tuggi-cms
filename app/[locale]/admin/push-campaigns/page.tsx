'use client'

import { Suspense } from 'react'
import { PushCampaignListContent } from '@/components/admin/push-campaigns/PushCampaignListContent'

/** The list reads `?editId=` and `?mode=new` (the drawer), so it waits for the search params. */
export default function LocalizedAdminPushCampaignsPage() {
  return (
    <Suspense fallback={null}>
      <PushCampaignListContent />
    </Suspense>
  )
}
