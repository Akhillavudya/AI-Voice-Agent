/**
 * Call detail — one of the two screens that sell the product (MASTER-PLAN 7.3).
 *
 * The transcript is speaker lanes with a timestamp gutter, and every tool the agent
 * ran appears inline exactly where it ran. That inline chip is the whole argument: it
 * shows that "6:30 works" came out of `check_availability` in 41 ms and not out of a
 * language model's imagination.
 *
 * Merging the tool calls into the transcript is not trivial, because the two tables
 * count differently. `transcript_segments.seq` counts utterances; `tool_invocations.
 * turn_seq` counts model turns. The seeded data also writes a `role = 'tool'` marker
 * segment that production does not. So: a marker segment donates its timestamp to the
 * matching invocation and is then dropped, and anything left over is positioned from
 * `created_at` relative to the start of the call. Both shapes render correctly and
 * neither needs a schema change.
 */

import Link from 'next/link'
import { notFound } from 'next/navigation'
import { withTenant } from '@nova/db'
import { Badge, Card, CardBody, CardHead, EmptyState, Sparkline, StatTile } from '@nova/ui'
import { requireBusiness } from '@/lib/business'
import { PageHeader, CallOutcome, ToolChip, AppointmentStatus } from '@/components/app/bits'
import * as fmt from '@/lib/format'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ businessSlug: string; callId: string }>
}

interface SpeechItem {
  readonly kind: 'speech'
  readonly atMs: number
  readonly order: number
  readonly role: string
  readonly text: string
  readonly latencyMs: number | null
  readonly redacted: boolean
}

interface ToolItem {
  readonly kind: 'tool'
  readonly atMs: number
  readonly order: number
  readonly name: string
  readonly status: string
  readonly durationMs: number
  readonly summary: string
  readonly errorCode: string | null
  readonly args: unknown
  readonly result: unknown
}

type TimelineItem = SpeechItem | ToolItem

/**
 * A one-line description of what a tool returned, for the chip. Reads the documented
 * result envelope (`{ ok, data } | { ok: false, code }`) and never guesses beyond it —
 * an unrecognised shape says "ok" rather than inventing a count.
 */
function summariseResult(name: string, status: string, result: unknown): string {
  if (status !== 'ok') {
    const code = readString(result, 'code')
    return code ?? 'failed'
  }
  const data = readRecord(result, 'data')
  if (data === null) return 'ok'

  const slots = data['slots']
  if (Array.isArray(slots)) return `${slots.length} ${slots.length === 1 ? 'slot' : 'slots'}`
  const services = data['services']
  if (Array.isArray(services)) return `${services.length} services`
  const results = data['results']
  if (Array.isArray(results)) return `${results.length} matches`
  if (typeof data['appointment_id'] === 'string') return 'confirmed'
  if (typeof data['lead_id'] === 'string') return 'lead saved'
  if (typeof data['transferred'] === 'boolean') return data['transferred'] ? 'connected' : 'no answer'
  if (name.startsWith('get_')) return 'ok'
  return 'ok'
}

function readRecord(value: unknown, key: string): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null) return null
  const inner = (value as Record<string, unknown>)[key]
  if (typeof inner !== 'object' || inner === null) return null
  return inner as Record<string, unknown>
}

function readString(value: unknown, key: string): string | null {
  if (typeof value !== 'object' || value === null) return null
  const inner = (value as Record<string, unknown>)[key]
  return typeof inner === 'string' ? inner : null
}

