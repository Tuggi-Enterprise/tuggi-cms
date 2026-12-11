/**
 * The i18n frame `/admin/content-switches` (#1530) mounts in, in a module of components only (the CT runner refuses to
 * mount a component declared in the spec). Same namespace the page uses: `ContentSwitches`, in Portuguese.
 */

import { NextIntlClientProvider } from 'next-intl'
import ptMessages from '@/messages/pt.json'
import { ContentSwitchesPageContent } from '@/components/admin/content-switches/ContentSwitchesPageContent'

export function ContentSwitchesHarness() {
  return (
    <NextIntlClientProvider locale="pt" timeZone="America/Sao_Paulo" messages={{ ContentSwitches: ptMessages.ContentSwitches }}>
      <ContentSwitchesPageContent />
    </NextIntlClientProvider>
  )
}
