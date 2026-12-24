/**
 * The media server. Fastify + ws, one long-lived Node process.
 *
 * **Never deploy this to serverless.** A call is a bidirectional WebSocket held open for
 * two to ten minutes at ~50 frames a second each way (ARCHITECTURE.md §2).
 *
 * Routes:
 *
 *     GET  /health              liveness, no tenant, no database
 *     GET  /call?token=<JWT>    the media socket. The JWT is the entire auth story.
 *     GET  /dev/call            the mock provider's browser page (dev + mock only)
 *     POST /dev/answer          what the provider's answer webhook does, for /dev/call
 *     POST /dev/say             typed or browser-recognised caller text
 *
 * The `/dev/*` routes exist only when `PROVIDER_MODE=mock` and `NODE_ENV !== production`.
 * They are the same code path a real call takes — `answerInboundCall`, the same JWT, the
 * same socket — with a browser standing in for Exotel. VOICE.md §8: if the mock needs a
 * code path Exotel does not, the abstraction is wrong.
 */

import { readFile } from 'node:fs/promises'
import { dirname, extname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import Fastify, { type FastifyInstance } from 'fastify'
import websocket from '@fastify/websocket'
import { z } from 'zod'
import { answerInboundCall, type E164 } from '@nova/core'
import {
  issueCallToken,
  verifyCallToken,
  type CallTokenClaims,
} from '@nova/providers/telephony'
import type { VoiceConfig } from './config'
import { buildRuntime, type VoiceRuntime } from './deps'
import { CallSession, type ObservableEvent } from './session/call-session'

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
}

const devAnswerSchema = z.object({
  from: z.string().min(1).default('+919876543210'),
  to: z.string().min(1),
})

const devSaySchema = z.object({
  callId: z.string().uuid(),
  text: z.string().min(1).max(2000),
})

export interface BuildServerOptions {
  readonly config: VoiceConfig
  readonly runtime?: VoiceRuntime
}

