/**
 * The i18n frame of `/admin/creator-activation` (#1594) for the component tests: the view alone, with one row of each
 * state, in Portuguese (`Pages.CreatorActivation`, the namespace the page reads).
 */

import { NextIntlClientProvider } from 'next-intl'
import ptMessages from '@/messages/pt.json'
import { CreatorActivationView } from '@/components/admin/creator-activation/CreatorActivationPageContent'
import type { ActivationRow } from '@/lib/creator-activation/creator-activation'

const id = (n: number) => `0000000${n}-1594-4159-8159-00000000000${n}`

export const ROWS: ActivationRow[] = [
  {
    clientId: id(1), handle: 'ana.viaja', platform: 'instagram', photoUrl: null, state: 'live',
    link: 'https://tuggi.app/r/paraty-em-um-dia-da-ana', routeId: id(1), opens: null,
    coverage: { covered: 5, total: 7, missing: [{ order: 3, title: 'Cais do Porto', lat: -23.2, lng: -44.7 }, { order: 6, title: 'Mirante do Forte', lat: -23.21, lng: -44.71 }] },
    account: null, createdAt: '2026-12-16T12:00:00Z',
  },
  {
    clientId: id(2), handle: 'rodrigo_no_mapa', platform: 'tiktok', photoUrl: null, state: 'pending',
    link: null, routeId: id(2), opens: null, coverage: { covered: 4, total: 4, missing: [] }, account: null, createdAt: '2026-12-15T12:00:00Z',
  },
  {
    clientId: id(3), handle: 'bia.buzios', platform: 'instagram', photoUrl: null, state: 'created',
    link: null, routeId: null, opens: null, coverage: null, account: null, createdAt: '2026-12-14T12:00:00Z',
  },
  {
    clientId: id(4), handle: 'lu.trilhas', platform: 'tiktok', photoUrl: null, state: 'transferred',
    link: null, routeId: id(4), opens: null, coverage: { covered: 3, total: 3, missing: [] }, account: 'lu***@ex***.com', createdAt: '2026-12-10T12:00:00Z',
  },
  {
    clientId: id(5), handle: 'caio.rio', platform: 'instagram', photoUrl: null, state: 'removed',
    link: null, routeId: id(5), opens: null, coverage: null, account: null, createdAt: '2026-12-09T12:00:00Z',
  },
]

export function CreatorActivationHarness({ rows = ROWS, loading = false, error = false, canOpenPortal = true }: { rows?: ActivationRow[]; loading?: boolean; error?: boolean; canOpenPortal?: boolean }) {
  const noop = () => {}
  return (
    <NextIntlClientProvider locale="pt" timeZone="America/Sao_Paulo" messages={{ Pages: { CreatorActivation: ptMessages.Pages.CreatorActivation } }}>
      <CreatorActivationView rows={rows} loading={loading} reloading={false} error={error} notice="" focusId={null}
        canOpenPortal={canOpenPortal} onReload={noop} onNew={noop} onTransfer={noop} onRemove={noop} />
    </NextIntlClientProvider>
  )
}
