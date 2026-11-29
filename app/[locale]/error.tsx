'use client'

/**
 * The error boundary of every localized page (#1323). Without it an exception during render took
 * the whole CMS down to Next's "Application error" screen, `Header` included, and the operator lost
 * the way back. The `Header` lives in each group's layout, under this boundary, so it goes with the
 * page; what stays is a sentence and a way to try again (`ERROR_PANEL`, padrao-paginas-cms §1).
 *
 * The message of the error is not printed: it can carry a server detail in development and is a
 * generic digest in production, neither of which tells the operator what to do.
 */

import { useEffect } from 'react'
import { useTranslations } from 'next-intl'
import { AlertTriangle, RefreshCw } from 'lucide-react'
import { ERROR_PANEL, PAGE, SECONDARY_ACTION } from '@/components/ui/page-shell'

export default function LocaleError({
  error,
  retry,
}: {
  error: Error & { digest?: string }
  retry: () => void
}) {
  const t = useTranslations('Common.error')

  useEffect(() => {
    console.error('[cms] page crashed:', error.digest ?? error.message)
  }, [error])

  return (
    <div className={PAGE}>
      <div role="alert" className={`${ERROR_PANEL} mt-6`}>
        <p className="flex items-center gap-2 text-sm font-semibold text-red-800 dark:text-red-300">
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          {t('page_title')}
        </p>
        <p className="mt-2 text-sm text-red-800 dark:text-red-300">{t('page_body')}</p>
        <button type="button" onClick={() => retry()} className={`${SECONDARY_ACTION} mt-4 inline-flex items-center gap-2`}>
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          {t('retry')}
        </button>
      </div>
    </div>
  )
}
