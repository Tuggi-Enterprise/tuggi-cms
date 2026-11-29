import { redirect } from '@/navigation'

/**
 * A campaign opens in a drawer over the list (#1319, spec-cms-reguas-de-push-2026-11 §10.1): this
 * address stays for links from outside (the push report, a bookmark) and lands on `?editId=<id>`.
 */
export default async function LocalizedAdminPushCampaignRedirect({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params
  redirect({ href: { pathname: '/admin/push-campaigns', query: { editId: id } }, locale })
}