export default async function CallDetailPage({ params }: PageProps) {
  const { businessSlug, callId } = await params
  const context = await requireBusiness(businessSlug)
  const tz = context.timeZone

  const call = await withTenant(context.businessId, async (tx) =>
    tx.call.findUnique({
      where: { id: callId },
      select: {
        id: true,
        startedAt: true,
        answeredAt: true,
        endedAt: true,
        durationSec: true,
        fromNumber: true,
        toNumber: true,
        state: true,
        endReason: true,
        summary: true,
        sentiment: true,
        primaryIntent: true,
        intents: true,
        transferred: true,
        resolvedByAi: true,
        recordingUrl: true,
        recordingConsent: true,
        costMinor: true,
        tokensIn: true,
        tokensOut: true,
        customer: { select: { id: true, name: true, phone: true } },
        appointments: {
          select: {
            id: true,
            startsAt: true,
            status: true,
            service: { select: { name: true } },
            staff: { select: { name: true } },
          },
        },
        leads: { select: { id: true, name: true, interest: true, status: true } },
        transcriptSegments: {
          orderBy: { seq: 'asc' },
          select: {
            seq: true,
            role: true,
            text: true,
            startedMs: true,
            turnLatencyMs: true,
            toolName: true,
            redactedAt: true,
          },
        },
        toolInvocations: {
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            name: true,
            status: true,
            durationMs: true,
            errorCode: true,
            args: true,
            result: true,
            createdAt: true,
            turnSeq: true,
          },
        },
      },
    }),
  )

  // Not-found rather than forbidden, and `withTenant` means a call id from another
  // business cannot be read here even if someone pastes one in.
  if (call === null) notFound()

  /* ---------------------------------------------------------------- timeline */

  const markers = call.transcriptSegments.filter((segment) => segment.role === 'tool')
  const usedMarkers = new Set<number>()
  const items: TimelineItem[] = []
  let order = 0

  for (const segment of call.transcriptSegments) {
    if (segment.role === 'tool') continue
    items.push({
      kind: 'speech',
      atMs: segment.startedMs,
      order: order++,
      role: segment.role,
      text: segment.text,
      latencyMs: segment.turnLatencyMs,
      redacted: segment.redactedAt !== null,
    })
  }

  for (const invocation of call.toolInvocations) {
    const marker = markers.find(
      (candidate) => !usedMarkers.has(candidate.seq) && candidate.toolName === invocation.name,
    )
    if (marker !== undefined) usedMarkers.add(marker.seq)

    const atMs =
      marker?.startedMs ??
      Math.max(0, invocation.createdAt.getTime() - call.startedAt.getTime())

    items.push({
      kind: 'tool',
      atMs,
      order: order++,
      name: invocation.name,
      status: invocation.status,
      durationMs: invocation.durationMs,
      summary: summariseResult(invocation.name, invocation.status, invocation.result),
      errorCode: invocation.errorCode,
      args: invocation.args,
      result: invocation.result,
    })
  }

  items.sort((a, b) => (a.atMs === b.atMs ? a.order - b.order : a.atMs - b.atMs))

  const latencies = call.transcriptSegments
    .map((segment) => segment.turnLatencyMs)
    .filter((value): value is number => value !== null)

  const slowest = latencies.length === 0 ? null : Math.max(...latencies)
  const median =
    latencies.length === 0
      ? null
      : [...latencies].sort((a, b) => a - b)[Math.floor(latencies.length / 2)]

  const playable =
    call.recordingUrl !== null &&
    call.recordingConsent &&
    /^https?:\/\//.test(call.recordingUrl)

  return (
    <div className="nv-page">
      <PageHeader
        crumbs={[
          { href: `/app/${context.slug}/calls`, label: 'Calls' },
          { label: fmt.phone(call.fromNumber) },
        ]}
        title={call.customer?.name ?? fmt.phone(call.fromNumber)}
        description={`${fmt.dayLong(tz, call.startedAt)} at ${fmt.time(tz, call.startedAt)} · ${fmt.clock(call.durationSec)}`}
        actions={
          call.customer === null ? undefined : (
            <Link
              className="nv-btn"
              href={`/app/${context.slug}/customers/${call.customer.id}`}
            >
              Customer history
            </Link>
          )
        }
      />

      <div className="nv-tiles">
        <StatTile
          label="Outcome"
          value={
            call.transferred
              ? 'Transferred'
              : call.answeredAt === null
                ? 'Not answered'
                : call.resolvedByAi
                  ? 'Handled'
                  : 'Ended'
          }
          hint={call.endReason === null ? undefined : fmt.humanise(call.endReason)}
        />
        <StatTile
          label="Median reply"
          value={median === null ? '—' : fmt.latency(median)}
          hint={slowest === null ? 'No timed turns' : `slowest ${fmt.latency(slowest)}`}
        />
        <StatTile
          label="Tool calls"
          value={fmt.number(call.toolInvocations.length)}
          hint={`${call.toolInvocations.filter((t) => t.status !== 'ok').length} failed`}
        />
        <StatTile
          label="Cost"
          value={fmt.money(call.costMinor)}
          hint={`${fmt.number(call.tokensIn + call.tokensOut)} tokens`}
        />
      </div>

      <div className="nv-cols nv-cols--32">
        <Card>
          <CardHead
            title="Transcript"
            actions={
              <CallOutcome
                transferred={call.transferred}
                resolvedByAi={call.resolvedByAi}
                answeredAt={call.answeredAt}
                state={call.state}
              />
            }
          />
          <CardBody flush>
            {items.length === 0 ? (
              <EmptyState
                title="No transcript for this call"
                body="Either the caller hung up before speaking, or this call is past your transcript retention period and the text has been deleted."
              />
            ) : (
              <div className="nv-transcript">
                {items.map((item) =>
                  item.kind === 'tool' ? (
                    <div className="nv-turn" key={`t-${item.order}`}>
                      <span className="nv-turn__at">{fmt.clockMs(item.atMs)}</span>
                      <div>
                        <ToolChip
                          name={item.name}
                          status={item.status}
                          summary={item.summary}
                          durationMs={item.durationMs}
                        />
                        <details style={{ marginTop: 6 }}>
                          <summary className="nv-small nv-muted" style={{ cursor: 'pointer' }}>
                            Arguments and result
                          </summary>
                          <pre
                            className="nv-mono nv-small"
                            style={{
                              margin: '6px 0 0',
                              padding: 'var(--sp-3)',
                              background: 'var(--surface-3)',
                              borderRadius: 'var(--r-1)',
                              overflowX: 'auto',
                            }}
                          >
                            {JSON.stringify({ args: item.args, result: item.result }, null, 2)}
                          </pre>
                        </details>
                      </div>
                    </div>
                  ) : (
                    <div className={`nv-turn nv-turn--${item.role}`} key={`s-${item.order}`}>
                      <span className="nv-turn__at">{fmt.clockMs(item.atMs)}</span>
                      <div className="nv-turn__bubble">
                        <p className="nv-turn__who">
                          {item.role === 'assistant' ? 'Nova' : fmt.humanise(item.role)}
                        </p>
                        {item.redacted ? (
                          <p className="nv-turn__redacted">
                            Erased at the caller&rsquo;s request.
                          </p>
                        ) : (
                          <p>{item.text}</p>
                        )}
                        {item.latencyMs === null ? null : (
                          <p className="nv-turn__lat">replied in {fmt.latency(item.latencyMs)}</p>
                        )}
                      </div>
                    </div>
                  ),
                )}
              </div>
            )}
          </CardBody>
        </Card>

        <div className="nv-stack">
          <Card>
            <CardHead title="What Nova made of it" />
            <CardBody>
              {call.summary === null ? (
                <p className="nv-muted">
                  The summary is written after the call ends. This one has not been
                  processed yet.
                </p>
              ) : (
                <p>{call.summary}</p>
              )}

              <dl className="nv-kv" style={{ marginTop: 'var(--sp-4)' }}>
                <dt>Intent</dt>
                <dd>
                  {call.primaryIntent === null ? '—' : fmt.humanise(call.primaryIntent)}
                  {call.intents.length > 1 ? (
                    <span className="nv-muted">
                      {' '}
                      (+{call.intents.length - 1} more)
                    </span>
                  ) : null}
                </dd>
                <dt>Sentiment</dt>
                <dd>{call.sentiment === null ? '—' : fmt.humanise(call.sentiment)}</dd>
                <dt>Answered</dt>
                <dd>{call.answeredAt === null ? 'No' : fmt.time(tz, call.answeredAt)}</dd>
                <dt>Ended</dt>
                <dd>{call.endedAt === null ? 'In progress' : fmt.time(tz, call.endedAt)}</dd>
                <dt>To number</dt>
                <dd>{fmt.phone(call.toNumber)}</dd>
              </dl>
            </CardBody>
          </Card>

          {latencies.length >= 2 ? (
            <Card>
              <CardHead title="Reply time per turn" />
              <CardBody>
                <Sparkline
                  values={latencies}
                  label="Reply time per turn in milliseconds"
                  height={56}
                  format={(n) => `${Math.round(n)} ms`}
                />
                <p className="nv-small nv-muted" style={{ marginTop: 'var(--sp-2)' }}>
                  From the caller stopping to the first word back. The target is under
                  800&nbsp;ms; anything over 1.5&nbsp;s is heard as a pause.
                </p>
              </CardBody>
            </Card>
          ) : null}

          {call.appointments.length > 0 ? (
            <Card>
              <CardHead title="Booked on this call" />
              <CardBody flush>
                <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                  {call.appointments.map((appointment) => (
                    <li className="nv-cardrow" key={appointment.id}>
                      <span className="nv-cardrow__top">
                        <strong>{appointment.service.name}</strong>
                        <AppointmentStatus status={appointment.status} />
                      </span>
                      <span className="nv-cardrow__meta">
                        <span>{fmt.relativeDateTime(tz, appointment.startsAt)}</span>
                        <span>with {appointment.staff.name}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </CardBody>
            </Card>
          ) : null}

          {call.leads.length > 0 ? (
            <Card>
              <CardHead title="Lead captured" />
              <CardBody flush>
                <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                  {call.leads.map((lead) => (
                    <li className="nv-cardrow" key={lead.id}>
                      <span className="nv-cardrow__top">
                        <strong>{lead.name}</strong>
                        <Badge tone="warn">{fmt.humanise(lead.status)}</Badge>
                      </span>
                      <span className="nv-muted">{lead.interest}</span>
                    </li>
                  ))}
                </ul>
              </CardBody>
            </Card>
          ) : null}

          <Card>
            <CardHead title="Recording" />
            <CardBody>
              {playable && call.recordingUrl !== null ? (
                // eslint-disable-next-line jsx-a11y/media-has-caption -- the transcript above is the caption
                <audio controls preload="none" src={call.recordingUrl} style={{ width: '100%' }} />
              ) : call.recordingConsent ? (
                <p className="nv-muted">
                  The caller agreed to recording, but the audio is no longer stored — it
                  is past this business&rsquo;s recording retention period.
                </p>
              ) : context.recordingEnabled ? (
                <p className="nv-muted">
                  No audio. The caller was asked and declined, so the call went ahead
                  unrecorded.
                </p>
              ) : (
                <p className="nv-muted">
                  Recording is off for this business, so no audio was captured.{' '}
                  <Link href={`/app/${context.slug}/settings/compliance`}>
                    Change that in compliance settings
                  </Link>
                  .
                </p>
              )}
            </CardBody>
          </Card>
        </div>
      </div>
    </div>
  )
}
