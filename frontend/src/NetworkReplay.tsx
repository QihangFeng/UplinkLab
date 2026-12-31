import { useMemo } from 'react'
import { Cloud, Laptop, LockKeyhole, Network, Server } from 'lucide-react'
import { alarmFrame, alarmsInRange, delay, flowOf, format, installed } from './model'
import type { Flow, Span, Trial } from './model'
import './network.css'

const rule: Record<string, string> = {
  fifo: 'Alarms wait behind earlier backup packets.',
  prio: 'The router serves waiting alarms before backups.',
  drr: 'The queues take turns sending a budget of bytes.',
}

// One dash passes a point per MB of TCP payload on every route. Keep the
// pitch fixed so both speed and dash frequency scale with receiver goodput.
const pitch = 32
const dash = 14

function useDistance(flow: Flow, time: number) {
  const bytes = flow.tcp_bytes_per_second
  // Integrate from the start so seeking and playing produce the same frame.
  const cumulative = useMemo(() => {
    const total = [0]
    for (const b of bytes) total.push(total.at(-1)! + b)
    return total
  }, [bytes])
  const i = Math.min(bytes.length - 1, Math.floor(time))
  return ((cumulative[i] + (time - i) * bytes[i]) / 1_000_000) * pitch
}

function Stream({
  path,
  flow,
  time,
  color,
}: {
  path: string
  flow: Flow
  time: number
  color: string
}) {
  const offset = useDistance(flow, time)
  const bytes = flow.tcp_bytes_per_second
  const i = Math.min(bytes.length - 1, Math.floor(time))
  return (
    <g fill="none" strokeLinecap="round">
      <path d={path} stroke="#dce6f2" strokeWidth="10" />
      {bytes[i] > 0 && (
        <path
          d={path}
          stroke={color}
          strokeWidth="6"
          strokeDasharray={`${dash} ${pitch - dash}`}
          strokeDashoffset={-offset}
        />
      )}
    </g>
  )
}

type Scene = { trial: Trial; time: number; capacity: number }

// Stretch the middle of the path to illustrate waiting at the router.
// Only the two endpoints are measured.
function alarmPosition(p: number) {
  if (p < 0.15) return 56 + p * 620
  if (p > 0.85) return 398 - (1 - p) * 620
  return 149 + ((p - 0.15) * 156) / 0.7
}

