/**
 * Structured logging with `call_id` and `business_id` on every line.
 *
 * A voice bug is always "what happened on *that* call", and grepping a call id out of
 * JSON is the difference between a five-minute diagnosis and an afternoon. Phase 6
 * replaces the sink with a real transport; the shape does not change.
 */

export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal'

const ORDER: Record<LogLevel, number> = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
}

export interface LogFields {
  readonly [key: string]: unknown
}

export interface Logger {
  child(fields: LogFields): Logger
  trace(message: string, fields?: LogFields): void
  debug(message: string, fields?: LogFields): void
  info(message: string, fields?: LogFields): void
  warn(message: string, fields?: LogFields): void
  error(message: string, fields?: LogFields): void
  fatal(message: string, fields?: LogFields): void
}

export function createLogger(level: LogLevel = 'info', base: LogFields = {}): Logger {
  const threshold = ORDER[level]

  const write = (at: LogLevel, message: string, fields?: LogFields): void => {
    if (ORDER[at] < threshold) return
    const line = JSON.stringify({
      t: new Date().toISOString(),
      level: at,
      msg: message,
      ...base,
      ...fields,
    })
    if (ORDER[at] >= ORDER.error) console.error(line)
    else if (ORDER[at] >= ORDER.warn) console.warn(line)
    // eslint-disable-next-line no-console -- the sink for everything below warn
    else console.log(line)
  }

  return {
    child: (fields) => createLogger(level, { ...base, ...fields }),
    trace: (message, fields) => write('trace', message, fields),
    debug: (message, fields) => write('debug', message, fields),
    info: (message, fields) => write('info', message, fields),
    warn: (message, fields) => write('warn', message, fields),
    error: (message, fields) => write('error', message, fields),
    fatal: (message, fields) => write('fatal', message, fields),
  }
}

/** A logger that writes nothing. Tests, and the eval harness. */
export const silentLogger: Logger = {
  child: () => silentLogger,
  trace: () => undefined,
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  fatal: () => undefined,
}
