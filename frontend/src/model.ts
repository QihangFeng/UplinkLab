export type Span = [number, number]

// Advance in recorded seconds. In guided playback each short interval gets at
// least 1.5 seconds on screen at 1×, even if one frame crosses a boundary.
export function advance(time: number, elapsed: number, guided: Span[] = []) {
  for (const [start, end] of guided) {
    if (time >= end || end <= start) continue
    if (time + elapsed <= start) break
    if (time < start) {
      elapsed -= start - time
      time = start
    }
    const scale = Math.min(1, (end - start) / 1.5)
    const remaining = (end - time) / scale
    if (elapsed < remaining) return time + elapsed * scale
    elapsed -= remaining
    time = end
  }
  return time + elapsed
}
export type Alarm = { seq: number; sent_us: number; received_us: number | null }
export type Change = {
  kind: 'grant' | 'fallback' | 'rejected'
  applied_us: number
  installed_kbit: number
  generation: number
  demand_kbit: number
}
export type Flow = {
  alarms: Alarm[]
  tcp_bytes_per_second: number[]
  decisions?: Change[]
}
export type Raw = Partial<Flow> & {
  gateways?: Flow[]
  controller?: { kind: string; us: number }[]
  initial_kbit?: number
}
export type Attempt = {
  worker: string
  number: number
  started: string
  ended: string
  outcome: string
  rejected_at?: string
}
export type Trial = {
  id: string
  policy: string
  repetition: number
  window: string
  raw: Raw
  history?: Attempt[]
  raw_sha256?: string
}
export type Batch = {
  schema_version: 1
  id: string
  definition: {
    scenario: string
    alarm_deadline_ms: number
    queue_policies?: string[]
    allocation_policies?: string[]
    controller_fault?: string
    link_profile: {
      source: string
      windows: Record<string, { rates_kbit_s: number[]; stage_seconds: number }>
    }
  }
  trials: Trial[]
}
export const names: Record<string, string> = {
  fifo: 'FIFO',
  prio: 'Strict priority',
  drr: 'Deficit round robin',
  fixed_caps: 'Fixed caps',
  equal_shares: 'Equal shares',
  weighted_demand: 'Weighted demand',
}

export const blockId = (t: Trial) => t.window + ' · ' + t.repetition
export const flowOf = (t: Trial, gateway: number): Flow =>
  t.raw.gateways?.[gateway] ?? (t.raw as Flow)
export function delay(a: Alarm) {
  return a.received_us == null ? null : (a.received_us - a.sent_us) / 1000
}

// Keep the same sequence across matched runs, even when the viewer swaps policies.
export function alarmClip(trials: Trial[], rates: number[]) {
  const drop = rates.findIndex((rate, i) => i > 0 && rate < rates[i - 1])
  if (drop < 0) return
  const flows = trials.map((t) => flowOf(t, 0))
  const candidate = flows[0].alarms.find((a) => a.sent_us >= drop * 1e6 + 60000)
  if (!candidate) return
  const alarms = flows.map((f) => f.alarms.find((a) => a.seq === candidate.seq))
  if (alarms.some((a) => a?.received_us == null)) return
  const start = Math.floor(Math.min(...alarms.map((a) => a!.sent_us)) / 1000) - 20
  const end = Math.ceil(Math.max(...alarms.map((a) => a!.received_us!)) / 1000) + 30
  if (end > rates.length * 1000) return
  return { seq: candidate.seq, bounds: [start / 1000, end / 1000] as Span }
}

export function alarmFrame(alarms: Alarm[], time: number, deadline: number, focus?: number) {
  const now = Math.round(time * 1e6)
  let last: Alarm | undefined
  let onTime = 0
  let received = 0
  const moving = []
  for (const alarm of alarms) {
    if (alarm.sent_us > now) break // Validated sends are ordered by their 20 ms slots.
    if (focus !== undefined && alarm.seq !== focus) continue
    const arrival = alarm.received_us
    if (arrival === null) continue // No path or time of loss was recorded.
    if (arrival <= now) {
      received++
      if (!last || arrival > last.received_us!) last = alarm
      if (arrival - alarm.sent_us <= deadline * 1000) onTime++
    } else {
      const elapsed = now - alarm.sent_us
      moving.push({
        seq: alarm.seq,
        elapsed: elapsed / 1000,
        progress: elapsed / (arrival - alarm.sent_us),
        overdue: elapsed > deadline * 1000,
      })
    }
  }
  return { last, moving, onTime, received }
}

// Count alarms by send time, including those that arrive after the window closes.
export function alarmsInRange(flow: Flow, [start, end]: Span) {
  return flow.alarms.filter((a) => a.sent_us >= start * 1e6 && a.sent_us < end * 1e6)
}

export function summarize(flow: Flow, range: Span, deadline: number) {
  const [start, end] = range
  const samples = alarmsInRange(flow, range)
  const delivered = samples
    .map(delay)
    .filter((d): d is number => d != null)
    .sort((a, b) => a - b)
  const onTime = delivered.filter((d) => d <= deadline).length
  const bytes = flow.tcp_bytes_per_second.slice(start, end)
  return {
    onTime,
    sent: samples.length,
    lost: samples.length - delivered.length,
    late: delivered.length - onTime,
    percent: samples.length ? (100 * onTime) / samples.length : null,
    p99: delivered[Math.ceil(0.99 * delivered.length) - 1] ?? null,
    goodput:
      bytes.length === end - start && bytes.every(Number.isFinite)
        ? (bytes.reduce((a, b) => a + b, 0) * 8e-6) / (end - start)
        : null,
  }
}

export function format(value: number | null, digits = 1) {
  return value == null ? '—' : value.toFixed(digits).replace(/\.0+$/, '')
}

export function installed(flow: Flow, initial: number, time: number) {
  const changes = flow.decisions
  if (changes) {
    for (let i = changes.length - 1; i >= 0; i--) {
      const change = changes[i]
      if (change.kind !== 'rejected' && change.applied_us <= time * 1e6) {
        return { limit: change.installed_kbit / 1000, fallback: change.kind === 'fallback' }
      }
    }
  }
  return { limit: initial / 1000, fallback: false }
}

export async function fixture<T>(name: string, signal?: AbortSignal): Promise<T> {
  const embedded = document.getElementById('replay-' + name)?.textContent
  const data = embedded
    ? JSON.parse(embedded)
    : await fetch(import.meta.env.BASE_URL + 'replays/' + name + '.json', { signal }).then(
        (res) => {
          if (!res.ok) throw new Error('Replay unavailable')
          return res.json()
        },
      )
  if (data.schema_version !== 1) throw new Error('Unknown replay version')
  return data
}
