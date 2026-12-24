/**
 * The speech engines, and the three behaviours Phase 4's verification hangs on:
 * turn boundaries, tool routing, and barge-in that truncates the model's context rather
 * than merely stopping the audio.
 */

import { describe, expect, it, vi } from 'vitest'
import {
  ContextTrimmer,
  EnergyVad,
  MockSpeechEngine,
  RealtimeS2SEngine,
  parseServerEvent,
  type AgentSession,
  type EngineToolCall,
  type RealtimeSocket,
  type RealtimeSocketFactory,
  type RealtimeSocketHandlers,
  type TranscriptDelta,
} from '../src/speech/index'
import type { LLMProvider, LLMReply, LLMRequest } from '../src/llm/index'
import { rmsLevel, type AudioFrame } from '../src/audio/index'

/* --------------------------------------------------------------- fixtures */

function frame(rms: number, ms = 20, sampleRate: 8000 | 16000 | 24000 = 24000): AudioFrame {
  const samples = Math.round((sampleRate * ms) / 1000)
  const pcm = new Int16Array(samples)
  const amplitude = rms * Math.SQRT2 * 32768
  for (let i = 0; i < samples; i += 1) {
    pcm[i] = Math.round(amplitude * Math.sin((2 * Math.PI * 300 * i) / sampleRate))
  }
  return { pcm, sampleRate, timestampMs: 0 }
}

function session(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    callId: 'call-1',
    businessId: 'biz-1',
    systemPrompt: '[IDENTITY] You are Nova.',
    tools: [
      { name: 'check_availability', description: 'find times', parameters: { type: 'object' } },
    ],
    voiceId: 'marin',
    language: 'en-IN',
    speakingRate: 1,
    engineSampleRate: 24000,
    ...overrides,
  }
}

/** An LLM that plays a fixed script, one reply per call. */
function scriptedLLM(replies: readonly Partial<LLMReply>[]): LLMProvider & { seen: LLMRequest[] } {
  let index = 0
  const seen: LLMRequest[] = []
  return {
    id: 'scripted',
    model: 'scripted',
    seen,
    async complete(request: LLMRequest): Promise<LLMReply> {
      seen.push(request)
      const next = replies[Math.min(index, replies.length - 1)] ?? {}
      index += 1
      return Promise.resolve({
        text: next.text ?? '',
        toolCalls: next.toolCalls ?? [],
        usage: next.usage ?? { inputTokens: 100, outputTokens: 20 },
        stopReason: next.stopReason ?? 'end_turn',
      })
    },
  }
}

/* -------------------------------------------------------------------- VAD */

describe('EnergyVad', () => {
  it('needs continuous speech before it declares a turn started', () => {
    const vad = new EnergyVad({ threshold: 0.02, onsetMs: 120 })
    // One loud frame is a cough, not a turn.
    expect(vad.push(frame(0.2), 0)).toBeNull()
    expect(vad.push(frame(0.2), 20)).toBeNull()
    expect(vad.push(frame(0.2), 40)).toBeNull()
    expect(vad.push(frame(0.2), 60)).toBeNull()
    expect(vad.push(frame(0.2), 80)).toBeNull()
    expect(vad.push(frame(0.2), 100)).toBe('started')
  })

  it('waits out the hangover so a breath between clauses is not an end of turn', () => {
    const vad = new EnergyVad({ onsetMs: 100, hangoverMs: 400 })
    for (let ms = 0; ms < 200; ms += 20) vad.push(frame(0.2), ms)
    expect(vad.isSpeaking).toBe(true)
    // 380 ms of silence is a breath, not an end of turn.
    for (let ms = 200; ms < 580; ms += 20) expect(vad.push(frame(0.0005), ms)).toBeNull()
    expect(vad.push(frame(0.0005), 580)).toBe('stopped')
  })

  it('ignores inbound energy for the echo-guard window after the agent starts talking', () => {
    // The caller's handset picks up the agent. Without the guard the agent interrupts
    // itself mid-price.
    const vad = new EnergyVad({ onsetMs: 40, echoGuardMs: 150 })
    vad.noteAgentSpeaking(1000)
    for (let ms = 1000; ms < 1140; ms += 20) expect(vad.push(frame(0.4), ms)).toBeNull()
    expect(vad.isSpeaking).toBe(false)
    vad.push(frame(0.4), 1160)
    expect(vad.push(frame(0.4), 1180)).toBe('started')
  })

  it('measures rms honestly', () => {
    expect(rmsLevel(frame(0.1).pcm)).toBeGreaterThan(0.09)
    expect(rmsLevel(frame(0.1).pcm)).toBeLessThan(0.11)
  })
})

