import { redirect } from 'next/navigation'

/**
 * Server-side redirect to the locale-prefixed route, the shape of `/admin/audit-logs`: the record
 * (`components/admin/CmsUserRecordPage`) calls `useTranslations()`, and prerendering it here without
 * a request-time next-intl provider crashes the build.
 */
export default function NonLocaleNewUserRedirect() {
  redirect('/en/admin/users/new')
}
