'use client'

/**
 * The hero. A call rendered as a document: a ruled column of elapsed timestamps, a
 * waveform that moves only for whoever is speaking, and the tool chips that appear
 * mid-conversation.
 *
 * The chips are the point. Anyone can show a chatbot saying "6:30 works" — the thing
 * an owner needs to believe is that the time came out of their diary, so the panel
 * shows `check_availability -> 3 slots - 41 ms` happening between the question and the
 * answer. That is also literally true of the product: MASTER-PLAN 5.1 forbids the
 * agent from stating a business fact that did not come from a tool result.
 *
 * Accessibility: the animated panel is `aria-hidden` and the same conversation is
 * beside it as a static list for assistive technology — a transcript that repaints
 * every 1.4 seconds is a live region nobody can read. Reduced motion gets the whole
 * transcript at once with no clock and no moving bars; no JavaScript at all gets the
 * `<noscript>` copy.
 */

import { useEffect, useState } from 'react'

type Speaker = 'agent' | 'caller'

type Line =
  | { readonly kind: 'speech'; readonly at: number; readonly who: Speaker; readonly text: string }
  | {
      readonly kind: 'tool'
      readonly at: number
      readonly name: string
      readonly result: string
      readonly ms: number
    }

const CALL: readonly Line[] = [
  {
    kind: 'speech',
    at: 0,
    who: 'agent',
    text: "Thanks for calling Luxe Salon — you're speaking with our AI assistant. How can I help?",
  },
  {
    kind: 'speech',
    at: 6,
    who: 'caller',
    text: 'Hi — do you have anything for a cut and colour tomorrow evening?',
  },
  { kind: 'tool', at: 11, name: 'list_services', result: '6 services', ms: 12 },
  { kind: 'tool', at: 12, name: 'check_availability', result: '3 slots', ms: 41 },
  {
    kind: 'speech',
    at: 14,
    who: 'agent',
    text: 'Rituparna has 6:30 or 7:15 tomorrow. Cut and colour together runs about two hours.',
  },
  { kind: 'speech', at: 21, who: 'caller', text: '6:30 is good.' },
  { kind: 'speech', at: 24, who: 'agent', text: 'Lovely. May I take your name and number?' },
  {
    kind: 'speech',
    at: 27,
    who: 'caller',
    text: "It's Priya — nine eight seven six five, four three two one zero.",
  },
  { kind: 'tool', at: 34, name: 'book_appointment', result: 'confirmed', ms: 63 },
  {
    kind: 'speech',
    at: 36,
    who: 'agent',
    text: "Done, Priya — tomorrow 6:30 pm with Rituparna. You'll get a confirmation by SMS.",
  },
]

/** Reveal cadence. Not the real 41 seconds — a hero that takes 41 seconds is a hero
 *  nobody watches. The timestamps stay true to the call. */
const STEP_MS = 1500
const RESTART_MS = 3200
const VISIBLE_LINES = 6

function mmss(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

function Wave({ who, active }: { who: Speaker; active: boolean }) {
  // Fixed, hand-picked heights: a Math.random() waveform re-rolls on every render and
  // the bars twitch when anything else on the page changes.
  const bars = [0.4, 0.9, 0.6, 1, 0.5, 0.8, 0.35, 0.7, 0.55, 0.95, 0.45, 0.75]
  return (
    <span className={`nv-wave nv-wave--${who}${active ? ' nv-wave--active' : ''}`}>
      {bars.map((scale, i) => (
        <i key={i} style={{ animationDelay: `${i * 70}ms`, transform: `scaleY(${1 + scale})` }} />
      ))}
    </span>
  )
}

function LineView({ line, active }: { line: Line; active: boolean }) {
  if (line.kind === 'tool') {
    return (
      <div className="nv-line">
        <span className="nv-line__at">{mmss(line.at)}</span>
        <span>
          <span className="nv-line__tool">
            <b>{line.name}</b>
            <span>→</span>
            {line.result}
            <span>·</span>
            {line.ms} ms
          </span>
        </span>
      </div>
    )
  }

  return (
    <div className={`nv-line nv-line--${line.who}`}>
      <span className="nv-line__at">{mmss(line.at)}</span>
      <span>
        <Wave who={line.who} active={active} />
        <span className="nv-line__who">{line.who === 'agent' ? 'Nova' : 'Caller'}</span>
        <span className="nv-line__text">{line.text}</span>
      </span>
    </div>
  )
}

function StaticTranscript() {
  return (
    <ol>
      {CALL.map((line, i) => (
        <li key={i}>
          {mmss(line.at)} —{' '}
          {line.kind === 'tool'
            ? `tool ${line.name} returned ${line.result} in ${line.ms} milliseconds`
            : `${line.who === 'agent' ? 'Nova' : 'Caller'}: ${line.text}`}
        </li>
      ))}
    </ol>
  )
}

export function LiveCall() {
  const [shown, setShown] = useState(0)

  useEffect(() => {
    const reduced =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches

    if (reduced) {
      setShown(CALL.length)
      return
    }

    let timer: ReturnType<typeof setTimeout>
    const tick = (next: number) => {
      setShown(next)
      const done = next >= CALL.length
      timer = setTimeout(() => tick(done ? 1 : next + 1), done ? RESTART_MS : STEP_MS)
    }
    timer = setTimeout(() => tick(1), 220)
    return () => clearTimeout(timer)
  }, [])

  const visible = CALL.slice(Math.max(0, shown - VISIBLE_LINES), shown)
  const lastAt = CALL[Math.max(0, shown - 1)]?.at ?? 0

  return (
    <>
      <div className="nv-call" aria-hidden="true">
        <div className="nv-call__head">
          <span className="nv-call__live">
            <i />
            Live
          </span>
          <span>Incoming · +91 98765 43210 → Luxe Salon</span>
          <span className="nv-call__clock">{mmss(shown === 0 ? 0 : lastAt)}</span>
        </div>
        <div className="nv-call__body">
          {visible.map((line) => (
            <LineView
              key={`${line.at}-${line.kind}`}
              line={line}
              active={line === visible[visible.length - 1] && shown < CALL.length}
            />
          ))}
        </div>
      </div>

      <div className="nv-visually-hidden">
        <h2>Example call transcript</h2>
        <StaticTranscript />
      </div>

      <noscript>
        <div className="nv-call">
          <div className="nv-call__head">
            <span>Example call · Luxe Salon</span>
          </div>
          <div className="nv-call__body" style={{ maxHeight: 'none', justifyContent: 'flex-start' }}>
            {CALL.map((line, i) => (
              <LineView key={i} line={line} active={false} />
            ))}
          </div>
        </div>
      </noscript>
    </>
  )
}
