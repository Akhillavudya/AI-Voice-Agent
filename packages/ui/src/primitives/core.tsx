/**
 * The primitives every page is built from. Server components — none of them holds
 * state, and shipping JavaScript for a badge is how a dashboard gets slow.
 *
 * They are className-shaped rather than style-shaped on purpose: the visual decisions
 * live in `../styles/*.css` next to the tokens they read, so a spacing change is one
 * edit rather than forty.
 */

import type { ButtonHTMLAttributes, ReactNode } from 'react'

/** Joins class names, dropping the falsy ones. */
export function cx(...parts: (string | false | undefined | null)[]): string {
  return parts.filter((p): p is string => typeof p === 'string' && p.length > 0).join(' ')
}

/* -------------------------------------------------------------------- button */

export type ButtonTone = 'default' | 'primary' | 'ghost' | 'danger'
export type ButtonSize = 'sm' | 'md' | 'lg'

function buttonClass(
  tone: ButtonTone = 'default',
  size: ButtonSize = 'md',
  block = false,
  extra?: string,
): string {
  return cx(
    'nv-btn',
    tone !== 'default' && `nv-btn--${tone}`,
    size !== 'md' && `nv-btn--${size}`,
    block && 'nv-btn--block',
    extra,
  )
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly tone?: ButtonTone
  readonly size?: ButtonSize
  readonly block?: boolean
}

export function Button({ tone, size, block, className, ...rest }: ButtonProps) {
  return <button {...rest} className={buttonClass(tone, size, block, className)} />
}

export interface LinkButtonProps {
  readonly href: string
  readonly children: ReactNode
  readonly tone?: ButtonTone
  readonly size?: ButtonSize
  readonly block?: boolean
  readonly className?: string
  readonly prefetch?: boolean
}

/**
 * The `<a>` twin of Button. Takes an element rather than importing next/link so this
 * package stays framework-free: the app passes `Link` in.
 */
export function linkButtonClass(
  tone?: ButtonTone,
  size?: ButtonSize,
  block?: boolean,
  className?: string,
): string {
  return buttonClass(tone, size, block, className)
}

/* ---------------------------------------------------------------------- card */

export function Card({
  children,
  className,
  as: Tag = 'section',
}: {
  children: ReactNode
  className?: string
  as?: 'section' | 'div' | 'article'
}) {
  return <Tag className={cx('nv-card', className)}>{children}</Tag>
}

export function CardHead({
  title,
  actions,
  id,
}: {
  title: ReactNode
  actions?: ReactNode
  id?: string
}) {
  return (
    <header className="nv-card__head">
      <h2 className="nv-card__title" id={id}>
        {title}
      </h2>
      {actions === undefined ? null : <div className="nv-inline">{actions}</div>}
    </header>
  )
}

export function CardBody({
  children,
  flush,
  className,
}: {
  children: ReactNode
  flush?: boolean
  className?: string
}) {
  return (
    <div className={cx('nv-card__body', flush === true && 'nv-card__body--flush', className)}>
      {children}
    </div>
  )
}

/* --------------------------------------------------------------------- badge */

export type Tone = 'neutral' | 'ok' | 'warn' | 'danger' | 'info'

export function Badge({
  tone = 'neutral',
  dot,
  children,
}: {
  tone?: Tone
  dot?: boolean
  children: ReactNode
}) {
  return (
    <span className={`nv-badge nv-badge--${tone}`}>
      {dot === true ? <i className="nv-badge__dot" aria-hidden="true" /> : null}
      {children}
    </span>
  )
}

/* --------------------------------------------------------------------- alert */

