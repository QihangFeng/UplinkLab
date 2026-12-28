import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { advance, alarmClip, alarmFrame, delay, flowOf, installed, summarize } from './model'
import type { Batch, Flow, Span } from './model'

function recording(name: string): Batch {
  return JSON.parse(readFileSync('public/replays/' + name + '.json', 'utf8'))
}

describe('guided playback', () => {
  const spans: Span[] = [
    [3.122, 3.123],
    [7.683, 7.863],
  ]
  it('keeps both short handoffs visible without altering their recorded times', () => {
    expect(advance(3.122, 0.75, spans)).toBeCloseTo(3.1225, 6)
    expect(advance(7.683, 0.75, spans)).toBeCloseTo(7.773, 6)
    expect(advance(3.122, 0.75)).toBeCloseTo(3.872)
  })
  it('carries the unused frame time across interval boundaries', () => {
    expect(advance(3.12, 0.032, spans)).toBeCloseTo(3.12202, 6)
    expect(advance(3.12, 1.512, spans)).toBeCloseTo(3.133, 6)
    expect(advance(0, 10.682, spans)).toBeCloseTo(7.863, 6)
  })
})

describe('measurement contract', () => {
  it('matches the Python report for seconds 2–4 of the first drop', () => {
    const trials = recording('drop').trials.filter((t) => t.repetition === 1)
    expect(trials.map((t) => t.policy).sort()).toEqual(['drr', 'fifo', 'prio'])
    for (const t of trials) {
      const stats = summarize(flowOf(t, 0), [2, 4], 100)
      expect(stats.sent).toBe(100)
      expect(stats.onTime).toBe(t.policy === 'fifo' ? 2 : 100)
      expect(stats.lost).toBe(t.policy === 'fifo' ? 1 : 0)
      expect((stats.goodput! * 2) / 8e-6).toBeCloseTo(954232)
    }
  })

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
    expect(summarize(example, [1, 2], 100)).toMatchObject({
      sent: 1,
      percent: 100,
      p99: 0,
      goodput: 0,
    })
    expect(delay(example.alarms[1])).toBeNull()
    expect(summarize(example, [2, 3], 100)).toMatchObject({
      percent: null,
      p99: null,
      goodput: null,
    })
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
  it('uses recorded send and arrival times without inventing a trajectory for a loss', () => {
    const frame = (time: number) => alarmFrame(example.alarms, time, 100)
    expect(frame(0.039).moving.map((a) => a.seq)).toEqual([0])
    expect(frame(0.1)).toMatchObject({
      received: 1,
      onTime: 1,
      moving: [{ seq: 2, overdue: false }],
    })
    expect(frame(0.14).moving[0].overdue).toBe(false)
    expect(frame(0.140001).moving[0].overdue).toBe(true)
    expect(frame(0.141)).toMatchObject({ received: 2, onTime: 1, moving: [] })
  })
  it('follows one matched alarm through the drop with both arrivals inside the clip', () => {
    const trials = recording('drop').trials.filter((t) => t.repetition === 1)
    const clip = alarmClip(trials, [12, 12, 4, 4, 12, 12])!
    expect(clip.seq).toBe(103)
    for (const trial of trials) {
      const alarms = flowOf(trial, 0).alarms
      const frame = (t: number) => alarmFrame(alarms, t, 100, clip.seq)
      expect(frame(clip.bounds[0])).toMatchObject({ received: 0, moving: [] })
      expect(frame(2.2).received).toBe(trial.policy === 'fifo' ? 0 : 1)
      expect(frame(clip.bounds[1]).last?.seq).toBe(103)
    }
    expect(alarmClip(trials, [12, 12])).toBeUndefined()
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
