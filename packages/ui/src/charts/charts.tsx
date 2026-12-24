/**
 * Inline SVG charts. No charting library: the dashboard needs five shapes, and a
 * dependency that ships a canvas renderer to draw a 60-pixel sparkline is a worse
 * trade than 300 lines of geometry.
 *
 * Rules these follow, from the dataviz method:
 *   - one y-axis, ever; two measures of different scale are two charts
 *   - categorical hues assigned in fixed order (--c-1..--c-4), never cycled; a fifth
 *     series folds into --c-other
 *   - sequential = one hue light-to-dark (--seq-1..--seq-5), magnitude only
 *   - text wears text tokens, never the series colour
 *   - a legend whenever there are two or more series, plus direct labels
 *   - every chart carries a `<details>` table of its own numbers, which is both the
 *     accessible view and the answer to "what was that bar exactly"
 *
 * Hover comes from `<title>` inside each mark — the browser's own tooltip, no client
 * JavaScript, works with a keyboard and a screen reader.
 */

import type { ReactNode } from 'react'

export const SERIES_COLOURS = ['var(--c-1)', 'var(--c-2)', 'var(--c-3)', 'var(--c-4)'] as const
export const OTHER_COLOUR = 'var(--c-other)'

export function seriesColour(index: number): string {
  return SERIES_COLOURS[index] ?? OTHER_COLOUR
}

export interface Series {
  readonly label: string
  readonly values: readonly number[]
}

/* -------------------------------------------------------------------- frame */

