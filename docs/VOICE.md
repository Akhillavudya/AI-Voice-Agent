# VOICE.md

The media layer: interfaces, wire formats, resampling, barge-in, and the latency budget.

This is the specification `apps/voice` implements in Phase 4. Nothing here is optional
polish — every item in §5 and §6 is a bug that has shipped in a real voice agent.

Build `MockTelephonyProvider` **first** and get a booking through it end to end before
writing a line of Exotel code. You will do 95 % of agent development against the mock,
for free, without a phone.

---

## 1. Interfaces

### 1.1 Audio primitives

```ts
/** Raw linear PCM, 16-bit signed, little-endian, mono. The only audio format that
 *  crosses an internal boundary. Encoded formats live inside providers. */
export interface AudioFrame {
  readonly pcm: Int16Array
  readonly sampleRate: 8000 | 16000 | 24000 | 48000
  /** ms since the media socket opened. Monotonic. Drives latency instrumentation. */
  readonly timestampMs: number
}

export type E164 = string & { readonly __brand: 'E164' }
```

`Int16Array`, not `Buffer`: resampling is arithmetic on samples, and `Buffer` invites
byte-level off-by-one errors at frame boundaries. Conversion to and from bytes happens
exactly twice — in `decodeInboundFrame` and `encodeOutboundFrame`.

### 1.2 `TelephonyProvider`

Everything provider-specific lives behind this. Swapping Exotel for Twilio is a config
change (`TELEPHONY_PROVIDER`), not a rewrite.

```ts
export interface IncomingCallContext {
  readonly from: E164
  readonly to: E164
  readonly providerCallSid: string
  /** Provider-specific extras, already Zod-validated. Never passed to core. */
  readonly raw: Record<string, string>
}

/** What apps/web returns to the provider's answer webhook. */
export type AnswerInstruction =
  | { kind: 'stream'; url: string; contentType: 'application/json' | 'text/xml'; body: string }
  | { kind: 'transfer'; to: E164 }
  | { kind: 'play_and_hangup'; audioUrl: string }

export interface TelephonyProvider {
  readonly name: 'mock' | 'exotel' | 'twilio' | 'plivo'

  /** The wire format this provider speaks. Drives the resampler and the framer. */
  readonly audioSpec: {
    readonly sampleRate: 8000
    readonly encoding: 'pcm16' | 'mulaw'
    readonly frameMs: number // 20 for Exotel slin
    readonly frameBytes: number // 320 for Exotel slin
    readonly outboundChunkMs: number // ~100
    readonly maxPayloadBytes: number // 100_000 for Exotel
  }

  /** Fails closed. Signature / shared-secret check before anything is parsed. */
  verifyWebhook(req: RawRequest): boolean
  parseIncomingCall(req: RawRequest): IncomingCallContext
  buildAnswerResponse(ctx: IncomingCallContext, wsUrl: string): AnswerInstruction

  /** Wire → PCM16. Returns null for control frames that carry no audio. */
  decodeInboundFrame(raw: unknown): AudioFrame | null
  /** PCM16 → wire. Input is already at audioSpec.sampleRate and frame-aligned. */
  encodeOutboundFrame(frame: AudioFrame, session: MediaSessionRef): unknown

  /** Some providers (Exotel) need a clear/flush control frame on barge-in. */
  buildClearFrame?(session: MediaSessionRef): unknown

  transferCall(providerCallSid: string, to: E164): Promise<void>
  hangup(providerCallSid: string): Promise<void>
}
```

Two additions to the MASTER-PLAN 2.4 sketch, both forced by reality:

- **`buildClearFrame`** — barge-in is not "stop sending". The provider has already
  buffered audio you sent. Without a clear/flush frame the caller keeps hearing the
  agent for another 200–600 ms after they interrupted. It is optional because not every
  provider offers one; where it is missing, §5 falls back to sending silence.
- **`audioSpec.frameBytes` / `outboundChunkMs` / `maxPayloadBytes`** — the framer needs
  these as data, not as constants buried in one implementation.

### 1.3 `SpeechEngine`

One interface, two very different implementations (MASTER-PLAN 6.3).

