import { area, curveLinear, curveStepAfter, line, scaleLinear } from 'd3'
import { memo, useId, useState, useRef, useLayoutEffect } from 'react'
import type { PointerEvent } from 'react'
import type { Clock } from './Player'
import type { Span } from './model'

export type Point = [number, number | null]
type Plot = {
  points: Point[]
  limits?: Point[]
  rates?: Point[]
  deadline?: number
  range: Span
  width: number
  height: number
  max: number
}
const left = 34,
  right = 11,
  top = 10

function axes({ range, width, max, height }: Plot) {
  return {
    x: scaleLinear(range, [left, width - right]).clamp(true),
    y: scaleLinear([0, max], [height, top]).nice(4),
  }
}

const Trace = memo(function Trace(plot: Plot) {
  const { points, limits, rates, deadline, range, width, height } = plot
  const { x, y } = axes(plot)
  const id = useId()
  const ticks = x.ticks(Math.min(7, Math.floor(width / 48))).filter(Number.isInteger)
  const path = line<Point>()
    .defined((d) => d[1] != null)
    .x((d) => x(d[0]))
    .y((d) => y(d[1]!))
  const fill = area<Point>()
    .defined((d) => d[1] != null)
    .x((d) => x(d[0]))
    .y0(height)
    .y1((d) => y(d[1]!))
  const curve = deadline ? curveLinear : curveStepAfter
  const visible = points.filter(
    (p) => p[0] >= range[0] && (deadline ? p[0] < range[1] : p[0] <= range[1]),
  )
  const outline = (data: Point[]) =>
    path.curve(curveStepAfter)(data.filter((p) => p[0] >= range[0] && p[0] <= range[1])) ?? ''
  return (
    <g>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".21" />
          <stop offset="1" stopColor="currentColor" stopOpacity=".035" />
        </linearGradient>
      </defs>
      {y.ticks(height < 100 ? 3 : 4).map((v) => (
        <g key={v}>
          <path className="grid" d={'M' + left + ',' + y(v) + 'H' + (width - right)} />
          <text x={left - 8} y={y(v) + 4} textAnchor="end">
            {v}
          </text>
        </g>
      ))}
      {ticks.map((v) => (
        <g key={v}>
          <path className="grid vertical" d={'M' + x(v) + ',' + top + 'V' + height} />
          <text x={x(v)} y={height + 19} textAnchor="middle">
            {v}s
          </text>
        </g>
      ))}
      <path fill={'url(#' + id + ')'} d={fill.curve(curve)(visible) ?? ''} />
      <path
        stroke="currentColor"
        strokeWidth="2"
        strokeLinejoin="round"
        fill="none"
        d={path.curve(curve)(visible) ?? ''}
      />
      {rates && (
        <path
          stroke="#72849a"
          strokeDasharray="5 4"
          strokeWidth="1.6"
          fill="none"
          d={outline(rates)}
        />
      )}
      {limits && <path stroke="#8b5cf6" strokeWidth="1.7" fill="none" d={outline(limits)} />}
      {deadline && deadline <= y.domain()[1] && (
        <path
          stroke="#df6651"
          strokeDasharray="5 4"
          strokeWidth="1.4"
          d={'M' + left + ',' + y(deadline) + 'H' + (width - right)}
        />
      )}
      {deadline &&
        visible.map(([t, v], i) =>
          v == null ? (
            <path
              key={i}
              stroke="#b42318"
              strokeWidth="2.5"
              d={'M' + (x(t) - 4) + ',3l8,8m0,-8l-8,8'}
            />
          ) : v > deadline ? (
            <circle key={i} fill="#e76b42" cx={x(t)} cy={y(v)} r="1.85" />
          ) : null,
        )}
    </g>
  )
})

export function Chart({
  clock,
  label,
  highlight,
  ...data
}: Omit<Plot, 'range' | 'width'> & { clock: Clock; label: string; highlight?: Point }) {
  const ref = useRef<SVGSVGElement>(null)
  const [width, resize] = useState(480)
  const [drag, setDrag] = useState<Span | null>(null)
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => resize(entry.contentRect.width))
    observer.observe(ref.current!)
    return () => observer.disconnect()
  }, [])
  const plot = { ...data, width, range: clock.range }
  const { x, y } = axes(plot)
  const position = (e: PointerEvent<SVGSVGElement>) =>
    x.invert(e.clientX - e.currentTarget.getBoundingClientRect().left)
  const value = highlight
    ? highlight[1]
    : data.deadline
      ? data.points[Math.min(clock.range[1] * 50 - 1, Math.round(clock.time * 50))]?.[1]
      : data.points[
          Math.min(data.points.length - 1, Math.floor(clock.time - clock.range[0]) * 2)
        ]?.[1]
  return (
    <svg
      className="chart"
      role="img"
      aria-label={label}
      ref={ref}
      width="100%"
      height={data.height + 25}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId)
        setDrag([position(e), position(e)])
      }}
      onPointerMove={(e) => {
        if (drag) setDrag([drag[0], position(e)])
      }}
      onPointerCancel={() => setDrag(null)}
      onPointerUp={(e) => {
        if (!drag) return
        const a = drag[0],
          b = position(e)
        if (Math.abs(x(a) - x(b)) > 8 && a !== b)
          clock.zoom([Math.floor(Math.min(a, b)), Math.ceil(Math.max(a, b))])
        else clock.seek(b)
        setDrag(null)
      }}
    >
      <Trace {...plot} />
      <line
        x1={x(clock.time)}
        x2={x(clock.time)}
        y1={top}
        y2={data.height}
        stroke="currentColor"
        strokeDasharray="3 3"
      />
      {value != null && (
        <circle
          cx={x(highlight?.[0] ?? clock.time)}
          cy={y(value)}
          r="4.5"
          fill="currentColor"
          stroke="white"
          strokeWidth="2"
        />
      )}
      {drag && (
        <rect
          x={x(Math.min(...drag))}
          y={0}
          width={Math.abs(x(drag[1]) - x(drag[0]))}
          height={data.height}
          fill="#2563eb22"
        />
      )}
    </svg>
  )
}
