export type Span = [number, number]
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
export const flowOf = (t: Trial, gateway: number): Flow => t.raw.gateways?.[gateway] ?? (t.raw as Flow)
export function delay(a: Alarm) {
  return a.received_us == null ? null : (a.received_us - a.sent_us) / 1000
}

// Whole-second, half-open windows match the receiver's byte buckets.
export function summarize(flow: Flow, [start, end]: Span, deadline: number) {
  const samples = flow.alarms.filter((a) => a.sent_us >= start * 1e6 && a.sent_us < end * 1e6)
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
  const active = flow.decisions
    ?.filter((d) => d.kind !== 'rejected' && d.applied_us <= time * 1e6)
    .at(-1)
  return { limit: (active?.installed_kbit ?? initial) / 1000, fallback: active?.kind === 'fallback' }
}

export async function fixture<T>(name: string, signal?: AbortSignal): Promise<T> {
  const embedded = document.getElementById('replay-' + name)?.textContent
  const data = embedded
    ? JSON.parse(embedded)
    : await fetch(import.meta.env.BASE_URL + 'replays/' + name + '.json', { signal }).then((res) => {
        if (!res.ok) throw new Error('Replay unavailable')
        return res.json()
      })
  if (data.schema_version !== 1) throw new Error('Unknown replay version')
  return data
}