```ts
export interface AgentSession {
  readonly callId: string
  readonly businessId: string
  readonly systemPrompt: string
  readonly tools: readonly ToolDefinition[]
  readonly voiceId: string
  readonly language: string
  readonly speakingRate: number
  /** Native rate the engine wants. The resampler targets this. */
  readonly engineSampleRate: 16000 | 24000
}

export interface SpeechEngine {
  readonly name: 'mock' | 'realtime' | 'cascaded'
  start(session: AgentSession): Promise<EngineHandle>
}

export interface TranscriptDelta {
  readonly role: 'assistant' | 'caller'
  readonly text: string
  readonly isFinal: boolean
  readonly startedMs: number
  readonly endedMs?: number
}

export interface EngineHandle {
  /** Caller audio, already resampled to engineSampleRate. */
  pushAudio(frame: AudioFrame): void

  onAudioOut(cb: (frame: AudioFrame) => void): void
  onTranscript(cb: (t: TranscriptDelta) => void): void
  onToolCall(cb: (c: ToolCall) => Promise<ToolResult>): void

  /** The caller stopped speaking. Starts the turn-latency clock. */
  onSpeechStarted(cb: () => void): void
  onSpeechStopped(cb: () => void): void
  onTurnEnd(cb: () => void): void
  onError(cb: (e: EngineError) => void): void

  /** Barge-in. Stop speaking now AND truncate the engine's own context to what was
   *  actually played out. See §5 — the truncation is the part people forget. */
  interrupt(playedMs: number): void

  /** Out-of-band speech: fillers, failure-ladder scripts. Does NOT become a
   *  conversation turn and does not enter the model's context as an assistant turn. */
  say(text: string): Promise<void>

  close(): Promise<void>
}
```

`interrupt(playedMs)` takes the milliseconds actually played. The engine needs a number,
not a flag, to truncate correctly (§5.3).

### 1.4 Implementations

| Implementation      | Phase | Notes                                                                                                        |
| ------------------- | ----- | ------------------------------------------------------------------------------------------------------------ |
| `MockSpeechEngine`  | 4     | scripted or LLM-backed, text in / synthetic tone out. Zero keys.                                             |
| `RealtimeS2SEngine` | 4     | OpenAI Realtime over one WebSocket. Model does VAD, endpointing, barge-in, tool calling. **Default for v1.** |
| `CascadedEngine`    | 5     | STT → LLM → TTS. Cheaper, better Indian-language coverage. See ADR-004.                                      |

---

## 2. Exotel AgentStream wire format

Exotel is the default provider because Twilio cannot supply a domestic Indian inbound
number (ADR-003). AgentStream access is **enabled per account and is not self-serve** —
request it early; it is a scheduling risk, not a technical one.

### 2.1 The numbers

```
encoding            linear PCM, signed 16-bit, little-endian ("slin")
sample rate         8000 Hz
channels            1 (mono)
bytes per sample    2
bytes per second    8000 × 2 × 1 = 16,000
────────────────────────────────────────────────────────────
320 bytes  = 160 samples =  20 ms      ← the required multiple
1,600 bytes = 800 samples = 100 ms     ← 5 × 320, the target outbound chunk
maximum payload per message: < 100 KB (~6.4 s of audio — never approach it)
transport           WebSocket text frames, audio base64-encoded in JSON
```

Base64 inflates by 4/3, so a 1,600-byte chunk is ~2,134 base64 characters. At 10 chunks
per second that is ~21 KB/s of WebSocket text per direction per call. Budget bandwidth
accordingly when sizing containers.

### 2.2 Frame shapes

Inbound, from Exotel:

```jsonc
// once, first
{ "event": "connected", "protocol": "Call", "version": "1.0.0" }

// once, second — carries From/To, so basic dial-in needs no lookup server
{ "event": "start",
  "sequence_number": 1,
  "stream_sid": "abcdef…",
  "start": {
    "stream_sid": "abcdef…",
    "call_sid": "  …",
    "account_sid": "…",
    "from": "+919876543210",
    "to": "+918012345678",
    "custom_parameters": { "token": "<the JWT>" },
    "media_format": { "encoding": "audio/x-l16", "sample_rate": 8000, "bit_rate": "128kbps" }
  } }

// ~50 per second
{ "event": "media",
  "sequence_number": 2,
  "stream_sid": "abcdef…",
  "media": { "chunk": 1, "timestamp": "20", "payload": "<base64 slin>" } }

// keepalive
{ "event": "mark",  "stream_sid": "…", "mark": { "name": "…" } }
{ "event": "dtmf",  "stream_sid": "…", "dtmf": { "digit": "1" } }
{ "event": "stop",  "stream_sid": "…", "stop": { "call_sid": "…", "reason": "…" } }
```

