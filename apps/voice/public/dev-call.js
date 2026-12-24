/**
 * `/dev/call` — a browser standing in for Exotel.
 *
 * It speaks the same frame envelope the real provider does: `connected`, `start`,
 * `media`, `mark`, `dtmf`, `stop`, base64 payloads, an echoed `stream_sid`. `CallSession`
 * cannot tell the difference, which is the property that makes 95 % of agent development
 * possible without a phone (VOICE.md §8).
 *
 * The caller's *words* arrive over a separate HTTP endpoint rather than over this socket,
 * from the browser's own speech recognition where it exists and from the text box where
 * it does not. That split is deliberate: Exotel has no "the caller said this" frame, and
 * inventing one here would make the mock the thing that works and Exotel the thing that
 * is untested.
 */

const SAMPLE_RATE = 16000
const FRAME_MS = 20

const state = {
  ws: null,
  observer: null,
  audio: null,
  micNode: null,
  playerNode: null,
  stream: null,
  callId: null,
  streamSid: null,
  chunkSeq: 0,
  startedAt: 0,
  /** markName -> the sample index at which the audio before it has been played. */
  pendingMarks: [],
  queuedSamples: 0,
  playedSamples: 0,
  recognition: null,
  recognising: false,
}

const el = (id) => document.getElementById(id)

/* --------------------------------------------------------------------- UI */

function setStatus(text, tone = 'idle') {
  const node = el('status')
  node.textContent = text
  node.dataset.tone = tone
}

function setPill(id, value) {
  el(id).textContent = value
}

function addTranscript(role, text, turnId, latencyMs) {
  const list = el('transcript')
  let row = list.querySelector(`[data-turn="${CSS.escape(turnId)}"]`)
  if (row === null) {
    row = document.createElement('li')
    row.dataset.turn = turnId
    row.className = 'turn'
    row.innerHTML = '<span class="who"></span><span class="said"></span><span class="ms"></span>'
    list.append(row)
  }
  row.dataset.role = role
  row.querySelector('.who').textContent = role === 'caller' ? 'You' : 'Agent'
  row.querySelector('.said').textContent = text
  row.querySelector('.ms').textContent = latencyMs === null ? '' : `${latencyMs} ms`
  list.scrollTop = list.scrollHeight
}

function addToolChip(name, ok, durationMs, code) {
  const chip = document.createElement('li')
  chip.className = 'chip'
  chip.dataset.ok = String(ok)
  chip.innerHTML = `<span class="chip-name"></span><span class="chip-ms"></span>`
  chip.querySelector('.chip-name').textContent = ok ? name : `${name} · ${code ?? 'error'}`
  chip.querySelector('.chip-ms').textContent = `${Math.round(durationMs)} ms`
  el('tools').append(chip)
  el('tools').scrollTop = el('tools').scrollHeight
}

function log(message) {
  const line = document.createElement('div')
  line.textContent = `${new Date().toLocaleTimeString()}  ${message}`
  el('log').prepend(line)
}

/* ------------------------------------------------------------------ audio */

async function startAudio() {
  const audio = new AudioContext({ sampleRate: SAMPLE_RATE })
  await audio.audioWorklet.addModule('/dev/mic-worklet.js')

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  })

  const source = audio.createMediaStreamSource(stream)
  const micNode = new AudioWorkletNode(audio, 'mic-capture', {
    numberOfInputs: 1,
    numberOfOutputs: 0,
    processorOptions: { frameMs: FRAME_MS },
  })
  micNode.port.onmessage = (event) => sendMedia(event.data)
  source.connect(micNode)

  const playerNode = new AudioWorkletNode(audio, 'pcm-player', {
    numberOfInputs: 0,
    numberOfOutputs: 1,
    outputChannelCount: [1],
  })
  playerNode.port.onmessage = (event) => handlePlaybackProgress(event.data)
  playerNode.connect(audio.destination)

  Object.assign(state, { audio, stream, micNode, playerNode })
  if (audio.sampleRate !== SAMPLE_RATE) {
    log(`browser gave ${audio.sampleRate} Hz, not ${SAMPLE_RATE}; timings will be off`)
  }
}

function stopAudio() {
  state.micNode?.disconnect()
  state.playerNode?.disconnect()
  state.stream?.getTracks().forEach((track) => track.stop())
  void state.audio?.close()
  Object.assign(state, { audio: null, micNode: null, playerNode: null, stream: null })
}

