/**
 * The pieces of a call that can be tested without a socket: the two state machines, the
 * transcript buffer, the latency clock, the failure ladder, and the context cache.
 *
 * Each of these is somewhere a voice agent quietly goes wrong, and each is separated from
 * `CallSession` precisely so the failure can be provoked here rather than by trying to
 * make a real call misbehave on cue.
 */

import { describe, expect, it, vi } from 'vitest'
import type { TranscriptRepository, TranscriptSegmentRow } from '@nova/core'
import {
  CallStateTracker,
  FailureLadder,
  LatencyTracker,
  MediaStateMachine,
  MemoryCacheStore,
  ResilientCache,
  withContextCache,
  TranscriptBuffer,
  contextCacheKey,
  type LadderActions,
} from '../src/index'

/* ------------------------------------------------------- the state machines */

describe('MediaStateMachine', () => {
  it('walks the barge-in cycle from VOICE.md 5.4', () => {
    const media = new MediaStateMachine()
    expect(media.state).toBe('IDLE')
    expect(media.to('SPEAKING')).toBe(true)
    expect(media.to('INTERRUPTED')).toBe(true)
    expect(media.to('LISTENING')).toBe(true)
    expect(media.to('SPEAKING')).toBe(true)
  })

  it('discards outbound audio while INTERRUPTED', () => {
    // The state exists for exactly this: audio the engine produces before it notices the
    // interruption must be thrown away, not queued behind the caller.
    const media = new MediaStateMachine()
    media.to('SPEAKING')
    expect(media.discardingOutbound).toBe(false)
    media.to('INTERRUPTED')
    expect(media.discardingOutbound).toBe(true)
  })

  it('will not go straight from INTERRUPTED back to SPEAKING', () => {
    const media = new MediaStateMachine()
    media.to('SPEAKING')
    media.to('INTERRUPTED')
    expect(media.to('SPEAKING')).toBe(false)
    expect(media.state).toBe('INTERRUPTED')
  })
})

describe('CallStateTracker', () => {
  it('follows MASTER-PLAN 3.3 and refuses anything else', () => {
    const call = new CallStateTracker('ringing')
    expect(call.plan('connecting')).toBe('connecting')
    call.commit('connecting')
    expect(call.plan('greeting')).toBe('greeting')
    call.commit('greeting')
    expect(call.plan('active')).toBe('active')
    call.commit('active')
    // Not a legal move: a call cannot go back to ringing.
    expect(call.plan('ringing')).toBeNull()
  })

  it('treats a repeat of the current state as a no-op rather than an error', () => {
    const call = new CallStateTracker('active')
    expect(call.plan('active')).toBeNull()
    expect(call.state).toBe('active')
  })

  it('allows any live state to enter `failing`, which is the ladder holding state', () => {
    for (const from of ['connecting', 'greeting', 'active', 'tool_pending'] as const) {
      expect(new CallStateTracker(from).plan('failing')).toBe('failing')
    }
    // And `failing` can recover rather than only ending.
    expect(new CallStateTracker('failing').plan('active')).toBe('active')
  })
})

/* ------------------------------------------------------ the transcript buffer */

function fakeTranscripts(): TranscriptRepository & {
  readonly writes: TranscriptSegmentRow[][]
  fail: boolean
} {
  const writes: TranscriptSegmentRow[][] = []
  return {
    writes,
    fail: false,
    async append(_businessId, segments) {
      if (this.fail) throw new Error('database is having a moment')
      writes.push([...segments])
      return Promise.resolve()
    },
    async listForCall() {
      return Promise.resolve([])
    },
  }
}