export function QueueReplay({
  trial,
  time,
  capacity,
  deadline,
  focus,
  rates,
  range,
  ended,
}: Scene & { deadline: number; focus?: number; rates: number[]; range: Span; ended: boolean }) {
  const flow = flowOf(trial, 0)
  const alarms = useMemo(() => alarmsInRange(flow, range), [flow, range])
  const { moving, last, onTime, received } = alarmFrame(
    alarms,
    ended ? Infinity : time,
    deadline,
    focus,
  )
  const separate = trial.policy !== 'fifo'
  const y = separate ? 126 : 100
  const ms = last && delay(last)!
  const late = ms !== undefined && ms > deadline
  const single = focus !== undefined
  const current = moving[0]
  const status = last
    ? late
      ? 'Late'
      : 'On time'
    : current?.overdue
      ? 'Overdue'
      : current
        ? 'In transit'
        : 'Ready'
  const shown = ms ?? current?.elapsed
  // Widen the blocks to suggest congestion without changing their speed.
  const peak = useMemo(() => Math.max(...rates), [rates])
  const bucket = Math.min(Math.floor(time), rates.length - 1)
  const previous = rates[Math.max(0, bucket - 1)]
  const rate = previous + (capacity - previous) * Math.min(1, (time - bucket) * 4)
  const width = dash + 15 * (1 - rate / peak)
  const distance = useDistance(flow, time)
  const positions = moving.map((a) => alarmPosition(a.progress))
  // Align block centers with the stream, including the bend into the second queue.
  const bend = separate ? Math.hypot(40, 26) - 40 : 0
  const first = 56 + dash / 2 - bend + (distance % pitch)
  const clearance = width / 2 + (single ? 13 : 8)
  const packets = []
  for (let x = first; x < 317 + width / 2; x += pitch) {
    if (x + width / 2 <= 137) continue
    if (separate || positions.every((alarm) => Math.abs(x - alarm) > clearance)) packets.push(x)
  }
  const slow = capacity < peak
  return (
    <div className="scene">
      <p>{rule[trial.policy]}</p>
      <svg
        className="diagram"
        viewBox="0 0 454 192"
        role="img"
        aria-label="Backup and alarm traffic from a device through the router to a receiver"
      >
        <rect x="116" y="17" width="222" height="146" rx="16" fill="#fff" stroke="#bbcee7" />
        <text x="227" y="41">
          Router · {separate ? 'two queues' : 'one queue'}
        </text>
        <g className={slow ? 'congested' : 'available'}>
          <rect
            x="153"
            y="149"
            width="148"
            height="29"
            rx="14"
            fill={slow ? '#fff0ed' : '#edf8ff'}
            stroke="currentColor"
          />
          <text x="227" y="168">
            Link · {format(capacity, 2)} Mbps
          </text>
        </g>
        <text x="36" y="143">
          Device
        </text>
        <text x="418" y="143">
          Receiver
        </text>
        <Laptop x="15" y="79" size={42} className="device" />
        <Cloud x="396" y="77" size={44} className="device" />
        {separate && (
          <path d="M96 100 L136 74 H318 L358 100" stroke="#f7d8ac" strokeWidth="7" fill="none" />
        )}
        <Stream
          path={separate ? 'M56 100 H96 L136 126 H318 L358 100 H398' : 'M56 100 H398'}
          flow={flow}
          time={time}
          color="#5489de"
        />
        <path
          d="M80 94 l6 6 -6 6 M368 94 l6 6 -6 6"
          fill="none"
          stroke="#244d86"
          strokeWidth="2.5"
        />
        <rect x="136" y={y - 14} width="182" height="28" rx="7" fill="#eff5ff" stroke="#abc3e4" />
        {flow.tcp_bytes_per_second[bucket] > 0 && (
          <svg x="137" y={y - 13} width="180" height="26" overflow="hidden">
            {packets.map((x, i) => (
              <rect
                key={i}
                className="packet"
                x={x - 137 - width / 2}
                y="6"
                width={width}
                height="14"
                rx="3"
                fill="#5489de"
              />
            ))}
          </svg>
        )}
        {separate && (
          <rect x="136" y="60" width="182" height="28" rx="7" fill="#fff7e8" stroke="#efbf78" />
        )}
        {moving.map((a, i) => {
          const x = positions[i]
          const h = Math.max(0, Math.min(1, (x - 96) / 40, (358 - x) / 40))
          return (
            <g key={a.seq} transform={`translate(${x} ${100 - (separate ? 26 * h : 0)})`}>
              {single && <circle r="18" fill={a.overdue ? '#c7343726' : '#ed890033'} />}
              <circle
                r={single ? 12 : 7}
                stroke="white"
                strokeWidth="2"
                fill={a.overdue ? '#c73437' : '#ed8900'}
              />
              {single && (
                <text className="bang" y="5">
                  !
                </text>
              )}
            </g>
          )
        })}
        {single && last && <circle cx="418" cy="100" r="8" fill={late ? '#c73437' : '#078268'} />}
      </svg>
      <div className="readout">
        {single ? (
          <>
            <strong>Alarm #{focus}</strong>
            <span className={late || (!last && current?.overdue) ? 'miss' : last ? 'met' : ''}>
              {status}
              {shown !== undefined && ' · ' + format(shown, 1) + ' ms'}
            </span>
          </>
        ) : (
          <>
            <strong>{ended ? 'Final arrivals' : 'Arrived so far'} · {range[0]}–{range[1]} s</strong>
            <span className="met">{onTime} on time</span>
            <span className={received > onTime ? 'miss' : ''}>{received - onTime} late</span>
          </>
        )}
      </div>
    </div>
  )
}

const streamColors = ['#3979dc', '#078b83']

// The direction of control traffic is illustrative. Only grant application
// times are recorded. Show a subset so individual exchanges stay legible.
function ControlLink({
  flow,
  time,
  offline,
  lower,
}: {
  flow: Flow
  time: number
  offline: boolean
  lower: boolean
}) {
  const grants = useMemo(() => {
    const points: number[] = []
    for (const d of flow.decisions ?? []) {
      if (d.kind !== 'grant') continue
      const t = d.applied_us / 1e6
      if (t >= (points.at(-1) ?? 0) + 0.6) points.push(t)
    }
    return points
  }, [flow])
  const until = (grants.find((t) => t >= time) ?? Infinity) - time
  const p = 1 - until / 0.6
  const direction = lower ? 1 : -1
  return (
    <g
      transform={`translate(0 112) scale(1 ${direction})`}
      className={offline ? 'offline' : 'control'}
      fill="currentColor"
    >
      <path
        d="M144 47 V18 M182 18 V47"
        stroke="currentColor"
        strokeDasharray="3 3"
        strokeWidth="1.6"
      />
      <path d="M140 25 l4 -6 4 6 Z M178 40 l4 6 4 -6 Z" />
      {!offline && p >= 0 && (
        <circle cx={p < 0.5 ? 144 : 182} cy={18 + Math.abs(2 * p - 1) * 29} r="4.5" />
      )}
    </g>
  )
}

