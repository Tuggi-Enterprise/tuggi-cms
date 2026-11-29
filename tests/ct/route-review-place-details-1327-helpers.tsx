/**
 * Mount wrapper of `route-review-place-details-1327.spec.tsx`. The whole pt catalog goes in, because
 * the labels of "o que tem no local" come from three namespaces (CustomRoutes.editor, the travel
 * party of Pages.AppUsers and Pages.RouteReview).
 */

import { NextIntlClientProvider } from 'next-intl'
import ptMessages from '@/messages/pt.json'
import { RouteReviewPageContent } from '@/components/admin/route-review/RouteReviewPageContent'

// `RevisionMap` reads `process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY`, which the CT Vite config does not define.
const g = globalThis as unknown as { process?: { env: Record<string, string | undefined> } }
g.process ??= { env: {} }

export function RouteReviewFullHost() {
  return (
    <NextIntlClientProvider locale="pt" messages={ptMessages} timeZone="America/Sao_Paulo">
      <RouteReviewPageContent />
    </NextIntlClientProvider>
  )
}
