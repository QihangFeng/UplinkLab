import { useEffect, useState } from 'react'
import { Play, Pause, RotateCcw } from 'lucide-react'
import type { Span } from './model'

export function useClock(duration: number, initial = 0) {
  const [range, setRange] = useState<Span>([0, duration])
  const [time, move] = useState(initial)
  const [playing, play] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [start, end] = range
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
    move(Math.max(start, Math.min(end, t)))
  }
  function zoom(next: Span) {
    play(false)
    setRange(next)
    move(next[0])
  }
  function toggle() {
    if (time >= end) move(start)
    play(!playing)
  }
  return { time, range, speed, playing, setSpeed, seek, toggle, zoom }
}
export type Clock = ReturnType<typeof useClock>

export function Player({ clock }: { clock: Clock }) {
  const {
    playing,
    time,
    range: [start, end],
    speed,
    seek,
    toggle,
    setSpeed,
  } = clock
  return (
    <div className="player">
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
        <b>{time.toFixed(2)}</b> / {end.toFixed(2)} s
      </span>
      <select aria-label="Playback speed" value={speed} onChange={(e) => setSpeed(+e.target.value)}>
        {[0.25, 0.5, 1, 2].map((n) => (
          <option key={n} value={n}>
            {n}×
          </option>
        ))}
      </select>
    </div>
  )
}