Outbound, to Exotel:

```jsonc
{ "event": "media",
  "stream_sid": "abcdef…",
  "media": { "payload": "<base64 slin, length a multiple of 320 bytes>" } }

// barge-in: drop everything already queued on the provider side
{ "event": "clear", "stream_sid": "abcdef…" }

// optional playback fence — Exotel echoes it back when the audio has drained
{ "event": "mark", "stream_sid": "abcdef…", "mark": { "name": "turn-17-end" } }
```

`stream_sid` must be echoed on every outbound frame. Cache it from the `start` event;
a frame without it is silently dropped, which presents as "the agent is mute" with no
error anywhere.

### 2.3 Validation and cross-checks

Every inbound frame is Zod-parsed (CLAUDE.md #7). On the `start` event, additionally:

```
start.from / start.to   must match the JWT's call record  → else close(4403)
custom_parameters.token must be the JWT already verified at connect
```

The socket URL query string carries the JWT; `custom_parameters` carries it again. Check
both and require agreement. Exotel opens the socket from its own infrastructure, so
there is no browser origin to trust and no cookie — the JWT is the entire authentication
story, and it is why it lives for 60 seconds and nothing longer.

### 2.4 Other providers, same interface

| Provider | Encoding              | Frame         | Notes                                                |
| -------- | --------------------- | ------------- | ---------------------------------------------------- |
| Exotel   | slin (PCM16 LE) 8 kHz | 320 B / 20 ms | default. `clear` event for barge-in                  |
| Plivo    | μ-law 8 kHz           | 160 B / 20 ms | `<Stream bidirectional="true" keepCallAlive="true">` |
| Twilio   | μ-law 8 kHz           | 160 B / 20 ms | Media Streams. `clear` message. International only   |
| Mock     | PCM16 16 kHz          | 640 B / 20 ms | browser mic → same WebSocket shape                   |

μ-law halves the byte count for the same duration: 8,000 bytes/sec, so 20 ms = 160
bytes. `decodeInboundFrame` expands it to PCM16 with a 256-entry lookup table — never
with `Math.log`, which is both slower and wrong at the edges of the companding curve.

The mock deliberately runs at 16 kHz so the resampler is exercised in development
rather than first meeting a non-1:1 ratio in production.

---

## 3. Resampling

### 3.1 The problem

Telephony is 8 kHz. Realtime models want 16 or 24 kHz. Both directions need conversion,
on every frame, on the critical path.

```
caller  →  8 kHz  ──upsample ×3──►  24 kHz  →  engine
caller  ←  8 kHz  ◄─downsample ÷3─  24 kHz  ←  engine
```

With OpenAI Realtime at 24 kHz the ratio is exactly **3**, which is the good case:
integer ratios permit a fixed polyphase filter bank with no fractional-delay
interpolation.

### 3.2 The rule

**Use a proper polyphase FIR resampler. Never drop or duplicate samples.**

Naive decimation (`take every 3rd sample`) aliases everything above 4 kHz back into the
speech band as an audible metallic buzz, and it measurably degrades ASR accuracy — the
model gets worse at exactly the noisy telephone audio it most needs to handle. Naive
upsampling (`repeat each sample 3×`) produces a zero-order hold whose spectrum has
images at multiples of 8 kHz, which TTS-trained encoders have never seen.

### 3.3 The implementation

```
Upsample 8k → 24k
  1. insert 2 zeros after every sample (zero-stuffing to 24 kHz)
  2. low-pass FIR, cutoff 3.6 kHz (0.9 × Nyquist of the source), gain ×3
  3. polyphase decomposition: only 1 in 3 multiply-accumulates is non-zero, so
     implement it as 3 sub-filters and skip the zeros entirely

Downsample 24k → 8k
  1. low-pass FIR, cutoff 3.6 kHz  (anti-aliasing — this filter is mandatory)
  2. keep every 3rd output sample
  3. polyphase: compute only the outputs you keep

Filter design
  windowed-sinc, Kaiser window, β ≈ 8, 96 taps at 24 kHz
  → ~60 dB stopband, transition band 3.4–4.0 kHz, group delay 2 ms
```

96 taps at 24 kHz is ~2 ms of group delay each way and roughly 0.2 ms of CPU per 20 ms
frame on a modern core — under 1 % of one core per call. That is affordable. The filter
state (the tap delay line) is **per direction, per call** and must persist across
frames; resetting it every frame produces a click at every boundary, which is the single
most common resampling bug.

Use a maintained library if one fits the runtime. Do not hand-roll the filter design;
do hand-roll nothing about the state management.

### 3.4 Level and clipping

Telephony audio arrives near full scale. After the ×3 gain of upsampling, intermediate
values can exceed `Int16`. Accumulate in `Float32` and clamp once on output:

```ts
out[i] = Math.max(-32768, Math.min(32767, Math.round(acc)))
```

Never let `Int16Array` assignment do the wrapping — a wrapped sample is a full-scale
sign flip, which is a loud click, not a quiet distortion.

---

## 4. Frame discipline and the jitter buffer

### 4.1 Outbound framer

The engine emits audio in whatever chunk size it feels like — often 20–200 ms, and
never aligned to 320 bytes. Between the resampler and the socket sits a framer:

```
engine audio (24 kHz, ragged)
      │
      ▼  resample ÷3
   8 kHz PCM16, still ragged
      │
      ▼  append to a byte-accumulating ring buffer
   ┌──────────────────────────────────────────────┐
   │  outbound buffer                              │
   │  emit only whole 1,600-byte chunks (5×320 B)  │
   │  hold the remainder for the next append       │
   └──────────────────────────────────────────────┘
      │
      ▼  base64 + { event:"media", stream_sid, media:{ payload } }
   WebSocket
```

Ragged frames — anything not a multiple of 320 bytes — cause clicks and dropouts, and
some providers drop the whole message. The remainder **must** be carried forward, never
zero-padded: padding inserts 1–19 ms of silence into the middle of a word, ten times a
second.

At end of turn, flush the remainder padded to the next 320-byte boundary. That is the
one place padding is correct, because the silence lands after the speech rather than
inside it.

### 4.2 Pacing

Do not dump a five-second response into the socket as fast as it is generated. Send one
100 ms chunk every 100 ms, driven by a timer, so that:

- barge-in has something left to cancel (§5.2 — you cannot un-send what has already
  been sent),
- the provider's own buffer stays shallow, which keeps its playback close to real time.

A small lead is fine and desirable: keep ~200 ms of audio in flight so a scheduler hiccup
does not create a gap. More than ~400 ms and barge-in starts feeling laggy.

### 4.3 Inbound jitter buffer

60–100 ms, default **80 ms**. Too small and network jitter produces gaps in what the
engine hears, which VAD reads as end-of-turn; too large and every turn pays the latency.

The buffer absorbs jitter; it does not conceal loss. On a genuine gap, insert silence of
the right length and keep the timeline honest — never stretch or repeat the previous
frame, because the engine's endpointer is looking at exactly this signal to decide the
caller has stopped talking.

### 4.4 DTMF

Handle `{ "event": "dtmf" }` explicitly: "press 1 for a human" is cheap, reliable, and
works when speech recognition does not. Digit `1` → `transfer_to_human`, digit `0` →
`take_voicemail`. DTMF bypasses the engine entirely; it is a control channel, and it must
keep working at every level of the failure ladder.

---

## 5. Barge-in

When the caller starts speaking while the agent is speaking, three things must happen.
Doing one or two of them is the most common voice-agent bug in existence.

```
   caller speech detected while state = SPEAKING
              │
   ┌──────────▼──────────────────────────────────────────────────┐
   │ 1. STOP SENDING            cancel the pacing timer.          │
   │                            discard the outbound ring buffer. │
   │                            ~0 ms                             │
   ├──────────────────────────────────────────────────────────────┤
   │ 2. FLUSH THE PROVIDER      send { "event": "clear" }.         │
   │                            the provider has queued audio you  │
   │                            already sent — stopping your own   │
   │                            sends does NOT stop the caller     │
   │                            hearing it. 200–600 ms of speech   │
   │                            is typically in flight.            │
   ├──────────────────────────────────────────────────────────────┤
   │ 3. TRUNCATE THE ENGINE     engine.interrupt(playedMs).        │
   │                            the model believes it said the     │
   │                            whole sentence. Tell it how much   │
   │                            was actually heard so its context  │
   │                            matches the caller's reality.      │
   └──────────────────────────────────────────────────────────────┘
```

### 5.1 Why step 3 is not optional

Skip it and the model's context contains "…so that'll be twelve hundred rupees and takes
about forty-five minutes, and Priya is free at four" while the caller heard "…so that'll
be twelve hun—". Later in the call the agent says "as I mentioned, Priya is free at
four", and the caller has no idea what it is talking about. This is the classic
symptom and it is always this cause.

With OpenAI Realtime the mechanism is a conversation-item truncate message carrying the
audio-end offset. With a cascaded engine it is dropping the untransmitted tail of the
TTS text from the assistant turn before appending it to history.

### 5.2 Computing `playedMs`

You cannot use "bytes generated" — most of it never reached anyone. Track bytes
**actually written to the socket**, and subtract what the provider had not yet played:

```
playedMs ≈ (bytesSentToProvider / 16)            // 16 bytes per ms at 8 kHz PCM16
           − providerBufferMs                     // your pacing lead, ~200 ms
```

Better, when the provider supports it: send a `mark` after each chunk and count only the
marks echoed back. Exotel and Twilio both echo marks, and the last acknowledged mark is
a precise, provider-confirmed playback position. Use marks where available and the
byte-count estimate as the fallback; being 100 ms pessimistic (truncating slightly
early) is much better than being optimistic.

### 5.3 Suppressing false barge-in

Acoustic echo on a phone line is real: the caller's handset picks up the agent's own
audio. Guard rails:

- ignore inbound energy for the first ~150 ms after starting to speak,
- require the engine's VAD to report _speech_, not merely energy over a threshold,
- require ~120 ms of continuous speech before triggering, so "mm-hm" and a cough do not
  cut the agent off mid-price.

`RealtimeS2SEngine` does this server-side, which is a large part of why it is the v1
default (ADR-004). The cascaded engine must implement it, and Pipecat already has.

### 5.4 State

Barge-in is a transition on the media state machine, not an event handled ad hoc:

```
IDLE ──engine emits audio──► SPEAKING ──buffer drained──► IDLE
                               │  ▲
                caller speaks  │  │ engine emits audio
                               ▼  │
                          INTERRUPTED ──truncate ack──► LISTENING ──► IDLE
```

`INTERRUPTED` exists so that audio still arriving from the engine (it takes a moment to
notice) is **discarded rather than queued**. Without that state, the tail of the
interrupted sentence plays after the caller finishes their interruption.

---

## 6. Latency budget

Target: **caller stops speaking → first audio byte out ≤ 800 ms P50, ≤ 1400 ms P95.**

| Stage                                   | Budget (P50)      | P95           | Owner    | Notes                                   |
| --------------------------------------- | ----------------- | ------------- | -------- | --------------------------------------- |
| Telephony → your WS (network)           | 40–80 ms          | 120 ms        | provider | India → your region. Host in `ap-south` |
| Jitter buffer                           | 80 ms             | 80 ms         | you      | fixed cost, tuned in §4.3               |
| Resample 8 k → 24 k                     | < 2 ms            | 3 ms          | you      | 96-tap polyphase                        |
| Endpoint detection (silence → turn end) | 200–400 ms        | 500 ms        | engine   | the single largest lever                |
| Model first token                       | 200–400 ms        | 600 ms        | engine   | prompt caching matters here             |
| First audio chunk after first token     | 100–200 ms        | 300 ms        | engine   |                                         |
| Resample 24 k → 8 k + framing           | < 2 ms            | 3 ms          | you      |                                         |
| Your WS → telephony → caller            | 40–80 ms          | 120 ms        | provider |                                         |
| **Total**                               | **~660–1,240 ms** | **~1,700 ms** |          |                                         |

The budget is tight and the tail is what callers notice. Three things blow it:

1. **Tool calls on the critical path.** `check_availability` doing a naive 30-day scan
   takes 400 ms and pushes the turn to 1.5 s. Budget: **< 50 ms** (AGENT.md §4.2). If a
   tool exceeds 800 ms the engine speaks a filler so the caller never hears dead air —
   the filler is a patch on the symptom, not permission to be slow.
2. **Uncached context.** Every turn re-processes a growing conversation. Without prompt
   caching, first-token latency _and_ cost both climb through the call (MASTER-PLAN 10).
3. **Region.** Model inference in `us-east` for a caller in Guwahati adds 250 ms round
   trip before anything is computed. Host `apps/voice` close to the telephony provider
   and use the nearest model region available.

### 6.1 Instrumentation

Every stage gets a span, per turn. The turn clock starts at `onSpeechStopped` and stops
at the first outbound byte written to the socket.

```
transcript_segments.turn_latency_ms      ← written per assistant turn
tool_invocations.duration_ms             ← per tool call
```

The call-detail screen renders a latency-per-turn sparkline from these (MASTER-PLAN 7.3),
which is what makes a regression visible to a human instead of hiding in a P50.

Alert thresholds: P50 > 900 ms or P95 > 1,600 ms over a 5-minute window, per region.

### 6.2 The filler rule

```
tool elapsed > 800 ms  →  engine.say("One moment, let me check that.")
turn elapsed > 1200 ms →  engine.say(<persona-appropriate filler>)
```

Fillers go through `say()`, out of band. They are **not** conversation turns: if they
enter the model's context as assistant messages, the model starts imitating them and
every reply opens with "one moment".

---

## 7. Reliability

### 7.1 Engine reconnect (failure ladder level 3)

```
socket drops
  → play hold audio immediately (static file, no engine involved)
  → reconnect once, budget 2 s
  → on success: replay the last 3 turns as context, resume
  → on failure: level 4 → transfer_to_human
```

Replaying the last three turns rather than the whole conversation is deliberate: it is
enough for continuity, and it bounds the reconnect cost so a flapping connection cannot
re-send a nine-minute context repeatedly.

### 7.2 Hard caps

| Cap                     | Value  | Env                         |
| ----------------------- | ------ | --------------------------- |
| Call duration           | 15 min | `MAX_CALL_SECONDS`          |
| Tool calls per call     | 25     | `MAX_TOOL_CALLS_PER_CALL`   |
| Consecutive same tool   | 6      | `MAX_CONSECUTIVE_SAME_TOOL` |
| Tool timeout            | 3 s    | `TOOL_TIMEOUT_MS`           |
| Silence before watchdog | 90 s   | ARCHITECTURE §5 F           |

The spend guard is checked **before** the socket is ever offered — in the answer webhook,
in `apps/web`. A tripped tenant never reaches `apps/voice`.

### 7.3 Recording

Off by default per business (`businesses.recording_enabled = false`). When enabled, the
agent asks and logs the answer **before** any audio is written to disk; a decline means
the call proceeds unrecorded and a `consent_events` row records the decline. Full rules
in COMPLIANCE.md §3.

Recording is a tee off the already-decoded 8 kHz PCM stream — never a second decode, and
never the resampled 24 kHz signal, which is three times the bytes for no added
information.

---

## 8. The mock provider

`MockTelephonyProvider` + `/dev/call` is not a toy. It is the demo, the test rig, the
onboarding path for every future developer, and the thing that makes
`PROVIDER_MODE=mock` a real claim (MASTER-PLAN 11).

```
browser  /dev/call
   getUserMedia → AudioWorklet → PCM16 16 kHz → same WebSocket shape as Exotel
   playback ← PCM16 ← same outbound frames
   on-screen: live transcript, tool-call chips with timings, turn latency, state
```

It speaks the same frame envelope as Exotel (`connected` / `start` / `media` / `stop`,
base64 payloads, echoed `stream_sid`) so that `CallSession` cannot tell them apart. If
the mock needs a code path Exotel does not, the abstraction is wrong.

Requirements before Exotel work begins (Phase 4 verification):

- speak into the mic, book a real appointment, see the row in Postgres
- barge-in mid-sentence: audio stops within 200 ms and the transcript reflects only what
  was actually heard
- kill the engine connection mid-call: it reconnects and continues
- kill it twice: it transfers to the escalation number
- P50 turn latency under 800 ms