/* ----------------------------------------------------------- mock engine */

describe('MockSpeechEngine', () => {
  it('speaks a reply and emits audio as long as the sentence takes to say', async () => {
    const engine = new MockSpeechEngine({
      llm: scriptedLLM([{ text: 'Good morning, this is Nova, an AI assistant.' }]),
    })
    const handle = await engine.start(session())

    const transcripts: TranscriptDelta[] = []
    let samples = 0
    handle.onTranscript((delta) => transcripts.push(delta))
    handle.onAudioOut((out) => {
      samples += out.pcm.length
    })

    handle.pushText('hello')
    await vi.waitFor(() => expect(transcripts).toHaveLength(2))

    expect(transcripts[0]).toMatchObject({ role: 'caller', text: 'hello', isFinal: true })
    expect(transcripts[1]?.role).toBe('assistant')
    // Seven words at 2.8 words/sec is about 2.5 seconds at 24 kHz.
    expect(samples / 24000).toBeGreaterThan(2)
    expect(samples / 24000).toBeLessThan(4)
  })

  it('starts the turn-latency clock even when the caller turn arrived as text', async () => {
    const engine = new MockSpeechEngine({ llm: scriptedLLM([{ text: 'Sure.' }]) })
    const handle = await engine.start(session())
    const stopped = vi.fn()
    handle.onSpeechStopped(stopped)
    handle.pushText('book me in')
    expect(stopped).toHaveBeenCalledOnce()
  })

  it('routes tool calls to the executor and feeds the results back', async () => {
    const engine = new MockSpeechEngine({
      llm: scriptedLLM([
        {
          toolCalls: [
            { type: 'tool_call', id: 'c1', name: 'check_availability', arguments: { date: 'today' } },
          ],
          stopReason: 'tool_use',
        },
        { text: 'I have four thirty.' },
      ]),
    })
    const handle = await engine.start(session())
    const calls: EngineToolCall[] = []
    handle.onToolCall(async (call) => {
      calls.push(call)
      return Promise.resolve({ ok: true, data: { slots: [] } })
    })

    const done = vi.fn()
    handle.onTurnEnd(done)
    handle.pushText('any time today?')
    await vi.waitFor(() => expect(done).toHaveBeenCalled())

    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ name: 'check_availability', arguments: { date: 'today' } })
    expect(handle.history().at(-1)).toEqual({ role: 'assistant', text: 'I have four thirty.' })
  })

  it('truncates the assistant turn to what the caller actually heard', async () => {
    // The bug in VOICE.md 5.1: without this the model later says "as I mentioned, four
    // o'clock" about a sentence it never finished.
    const line = 'That will be twelve hundred rupees and takes about forty five minutes with Priya'
    const engine = new MockSpeechEngine({ llm: scriptedLLM([{ text: line }]) })
    const handle = await engine.start(session())
    const finals: TranscriptDelta[] = []
    handle.onTranscript((delta) => {
      if (delta.role === 'assistant') finals.push(delta)
    })

    handle.pushText('how much is a facial?')
    await vi.waitFor(() => expect(finals).toHaveLength(1))

    const spokenMs = (14 / 2.8) * 1000
    handle.interrupt(spokenMs * 0.3)

    // Same turnId, so the transcript row is corrected rather than duplicated.
    expect(finals).toHaveLength(2)
    expect(finals[1]?.turnId).toBe(finals[0]?.turnId)
    expect(finals[1]?.text.split(/\s+/).length).toBeLessThan(6)
    expect(finals[1]?.text.startsWith('That will be')).toBe(true)

    const last = handle.history().at(-1)
    expect(last?.role).toBe('assistant')
    expect(last?.text).toBe(finals[1]?.text)
    expect(last?.text).not.toBe(line)
  })

  it('keeps say() out of the conversation entirely', async () => {
    const engine = new MockSpeechEngine({ llm: scriptedLLM([{ text: 'Done.' }]) })
    const handle = await engine.start(session())
    let samples = 0
    handle.onAudioOut((out) => {
      samples += out.pcm.length
    })

    await handle.say('One moment, let me check that.')
    // Audible...
    expect(samples).toBeGreaterThan(0)
    // ...and invisible. A filler in the context teaches the model to open every reply
    // with "one moment".
    expect(handle.history()).toHaveLength(0)
  })

  it('replays the last turns after a reconnect', async () => {
    const engine = new MockSpeechEngine({ llm: scriptedLLM([{ text: 'Yes, four thirty.' }]) })
    const handle = await engine.start(
      session({
        replay: [
          { role: 'caller', text: 'I want a facial' },
          { role: 'assistant', text: 'Which day suits you?' },
        ],
      }),
    )
    expect(handle.history()).toHaveLength(2)
  })
})

