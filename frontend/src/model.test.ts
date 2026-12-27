import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { delay, flowOf, installed, summarize } from './model'
import type { Batch, Flow } from './model'

function recording(name: string): Batch {
  return JSON.parse(readFileSync('public/replays/' + name + '.json', 'utf8'))
}

describe('measurement contract', () => {
  const example: Flow = {
    alarms: [
      { seq: 0, sent_us: 0, received_us: 100000 },
      { seq: 1, sent_us: 20000, received_us: null },
      { seq: 2, sent_us: 40000, received_us: 141000 },
      { seq: 3, sent_us: 1000000, received_us: 1000000 },
    ],
    tcp_bytes_per_second: [125000, 0],
  }
  it('uses inclusive deadlines, actual sends and half-open windows', () => {
    expect(summarize(example, [0, 1], 100)).toMatchObject({
      sent: 3,
      onTime: 1,
      late: 1,
      lost: 1,
      p99: 101,
      goodput: 1,
    })
    expect(summarize(example, [1, 2], 100)).toMatchObject({ sent: 1, percent: 100, p99: 0, goodput: 0 })
    expect(delay(example.alarms[1])).toBeNull()
    expect(summarize(example, [2, 3], 100)).toMatchObject({ percent: null, p99: null, goodput: null })
  })
  it('matches every exported single-router trial against its native summary', () => {
    for (const name of ['drop', 'fjordlink']) {
      const batch = recording(name)
      for (const trial of batch.trials) {
        const flow = flowOf(trial, 0)
        const stats = summarize(
          flow,
          [0, flow.tcp_bytes_per_second.length],
          batch.definition.alarm_deadline_ms,
        )
        const raw = trial.raw as typeof trial.raw & {
          on_time: number
          lost: number
          p99_delay_us: number
          tcp_goodput_mbit_s: number
        }
        expect(stats.onTime).toBe(raw.on_time)
        expect(stats.lost).toBe(raw.lost)
        expect(stats.p99).toBe(raw.p99_delay_us / 1000)
        expect(stats.goodput).toBeCloseTo(raw.tcp_goodput_mbit_s, 3)
      }
    }
  })
  it('keeps both gateway streams separate and recognizes fallback', () => {
    const trial = recording('shared').trials.find((t) => t.policy === 'weighted_demand')!
    const a = flowOf(trial, 0),
      b = flowOf(trial, 1)
    expect(installed(a, 1000, 5.8)).toEqual({ limit: 1, fallback: true })
    expect(installed(b, 1000, 7).fallback).toBe(false)
    expect(summarize(a, [0, 3], 100).goodput! + summarize(b, [0, 3], 100).goodput!).toBeCloseTo(
      11.013,
      3,
    )
  })
})
