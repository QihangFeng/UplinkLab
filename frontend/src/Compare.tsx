import { useMemo, useState } from 'react'
import {
  ArrowLeftRight,
  Clock3,
  Lightbulb,
  Minus,
  Plus,
  SlidersHorizontal,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { Chart } from './Chart'
import type { Point } from './Chart'
import { blockId, delay, flowOf, format, installed, names, summarize } from './model'
import type { Batch, Span, Trial } from './model'
import { Player, useClock } from './Player'
import type { Clock } from './Player'

function steps(values: number[], span: Span): Point[] {
  const rows: Point[] = []
  for (let i = span[0]; i < span[1]; i++) {
    const v = values[i] ?? null
    rows.push([i, v], [i + 1, v])
  }
  return rows
}

function Policy({
  trial,
  options,
  change,
  side,
  rates,
  deadline,
  clock,
  gateway,
}: {
  trial: Trial
  options: string[]
  change: (policy: string) => void
  side: number
  rates: number[]
  deadline: number
  clock: Clock
  gateway: number
}) {
  const flow = flowOf(trial, gateway)
  const range = clock.range
  const metrics = useMemo(() => summarize(flow, range, deadline), [flow, range, deadline])
  const alarms = useMemo<Point[]>(() => flow.alarms.map((a) => [a.sent_us / 1e6, delay(a)]), [flow])
  const bytes = useMemo(
    () =>
      steps(
        flow.tcp_bytes_per_second.map((b) => b * 8e-6),
        range,
      ),
    [flow, range],
  )
  const profile = useMemo(() => steps(rates, range), [rates, range])
  const initial = trial.raw.initial_kbit
  const limits = useMemo(() => {
    if (!initial) return
    const changes: Point[] = (flow.decisions ?? [])
      .filter((d) => d.kind !== 'rejected')
      .map((d) => [d.applied_us / 1e6, d.installed_kbit / 1000])
    return [
      [range[0], installed(flow, initial, range[0]).limit],
      ...changes,
      [range[1], installed(flow, initial, range[1]).limit],
    ] as Point[]
  }, [flow, initial, range])
  const current = installed(flow, initial ?? 0, clock.time)
  const maxDelay = useMemo(
    () =>
      alarms.reduce((max, [t, v]) => (t >= range[0] && t < range[1] ? Math.max(max, v ?? 0) : max), 1),
    [alarms, range],
  )
  const now = Math.min(range[1] - 1, Math.floor(clock.time))
  const sample = alarms[Math.min(range[1] * 50 - 1, Math.round(clock.time * 50))]?.[1]
  return (
    <article className={'policy side' + side} data-testid={'policy-' + side}>
      <div className="policy-head">
        <span className="dot" />
        <select
          aria-label={side === 0 ? 'Left policy' : 'Right policy'}
          value={trial.policy}
          onChange={(e) => change(e.target.value)}
          style={{ width: 'auto' }}
        >
          {options.map((id) => (
            <option value={id} key={id}>
              {names[id]}
            </option>
          ))}
        </select>
        <span className="head-end">
          {metrics.late} late <i /> {metrics.lost} lost
        </span>
      </div>
      <div className="metrics">
        <div>
          On time
          <strong>
            {format(metrics.percent, 2)}
            <small>%</small>
          </strong>
        </div>
        <div>
          P99 delay
          <strong>
            {format(metrics.p99, 2)} <small>ms</small>
          </strong>
        </div>
        <div>
          TCP goodput
          <strong>
            {format(metrics.goodput, 3)} <small>Mbps</small>
          </strong>
        </div>
      </div>
      <div className="plot-head">
        Alarm delay <span>{sample == null ? 'Lost' : format(sample, 1) + ' ms'}</span>
        <small className="target">
          <i />
          {deadline} ms deadline{deadline > maxDelay * 1.24 && ' ↑'}
        </small>
      </div>
      <Chart
        clock={clock}
        points={alarms}
        height={127}
        max={maxDelay * 1.025}
        deadline={deadline}
        label={names[trial.policy] + ' alarm delay'}
      />
      <div className="plot-head">
        TCP goodput <span>{format(flow.tcp_bytes_per_second[now] * 8e-6, 2)} Mbps</span>
        <small className="capacity">
          <i />
          {format(rates[now], 2)} Mbps capacity
        </small>
      </div>
      <Chart
        clock={clock}
        points={bytes}
        rates={profile}
        limits={limits}
        height={89}
        max={Math.max(
          ...rates,
          ...flow.tcp_bytes_per_second.map((n) => n * 8e-6),
          (initial ?? 0) / 1000,
        )}
        label={names[trial.policy] + ' TCP goodput'}
      />
      {initial && (
        <div className="grant">
          <span className="line" />
          Limit {format(current.limit, 2)} Mbps
          <span className={current.fallback ? 'fallback' : ''}>
            {current.fallback ? 'Fallback' : trial.policy === 'fixed_caps' ? 'Static' : 'Coordinated'}
          </span>
          <span>{gateway === 0 && clock.time < 3 ? 'Light demand' : 'Backlogged'}</span>
        </div>
      )}
    </article>
  )
}

function Evidence({ batch, trials }: { batch: Batch; trials: Trial[] }) {
  function download() {
    const link = document.createElement('a')
    link.download = 'uplinklab-replay.json'
    link.href = URL.createObjectURL(
      new Blob([JSON.stringify({ ...batch, trials })], { type: 'application/json' }),
    )
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
  return (
    <details className="details">
      <summary>Run details and data</summary>
      <div>
        <p>
          Delivery includes every alarm sent in the selected interval. Missing arrivals count as misses.
          P99 uses delivered alarms only. TCP goodput counts received payload bytes in whole seconds.
          Delay axes scale independently. An upward arrow marks a deadline above the plot.
        </p>
        <p>{batch.definition.link_profile.source}</p>
        {trials.map((t) => (
          <p key={t.id}>
            <b>{names[t.policy]}</b> · {t.id}
            {t.history?.map((a) => (
              <span key={a.number}>
                {' '}
                · Attempt {a.number} on {a.worker} ({a.outcome})
              </span>
            ))}
          </p>
        ))}
        <button onClick={download}>Download selected measurements and configuration</button>
      </div>
    </details>
  )
}

export function Compare({
  batch,
  scenario,
  selectScenario,
}: {
  batch: Batch
  scenario: string
  selectScenario?: (s: string) => void
}) {
  const shared = batch.definition.scenario === 'shared_uplink'
  const blocks = [...new Set(batch.trials.map(blockId))]
  const [block, setBlock] = useState(blocks[0])
  const [deadline, setDeadline] = useState(batch.definition.alarm_deadline_ms)
  const [gateway, setGateway] = useState(1)
  const group = batch.trials.filter((t) => blockId(t) === block)
  const options = batch.definition.allocation_policies ?? batch.definition.queue_policies!
  const [pair, setPair] = useState(
    [options[0], options[shared ? options.length - 1 : 1]].filter(Boolean),
  )
  const trials = pair.map((policy) => group.find((t) => t.policy === policy)!)
  const trace = batch.definition.link_profile.windows[group[0].window]
  const rates = useMemo(
    () => trace.rates_kbit_s.flatMap((r) => Array<number>(trace.stage_seconds).fill(r / 1000)),
    [trace],
  )
  const duration = rates.length
  const clock = useClock(duration, Math.min(duration / 2, shared ? 5.8 : 2.8))
  const [start, end] = clock.range
  const zoomed = start !== 0 || end !== duration
  const stats = useMemo(
    () => trials.map((t) => summarize(flowOf(t, gateway), clock.range, deadline)),
    [batch, block, gateway, pair, clock.range, deadline],
  )
  const [a, b] = stats
  const difference = b ? b.onTime - a.onTime : 0
  const bucket = Math.min(duration - 1, Math.floor(clock.time))
  const event = trials
    .flatMap((t) => t.raw.controller ?? [])
    .sort((a, b) => a.us - b.us)
    .filter((e) => e.us <= clock.time * 1e6)
    .at(-1)
  const update = (value: number) => setDeadline(Math.min(1000, Math.max(1, Math.round(value))))
  function change(index: number, policy: string) {
    setPair(
      pair.includes(policy) ? [...pair].reverse() : pair.map((p, i) => (i === index ? policy : p)),
    )
  }
  return (
    <>
      <section className="console">
        <div className="controls">
          {selectScenario && !shared && (
            <label>
              <SlidersHorizontal />
              Scenario
              <select
                aria-label="Scenario"
                value={scenario}
                onChange={(e) => selectScenario(e.target.value)}
              >
                <option value="drop">Capacity drop</option>
                <option value="fjordlink">FjordLink upload</option>
              </select>
            </label>
          )}
          {blocks.length > 1 && (
            <label>
              Trial
              <select
                aria-label="Trial"
                value={block}
                onChange={(e) => {
                  const next = e.target.value
                  const w = batch.trials.find((t) => blockId(t) === next)!.window
                  const win = batch.definition.link_profile.windows[w]
                  clock.zoom([0, win.stage_seconds * win.rates_kbit_s.length])
                  setBlock(next)
                }}
              >
                {blocks.map((id, i) => (
                  <option key={id} value={id}>
                    {selectScenario ? i + 1 + ' of ' + blocks.length : id}
                  </option>
                ))}
              </select>
            </label>
          )}
          {shared && (
            <label>
              Gateway
              <select
                aria-label="Gateway"
                value={gateway}
                onChange={(e) => setGateway(+e.target.value)}
              >
                <option value={0}>A · Demand shift</option>
                <option value={1}>B · Backlogged</option>
              </select>
            </label>
          )}
          <div className="deadline">
            <label htmlFor="threshold">
              <Clock3 />
              Alarm deadline
            </label>
            <div className="stepper">
              <button
                aria-label="Decrease deadline"
                onClick={() => update(deadline - 10)}
                disabled={deadline === 1}
              >
                <Minus />
              </button>
              <input
                id="threshold"
                key={deadline}
                aria-label="Alarm deadline in milliseconds"
                type="number"
                defaultValue={deadline}
                min={1}
                max={1000}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                }}
                onBlur={(e) => {
                  update(+e.target.value || deadline)
                  e.target.value = String(deadline)
                }}
              />
              ms
              <button
                aria-label="Increase deadline"
                onClick={() => update(deadline + 10)}
                disabled={deadline === 1000}
              >
                <Plus />
              </button>
            </div>
          </div>
        </div>
        <Player clock={clock} />
      </section>
      {shared && (
        <div className="status">
          <b>{clock.time < 3 ? 'A sends 2 Mbps' : 'Both gateways busy'}</b>
          <span>Provider {format(rates[Math.min(duration - 1, Math.floor(clock.time))], 2)} Mbps</span>
          {batch.definition.controller_fault !== 'none' && (
            <span>Injected restart · {event?.kind ?? 'scheduled at 5 s'}</span>
          )}
        </div>
      )}
      <div className="comparisons">
        {trials.map((trial, i) => (
          <Policy
            key={i}
            side={i}
            trial={trial}
            gateway={gateway}
            options={options}
            change={(policy) => change(i, policy)}
            rates={rates}
            clock={clock}
            deadline={deadline}
          />
        ))}
        {b && (
          <button
            className="swap"
            aria-label="Swap policies"
            title="Swap policies"
            onClick={() => setPair([...pair].reverse())}
          >
            <ArrowLeftRight />
          </button>
        )}
      </div>
      <div className="legend">
        <span>
          <i />
          Late alarm
        </span>
        <span>
          <b>×</b>Lost alarm
        </span>
        <button onClick={() => clock.zoom(zoomed ? [0, duration] : [bucket, bucket + 1])}>
          {zoomed ? (
            <>
              <ZoomOut />
              Reset zoom · {start}–{end} s
            </>
          ) : (
            <>
              <ZoomIn />
              Zoom in
            </>
          )}
        </button>
        <span className="hint">or drag across a chart</span>
      </div>
      <div className="finding">
        <Lightbulb />
        <p>
          {b ? (
            <>
              <strong>{names[pair[1]]}</strong> delivered{' '}
              {difference === 0
                ? 'as many alarms on time as'
                : Math.abs(difference) +
                  (difference > 0 ? ' more' : ' fewer') +
                  ' alarms on time than'}{' '}
              {names[pair[0]]} ({b.onTime} vs. {a.onTime} of {a.sent}).{' '}
              {format(b.goodput, 3) === format(a.goodput, 3)
                ? 'Both averaged ' + format(a.goodput, 3) + ' Mbps of TCP goodput.'
                : 'TCP goodput was ' + format(b.goodput, 3) + ' vs. ' + format(a.goodput, 3) + ' Mbps.'}
            </>
          ) : (
            <>
              {a.onTime} of {a.sent} alarms arrived within {deadline} ms.
            </>
          )}{' '}
          <span>Changing the deadline recalculates these results in your browser.</span>
        </p>
      </div>
      <Evidence batch={batch} trials={trials} />
    </>
  )
}
