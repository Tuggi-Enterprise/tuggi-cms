'use client'

/**
 * WHAT A THING THAT OPENS OVER THE SCREEN OWES THE OPERATOR, in one place.
 *
 * Four behaviours, and they are not decoration — each one is a way out that a mouse already has
 * and a keyboard did not:
 *
 *  · the page behind does not scroll, so closing does not land the operator somewhere else;
 *  · `Escape` closes, which is the only way out that costs nothing to discover;
 *  · focus goes INTO the dialog on open, or the next `Tab` walks the list behind it;
 *  · focus goes BACK to whatever opened it on close, or the operator is returned to the top of
 *    the document and has to find their row again.
 *
 * IT IS A HOOK BECAUSE THERE ARE TWO OF THEM ON ONE SCREEN. `DirectoryFilterSheet` had three of
 * the four written inline and `ClientEditorModal` — the client record, the surface the operator
 * spends the most time in — had none of them at all: no `role`, no `aria-modal`, no `Escape`, no
 * focus returned. Two implementations of one decision is the defect CLAUDE.md §6 names, and here
 * the second one was simply missing.
 *
 * ONE `Escape` CLOSES ONE DIALOG, the one on top (#1320). A drawer can open over another: the
 * coupon over the client record. Every open shell joins a stack kept in this module, and a single
 * listener on the `document` closes only the last one that joined. Before, each shell listened on
 * its own and one key closed the whole stack. When the top one closes, focus goes back to the
 * control that opened it, which lives in the shell underneath, so the second `Escape` closes that
 * one. The stack follows the order the effects ran in: a dialog opened later sits on top. Two
 * shells that open in the same commit would join child first; no screen does that today.
 *
 * WHAT IT DOES NOT DO: it does not trap `Tab`. `aria-modal="true"` on the panel is what tells
 * assistive technology to treat everything outside as inert, and a hand-rolled trap that gets a
 * corner wrong locks the keyboard inside a dialog with no way out — worse than the honest
 * version. The caller sets that attribute; this hook cannot, because it does not render.
 */

import { useEffect, useRef, type MutableRefObject } from 'react'

/** The open shells, bottom first. Each entry is the `close` ref of one hook. */
const openShells: MutableRefObject<() => void>[] = []

function closeTopShell(event: KeyboardEvent) {
  if (event.key === 'Escape') openShells[openShells.length - 1]?.current()
}

function joinStack(close: MutableRefObject<() => void>) {
  if (openShells.length === 0) document.addEventListener('keydown', closeTopShell)
  openShells.push(close)
}

function leaveStack(close: MutableRefObject<() => void>) {
  const index = openShells.lastIndexOf(close)
  if (index !== -1) openShells.splice(index, 1)
  if (openShells.length === 0) document.removeEventListener('keydown', closeTopShell)
}

/**
 * Returns the ref to put on whatever should hold focus when the dialog opens.
 *
 * PUT IT ON THE CLOSE BUTTON and not on the first field. On a phone, focusing a text input
 * raises the software keyboard over the content the operator opened the dialog to read — the
 * reason `DirectoryFilterSheet` already focused `Fechar` rather than its search box.
 */
export function useDialogShell(open: boolean, onClose: () => void) {
  const initialFocusRef = useRef<HTMLElement | null>(null)

  /**
   * `onClose` is rebuilt by most callers on every render, so it is held in a ref rather than
   * declared as a dependency. As a dependency it would tear down and rebuild the scroll lock and
   * the key listener on every render of the screen behind.
   */
  const close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  })

  useEffect(() => {
    if (!open) return

    // Captured BEFORE focus moves, which is the whole point: this is the control the operator
    // will be returned to.
    const opener = document.activeElement as HTMLElement | null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    initialFocusRef.current?.focus()

    joinStack(close)

    return () => {
      document.body.style.overflow = previousOverflow
      leaveStack(close)
      // `isConnected` because the opener may be gone: an act on a card can remove the row while
      // its record is open, and focusing a detached node silently drops focus on `<body>`.
      if (opener?.isConnected) opener.focus()
    }
  }, [open])

  return initialFocusRef
}