describe('TranscriptBuffer', () => {
  const base = { startedMs: 0, endedMs: null, turnLatencyMs: null, toolName: null } as const

  it('batches rather than writing per delta', async () => {
    const repository = fakeTranscripts()
    const buffer = new TranscriptBuffer({ repository, businessId: 'b', callId: 'c' })
    buffer.record({ ...base, turnId: 't1', role: 'caller', text: 'hello' })
    buffer.record({ ...base, turnId: 't2', role: 'assistant', text: 'hi there' })
    expect(repository.writes).toHaveLength(0)

    await buffer.flush()
    expect(repository.writes).toHaveLength(1)
    expect(repository.writes[0]).toHaveLength(2)
  })

  it('corrects a turn in place instead of appending a second row', async () => {
    // Barge-in. The row must end up saying what the caller heard, not what the model
    // composed — same seq, replaced text.
    const repository = fakeTranscripts()
    const buffer = new TranscriptBuffer({ repository, businessId: 'b', callId: 'c' })
    buffer.record({ ...base, turnId: 'a1', role: 'assistant', text: 'that will be twelve hundred rupees' })
    buffer.record({ ...base, turnId: 'a1', role: 'assistant', text: 'that will be twelve hun' })
    await buffer.flush()

    const written = repository.writes[0] ?? []
    expect(written).toHaveLength(1)
    expect(written[0]?.text).toBe('that will be twelve hun')
  })

  it('keeps the latency it measured when barge-in corrects the text', async () => {
    // The correction changes what was said, not when the caller first heard it. Blanking
    // it would strip `turn_latency_ms` from precisely the long turns worth measuring —
    // the ones that got interrupted.
    const repository = fakeTranscripts()
    const buffer = new TranscriptBuffer({ repository, businessId: 'b', callId: 'c' })
    buffer.record({ ...base, turnId: 'a1', role: 'assistant', text: 'a long sentence', turnLatencyMs: 640 })
    buffer.record({ ...base, turnId: 'a1', role: 'assistant', text: 'a long' })
    await buffer.flush()

    expect(repository.writes[0]?.[0]?.text).toBe('a long')
    expect(repository.writes[0]?.[0]?.turnLatencyMs).toBe(640)
  })

  it('keeps a corrected turn in the order it was spoken', async () => {
    const repository = fakeTranscripts()
    const buffer = new TranscriptBuffer({ repository, businessId: 'b', callId: 'c' })
    buffer.record({ ...base, turnId: 'a1', role: 'assistant', text: 'first' })
    buffer.record({ ...base, turnId: 'c1', role: 'caller', text: 'second' })
    await buffer.flush()
    buffer.record({ ...base, turnId: 'a1', role: 'assistant', text: 'fir' })
    await buffer.flush()

    expect(repository.writes[0]?.map((row) => row.seq)).toEqual([1, 2])
    expect(repository.writes[1]?.[0]?.seq).toBe(1)
  })

  it('puts a failed batch back rather than losing the transcript', async () => {
    const repository = fakeTranscripts()
    const errors: unknown[] = []
    const buffer = new TranscriptBuffer({
      repository,
      businessId: 'b',
      callId: 'c',
      onError: (error) => errors.push(error),
    })
    buffer.record({ ...base, turnId: 't1', role: 'caller', text: 'hello' })

    repository.fail = true
    await buffer.flush()
    expect(errors).toHaveLength(1)
    expect(buffer.pendingCount).toBe(1)

    repository.fail = false
    await buffer.flush()
    expect(repository.writes[0]?.[0]?.text).toBe('hello')
  })
})

/* ---------------------------------------------------------- the latency clock */

describe('LatencyTracker', () => {
  it('measures from speech-stopped to the first outbound byte', () => {
    let clock = 1000
    const latency = new LatencyTracker(() => clock)
    latency.startTurn()
    clock += 640
    const measured = latency.firstByte()
    expect(measured?.latencyMs).toBe(640)
  })

  it('records nothing for speech with no caller turn before it', () => {
    // The greeting. Timing it from the socket opening would put a five-second "turn" in
    // the P95 of every call.
    const latency = new LatencyTracker(() => 5000)
    expect(latency.firstByte()).toBeNull()
    expect(latency.samples).toHaveLength(0)
  })

  it('does not let a filler stop the clock', () => {
    let clock = 0
    const latency = new LatencyTracker(() => clock)
    latency.startTurn()
    clock = 850
    latency.noteFiller()
    clock = 1400
    const measured = latency.firstByte()
    // The turn really did take 1.4 s. Recording 850 ms would hide it from the P95 alarm.
    expect(measured?.latencyMs).toBe(1400)
    expect(measured?.hadFiller).toBe(true)
  })

  it('hands each measurement to exactly one transcript row', () => {
    let clock = 0
    const latency = new LatencyTracker(() => clock)
    latency.startTurn()
    clock = 300
    latency.firstByte()
    expect(latency.takePending()).toBe(300)
    // A corrected turn must not claim the number a second time.
    expect(latency.takePending()).toBeNull()
  })

  it('computes percentiles', () => {
    let clock = 0
    const latency = new LatencyTracker(() => clock)
    for (const ms of [400, 500, 600, 700, 2000]) {
      latency.startTurn()
      clock += ms
      latency.firstByte()
    }
    expect(latency.summary().count).toBe(5)
    expect(latency.percentile(50)).toBe(600)
    expect(latency.percentile(95)).toBe(2000)
  })
})