/* ------------------------------------------------------------- the trimmer */

describe('ContextTrimmer', () => {
  it('keeps the last N turns and folds the rest into a running summary', () => {
    const trimmer = new ContextTrimmer({ keepTurns: 4 })
    for (let i = 0; i < 10; i += 1) {
      trimmer.note(`item-${i}`, i % 2 === 0 ? 'caller' : 'assistant', `line ${i}`)
    }
    const dropped = trimmer.itemsToDrop()
    expect(dropped).toEqual(['item-0', 'item-1', 'item-2', 'item-3', 'item-4', 'item-5'])
    expect(trimmer.keptTurns).toBe(4)
    expect(trimmer.summary).toContain('Caller: line 0')
    expect(trimmer.summary).toContain('Agent: line 5')
  })

  it('drops each item exactly once', () => {
    const trimmer = new ContextTrimmer({ keepTurns: 2 })
    for (let i = 0; i < 5; i += 1) trimmer.note(`i${i}`, 'caller', 'x')
    expect(trimmer.itemsToDrop()).toHaveLength(3)
    expect(trimmer.itemsToDrop()).toHaveLength(0)
  })

  it('caps the summary so a long call cannot grow the prefix without bound', () => {
    const trimmer = new ContextTrimmer({ keepTurns: 1, summaryBudget: 120 })
    for (let i = 0; i < 40; i += 1) trimmer.note(`i${i}`, 'caller', 'a fairly long line of speech')
    trimmer.itemsToDrop()
    expect((trimmer.summary ?? '').length).toBeLessThanOrEqual(160)
  })
})

/* -------------------------------------------------------- realtime engine */

interface FakeSocket {
  readonly factory: RealtimeSocketFactory
  readonly sent: string[]
  emit: (event: unknown) => void
  drop: (code?: number) => void
  sentOfType: (type: string) => Record<string, unknown>[]
}

function fakeSocket(): FakeSocket {
  const sent: string[] = []
  let handlers: RealtimeSocketHandlers | null = null

  const factory: RealtimeSocketFactory = (_url, _headers, given) => {
    handlers = given
    queueMicrotask(() => given.onOpen())
    const socket: RealtimeSocket = {
      isOpen: true,
      send: (data) => sent.push(data),
      close: () => undefined,
    }
    return socket
  }

  return {
    factory,
    sent,
    emit: (event) => handlers?.onMessage(JSON.stringify(event)),
    drop: (code = 1006) => handlers?.onClose(code, 'gone'),
    sentOfType: (type) =>
      sent
        .map((raw) => JSON.parse(raw) as Record<string, unknown>)
        .filter((message) => message['type'] === type),
  }
}

