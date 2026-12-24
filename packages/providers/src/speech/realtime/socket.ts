/**
 * The WebSocket the realtime engine talks over, behind an interface.
 *
 * Two reasons it is not just `new WebSocket(...)`:
 *
 *   1. Node's global `WebSocket` cannot send an `Authorization` header, and the Realtime
 *      API needs one. That forces the `ws` package for the real thing.
 *   2. The engine's hardest behaviour to get right is what happens when the socket dies
 *      mid-call (failure ladder level 3). A test has to be able to kill it on demand, at
 *      a chosen moment, without a network.
 */

export interface RealtimeSocket {
  send(data: string): void
  close(code?: number, reason?: string): void
  readonly isOpen: boolean
}

export interface RealtimeSocketHandlers {
  readonly onOpen: () => void
  readonly onMessage: (data: string) => void
  readonly onClose: (code: number, reason: string) => void
  readonly onError: (error: Error) => void
}

export type RealtimeSocketFactory = (
  url: string,
  headers: Readonly<Record<string, string>>,
  handlers: RealtimeSocketHandlers,
) => RealtimeSocket

/**
 * The production factory, over `ws`.
 *
 * Imported lazily so that nothing which merely *types against* the engine drags a
 * WebSocket implementation into a Next.js bundle or an eval run.
 */
export function nodeSocketFactory(): RealtimeSocketFactory {
  return (url, headers, handlers) => {
    let open = false
    let socket: import('ws').WebSocket | null = null

    void import('ws')
      .then(({ WebSocket }) => {
        const instance = new WebSocket(url, { headers })
        socket = instance
        instance.on('open', () => {
          open = true
          handlers.onOpen()
        })
        instance.on('message', (data: unknown) => {
          handlers.onMessage(String(data))
        })
        instance.on('close', (code: number, reason: Buffer) => {
          open = false
          handlers.onClose(code, reason.toString())
        })
        instance.on('error', (error: Error) => {
          handlers.onError(error)
        })
      })
      .catch((error: unknown) => {
        handlers.onError(error instanceof Error ? error : new Error(String(error)))
      })

    return {
      get isOpen(): boolean {
        return open
      },
      send: (data: string): void => {
        socket?.send(data)
      },
      close: (code?: number, reason?: string): void => {
        open = false
        socket?.close(code, reason)
      },
    }
  }
}
