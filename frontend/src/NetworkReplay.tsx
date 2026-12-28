import { useMemo } from 'react'
import { Cloud, Laptop, Server } from 'lucide-react'
import { alarmFrame, delay, flowOf, format, installed } from './model'
import type { Flow, Trial } from './model'
import './network.css'

const rule: Record<string, string> = {
  fifo: 'One line. An alarm waits behind earlier backup packets.',
  prio: 'Two lines. The router serves waiting alarms first.',
  drr: 'Two lines. Each takes turns sending a budget of bytes.',
}

// Compress large rates so fast streams still look like forward motion.
// Integrate receiver samples so scrubbing restores the same animation frame.
// Dashes represent a stream, never individual TCP packets.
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
  const bytes = flow.tcp_bytes_per_second
  const distance = useMemo(() => {
    const total = [0]
    for (const b of bytes) total.push(total.at(-1)! + Math.sqrt(b * 8e-6))
    return total
  }, [bytes])
  const i = Math.min(bytes.length - 1, Math.floor(time))
  const offset = distance[i] + (time - i) * (distance[i + 1] - distance[i])
  return (
    <g fill="none" strokeLinecap="round">
      <path d={path} stroke="#dce6f2" strokeWidth="10" />
      {bytes[i] > 0 && (
        <path
          d={path}
          stroke={color}
          strokeWidth="6"
          strokeDasharray="9 13"
          strokeDashoffset={-offset * 22}
        />
      )}
    </g>
  )
}

type Scene = { trial: Trial; time: number; capacity: number }

