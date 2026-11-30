/**
 * Mount wrapper of the contribution ranking (#1347): the `Pages` namespace in Portuguese, and the
 * `Navigation`/`Dashboard` ones the user file behind the @ reads.
 */
import { NextIntlClientProvider } from 'next-intl'
import ptMessages from '@/messages/pt.json'

export function RankingWrapper({ children }: { children: React.ReactNode }) {
  return (
    <NextIntlClientProvider locale="pt" timeZone="America/Sao_Paulo" messages={ptMessages}>
      {children}
    </NextIntlClientProvider>
  )
}