describe('RealtimeS2SEngine', () => {
  async function connected(): Promise<{ socket: FakeSocket; handle: Awaited<ReturnType<RealtimeS2SEngine['start']>> }> {
    const socket = fakeSocket()
    const engine = new RealtimeS2SEngine({ apiKey: 'sk-test', socketFactory: socket.factory })
    const handle = await engine.start(session())
    return { socket, handle }
  }

  it('sends exactly one session.update carrying the cacheable prefix', async () => {
    const { socket } = await connected()
    const updates = socket.sentOfType('session.update')
    expect(updates).toHaveLength(1)
    const config = updates[0]?.['session'] as Record<string, unknown>
    expect(config['instructions']).toBe('[IDENTITY] You are Nova.')
    expect(config['input_audio_format']).toBe('pcm16')
    expect((config['tools'] as unknown[])).toHaveLength(1)
    expect((config['turn_detection'] as Record<string, unknown>)['type']).toBe('server_vad')
  })

  it('folds a prior summary into the prefix after a reconnect', async () => {
    const socket = fakeSocket()
    const engine = new RealtimeS2SEngine({ apiKey: 'sk-test', socketFactory: socket.factory })
    await engine.start(
      session({
        summary: 'Caller asked about a facial.',
        replay: [{ role: 'caller', text: 'what about Tuesday' }],
      }),
    )
    const config = socket.sentOfType('session.update')[0]?.['session'] as Record<string, unknown>
    expect(String(config['instructions'])).toContain('[EARLIER IN THIS CALL]')
    expect(socket.sentOfType('conversation.item.create')).toHaveLength(1)
  })

  it('surfaces the server VAD boundaries that drive the latency clock', async () => {
    const { socket, handle } = await connected()
    const started = vi.fn()
    const stopped = vi.fn()
    handle.onSpeechStarted(started)
    handle.onSpeechStopped(stopped)
    socket.emit({ type: 'input_audio_buffer.speech_started' })
    socket.emit({ type: 'input_audio_buffer.speech_stopped' })
    expect(started).toHaveBeenCalledOnce()
    expect(stopped).toHaveBeenCalledOnce()
  })

  it('runs every tool in a response, then asks for one reply', async () => {
    const { socket, handle } = await connected()
    const seen: EngineToolCall[] = []
    handle.onToolCall(async (call) => {
      seen.push(call)
      return Promise.resolve({ ok: true, data: { slots: 3 } })
    })

    socket.emit({
      type: 'response.done',
      response: {
        id: 'resp-1',
        output: [
          {
            type: 'function_call',
            call_id: 'call-a',
            name: 'check_availability',
            arguments: '{"date":"2026-08-25"}',
          },
          { type: 'function_call', call_id: 'call-b', name: 'list_services', arguments: '{}' },
        ],
      },
    })
    await vi.waitFor(() => expect(seen).toHaveLength(2))

    const outputs = socket
      .sentOfType('conversation.item.create')
      .filter((message) => (message['item'] as Record<string, unknown>)['type'] === 'function_call_output')
    expect(outputs).toHaveLength(2)
    // One response.create for both results, not one each: the model must see the whole
    // set before it answers.
    expect(socket.sentOfType('response.create')).toHaveLength(1)
  })

  it('cancels and truncates on barge-in, with the offset actually heard', async () => {
    const { socket, handle } = await connected()
    socket.emit({ type: 'response.audio.delta', item_id: 'item-9', delta: 'AAAA' })
    socket.emit({
      type: 'response.audio_transcript.done',
      item_id: 'item-9',
      response_id: 'resp-2',
      transcript: 'that will be twelve hundred rupees and takes forty five minutes',
    })

    handle.interrupt(900)

    expect(socket.sentOfType('response.cancel')).toHaveLength(1)
    const truncate = socket.sentOfType('conversation.item.truncate')[0]
    expect(truncate).toMatchObject({ item_id: 'item-9', content_index: 0, audio_end_ms: 900 })
    // Our own history agrees with what the server was just told.
    expect(handle.history().at(-1)?.text.length).toBeLessThan(30)
  })

  it('speaks a filler out of band, so it never becomes a turn', async () => {
    const { socket, handle } = await connected()
    await handle.say('One moment, let me check that.')

    const request = socket.sentOfType('response.create')[0]?.['response'] as Record<string, unknown>
    expect(request['conversation']).toBe('none')

    socket.emit({ type: 'response.created', response: { id: 'oob-1' } })
    socket.emit({
      type: 'response.audio_transcript.done',
      item_id: 'item-oob',
      response_id: 'oob-1',
      transcript: 'One moment, let me check that.',
    })
    expect(handle.history()).toHaveLength(0)
  })

  it('reports a dropped socket as a non-fatal connection_lost, and leaves recovery alone', async () => {
    const { socket, handle } = await connected()
    const errors: { code: string; fatal: boolean }[] = []
    handle.onError((error) => errors.push({ code: error.code, fatal: error.fatal }))
    socket.drop(1006)
    expect(errors).toEqual([{ code: 'connection_lost', fatal: false }])
  })

  it('reports a rejected key as fatal, because reconnecting cannot help', async () => {
    const { socket, handle } = await connected()
    const errors: { code: string; fatal: boolean }[] = []
    handle.onError((error) => errors.push({ code: error.code, fatal: error.fatal }))
    socket.emit({ type: 'error', error: { code: 'invalid_api_key', message: 'nope' } })
    expect(errors).toEqual([{ code: 'auth', fatal: true }])
  })

  it('reports token usage including the cached share', async () => {
    const { socket, handle } = await connected()
    const usage: { cachedInputTokens: number }[] = []
    handle.onUsage((value) => usage.push(value))
    socket.emit({
      type: 'response.done',
      response: {
        id: 'r',
        output: [],
        usage: {
          input_tokens: 2400,
          output_tokens: 180,
          input_token_details: { cached_tokens: 2100, audio_tokens: 900 },
          output_token_details: { audio_tokens: 160 },
        },
      },
    })
    expect(usage[0]?.cachedInputTokens).toBe(2100)
  })

  it('ignores an unparseable server frame instead of dying on it', () => {
    expect(parseServerEvent('not json')).toBeNull()
    expect(parseServerEvent('{"no_type":1}')).toBeNull()
  })
})