export function QueueReplay({
  trial,
  time,
  capacity,
  deadline,
  focus,
}: Scene & { deadline: number; focus?: number }) {
  const flow = flowOf(trial, 0)
  const ended = time >= flow.tcp_bytes_per_second.length
  const { moving, last, onTime, received } = alarmFrame(
    flow.alarms,
    ended ? Infinity : time,
    deadline,
    focus,
  )
  const separate = trial.policy !== 'fifo'
  const y = separate ? 98 : 80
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
  const alarmPath = separate ? 'M56 80 H112 L148 57 H306 L342 80 H398' : 'M56 80 H398'
  return (
    <div className="scene">
      <p>{rule[trial.policy]}</p>
      <svg
        viewBox="0 0 454 154"
        role="img"
        aria-label="Backup and alarm traffic from a device through the router to a receiver"
      >
        <rect x="134" y="35" width="186" height="88" rx="14" fill="#fff" stroke="#bbcee7" />
        <text x="227" y="22">
          Router · {separate ? 'two queues' : 'one queue'}
        </text>
        <text x="227" y="145">
          Link · {format(capacity, 2)} Mbps
        </text>
        <text x="36" y="121">
          Device
        </text>
        <text x="418" y="121">
          Receiver
        </text>
        <Laptop x="15" y="59" size={42} className="device" />
        <Cloud x="396" y="57" size={44} className="device" />
        {separate && <path d={alarmPath} stroke="#f7d8ac" strokeWidth="8" fill="none" />}
        <Stream
          path={separate ? 'M56 80 H112 L148 98 H306 L342 80 H398' : 'M56 80 H398'}
          flow={flow}
          time={time}
          color="#5489de"
        />
        <path
          d="M86 74 l6 6 -6 6 M363 74 l6 6 -6 6"
          fill="none"
          stroke="#244d86"
          strokeWidth="2.5"
        />
        <rect x="149" y={y - 12} width="156" height="24" rx="6" fill="none" stroke="#abc3e4" />
        {separate && (
          <rect x="149" y="45" width="156" height="24" rx="6" fill="none" stroke="#efbf78" />
        )}
        {moving.map((a) => {
          // Stretch the middle of the path to illustrate waiting at the router.
          // Only the two endpoints are measured.
          const p = a.progress
          const x =
            p < 0.15
              ? 56 + p * 620
              : p > 0.85
                ? 398 - (1 - p) * 620
                : 149 + ((p - 0.15) * 156) / 0.7
          const h = Math.max(0, Math.min(1, (x - 112) / 36, (342 - x) / 36))
          return (
            <g key={a.seq} transform={`translate(${x} ${80 - (separate ? 23 * h : 0)})`}>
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
        {single && last && <circle cx="418" cy="80" r="8" fill={late ? '#c73437' : '#078268'} />}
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
            <strong>{ended ? 'Final arrivals' : 'Arrived so far'}</strong>
            <span className="met">{onTime} on time</span>
            <span className={received > onTime ? 'miss' : ''}>{received - onTime} late</span>
          </>
        )}
      </div>
    </div>
  )
}

export function GatewayReplay({ trial, time, capacity, selected }: Scene & { selected: number }) {
  const fixed = trial.policy === 'fixed_caps'
  const stopped = trial.raw.controller?.filter((e) => e.us <= time * 1e6).at(-1)?.kind === 'stopped'
  const routes = trial.raw.gateways!.map((flow, i) => {
    const state = installed(flow, trial.raw.initial_kbit!, time)
    const next = flow.decisions?.find((d) => d.applied_us >= time * 1e6 && d.kind === 'grant')
    // The pulse ends at application. The recordings do not measure RPC transit time.
    const until = next ? next.applied_us / 1e6 - time : Infinity
    return { ...state, flow, i, until }
  })
  const fallback = routes.some((r) => r.fallback)
  const total = routes.reduce((sum, r) => sum + r.limit, 0)
  const over = total > capacity + 1e-6
  return (
    <div className="scene">
      <p>
        {fixed
          ? 'Each gateway keeps its limit, even when the link slows.'
          : fallback
            ? 'Grants expired. Gateways use a safe local limit until renewed.'
            : stopped
              ? 'Controller offline. Existing grants still apply until expiry.'
              : trial.policy === 'equal_shares'
                ? 'The controller divides the link evenly between gateways.'
                : 'The controller adjusts limits as the two uploads compete.'}
      </p>
      <svg
        viewBox="0 0 454 192"
        role="img"
        aria-label="Clients A and B share one provider link to the receiver"
      >
        {!fixed && (
          <g className={stopped ? 'offline' : 'control'}>
            <text x="202" y="20">
              {stopped ? 'Controller offline' : 'Controller · grants'}
            </text>
          </g>
        )}
        {routes.map(({ flow, i, limit, until, fallback }) => {
          const y = i ? 142 : 66
          const progress = Math.max(0, 1 - until / 0.1)
          const grant = i ? 'M133 16 H112 V112 H202 V121' : 'M202 26 V45'
          return (
            <g key={i}>
              {!fixed && (
                <g className={stopped ? 'offline' : 'control'} stroke="currentColor" fill="none">
                  <path d={grant} strokeDasharray="4 4" strokeWidth="2" />
                  {!stopped && progress > 0 && (
                    <path
                      d={grant}
                      pathLength="1"
                      strokeWidth="9"
                      strokeLinecap="round"
                      strokeDasharray="0.001 2"
                      strokeDashoffset={-progress}
                    />
                  )}
                </g>
              )}
              <Stream
                path={`M51 ${y} H262 L314 ${i ? 110 : 98} H398`}
                time={time}
                flow={flow}
                color={i ? '#078b83' : '#3979dc'}
              />
              <Laptop x="14" y={y - 18} size={36} className="device" />
              <text x="45" y={y + 34}>
                Client {i ? 'B' : 'A'}
              </text>
              <rect
                x="134"
                y={y - 21}
                width="136"
                height="42"
                rx="9"
                stroke={fallback ? '#cd6c17' : i === selected ? '#3876ce' : '#bdcde2'}
                fill={fallback ? '#fff4df' : 'white'}
                strokeWidth={i === selected ? 2 : 1}
              />
              <text x="202" y={y - 3}>
                {fallback ? 'Fallback' : 'Gateway'} {i ? 'B' : 'A'}
              </text>
              <text x="202" y={y + 13}>
                {format(limit, 2)} Mbps
              </text>
            </g>
          )
        })}
        <Server x="297" y="87" size={34} className="device" />
        <text x="323" y="62">
          Shared link
        </text>
        <text x="323" y="79">
          {format(capacity, 2)} Mbps
        </text>
        <Cloud x="395" y="82" size={44} className="device" />
        <text x="416" y="144">
          Receiver
        </text>
      </svg>
      <div className="readout">
        <strong>Limits · {format(total, 2)} Mbps</strong>
        <span className={over || fallback ? 'miss' : 'met'}>
          {over ? 'Over capacity' : fallback ? 'Fallback' : 'Within capacity'}
        </span>
      </div>
    </div>
  )
}
