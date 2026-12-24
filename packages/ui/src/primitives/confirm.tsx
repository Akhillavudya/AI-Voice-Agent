'use client'

/**
 * The confirmation every destructive action goes through.
 *
 * The rule from MASTER-PLAN 7.1 is that the confirmation names the specific thing, so
 * `name` is required and it is rendered in the heading, not in a generic "are you sure".
 * A dialog that says "Delete this item?" is a dialog people learn to click through.
 *
 * Progressive enhancement: the trigger is a real submit button inside a real form. With
 * JavaScript the click is intercepted and the dialog opens; without it the form posts
 * straight to the server action, which is the same outcome minus the second look. The
 * server action is the authority either way — this is a courtesy, never a control.
 */

import { useId, useRef, useState, type ReactNode } from 'react'

export interface ConfirmActionProps {
  /** A server action. Receives the hidden fields below. */
  readonly action: (formData: FormData) => void | Promise<void>
  /** Hidden inputs posted with the form — the row id, usually. */
  readonly fields?: Readonly<Record<string, string>>
  /** The trigger's label, e.g. "Delete". */
  readonly label: ReactNode
  /** The exact thing being acted on. Appears in the heading. */
  readonly name: string
  /** What the action does, in the interface's voice. No apologies, no hedging. */
  readonly description: string
  /** The confirm button's label. Says what happens: "Delete service", not "OK". */
  readonly confirmLabel: string
  /** Heading verb. Defaults to "Delete". */
  readonly verb?: string
  readonly tone?: 'danger' | 'primary'
  readonly triggerClassName?: string
}

export function ConfirmAction({
  action,
  fields = {},
  label,
  name,
  description,
  confirmLabel,
  verb = 'Delete',
  tone = 'danger',
  triggerClassName = 'nv-btn nv-btn--danger nv-btn--sm',
}: ConfirmActionProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [pending, setPending] = useState(false)
  const titleId = useId()

  return (
    <form
      action={action}
      onSubmit={() => {
        setPending(true)
      }}
    >
      {Object.entries(fields).map(([key, value]) => (
        <input type="hidden" name={key} value={value} key={key} />
      ))}

      <button
        type="submit"
        className={triggerClassName}
        onClick={(event) => {
          const dialog = dialogRef.current
          if (dialog === null || typeof dialog.showModal !== 'function') return
          event.preventDefault()
          dialog.showModal()
        }}
      >
        {label}
      </button>

      <dialog className="nv-dialog" ref={dialogRef} aria-labelledby={titleId}>
        <div className="nv-dialog__body">
          <h2 id={titleId} style={{ fontSize: '1rem' }}>
            {verb} {name}?
          </h2>
          <p className="nv-muted">{description}</p>
        </div>
        <div className="nv-dialog__foot">
          <button
            type="button"
            className="nv-btn"
            onClick={() => dialogRef.current?.close()}
            disabled={pending}
          >
            Keep it
          </button>
          <button
            type="submit"
            className={tone === 'danger' ? 'nv-btn nv-btn--danger' : 'nv-btn nv-btn--primary'}
            disabled={pending}
          >
            {pending ? 'Working…' : confirmLabel}
          </button>
        </div>
      </dialog>
    </form>
  )
}
