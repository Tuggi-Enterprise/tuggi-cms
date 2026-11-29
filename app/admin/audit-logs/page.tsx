import { redirect } from 'next/navigation'

/**
 * Server-side redirect to the locale-prefixed route, the same shape `/admin/clients` uses: the
 * real content (`components/admin/AdminAuditLogsPageContent`) calls `useTranslations()`, and
 * prerendering it here without a request-time next-intl provider crashes the build.
 */
export default function NonLocaleAuditLogsRedirect() {
  redirect('/en/admin/audit-logs')
}
