import { useMemo, useState } from 'react'
import { CheckCircle2, CircleX, Hourglass, PlayCircle, RefreshCw } from 'lucide-react'
import { Player, useClock } from './Player'
import { RecoveryScene } from './RecoveryScene'
import type { Attempt, Span } from './model'

export type RecoveryData = {
  id: string
  history: Attempt[]
  accepted: string
  result_count: number
}

function recoveryEvents(data: RecoveryData) {
  const [a, b] = data.history
  const relative = (date: string) => (Date.parse(date) - Date.parse(a.started)) / 1000
  return [
    {
      t: 0,
      title: 'Worker A claims the trial',
      message: 'The test pauses A’s management process while the native upload continues.',
      icon: PlayCircle,
    },
    {
      t: relative(a.ended),
      title: 'A’s expired lease is recorded',
      message: 'A has stopped sending heartbeats. The scheduler can reassign the trial.',
      icon: Hourglass,
    },
    {
      t: relative(b.started),
      title: 'Worker B takes over',
      message: 'B receives a new attempt number for the same trial.',
      icon: RefreshCw,
    },
    {
      t: relative(data.accepted),
      title: 'B’s result is accepted',
      message: 'PostgreSQL stores the measurements and a unique receipt.',
      icon: CheckCircle2,
    },
    {
      t: relative(a.rejected_at!),
      title: 'A’s late result is rejected',
      message: 'The old attempt cannot replace B’s measurements. The result count stays at one.',
      icon: CircleX,
    },
  ]
}

export function Recovery({ data }: { data: RecoveryData }) {
  const [guided, setGuided] = useState(true)
  const events = useMemo(() => recoveryEvents(data), [data])
  const end = events[4].t
  const stretches = useMemo<Span[]>(
    () => [
      [events[1].t, events[2].t],
      [events[3].t, events[4].t],
    ],
    [events],
  )
  const clock = useClock(end, 0, 1, guided ? stretches : undefined)
  const current = events.filter((e) => e.t <= clock.time).length - 1
  const event = events[current]
  const next = events[current + 1]
  const progress = next ? (clock.time - event.t) / (next.t - event.t) : 1
  const slow = guided && (current === 1 || current === 3)
  return (
    <section className="recovery">
      <div className="console">
        <div className="controls">
          <strong>Injected worker pause</strong>
          <span>1 trial · 2 attempts · {data.result_count} accepted result</span>
        </div>
        <Player clock={clock} />
        <div className="story">
          <label>
            <input type="checkbox" checked={guided} onChange={(e) => setGuided(e.target.checked)} />
            Slow down key events
          </label>
          <b>{slow ? 'Slow motion' : ''}</b>
          <small>Recorded events · Illustrative messages</small>
        </div>
        <RecoveryScene step={current} progress={progress} count={data.result_count} />
        <div className={'now step-' + current} role="status">
          <event.icon />
          <div>
            <strong>{event.title}</strong> {event.message}
          </div>
        </div>
        <div className="lanes">
          {['Worker A', 'Worker B'].map((worker, i) => {
            const start = i ? events[2].t : 0,
              until = i ? events[3].t : events[1].t
            return (
              <div key={worker}>
                <b>{worker}</b>
                <div className="track">
                  <span
                    style={{
                      left: (start / end) * 100 + '%',
                      width: ((until - start) / end) * 100 + '%',
                      backgroundSize:
                        Math.min(100, Math.max(0, ((clock.time - start) / (until - start)) * 100)) +
                        '% 100%',
                    }}
                  >
                    {i ? 'Attempt 2' : 'Attempt 1'}
                  </span>
                  <i style={{ left: (clock.time / end) * 100 + '%' }} />
                </div>
              </div>
            )
          })}
        </div>
      </div>
      <div className="events">
        {events.map(({ t, title, message, icon: Icon }, i) => (
          <button
            key={i}
            onClick={() => clock.seek(t)}
            aria-current={current === i ? 'step' : undefined}
          >
            <Icon />
            <time>{t.toFixed(3)} s</time>
            <span>
              <strong>{title}</strong>
              {message}
            </span>
          </button>
        ))}
      </div>
      <a className="source" href="./replays/recovery.json" download="recovery.json">
        Download attempt history
      </a>
    </section>
  )
}
