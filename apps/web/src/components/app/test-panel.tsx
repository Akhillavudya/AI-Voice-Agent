'use client'

/**
 * The live test panel. Type at the receptionist and watch it call real tools against
 * real data — the screen that makes an owner buy (MASTER-PLAN 7.3).
 *
 * The tool chips under each reply are the same chips the call detail screen shows,
 * for the same reason: they are the proof that the answer came out of the database.
 */

import { useEffect, useRef, useState } from 'react'

interface ToolRun {
  readonly name: string
  readonly ok: boolean
  readonly summary: string
}

interface Message {
  readonly id: number
  readonly who: 'agent' | 'you' | 'error'
  readonly text: string
  readonly tools?: readonly ToolRun[]
}

interface TurnResponse {
  sessionId?: string
  callId?: string
  reply?: string
  ended?: boolean
  endReason?: string | null
  tools?: ToolRun[]
  error?: { code: string; message: string }
}

export function TestPanel({ businessSlug }: { businessSlug: string }) {
  const [messages, setMessages] = useState<readonly Message[]>([])
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [callId, setCallId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [ended, setEnded] = useState(false)
  const [draft, setDraft] = useState('')
  const logRef = useRef<HTMLDivElement>(null)
  const nextId = useRef(0)

  const push = (message: Omit<Message, 'id'>): void => {
    nextId.current += 1
    const id = nextId.current
    setMessages((current) => [...current, { ...message, id }])
  }

  useEffect(() => {
    const log = logRef.current
    if (log !== null) log.scrollTop = log.scrollHeight
  }, [messages])

  const post = async (body: Record<string, unknown>): Promise<TurnResponse | null> => {
    try {
      const response = await fetch(`/api/app/${businessSlug}/agent-test`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      return (await response.json()) as TurnResponse
    } catch {
      return null
    }
  }

  const start = async (): Promise<void> => {
    setBusy(true)
    setEnded(false)
    setMessages([])
    const result = await post({ action: 'start' })
    setBusy(false)

    if (result === null) {
      push({ who: 'error', text: 'Could not reach the receptionist. Is the app still running?' })
      return
    }
    if (result.error !== undefined) {
      push({ who: 'error', text: result.error.message })
      return
    }

    setSessionId(result.sessionId ?? null)
    setCallId(result.callId ?? null)
    push({ who: 'agent', text: result.reply ?? '', tools: result.tools ?? [] })
  }

  const say = async (text: string): Promise<void> => {
    if (sessionId === null) return
    push({ who: 'you', text })
    setDraft('')
    setBusy(true)
    const result = await post({ action: 'say', sessionId, text })
    setBusy(false)

    if (result === null) {
      push({ who: 'error', text: 'That did not reach the receptionist. Try again.' })
      return
    }
    if (result.error !== undefined) {
      push({ who: 'error', text: result.error.message })
      if (result.error.code === 'SESSION_EXPIRED') {
        setSessionId(null)
        setEnded(true)
      }
      return
    }

    push({ who: 'agent', text: result.reply ?? '', tools: result.tools ?? [] })
    if (result.ended === true) {
      setEnded(true)
      setSessionId(null)
      push({
        who: 'error',
        text: `The call ended${result.endReason === null || result.endReason === undefined ? '' : ` — ${result.endReason.replace(/_/g, ' ')}`}.`,
      })
    }
  }

  return (
    <div>
      <div className="nv-chat">
        <div className="nv-chat__log" ref={logRef} aria-live="polite" aria-label="Test conversation">
          {messages.length === 0 ? (
            <div className="nv-empty" style={{ padding: 'var(--sp-6) var(--sp-4)' }}>
              <p className="nv-empty__title">Nothing said yet</p>
              <p className="nv-empty__body">
                Start a test conversation and talk to your receptionist exactly as a
                customer would. It uses your real services, staff and diary — a booking
                you make here really appears on your calendar.
              </p>
              <button className="nv-btn nv-btn--primary" type="button" onClick={start} disabled={busy}>
                {busy ? 'Starting…' : 'Start a test call'}
              </button>
            </div>
          ) : (
            messages.map((message) => (
              <div key={message.id}>
                <div
                  className={`nv-chat__msg nv-chat__msg--${message.who}`}
                  style={message.who === 'you' ? { justifySelf: 'end' } : undefined}
                >
                  {message.text}
                </div>
                {message.tools === undefined || message.tools.length === 0 ? null : (
                  <div className="nv-chat__tools" style={{ marginTop: 6 }}>
                    {message.tools.map((tool, i) => (
                      <span
                        className="nv-toolchip"
                        key={`${tool.name}-${i}`}
                        data-status={tool.ok ? 'ok' : 'error'}
                      >
                        <b>{tool.name}</b>
                        <span aria-hidden="true">→</span>
                        {tool.summary}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))
          )}

          {busy && messages.length > 0 ? (
            <div className="nv-chat__msg nv-chat__msg--agent nv-muted">Thinking…</div>
          ) : null}
        </div>

        <form
          className="nv-chat__form"
          onSubmit={(event) => {
            event.preventDefault()
            const text = draft.trim()
            if (text.length === 0 || busy || sessionId === null) return
            void say(text)
          }}
        >
          <label className="nv-visually-hidden" htmlFor="test-say">
            Say something to the receptionist
          </label>
          <input
            className="nv-input"
            id="test-say"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={
              sessionId === null ? 'Start a test call first' : 'Do you have anything tomorrow evening?'
            }
            disabled={sessionId === null || busy}
            maxLength={500}
          />
          <button
            className="nv-btn nv-btn--primary"
            type="submit"
            disabled={sessionId === null || busy || draft.trim().length === 0}
          >
            Send
          </button>
        </form>
      </div>

      <div className="nv-inline" style={{ marginTop: 'var(--sp-3)' }}>
        <button className="nv-btn" type="button" onClick={start} disabled={busy}>
          {messages.length === 0 ? 'Start a test call' : 'Start again'}
        </button>
        {sessionId !== null ? (
          <button
            className="nv-btn nv-btn--ghost"
            type="button"
            disabled={busy}
            onClick={() => {
              void post({ action: 'end', sessionId }).then(() => {
                setSessionId(null)
                setEnded(true)
              })
            }}
          >
            Hang up
          </button>
        ) : null}
        {callId !== null && ended ? (
          <a className="nv-btn nv-btn--ghost" href={`/app/${businessSlug}/calls/${callId}`}>
            Open this call in the log
          </a>
        ) : null}
      </div>
    </div>
  )
}
