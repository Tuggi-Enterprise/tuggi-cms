/**
 * Hosts for `dialog-shell-nested-1320.spec.tsx`: two drawers in the shape of the client record and
 * the coupon over it, each with `useDialogShell`, the inner one opened by a button of the outer.
 */

import { useState } from 'react'
import { useDialogShell } from '@/lib/hooks/use-dialog-shell'

function Drawer({ name, onClose, children }: { name: string; onClose: () => void; children?: React.ReactNode }) {
  const closeRef = useDialogShell(true, onClose) as React.RefObject<HTMLButtonElement | null>
  return (
    <div className="fixed inset-0 flex justify-end bg-black/50">
      <div role="dialog" aria-modal="true" aria-label={name} className="h-full w-96 bg-white p-4">
        <button ref={closeRef} type="button" onClick={onClose}>
          close {name}
        </button>
        {children}
      </div>
    </div>
  )
}

export function NestedDrawers() {
  const [outer, setOuter] = useState(false)
  const [inner, setInner] = useState(false)
  return (
    <div>
      <button type="button" onClick={() => setOuter(true)}>
        open record
      </button>
      {outer && (
        <Drawer name="record" onClose={() => setOuter(false)}>
          <button type="button" onClick={() => setInner(true)}>
            open coupon
          </button>
          {inner && <Drawer name="coupon" onClose={() => setInner(false)} />}
        </Drawer>
      )}
    </div>
  )
}