/**
 * Marks are acknowledged from the *player's* position, not from arrival.
 *
 * That is what makes the server's `playedMs` exact rather than an estimate, and it is the
 * same mechanism Exotel and Twilio use — which is why this page implements it rather than
 * skipping it as mock-only detail.
 */
function handlePlaybackProgress({ played, queued }) {
  state.playedSamples = played
  // Clamped at zero: the player's cursor can run a frame past what it has been handed,
  // and "-4 ms in flight" reads like a bug in the pacer rather than rounding in the page.
  const inFlight = Math.max(0, state.queuedSamples - played)
  setPill('buffer', `${Math.round((inFlight / SAMPLE_RATE) * 1000)} ms`)

  while (state.pendingMarks.length > 0 && state.pendingMarks[0].at <= played) {
    const mark = state.pendingMarks.shift()
    send({ event: 'mark', stream_sid: state.streamSid, mark: { name: mark.name } })
  }
  void queued
}

/* ----------------------------------------------------------------- socket */

function send(frame) {
  if (state.ws?.readyState === WebSocket.OPEN) state.ws.send(JSON.stringify(frame))
}

function sendMedia(int16) {
  if (state.ws?.readyState !== WebSocket.OPEN) return
  state.chunkSeq += 1
  send({
    event: 'media',
    stream_sid: state.streamSid,
    media: {
      chunk: state.chunkSeq,
      timestamp: String(Math.round(performance.now() - state.startedAt)),
      payload: base64FromInt16(int16),
    },
  })
}

function base64FromInt16(samples) {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i])
  return btoa(binary)
}

function int16FromBase64(payload) {
  const binary = atob(payload)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  const view = new DataView(bytes.buffer)
  const out = new Int16Array(Math.floor(bytes.length / 2))
  for (let i = 0; i < out.length; i += 1) out[i] = view.getInt16(i * 2, true)
  return out
}

function handleServerFrame(raw) {
  let frame
  try {
    frame = JSON.parse(raw)
  } catch {
    return
  }

  if (frame.event === 'media') {
    const samples = int16FromBase64(frame.media.payload)
    state.queuedSamples += samples.length
    state.playerNode?.port.postMessage({ type: 'push', samples }, [samples.buffer])
    return
  }

  if (frame.event === 'mark') {
    // Acknowledged once the player has actually reached this point.
    state.pendingMarks.push({ name: frame.mark.name, at: state.queuedSamples })
    return
  }

  if (frame.event === 'clear') {
    // Barge-in step 2, from the server. Everything queued is dropped.
    state.playerNode?.port.postMessage({ type: 'clear' })
    state.pendingMarks.length = 0
    state.queuedSamples = state.playedSamples
    log('clear — outbound audio flushed')
  }
}

/* ------------------------------------------------------------------ calls */

async function placeCall() {
  const to = el('number').value
  if (to === '') {
    setStatus('choose a number first', 'error')
    return
  }

  setStatus('answering…', 'busy')
  const response = await fetch('/dev/answer', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ from: el('from').value, to }),
  })
  const body = await response.json()

  if (!response.ok) {
    setStatus(body.error?.message ?? 'answer failed', 'error')
    return
  }
  if (body.data.kind === 'divert') {
    // The spend guard did its job before a socket was ever offered.
    setStatus(`diverted: ${body.data.reason}`, 'error')
    log(`the answer webhook refused this call: ${body.data.reason}`)
    return
  }

  state.callId = body.data.callId
  state.streamSid = `dev-${body.data.providerCallSid}`
  state.chunkSeq = 0
  state.queuedSamples = 0
  state.playedSamples = 0
  state.pendingMarks.length = 0
  state.startedAt = performance.now()

  el('call-id').textContent = state.callId
  await startAudio()
  openObserver(state.callId)

  const ws = new WebSocket(body.data.wsUrl)
  state.ws = ws

  ws.addEventListener('open', () => {
    setStatus('connected', 'live')
    // The same two frames Exotel sends, in the same order.
    send({ event: 'connected', protocol: 'Call', version: '1.0.0' })
    send({
      event: 'start',
      stream_sid: state.streamSid,
      start: {
        stream_sid: state.streamSid,
        call_sid: body.data.providerCallSid,
        from: el('from').value,
        to,
        custom_parameters: { token: body.data.token },
        media_format: { encoding: 'audio/x-l16', sample_rate: SAMPLE_RATE },
      },
    })
    startRecognition()
    el('hangup').disabled = false
    el('dial').disabled = true
    el('say').disabled = false
  })

  ws.addEventListener('message', (event) => handleServerFrame(String(event.data)))
  ws.addEventListener('close', (event) => {
    setStatus(`closed (${event.code})`, event.code === 1000 ? 'idle' : 'error')
    teardown()
  })
  ws.addEventListener('error', () => setStatus('socket error', 'error'))
}