export async function buildServer(options: BuildServerOptions): Promise<FastifyInstance> {
  const runtime = options.runtime ?? (await buildRuntime(options.config))
  const { logger, config } = runtime
  const app = Fastify({ logger: false, bodyLimit: 1_048_576 })

  await app.register(websocket, {
    options: {
      // An Exotel media message is a base64 JSON frame well under 100 KB; anything
      // larger is not audio and should not be buffered.
      maxPayload: 256 * 1024,
    },
  })

  /** Live sessions, so `/dev/say` can reach one and shutdown can close them all. */
  const sessions = new Map<string, CallSession>()
  /** Observable-event listeners per call, for the dev page's second socket. */
  const observers = new Map<string, Set<(event: ObservableEvent) => void>>()

  const devEnabled = config.env.isMock && !config.env.isProduction

  /* ------------------------------------------------------------- health */

  app.get('/health', async () => ({
    status: 'ok',
    service: 'nova-voice',
    provider: runtime.provider.name,
    engine: runtime.engine.name,
    calls: sessions.size,
    uptimeSec: Math.round(process.uptime()),
  }))

  /* --------------------------------------------------------- media socket */

  app.get('/call', { websocket: true }, (socket, request) => {
    const token = (request.query as Record<string, string | undefined>)['token']
    if (token === undefined) {
      socket.close(4401, 'no token')
      return
    }

    const verified = verifyCallToken(config.env.VOICE_JWT_SECRET, token)
    if (!verified.ok) {
      logger.warn('media socket rejected', { reason: verified.reason })
      // 4401 not 4403: the provider retries on neither, and the reason belongs in our
      // logs rather than in a close frame anyone can read.
      socket.close(4401, 'unauthorised')
      return
    }
    const claims = verified.claims

    if (claims.provider !== runtime.provider.name) {
      logger.warn('media socket for the wrong provider', {
        token_provider: claims.provider,
        server_provider: runtime.provider.name,
      })
      socket.close(4401, 'unauthorised')
      return
    }

    /**
     * Frames arrive before the session exists.
     *
     * Exotel sends `connected` and `start` the instant the socket opens, and building a
     * session takes two database round trips. Attaching the listener after those awaits
     * drops the `start` frame — and with it `stream_sid`, without which every outbound
     * audio payload is unaddressable and silently discarded. So the listener goes on now
     * and queues whatever lands before the session is ready.
     */
    const pending: string[] = []
    let session: CallSession | null = null
    let socketClosed = false

    socket.on('message', (data: unknown) => {
      const raw = String(data)
      if (session === null) pending.push(raw)
      else void session.handleInbound(raw)
    })
    socket.on('close', () => {
      socketClosed = true
      sessions.delete(claims.call_id)
      void session?.finish('ended', 'socket_closed')
    })
    socket.on('error', (error: Error) => {
      logger.warn('media socket error', { call_id: claims.call_id, error: error.message })
    })

    void (async () => {
      try {
        const built = await buildSession(claims, socket)
        session = built
        sessions.set(claims.call_id, built)
        // Drain in arrival order, before `start()` so the greeting has a `stream_sid`.
        for (const raw of pending) await built.handleInbound(raw)
        pending.length = 0

        await built.start()
        if (socketClosed) await built.finish('ended', 'socket_closed')
      } catch (error: unknown) {
        logger.error('call failed to start', { call_id: claims.call_id, error: String(error) })
        await session?.finish('ended', 'start_failed')
        sessions.delete(claims.call_id)
      }
    })()
  })

  async function buildSession(
    claims: CallTokenClaims,
    socket: import('ws').WebSocket,
  ): Promise<CallSession> {
    const voice = await runtime.voiceConfigs.find(claims.business_id)

    const session = new CallSession({
      deps: runtime.deps,
      engine: runtime.engine,
      provider: runtime.provider,
      logger,
      businessId: claims.business_id,
      callId: claims.call_id,
      providerCallSid: claims.provider_call_sid,
      from: claims.from as E164,
      to: claims.to as E164,
      voice: {
        voiceId: voice?.voiceId ?? config.env.OPENAI_REALTIME_VOICE,
        speakingRate: voice?.speakingRate ?? 1,
        language: voice?.language ?? 'en-IN',
        escalationNumber: voice?.escalationNumber ?? null,
      },
      send: (payload) => {
        if (socket.readyState === socket.OPEN) socket.send(payload)
      },
      closeSocket: (code, reason) => {
        if (socket.readyState === socket.OPEN) socket.close(code, reason.slice(0, 120))
      },
      engineSampleRate: runtime.engineSampleRate,
      maxCallSeconds: config.maxCallSeconds,
      maxToolCalls: config.maxToolCalls,
      maxConsecutiveSameTool: config.maxConsecutiveSameTool,
      toolTimeoutMs: config.toolTimeoutMs,
      fallbackEscalationNumber: (config.fallbackEscalationNumber as E164 | null) ?? null,
      onObservable: (event) => {
        for (const observer of observers.get(claims.call_id) ?? []) observer(event)
      },
    })

    return session
  }

  /* ----------------------------------------------------------- dev routes */

  if (devEnabled) {
    const publicDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public')

    app.get('/dev/call', async (_request, reply) => sendAsset(reply, publicDir, 'dev-call.html'))
    app.get('/dev/:file', async (request, reply) => {
      const file = (request.params as { file: string }).file
      if (!/^[a-z0-9-]+\.(js|css|html)$/.test(file)) return reply.code(404).send({ error: 'no' })
      return sendAsset(reply, publicDir, file)
    })

    /**
     * What the provider's answer webhook does, for a browser.
     *
     * Exactly the same `answerInboundCall` the real webhook calls, so the spend guard and
     * the subscription check are exercised here too — a developer who trips their own cap
     * in mock mode sees the divert, which is the point.
     */
    app.post('/dev/answer', async (request, reply) => {
      const parsed = devAnswerSchema.safeParse(request.body ?? {})
      if (!parsed.success) {
        return reply.code(400).send({ error: { code: 'VALIDATION', message: 'bad body' } })
      }

      const providerCallSid = `dev-${Date.now()}`
      const decision = await answerInboundCall(runtime.deps, {
        from: parsed.data.from,
        to: parsed.data.to,
        providerCallSid,
      })
      if (!decision.ok) {
        return reply.code(400).send({ error: { code: decision.code, message: decision.message } })
      }
      if (decision.data.kind === 'unknown_number') {
        return reply.code(404).send({
          error: { code: 'NOT_FOUND', message: `no business answers ${parsed.data.to}` },
        })
      }
      if (decision.data.kind === 'divert') {
        return reply.code(200).send({
          data: { kind: 'divert', reason: decision.data.reason, callId: decision.data.call.id },
        })
      }

      const token = issueCallToken(config.env.VOICE_JWT_SECRET, {
        businessId: decision.data.businessId,
        callId: decision.data.call.id,
        provider: 'mock',
        providerCallSid,
        from: parsed.data.from,
        to: parsed.data.to,
        ttlSeconds: config.env.VOICE_JWT_TTL_SECONDS,
      })

      // Derived from the request, not from VOICE_WS_URL: the caller here is a browser (or
      // the test harness) talking to *this* process, which may be on an ephemeral port.
      // VOICE_WS_URL is the address Exotel dials from outside and is not the same thing.
      const host = request.headers.host ?? config.env.VOICE_WS_URL
      const scheme = request.protocol === 'https' ? 'wss' : 'ws'

      return reply.send({
        data: {
          kind: 'connect',
          callId: decision.data.call.id,
          businessId: decision.data.businessId,
          providerCallSid,
          wsUrl: `${scheme}://${host}/call?token=${encodeURIComponent(token)}`,
          token,
        },
      })
    })

    /**
     * The caller's words, as text.
     *
     * Over HTTP rather than over the media socket, deliberately: the media socket must
     * stay byte-identical to Exotel's, and Exotel has no "the caller said this" frame.
     * Smuggling one in would make the mock the thing that works and Exotel the thing that
     * is untested.
     */
    app.post('/dev/say', async (request, reply) => {
      const parsed = devSaySchema.safeParse(request.body ?? {})
      if (!parsed.success) {
        return reply.code(400).send({ error: { code: 'VALIDATION', message: 'bad body' } })
      }
      const session = sessions.get(parsed.data.callId)
      if (session === undefined) {
        return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'no such call' } })
      }
      session.pushCallerText(parsed.data.text)
      return reply.send({ data: { ok: true } })
    })

    /** The dev page's read-only side channel: state, transcript, tool chips, latency. */
    app.get('/dev/observe', { websocket: true }, (socket, request) => {
      const callId = (request.query as Record<string, string | undefined>)['callId']
      if (callId === undefined) {
        socket.close(4400, 'callId required')
        return
      }
      const listener = (event: ObservableEvent): void => {
        if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(event))
      }
      const set = observers.get(callId) ?? new Set()
      set.add(listener)
      observers.set(callId, set)
      socket.on('close', () => {
        set.delete(listener)
        if (set.size === 0) observers.delete(callId)
      })
    })

    /** The numbers the dev page offers in its dropdown. */
    app.get('/dev/numbers', async () => {
      const { prisma } = await import('@nova/db')
      const rows = await prisma.$queryRaw<{ e164: string; name: string }[]>`
        SELECT e164, name FROM list_routable_numbers()
      `
      return { data: rows }
    })
  }

  app.addHook('onClose', async () => {
    for (const session of sessions.values()) {
      await session.finish('ended', 'server_shutdown')
    }
    sessions.clear()
    await runtime.cache?.close()
  })

  return app
}

async function sendAsset(
  reply: { code: (status: number) => typeof reply; type: (value: string) => typeof reply; send: (body: unknown) => unknown },
  dir: string,
  file: string,
): Promise<unknown> {
  try {
    const body = await readFile(resolve(dir, file), 'utf8')
    return reply.type(CONTENT_TYPES[extname(file)] ?? 'text/plain').send(body)
  } catch {
    return reply.code(404).send({ error: { code: 'NOT_FOUND', message: file } })
  }
}
