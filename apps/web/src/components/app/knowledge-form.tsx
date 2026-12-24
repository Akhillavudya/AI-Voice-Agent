'use client'

/**
 * One knowledge entry. The question field is required for an FAQ and hidden for a
 * policy or a note, which is enforced on the server too — this is only the courtesy
 * that stops an owner submitting into an error.
 */

import { useActionState, useState } from 'react'
import type { ActionResult } from '@/lib/business'

export interface KnowledgeDraft {
  readonly id?: string
  readonly kind: string
  readonly question: string
  readonly answer: string
  readonly isActive: boolean
}

export function KnowledgeForm({
  businessSlug,
  draft,
  action,
  submitLabel,
  idPrefix,
}: {
  businessSlug: string
  draft: KnowledgeDraft
  action: (formData: FormData) => Promise<ActionResult>
  submitLabel: string
  idPrefix: string
}) {
  const [kind, setKind] = useState(draft.kind)
  const [state, submit, pending] = useActionState<ActionResult | null, FormData>(
    async (_previous, formData) => action(formData),
    null,
  )

  return (
    <form action={submit}>
      <input type="hidden" name="businessSlug" value={businessSlug} />
      {draft.id === undefined ? null : <input type="hidden" name="entryId" value={draft.id} />}

      {state === null ? null : (
        <div
          className={`nv-alert ${state.ok ? 'nv-alert--ok' : 'nv-alert--error'}`}
          role={state.ok ? 'status' : 'alert'}
        >
          <div>{state.ok ? (state.message ?? 'Saved.') : state.message}</div>
        </div>
      )}

      <div className="nv-field">
        <label className="nv-field__label" htmlFor={`${idPrefix}-kind`}>
          Kind
        </label>
        <select
          className="nv-select"
          id={`${idPrefix}-kind`}
          name="kind"
          value={kind}
          onChange={(event) => setKind(event.target.value)}
          style={{ maxWidth: '16rem' }}
        >
          <option value="faq">Question and answer</option>
          <option value="policy">Policy</option>
          <option value="note">Background note</option>
        </select>
      </div>

      {kind === 'faq' ? (
        <div className="nv-field">
          <label className="nv-field__label" htmlFor={`${idPrefix}-question`}>
            Question
          </label>
          <input
            className="nv-input"
            id={`${idPrefix}-question`}
            name="question"
            defaultValue={draft.question}
            maxLength={300}
            required
            placeholder="Do you have parking?"
            aria-describedby={`${idPrefix}-question-hint`}
          />
          <span className="nv-field__hint" id={`${idPrefix}-question-hint`}>
            Write it the way a caller would say it, not the way you would file it.
          </span>
        </div>
      ) : (
        <input type="hidden" name="question" value="" />
      )}

      <div className="nv-field">
        <label className="nv-field__label" htmlFor={`${idPrefix}-answer`}>
          Answer
        </label>
        <textarea
          className="nv-textarea"
          id={`${idPrefix}-answer`}
          name="answer"
          defaultValue={draft.answer}
          maxLength={2000}
          required
          aria-describedby={`${idPrefix}-answer-hint`}
        />
        <span className="nv-field__hint" id={`${idPrefix}-answer-hint`}>
          Nova says this almost word for word, so write it as you would say it aloud.
        </span>
      </div>

      <label className="nv-switch">
        <input type="checkbox" name="isActive" defaultChecked={draft.isActive} />
        <span className="nv-switch__text">
          <span>Use this answer on calls</span>
        </span>
      </label>

      <button
        className="nv-btn nv-btn--primary"
        type="submit"
        disabled={pending}
        style={{ marginTop: 'var(--sp-3)' }}
      >
        {pending ? 'Saving…' : submitLabel}
      </button>
    </form>
  )
}
