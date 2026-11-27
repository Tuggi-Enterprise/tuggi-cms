'use client'

import { useParams } from 'next/navigation'
import { PushCampaignPageContent } from '@/components/admin/push-campaigns/PushCampaignPageContent'

export default function LocalizedAdminPushCampaignPage() {
  const { id } = useParams<{ id: string }>()
  return <PushCampaignPageContent id={id} />
}
