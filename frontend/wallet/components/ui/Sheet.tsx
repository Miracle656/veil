'use client'

/**
 * A dialog over the page: a sheet of one colour, with a heading, a way to close
 * it, and what it is about.
 *
 * It is a real <dialog> opened with showModal, so the browser keeps the
 * keyboard inside it, closes it on Escape, puts it above everything else on the
 * page wherever it is written, and gives the focus back when it is done.
 */
import { useEffect, useId, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'

export function Sheet({
  open = true,
  title,
  lead,
  ground = 'sand',
  stay = false,
  onClose,
  children,
}: {
  /** Leave out for a sheet that is on the page only while it is open. */
  open?: boolean
  title: ReactNode
  /** A sentence under the heading. */
  lead?: ReactNode
  /** Sand for a form or a choice, white for something to read, lilac for the agent and privacy. */
  ground?: 'sand' | 'paper' | 'lilac'
  /** While something is being signed or sent, only its own buttons close it. */
  stay?: boolean
  onClose: () => void
  children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useId()

  useEffect(() => {
    const el = dialog.current
    if (!el || !open) return
    const before = document.activeElement
    el.showModal()
    // The chosen one of a list, or the field to type in, rather than Close.
    el.querySelector<HTMLElement>('[data-first], [aria-current]')?.focus()
    return () => {
      if (el.isConnected) el.close()
      // Taken off the page while open, it can no longer give the focus back.
      else if (before instanceof HTMLElement) before.focus()
    }
  }, [open])

  return (
    <dialog
      ref={dialog}
      className={`veil-sheet on-${ground}`}
      aria-labelledby={heading}
      onCancel={(event) => {
        if (stay) event.preventDefault()
      }}
      onClose={(event) => {
        // In development the effect above runs twice, and the first close is
        // heard after the second opening.
        if (event.currentTarget.open) return
        if (stay) event.currentTarget.showModal()
        else onClose()
      }}
      // The content covers the dialog, so a click on the dialog itself was on the backdrop.
      onClick={(event) => {
        if (event.target === event.currentTarget && !stay) onClose()
      }}
    >
      <div className="veil-sheet__body">
        <header>
          <div>
            <h2 id={heading} className="veil-h2">
              {title}
            </h2>
            {lead && <p className="veil-small">{lead}</p>}
          </div>
          {!stay && (
            <button type="button" className="veil-iconbtn" aria-label="Close" onClick={onClose}>
              <X size={18} aria-hidden="true" />
            </button>
          )}
        </header>
        {children}
      </div>
    </dialog>
  )
}
