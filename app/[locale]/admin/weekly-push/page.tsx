import { redirect } from '@/navigation'

/**
 * The weekly push screen became the push campaigns (#1318): every automatic push, not two pieces.
 * The old address stays as a redirect so a bookmark lands on the new list.
 */
export default async function LocalizedAdminWeeklyPushRedirect({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params
  redirect({ href: '/admin/push-campaigns', locale })
}