export function GatewayReplay({ trial, time, capacity, selected }: Scene & { selected: number }) {
  const fixed = trial.policy === 'fixed_caps'
  const event = trial.raw.controller?.filter((e) => e.us <= time * 1e6).at(-1)
  const stopped = event?.kind === 'stopped'
  const flows = trial.raw.gateways!
  const second = Math.min(Math.floor(time), flows[0].tcp_bytes_per_second.length - 1)
  const routes = flows.map((flow, i) => ({
    ...installed(flow, trial.raw.initial_kbit!, time),
    flow,
    i,
    delivered: flow.tcp_bytes_per_second[second] * 8e-6,
  }))
  const fallback = routes.some((r) => r.fallback)
  const total = routes.reduce((sum, r) => sum + r.limit, 0)
  const delivered = routes.reduce((sum, r) => sum + r.delivered, 0)
  const over = total > capacity + 1e-6
  return (
    <div className="scene gateways">
      <p>
        {fixed
          ? 'Each gateway keeps its limit, even when the link slows.'
          : fallback
            ? 'Expired grants trigger local limits until renewal.'
            : stopped
              ? 'Controller offline. Existing grants still apply until expiry.'
              : trial.policy === 'equal_shares'
                ? 'The controller splits the available bandwidth equally.'
                : 'The controller adjusts limits as the two uploads compete.'}
      </p>
      <svg
        className="diagram"
        viewBox="0 0 464 224"
        role="img"
        aria-label="Two clients send uploads through gateways to one shared link and receiver"
      >
        {routes.map(({ flow, i, limit, fallback }) => {
          const y = i ? 184 : 40
          const join = i ? 119 : 105
          return (
            <g key={i}>
              <Stream
                path={`M50 ${y} H222 C258 ${y} 250 ${join} 284 ${join} H418`}
                time={time}
                flow={flow}
                color={streamColors[i]}
              />
              <Laptop x="20" y={y - 18} size={36} className="device" />
              <text x="39" y={y + 32}>
                Client {i ? 'B' : 'A'}
              </text>
              <path
                d={`M74 ${y - 5} l5 5 -5 5`}
                stroke={streamColors[i]}
                strokeWidth="3"
                fill="none"
              />
              <rect
                x="99"
                y={y - 25}
                width="128"
                height="50"
                rx="10"
                stroke={fallback ? '#c57a20' : i === selected ? streamColors[i] : '#bbcee7'}
                fill={fallback ? '#fff5e5' : 'white'}
                strokeWidth={i === selected ? 2 : 1}
              />
              <text x="163" y={y - 4}>
                {fallback ? 'Fallback' : 'Gateway'} {i ? 'B' : 'A'}
              </text>
              <text x="163" y={y + 14} style={{ fill: fallback ? '#9c520d' : streamColors[i] }}>
                {format(limit, 2)} Mbps
              </text>
              {!fixed && <ControlLink flow={flow} time={time} offline={stopped} lower={i === 1} />}
            </g>
          )
        })}
        <g className={fixed || stopped ? 'offline' : 'control'}>
          {!fixed && !stopped && (
            <>
              <text className="arrow-label" x="110" y="84">
                Demand
              </text>
              <text className="arrow-label" x="210" y="84">
                Grant
              </text>
            </>
          )}
          <rect
            x="76"
            y="94"
            width="174"
            height="36"
            rx="10"
            fill={fixed || stopped ? '#f2f5f9' : '#f3edff'}
            stroke="currentColor"
          />
          {fixed ? <LockKeyhole x="86" y="103" size={18} /> : <Network x="86" y="103" size={18} />}
          <text x="175" y="117">
            {fixed ? 'Fixed limits' : stopped ? 'Controller offline' : 'Controller · grants'}
          </text>
        </g>
        <g className={over ? 'congested' : 'available'}>
          <rect
            x="279"
            y="65"
            width="97"
            height="94"
            rx="13"
            fill={over ? '#fff0ed' : '#edf8ff'}
            stroke="currentColor"
            strokeWidth="1.6"
          />
          <Server x="313" y="76" size={29} />
          <text x="327.5" y="125">
            Shared link
          </text>
          <text x="327.5" y="144">
            {format(capacity, 2)} Mbps
          </text>
        </g>
        <Cloud x="411" y="90" size={42} className="device" />
        <text x="430" y="145">
          Receiver
        </text>
      </svg>
      <div className="readout">
        <strong>Limits · {format(total, 2)} Mbps</strong>
        <span className={stopped ? 'miss' : ''}>
          {fixed ? 'No controller' : stopped ? 'Controller offline'
            : event?.kind === 'restarted' ? 'Controller restarted' : 'Controller online'}
        </span>
        <span className={over || fallback ? 'miss' : 'met'}>
          {over ? 'Over capacity' : fallback ? 'Fallback' : 'Within capacity'}
        </span>
      </div>
      <div className="usage">
        <div>
          <strong>
            TCP received · {second}–{second + 1} s
          </strong>
          <span>
            {format(delivered, 2)} / {format(capacity, 2)} Mbps
          </span>
        </div>
        <div
          className="meter"
          role="img"
          aria-label={`Combined TCP goodput is ${format((100 * delivered) / capacity)}% of capacity`}
        >
          {routes.map(({ i, delivered: rate }) => (
            <i
              key={i}
              style={{
                width: (100 * rate) / Math.max(capacity, delivered) + '%',
                background: streamColors[i],
              }}
            />
          ))}
        </div>
      </div>
    </div>
  )
}
