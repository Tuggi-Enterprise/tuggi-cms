import { redirect } from '@/navigation'

/** A new campaign opens in the drawer over the list (#1319, spec 10.1): `?mode=new`. */
export default async function LocalizedAdminNewPushCampaignRedirect({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params
  redirect({ href: { pathname: '/admin/push-campaigns', query: { mode: 'new' } }, locale })
}
