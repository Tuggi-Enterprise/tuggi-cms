/**
 * Mount wrapper of the POI suggestions queue (#1336): the namespaces the page reads (`Pages` for its
 * own words, the route queue's and the travel party's; `CustomRoutes` for the labels of "o que tem
 * no local"), in Portuguese.
 */
import { NextIntlClientProvider } from 'next-intl'
import ptMessages from '@/messages/pt.json'

export function SuggestionsWrapper({ children }: { children: React.ReactNode }) {
  return (
    <NextIntlClientProvider locale="pt" timeZone="America/Sao_Paulo" messages={{ Pages: ptMessages.Pages, CustomRoutes: ptMessages.CustomRoutes }}>
      <div className="bg-gray-50 p-6 lg:p-8">{children}</div>
    </NextIntlClientProvider>
  )
}