export function Alert({
  tone = 'info',
  title,
  children,
}: {
  tone?: 'ok' | 'warn' | 'error' | 'info'
  title?: string
  children: ReactNode
}) {
  return (
    <div className={`nv-alert nv-alert--${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      <div>
        {title === undefined ? null : (
          <strong style={{ display: 'block', marginBottom: 2 }}>{title}</strong>
        )}
        {children}
      </div>
    </div>
  )
}

/* --------------------------------------------------------------- empty state */

/**
 * Every list gets one of these, and every one of them carries an action. An empty
 * screen that only says "no data" tells the owner nothing about what to do next.
 */
export function EmptyState({
  title,
  body,
  action,
  icon,
}: {
  title: string
  body: string
  action?: ReactNode
  icon?: ReactNode
}) {
  return (
    <div className="nv-empty">
      <div className="nv-empty__mark" aria-hidden="true">
        {icon ?? <Glyph name="inbox" />}
      </div>
      <p className="nv-empty__title">{title}</p>
      <p className="nv-empty__body">{body}</p>
      {action}
    </div>
  )
}

/* ------------------------------------------------------------------ skeleton */

export function Skeleton({ w, h = 12 }: { w?: number | string; h?: number }) {
  return <span className="nv-skel" style={{ width: w ?? '100%', height: h }} aria-hidden="true" />
}

/** A skeleton whose row height matches the table it replaces, so nothing jumps. */
export function TableSkeleton({ rows = 6, cols = 4 }: { rows?: number; cols?: number }) {
  const widths = ['38%', '22%', '18%', '14%', '20%', '16%']
  return (
    <div aria-hidden="true">
      {Array.from({ length: rows }, (_, r) => (
        <div className="nv-skel__row" key={r}>
          {Array.from({ length: cols }, (_, c) => (
            <Skeleton key={c} w={widths[c % widths.length]} h={10} />
          ))}
        </div>
      ))}
    </div>
  )
}

export function TileSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className="nv-tiles" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <div className="nv-tile" key={i}>
          <Skeleton w="45%" h={9} />
          <Skeleton w="60%" h={26} />
          <Skeleton w="35%" h={9} />
        </div>
      ))}
    </div>
  )
}

/* --------------------------------------------------------------------- tile */

export function StatTile({
  label,
  value,
  unit,
  delta,
  hint,
}: {
  label: string
  value: string
  unit?: string
  delta?: { readonly text: string; readonly dir: 'up' | 'down' | 'flat' }
  hint?: string
}) {
  return (
    <div className="nv-tile">
      <p className="nv-tile__label">{label}</p>
      <p className="nv-tile__value">
        {value}
        {unit === undefined ? null : <small> {unit}</small>}
      </p>
      {delta === undefined ? (
        hint === undefined ? null : (
          <p className="nv-tile__delta">{hint}</p>
        )
      ) : (
        <p className="nv-tile__delta" data-dir={delta.dir}>
          {delta.text}
        </p>
      )}
    </div>
  )
}

/* -------------------------------------------------------------------- field */

export function Field({
  label,
  htmlFor,
  hint,
  error,
  children,
}: {
  label: string
  htmlFor: string
  hint?: string
  error?: string
  children: ReactNode
}) {
  const hintId = hint === undefined ? undefined : `${htmlFor}-hint`
  const errorId = error === undefined ? undefined : `${htmlFor}-error`
  return (
    <div className="nv-field">
      <label className="nv-field__label" htmlFor={htmlFor}>
        {label}
      </label>
      {children}
      {hint === undefined ? null : (
        <span className="nv-field__hint" id={hintId}>
          {hint}
        </span>
      )}
      {error === undefined ? null : (
        <span className="nv-field__error" id={errorId} role="alert">
          {error}
        </span>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------- glyphs */

export type GlyphName =
  | 'inbox'
  | 'phone'
  | 'calendar'
  | 'users'
  | 'spark'
  | 'tag'
  | 'book'
  | 'bot'
  | 'chart'
  | 'gear'
  | 'card'
  | 'shield'
  | 'check'
  | 'arrow'
  | 'grid'

const PATHS: Record<GlyphName, string> = {
  inbox: 'M3 12h4l1 2h8l1-2h4M5 5h14l2 7v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-6z',
  phone: 'M4 4h4l2 5-2.5 1.5a12 12 0 0 0 6 6L15 14l5 2v4a1 1 0 0 1-1 1A16 16 0 0 1 3 5a1 1 0 0 1 1-1z',
  calendar: 'M4 6h16v14H4zM4 10h16M9 3v4M15 3v4',
  users: 'M8 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2 20a6 6 0 0 1 12 0M16 5.5a3.5 3.5 0 0 1 0 7M17 14.5a6 6 0 0 1 5 5.5',
  spark: 'M12 3v5M12 16v5M3 12h5M16 12h5M6 6l3 3M15 15l3 3M18 6l-3 3M9 15l-3 3',
  tag: 'M4 4h7l9 9-7 7-9-9zM8 8h.01',
  book: 'M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 0-3 3zM5 4v16',
  bot: 'M8 10h.01M16 10h.01M7 6h10a3 3 0 0 1 3 3v5a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3zM12 3v3M9 17v3M15 17v3',
  chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  gear: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 2l1.5 2.6 3-.5.4 3 2.6 1.5-1.6 2.6L19.5 14l-2.6 1.5-.4 3-3-.5L12 22l-1.5-2.6-3 .5-.4-3L4.5 14l1.6-2.6L4.5 8.8l2.6-1.5.4-3 3 .5z',
  card: 'M3 6h18v12H3zM3 10h18M7 15h4',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2 2 4-4',
  check: 'M4 12l5 5L20 6',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
}

export function Glyph({ name, size = 16 }: { name: GlyphName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={PATHS[name]} />
    </svg>
  )
}