/* --------------------------------------------------------- the failure ladder */

function ladderSpies(overrides: Partial<LadderActions> = {}): {
  actions: LadderActions
  said: string[]
  calls: Record<string, number>
} {
  const said: string[] = []
  const calls: Record<string, number> = {}
  const count = (name: string): void => {
    calls[name] = (calls[name] ?? 0) + 1
  }
  const actions: LadderActions = {
    say: async (text) => {
      said.push(text)
      return Promise.resolve()
    },
    playHoldAudio: async () => {
      count('hold')
      return Promise.resolve()
    },
    reconnectEngine: async () => {
      count('reconnect')
      return Promise.resolve(true)
    },
    captureLead: async () => {
      count('lead')
      return Promise.resolve(true)
    },
    transfer: async () => {
      count('transfer')
      return Promise.resolve(true)
    },
    voicemail: async () => {
      count('voicemail')
      return Promise.resolve(true)
    },
    playFallbackAndHangUp: async () => {
      count('fallback')
      return Promise.resolve()
    },
    alert: () => count('alert'),
    ...overrides,
  }
  return { actions, said, calls }
}

describe('FailureLadder', () => {
  it('retries the first tool error silently', async () => {
    const { actions, said } = ladderSpies()
    const ladder = new FailureLadder(actions)
    const outcome = await ladder.noteToolError('check_availability')
    expect(outcome).toMatchObject({ level: 1, action: 'retry' })
    // Narrating a retry teaches the caller the system is unreliable, right before it works.
    expect(said).toHaveLength(0)
  })

  it('offers a callback on the second error for the same intent', async () => {
    const { actions, said, calls } = ladderSpies()
    const ladder = new FailureLadder(actions)
    await ladder.noteToolError('check_availability')
    const outcome = await ladder.noteToolError('check_availability')
    expect(outcome).toMatchObject({ level: 2, action: 'lead' })
    expect(calls['lead']).toBe(1)
    expect(said[0]).toContain('call you back')
  })

  it('starts counting again when the intent changes', async () => {
    const { actions } = ladderSpies()
    const ladder = new FailureLadder(actions)
    await ladder.noteToolError('check_availability')
    const outcome = await ladder.noteToolError('list_services')
    expect(outcome.level).toBe(1)
  })

  it('plays hold audio before it tries to reconnect', async () => {
    // Two seconds of silence is when people hang up.
    const order: string[] = []
    const { actions } = ladderSpies({
      playHoldAudio: async () => {
        order.push('hold')
        return Promise.resolve()
      },
      reconnectEngine: async () => {
        order.push('reconnect')
        return Promise.resolve(true)
      },
    })
    const ladder = new FailureLadder(actions)
    const outcome = await ladder.engineDropped('connection_lost')
    expect(outcome).toMatchObject({ level: 3, action: 'reconnected' })
    expect(order).toEqual(['hold', 'reconnect'])
  })

  it('transfers when the engine drops a second time', async () => {
    const { actions, calls } = ladderSpies()
    const ladder = new FailureLadder(actions)
    await ladder.engineDropped('connection_lost')
    const outcome = await ladder.engineDropped('connection_lost')
    expect(outcome).toMatchObject({ level: 4, action: 'transferred', callEnded: true })
    expect(calls['reconnect']).toBe(1)
    expect(calls['transfer']).toBe(1)
  })

  it('transfers when the single reconnect fails', async () => {
    const { actions, calls } = ladderSpies({
      reconnectEngine: async () => Promise.resolve(false),
    })
    const ladder = new FailureLadder(actions)
    const outcome = await ladder.engineDropped('connection_lost')
    expect(outcome.level).toBe(4)
    expect(calls['transfer']).toBe(1)
  })

  it('falls to voicemail when there is nobody to transfer to', async () => {
    const { actions, calls } = ladderSpies({
      transfer: async () => Promise.resolve(false),
    })
    const ladder = new FailureLadder(actions)
    const outcome = await ladder.escalate('after_hours')
    expect(outcome).toMatchObject({ level: 5, action: 'voicemail' })
    expect(calls['voicemail']).toBe(1)
  })

  it('reaches the static fallback file when even voicemail is unavailable', async () => {
    const { actions, calls } = ladderSpies({
      transfer: async () => Promise.resolve(false),
      voicemail: async () => Promise.resolve(false),
    })
    const ladder = new FailureLadder(actions)
    const outcome = await ladder.escalate('everything_is_broken')
    expect(outcome).toMatchObject({ level: 6, action: 'fallback', callEnded: true })
    expect(calls['fallback']).toBe(1)
    // Level 6 alerts the owner. A total failure nobody is told about is not handled.
    expect(calls['alert']).toBe(1)
  })

  it('remembers the worst level reached', async () => {
    const { actions } = ladderSpies()
    const ladder = new FailureLadder(actions)
    await ladder.speakFiller()
    await ladder.noteToolError('x')
    ladder.noteToolSuccess()
    expect(ladder.highestLevel).toBe(1)
    expect(ladder.consecutiveToolErrors).toBe(0)
  })
})