export function ChartFrame({
  title,
  caption,
  series,
  labels,
  format = (n) => String(n),
  children,
}: {
  title: string
  caption?: string
  /** Drives the legend and the table. Omit for a single unlabelled series. */
  series?: readonly Series[]
  labels?: readonly string[]
  format?: (n: number) => string
  children: ReactNode
}) {
  const showLegend = series !== undefined && series.length >= 2
  return (
    <figure style={{ margin: 0, display: 'grid', gap: 'var(--sp-3)' }}>
      <figcaption style={{ display: 'grid', gap: 2 }}>
        <span style={{ fontWeight: 600 }}>{title}</span>
        {caption === undefined ? null : <span className="nv-small nv-muted">{caption}</span>}
      </figcaption>

      {showLegend ? <Legend series={series} /> : null}
      {children}

      {series === undefined || labels === undefined ? null : (
        <details>
          <summary className="nv-small nv-muted" style={{ cursor: 'pointer' }}>
            View as a table
          </summary>
          <div className="nv-tablewrap" style={{ marginTop: 'var(--sp-2)' }}>
            <table className="nv-table">
              <thead>
                <tr>
                  <th scope="col">Period</th>
                  {series.map((s) => (
                    <th scope="col" className="nv-table__num" key={s.label}>
                      {s.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {labels.map((label, i) => (
                  <tr key={label}>
                    <th scope="row" style={{ fontWeight: 500 }}>
                      {label}
                    </th>
                    {series.map((s) => (
                      <td className="nv-table__num" key={s.label}>
                        {format(s.values[i] ?? 0)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </figure>
  )
}

export function Legend({ series }: { series: readonly Series[] }) {
  return (
    <ul
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        gap: 'var(--sp-4)',
        listStyle: 'none',
        margin: 0,
        padding: 0,
      }}
      className="nv-small"
    >
      {series.map((s, i) => (
        <li key={s.label} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span
            className="nv-dot"
            style={{ background: seriesColour(i), borderRadius: 2 }}
            aria-hidden="true"
          />
          <span className="nv-muted">{s.label}</span>
        </li>
      ))}
    </ul>
  )
}

/* ---------------------------------------------------------------- sparkline */

/**
 * Trend only. No axis, no grid: a sparkline that needs a y-axis wanted to be a line
 * chart. The last point is marked because "where are we now" is the question.
 */
export function Sparkline({
  values,
  label,
  height = 40,
  format = (n) => String(n),
}: {
  values: readonly number[]
  label: string
  height?: number
  format?: (n: number) => string
}) {
  const w = 160
  const h = height
  if (values.length < 2) {
    return (
      <span className="nv-small nv-muted" role="img" aria-label={`${label}: not enough data yet`}>
        —
      </span>
    )
  }

  const max = Math.max(...values, 1)
  const min = Math.min(...values, 0)
  const span = max - min || 1
  const x = (i: number) => (i / (values.length - 1)) * (w - 4) + 2
  const y = (v: number) => h - 3 - ((v - min) / span) * (h - 8)

  const line = values.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`)
  const area = `${line.join(' ')} L${x(values.length - 1).toFixed(1)} ${h} L${x(0).toFixed(1)} ${h} Z`
  const last = values[values.length - 1] ?? 0

  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      width="100%"
      height={h}
      preserveAspectRatio="none"
      role="img"
      aria-label={`${label}: ${values.map(format).join(', ')}`}
    >
      <path d={area} fill="var(--c-1)" opacity="0.12" />
      <path
        d={line.join(' ')}
        fill="none"
        stroke="var(--c-1)"
        strokeWidth="2"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
      <circle cx={x(values.length - 1)} cy={y(last)} r="2.5" fill="var(--c-1)" />
    </svg>
  )
}

/* --------------------------------------------------------------- bar series */

export interface BarSeriesProps {
  readonly labels: readonly string[]
  readonly series: readonly Series[]
  readonly stacked?: boolean
  readonly format?: (n: number) => string
  readonly height?: number
}

/**
 * Grouped or stacked columns over time. Data-ends are rounded 4px and anchored to the
 * baseline; stacked segments keep a 2px surface gap so two adjacent fills never read
 * as one.
 */
export function BarSeries({
  labels,
  series,
  stacked = false,
  format = (n) => String(n),
  height = 180,
}: BarSeriesProps) {
  const padL = 34
  const padB = 22
  const padT = 8
  const w = 640
  const h = height
  const plotW = w - padL - 6
  const plotH = h - padB - padT

  const totals = labels.map((_, i) =>
    stacked
      ? series.reduce((sum, s) => sum + (s.values[i] ?? 0), 0)
      : Math.max(...series.map((s) => s.values[i] ?? 0)),
  )
  const max = niceMax(Math.max(...totals, 1))
  const groupW = plotW / Math.max(labels.length, 1)
  const barW = stacked
    ? Math.min(26, groupW * 0.56)
    : Math.min(16, (groupW * 0.7) / Math.max(series.length, 1))

  return (
    <svg viewBox={`0 0 ${w} ${h}`} width="100%" height={h} role="img" aria-label="Bar chart">
      {[0, 0.5, 1].map((f) => (
        <g key={f}>
          <line
            x1={padL}
            x2={w - 4}
            y1={padT + plotH - f * plotH}
            y2={padT + plotH - f * plotH}
            stroke="var(--grid-line)"
            strokeWidth="1"
          />
          <text
            x={padL - 6}
            y={padT + plotH - f * plotH + 4}
            textAnchor="end"
            fontSize="10"
            fill="var(--ink-3)"
          >
            {format(Math.round(max * f))}
          </text>
        </g>
      ))}

      {labels.map((label, i) => {
        const gx = padL + i * groupW
        let stackTop = padT + plotH
        return (
          <g key={label}>
            {series.map((s, si) => {
              const v = s.values[i] ?? 0
              const barH = Math.max((v / max) * plotH, v > 0 ? 2 : 0)
              const x = stacked
                ? gx + (groupW - barW) / 2
                : gx + (groupW - barW * series.length - 2 * (series.length - 1)) / 2 +
                  si * (barW + 2)
              const y = stacked ? stackTop - barH : padT + plotH - barH
              if (stacked) stackTop -= barH + (barH > 0 ? 2 : 0)
              if (barH === 0) return null
              return (
                <rect
                  key={s.label}
                  x={x}
                  y={y}
                  width={barW}
                  height={barH}
                  rx="3"
                  fill={seriesColour(si)}
                >
                  <title>{`${label} · ${s.label}: ${format(v)}`}</title>
                </rect>
              )
            })}
            <text
              x={gx + groupW / 2}
              y={h - 6}
              textAnchor="middle"
              fontSize="10"
              fill="var(--ink-3)"
            >
              {label}
            </text>
          </g>
        )
      })}
      <line
        x1={padL}
        x2={w - 4}
        y1={padT + plotH}
        y2={padT + plotH}
        stroke="var(--border-strong)"
        strokeWidth="1"
      />
    </svg>
  )
}

/* -------------------------------------------------------------- horizontal */

/** Ranked magnitude — top services, top intents. Sorted, labelled in place. */
export function RankedBars({
  rows,
  format = (n) => String(n),
}: {
  rows: readonly { readonly label: string; readonly value: number }[]
  format?: (n: number) => string
}) {
  const max = Math.max(...rows.map((r) => r.value), 1)
  return (
    <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 'var(--sp-3)' }}>
      {rows.map((row) => (
        <li key={row.label} style={{ display: 'grid', gap: 4 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--sp-3)' }}>
            <span>{row.label}</span>
            <span className="nv-num nv-muted">{format(row.value)}</span>
          </div>
          <div
            style={{
              height: 6,
              borderRadius: 3,
              background: 'var(--surface-3)',
              overflow: 'hidden',
            }}
          >
            <span
              style={{
                display: 'block',
                height: '100%',
                width: `${Math.max((row.value / max) * 100, 2)}%`,
                background: 'var(--c-1)',
                borderRadius: 3,
              }}
            />
          </div>
        </li>
      ))}
    </ol>
  )
}

/* -------------------------------------------------------------------- donut */

/**
 * Parts of one whole, at most five slices. The centre carries the total, which is the
 * number people actually came for; the slices carry the split.
 */
export function Donut({
  slices,
  total,
  totalLabel,
}: {
  slices: readonly { readonly label: string; readonly value: number }[]
  total: number
  totalLabel: string
}) {
  const size = 168
  const r = 66
  const stroke = 18
  const c = 2 * Math.PI * r
  const sum = slices.reduce((a, s) => a + s.value, 0) || 1
  let offset = 0

  return (
    <div style={{ display: 'grid', gap: 'var(--sp-4)', justifyItems: 'center' }}>
      <svg
        viewBox={`0 0 ${size} ${size}`}
        width={size}
        height={size}
        role="img"
        aria-label={`${totalLabel}: ${total}`}
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--surface-3)"
          strokeWidth={stroke}
        />
        {slices.map((slice, i) => {
          const len = (slice.value / sum) * c
          // 2px of surface between neighbouring arcs, so two fills never merge.
          const dash = `${Math.max(len - 2, 0)} ${c - Math.max(len - 2, 0)}`
          const el = (
            <circle
              key={slice.label}
              cx={size / 2}
              cy={size / 2}
              r={r}
              fill="none"
              stroke={seriesColour(i)}
              strokeWidth={stroke}
              strokeDasharray={dash}
              strokeDashoffset={-offset}
              transform={`rotate(-90 ${size / 2} ${size / 2})`}
            >
              <title>{`${slice.label}: ${slice.value} (${Math.round((slice.value / sum) * 100)}%)`}</title>
            </circle>
          )
          offset += len
          return el
        })}
        <text
          x={size / 2}
          y={size / 2 - 2}
          textAnchor="middle"
          fontSize="26"
          fontWeight="620"
          fill="var(--ink)"
          style={{ fontVariantNumeric: 'tabular-nums' }}
        >
          {total}
        </text>
        <text x={size / 2} y={size / 2 + 16} textAnchor="middle" fontSize="10" fill="var(--ink-3)">
          {totalLabel}
        </text>
      </svg>

      <ul
        className="nv-small"
        style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 6, width: '100%' }}
      >
        {slices.map((slice, i) => (
          <li key={slice.label} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span
              className="nv-dot"
              style={{ background: seriesColour(i), borderRadius: 2 }}
              aria-hidden="true"
            />
            <span>{slice.label}</span>
            <span className="nv-num nv-muted" style={{ marginLeft: 'auto' }}>
              {slice.value}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/* ---------------------------------------------------------------- heat strip */

/**
 * When the phone rings, by hour. Magnitude, so one hue in five steps — never the
 * categorical ramp, which would imply 09:00 and 14:00 are different *kinds* of thing.
 */
export function HourHeat({
  counts,
  label,
}: {
  /** 24 values, index = local hour. */
  readonly counts: readonly number[]
  readonly label: string
}) {
  const max = Math.max(...counts, 1)
  const step = (v: number): string => {
    if (v === 0) return 'var(--surface-3)'
    const band = Math.ceil((v / max) * 5)
    return `var(--seq-${Math.min(Math.max(band, 1), 5)})`
  }

  return (
    <div style={{ display: 'grid', gap: 6 }}>
      <div
        style={{ display: 'grid', gridTemplateColumns: 'repeat(24, minmax(0, 1fr))', gap: 2 }}
        role="img"
        aria-label={`${label}. Busiest hour ${counts.indexOf(max)}:00 with ${max} calls.`}
      >
        {counts.map((v, hour) => (
          <span
            key={hour}
            title={`${String(hour).padStart(2, '0')}:00 — ${v} calls`}
            style={{ height: 26, borderRadius: 3, background: step(v) }}
          />
        ))}
      </div>
      <div
        className="nv-small nv-muted"
        style={{ display: 'flex', justifyContent: 'space-between' }}
      >
        <span>00:00</span>
        <span>12:00</span>
        <span>23:00</span>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ helpers */

/** A round-ish axis maximum, so gridlines land on numbers a person would say. */
export function niceMax(value: number): number {
  if (value <= 5) return 5
  const magnitude = 10 ** Math.floor(Math.log10(value))
  const scaled = value / magnitude
  const rounded = scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10
  return rounded * magnitude
}
