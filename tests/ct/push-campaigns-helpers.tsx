/**
 * The frame the push campaign screens (#1318) need to mount: the app router contexts (the pages
 * navigate through `@/navigation`) and the named namespaces only, so a missing key prints its path.
 */

import type { ReactNode } from 'react'
import { NextIntlClientProvider } from 'next-intl'
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime'
import {
  PathParamsContext,
  PathnameContext,
  SearchParamsContext,
} from 'next/dist/shared/lib/hooks-client-context.shared-runtime'
import ptMessages from '@/messages/pt.json'
import { PushCampaignListContent } from '@/components/admin/push-campaigns/PushCampaignListContent'
import { PushCampaignPageContent } from '@/components/admin/push-campaigns/PushCampaignPageContent'

const noop = () => undefined
const router = { push: noop, replace: noop, refresh: noop, back: noop, forward: noop, prefetch: noop, hmrRefresh: noop }

function Frame({ children }: { children: ReactNode }) {
  return (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    <AppRouterContext.Provider value={router as any}>
      <PathnameContext.Provider value="/pt/admin/push-campaigns">
        <SearchParamsContext.Provider value={new URLSearchParams() as never}>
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
              <div className="min-h-screen bg-gray-50">{children}</div>
            </NextIntlClientProvider>
          </PathParamsContext.Provider>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  )
}

export function PushCampaignListHarness() {
  return (
    <Frame>
      <PushCampaignListContent />
    </Frame>
  )
}

export function PushCampaignPageHarness({ id }: { id: string | null }) {
  return (
    <Frame>
      <PushCampaignPageContent id={id} />
    </Frame>
  )
}