/* --------------------------------------------------------- the context cache */

describe('context cache', () => {
  it('expires entries at the TTL', async () => {
    let clock = 0
    const store = new MemoryCacheStore(() => clock)
    const cache = new ResilientCache(store)
    await cache.write(contextCacheKey('biz'), { name: 'Luxe' }, 60)
    expect(await cache.read(contextCacheKey('biz'))).toEqual({ name: 'Luxe' })
    clock = 61_000
    expect(await cache.read(contextCacheKey('biz'))).toBeNull()
  })

  it('reports a miss rather than failing a call when the store is broken', async () => {
    // The cache saves four queries. If it is down, doing four queries is the right
    // answer, not a 500 on an inbound call.
    const errors: unknown[] = []
    const broken = {
      get: async () => Promise.reject(new Error('redis is gone')),
      set: async () => Promise.reject(new Error('redis is gone')),
      del: async () => Promise.reject(new Error('redis is gone')),
      close: async () => Promise.resolve(),
    }
    const cache = new ResilientCache(broken, (error) => errors.push(error))
    expect(await cache.read('k')).toBeNull()
    await cache.write('k', { a: 1 })
    expect(errors).toHaveLength(2)
  })

  it('serves the four answer-time reads from cache on the second call', async () => {
    // MASTER-PLAN 3.1: "loads BusinessContext from Postgres (cached in Redis, 60s TTL)".
    // Four queries per call, on a path where every millisecond is before the greeting.
    let clock = 0
    const calls = { profile: 0, config: 0, hours: 0, holidays: 0 }
    const base = {
      profiles: {
        find: async (): Promise<{ businessId: string } | null> => {
          calls.profile += 1
          return { businessId: 'biz' }
        },
        findBySlug: async (): Promise<null> => null,
      },
      aiConfigs: {
        find: async (): Promise<{ businessId: string } | null> => {
          calls.config += 1
          return { businessId: 'biz' }
        },
      },
      schedule: {
        listBusinessHours: async (): Promise<unknown[]> => {
          calls.hours += 1
          return [{ weekday: 1 }]
        },
        listHolidays: async (): Promise<unknown[]> => {
          calls.holidays += 1
          return []
        },
      },
    }
    const cache = new ResilientCache(new MemoryCacheStore(() => clock))
    // The wrapper only narrows to the three repositories it fronts; the rest of the
    // bundle is untouched, which is the point of decorating rather than reimplementing.
    const cached = withContextCache(base as never, cache) as unknown as typeof base

    for (let i = 0; i < 3; i += 1) {
      await cached.profiles.find()
      await cached.aiConfigs.find()
      await cached.schedule.listBusinessHours()
      await cached.schedule.listHolidays()
    }
    expect(calls).toEqual({ profile: 1, config: 1, hours: 1, holidays: 1 })

    // Past the TTL everything is read again — a config change takes effect in a minute,
    // not at the next process restart.
    clock = 61_000
    await cached.profiles.find()
    expect(calls.profile).toBe(2)
  })
})

/* ------------------------------------------------------------ the asset */

describe('fallback audio', () => {
  it('is on disk, so level 6 needs nothing but a file handle', async () => {
    const { loadFallbackAudio } = await import('../src/assets')
    const audio = await loadFallbackAudio()
    expect(audio.sampleRate).toBe(8000)
    expect(audio.pcm.length).toBeGreaterThan(8000)
    expect(audio.pcm.some((sample) => sample !== 0)).toBe(true)
  })
})

/* --------------------------------------------------------------- smoke */

it('exports the pieces apps/web and the worker will need', async () => {
  const module = await import('../src/index')
  expect(module.SERVICE_NAME).toBe('nova-voice')
  expect(typeof module.buildServer).toBe('function')
  expect(vi.isMockFunction(module.buildServer)).toBe(false)
})
