/**
 * The frame the grant dialog (#1323) mounts in, in a module of components only (the CT runner
 * refuses to mount a component declared in the spec): the two namespaces the app users pages
 * provide, and a Supabase client so `useSupabaseClient` reads the licence list. The URL is the
 * throwaway one of `playwright-ct.config.ts`; the spec answers it with `page.route`.
 */

import { useState } from 'react'
import { NextIntlClientProvider } from 'next-intl'
import { createClient } from '@supabase/supabase-js'
import { SessionContextProvider } from '@supabase/auth-helpers-react'
import ptMessages from '@/messages/pt.json'
import { GrantCreditDialog } from '@/components/admin/credit/GrantCreditDialog'
import { CT_USER_ID } from './grant-credit-1323-fixtures'

export function GrantCreditHarness() {
  const [client] = useState(() =>
    createClient('https://ct-fixture.supabase.co', 'ct-fixture-key', { auth: { persistSession: false } })
  )
  const [open, setOpen] = useState(true)
  return (
    <SessionContextProvider supabaseClient={client}>
      <NextIntlClientProvider
        locale="pt"
        timeZone="America/Sao_Paulo"
        messages={{ Pages: { AppUsers: ptMessages.Pages.AppUsers }, Common: ptMessages.Common }}
      >
        <p data-testid="state">{open ? 'open' : 'closed'}</p>
        {open ? (
          <GrantCreditDialog
            targets={[{ userId: CT_USER_ID, nickname: 'hoppy-otter', email: 'hoppy@example.com' }]}
            onClose={() => setOpen(false)}
          />
        ) : null}
      </NextIntlClientProvider>
    </SessionContextProvider>
  )
}