function hangUp() {
  send({ event: 'stop', stream_sid: state.streamSid, stop: { reason: 'caller_hung_up' } })
  state.ws?.close(1000, 'hung up')
  teardown()
}

function teardown() {
  stopRecognition()
  stopAudio()
  state.observer?.close()
  state.observer = null
  state.ws = null
  el('hangup').disabled = true
  el('dial').disabled = false
  el('say').disabled = true
}

function pressDigit(digit) {
  send({ event: 'dtmf', stream_sid: state.streamSid, dtmf: { digit } })
  log(`DTMF ${digit}`)
}

/* -------------------------------------------------------------- observer */

function openObserver(callId) {
  const url = new URL('/dev/observe', location.href)
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  url.searchParams.set('callId', callId)
  const socket = new WebSocket(url)
  state.observer = socket

  socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data))
    if (message.kind === 'state') {
      setPill('call-state', message.call)
      setPill('media-state', message.media)
      return
    }
    if (message.kind === 'transcript') {
      addTranscript(message.role, message.text, message.turnId, message.latencyMs)
      return
    }
    if (message.kind === 'tool') {
      addToolChip(message.name, message.ok, message.durationMs, message.code)
      return
    }
    if (message.kind === 'barge_in') {
      log(`barge-in: cut off after ${Math.round(message.playedMs)} ms of speech`)
      return
    }
    if (message.kind === 'ladder') {
      log(`failure ladder level ${message.level}: ${message.action}`)
      return
    }
    if (message.kind === 'latency') {
      setPill('p50', message.p50 === null ? '—' : `${message.p50} ms`)
      setPill('p95', message.p95 === null ? '—' : `${message.p95} ms`)
    }
  })
}

/* ----------------------------------------------------------- the caller's words */

async function saySomething(text) {
  if (state.callId === null || text.trim() === '') return
  await fetch('/dev/say', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ callId: state.callId, text }),
  })
}

/**
 * The browser's own speech recognition, where it has one.
 *
 * Free, offline-ish, and good enough for a development loop — and it means "speak into
 * the mic and book an appointment" is literally true on Chrome rather than a euphemism
 * for typing. Everywhere else the text box is the input, which is what VOICE.md means by
 * "text in".
 */
function startRecognition() {
  const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition
  if (Recognition === undefined) {
    log('no browser speech recognition — type what you would say')
    return
  }
  const recognition = new Recognition()
  recognition.continuous = true
  recognition.interimResults = false
  recognition.lang = 'en-IN'

  recognition.addEventListener('result', (event) => {
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const result = event.results[i]
      if (result.isFinal) void saySomething(result[0].transcript)
    }
  })
  recognition.addEventListener('error', (event) => log(`recognition: ${event.error}`))
  recognition.addEventListener('end', () => {
    if (state.recognising) recognition.start()
  })

  state.recognition = recognition
  state.recognising = true
  recognition.start()
  log('listening — speak, or type below')
}

function stopRecognition() {
  state.recognising = false
  state.recognition?.stop()
  state.recognition = null
}

/* -------------------------------------------------------------------- boot */

async function loadNumbers() {
  const response = await fetch('/dev/numbers')
  const body = await response.json()
  const select = el('number')
  select.innerHTML = ''
  for (const row of body.data ?? []) {
    const option = document.createElement('option')
    option.value = row.e164
    option.textContent = `${row.name} — ${row.e164}`
    select.append(option)
  }
  if (select.options.length === 0) {
    const option = document.createElement('option')
    option.value = ''
    option.textContent = 'no active numbers — run pnpm db:seed'
    select.append(option)
  }
}

el('dial').addEventListener('click', () => {
  void placeCall().catch((error) => setStatus(String(error), 'error'))
})
el('hangup').addEventListener('click', hangUp)
el('say-form').addEventListener('submit', (event) => {
  event.preventDefault()
  const input = el('say')
  void saySomething(input.value)
  input.value = ''
})
for (const button of document.querySelectorAll('[data-digit]')) {
  button.addEventListener('click', () => pressDigit(button.dataset.digit))
}

void loadNumbers()
