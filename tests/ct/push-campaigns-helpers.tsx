/**
 * The frame the push campaign screens (#1318, #1319) need to mount: the app router contexts and
 * the named namespaces only, so a missing key prints its path. The router is a small stand-in that
 * keeps the search params in state: the list opens and closes the drawer by `router.replace` with
 * `?editId=` and `?mode=new`, and the frame writes the current query in `data-search` for the spec.
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { NextIntlClientProvider } from 'next-intl'
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime'
import {
  PathParamsContext,
  PathnameContext,
  SearchParamsContext,
} from 'next/dist/shared/lib/hooks-client-context.shared-runtime'
import ptMessages from '@/messages/pt.json'
import { PushCampaignListContent } from '@/components/admin/push-campaigns/PushCampaignListContent'
import EditRedirect from '@/app/[locale]/admin/push-campaigns/[id]/page'
import NewRedirect from '@/app/[locale]/admin/push-campaigns/new/page'

const noop = () => undefined

function Frame({ search: initial = '', dark = false, children }: { search?: string; dark?: boolean; children: ReactNode }) {
  const [search, setSearch] = useState(initial)
  const router = useMemo(() => {
    const go = (href: string) => setSearch(new URL(href, 'http://cms.test').search.replace(/^\?/, ''))
    return { push: go, replace: go, refresh: noop, back: noop, forward: noop, prefetch: noop, hmrRefresh: noop }
  }, [])
  const params = useMemo(() => new URLSearchParams(search), [search])
  // On the html element, as the theme button does: the body's ink follows the theme only there.
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
  }, [dark])
  return (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    <AppRouterContext.Provider value={router as any}>
      <PathnameContext.Provider value="/pt/admin/push-campaigns">
        <SearchParamsContext.Provider value={params as never}>
          <PathParamsContext.Provider value={{ locale: 'pt' }}>
            <NextIntlClientProvider
              locale="pt"
              timeZone="America/Sao_Paulo"
              messages={{
                Pages: {
                  PushCampaigns: ptMessages.Pages.PushCampaigns,
                  Marketing: { Audience: { language: ptMessages.Pages.Marketing.Audience.language } },
                  Notifications: { preview: ptMessages.Pages.Notifications.preview },
                },
              }}
            >
              <div data-search={search} className="min-h-screen bg-gray-50 dark:bg-gray-950">
                {children}
              </div>
            </NextIntlClientProvider>
          </PathParamsContext.Provider>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  )
}

/** The list, with the drawer open when `search` carries `editId=<id>` or `mode=new`. */
export function PushCampaignListHarness({ search, dark }: { search?: string; dark?: boolean }) {
  return (
    <Frame search={search} dark={dark}>
      <PushCampaignListContent />
    </Frame>
  )
}

/**
 * Runs the two old addresses of a campaign (`/[id]` and `/new`, now redirects, spec 10.1) and
 * prints the digest of the redirect they throw, so the spec reads where they send the operator.
 */
export function PushCampaignRedirectProbe({ id }: { id?: string }) {
  const [digest, setDigest] = useState('')
  useEffect(() => {
    const run = id
      ? EditRedirect({ params: Promise.resolve({ locale: 'pt', id }) })
      : NewRedirect({ params: Promise.resolve({ locale: 'pt' }) })
    run.then(
      () => setDigest('no redirect'),
      (error: unknown) => setDigest(String((error as { digest?: string })?.digest ?? error))
    )
  }, [id])
  return <output>{digest}</output>
}
