import { createContext, useContext, useEffect, useState } from 'react'
import { Play, Pause, RotateCcw } from 'lucide-react'
import type { Span } from './model'

export const ReplayPending = createContext(false)

export function useClock(duration: number, initial = 0, defaultSpeed = 1) {
  const pending = useContext(ReplayPending)
  const [range, setRange] = useState<Span>([0, duration])
  const [time, move] = useState(initial)
  const [running, play] = useState(false)
  const playing = running && !pending
  const [speed, setSpeed] = useState(defaultSpeed)
  // A short clip changes playback only. Chart statistics still use whole seconds.
  const [clip, setClip] = useState<Span>()
  const [start, end] = clip ?? range
  useEffect(() => {
    if (!playing) return
    let previous = performance.now()
    const timer = window.setInterval(() => {
      const now = performance.now()
      const seconds = (now - previous) / 1000
      previous = now
      move((t) => Math.min(end, t + seconds * speed))
    }, 32)
    return () => clearInterval(timer)
  }, [playing, speed, end])
  useEffect(() => {
    if (time >= end) play(false)
  }, [time, end])
  function seek(t: number) {
    play(false)
    if (clip && (t < start || t > end)) {
      setClip(undefined)
      setSpeed(defaultSpeed)
    }
    move(Math.max(range[0], Math.min(range[1], t)))
  }
  function zoom(next: Span) {
    play(false)
    if (clip) setSpeed(defaultSpeed)
    setClip(undefined)
    setRange(next)
    move(next[0])
  }
  function watch(bounds: Span, rate: number) {
    setClip(bounds)
    move(bounds[0])
    setSpeed(rate)
    play(true)
  }
  function toggle() {
    if (time >= end) move(start)
    play(!playing)
  }
  return { time, range, clip, watch, speed, playing, setSpeed, seek, toggle, zoom }
}
export type Clock = ReturnType<typeof useClock>

export function Player({ clock }: { clock: Clock }) {
  const { playing, time, speed, seek, toggle, setSpeed } = clock
  const [start, end] = clock.clip ?? clock.range
  const precision = clock.clip ? 3 : 2
  return (
    <div className="player" inert={useContext(ReplayPending)}>
      <button className="primary" onClick={toggle}>
        {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
        {playing ? 'Pause' : 'Play'}
      </button>
      <button
        className="icon"
        aria-label="Restart replay"
        title="Restart replay"
        onClick={() => seek(start)}
      >
        <RotateCcw />
      </button>
      <input
        type="range"
        aria-label="Replay time"
        min={start}
        max={end}
        step="0.001"
        value={time}
        onChange={(e) => seek(+e.target.value)}
        style={{
          background:
            'linear-gradient(90deg, #2563eb ' +
            ((time - start) / (end - start)) * 100 +
            '%, #dbe4ef 0)',
        }}
      />
      <span className="timestamp">
        <b>{time.toFixed(precision)}</b> / {end.toFixed(precision)} s
      </span>
      <select aria-label="Playback speed" value={speed} onChange={(e) => setSpeed(+e.target.value)}>
        {(clock.clip ? [0.04, 0.1, 0.25, 0.5, 1, 2] : [0.25, 0.5, 1, 2]).map((n) => (
          <option key={n} value={n}>
            {n}×
          </option>
        ))}
      </select>
    </div>
  )
}
