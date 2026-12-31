import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import type { Page } from '@playwright/test'
import type { Batch } from '../src/model'

async function curves(page: Page) {
  return page
    .locator('.chart path[stroke="currentColor"]')
    .evaluateAll((paths) => paths.map((path) => path.getAttribute('d')))
}

test('switching scenarios and tabs keeps a replay visible during slow loads', async ({ page }) => {
  await page.goto('/')
  const scenario = page.getByLabel('Scenario')
  await expect(scenario).toHaveValue('drop')
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect(page.locator('.timestamp b')).not.toHaveText('0.00')
  const delayReplay = async (name: string, change: () => Promise<unknown>) => {
    const url = '**/replays/' + name + '.json'
    const request = page.waitForRequest(url)
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route(
      url,
      async (route) => {
        await gate
        await route.continue()
      },
      { times: 1 },
    )
    try {
      await change()
      await request
      await expect(page.locator('.player')).toBeVisible()
      await expect(page.locator('.player')).toContainText('Play')
      await expect(page.locator('main')).toHaveAttribute('aria-busy', 'true')
      await expect(page.getByText('Loading replay…')).toHaveCount(0)
    } finally {
      release()
    }
  }
  await delayReplay('fjordlink', () => scenario.selectOption('fjordlink'))
  await expect(page.locator('.finding')).toContainText('of 1500')
  await expect(page.locator('.timestamp b')).toHaveText('0.00')
  await delayReplay('shared', () => page.getByRole('link', { name: 'Gateways' }).click())
  await expect(page.getByText('Watch the outage')).toBeVisible()
  await delayReplay('recovery', () => page.getByRole('link', { name: 'Worker recovery' }).click())
  await expect(page.locator('.events')).toBeVisible()
  await page.route('**/replays/*.json', (route) => route.abort())
  await page.getByRole('link', { name: 'Queue policies' }).click()
  await expect(scenario).toHaveValue('fjordlink')
  await scenario.selectOption('drop')
  await expect(page.locator('.finding')).toContainText('of 300')
})

test('trial selection, policies, thresholds and drag zoom stay synchronized', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByText('Local lab')).toHaveCount(0)
  const left = page.getByTestId('policy-0')
  await expect(left).toContainText('113 late')
  await expect(page.locator('.finding')).toContainText('300 vs. 186 of 300')
  await expect(page.locator('.chart')).toHaveCount(4)
  const first = await curves(page)
  await page.getByLabel('Trial', { exact: true }).selectOption({ index: 1 })
  await expect(page.locator('.finding')).toContainText('300 vs. 188 of 300')
  const next = await curves(page)
  expect(next).toHaveLength(4)
  next.forEach((path, i) => expect(path).not.toBe(first[i]))
  await page.getByLabel('Right policy').selectOption('drr')
  await expect(page.getByTestId('policy-1')).toContainText('13.67')
  await page.getByLabel('Alarm deadline in milliseconds').fill('1')
  await page.getByLabel('Alarm deadline in milliseconds').press('Enter')
  await expect(page.locator('.finding')).toContainText('0 vs. 0 of 300')
  const delayPlot = left.locator('.chart').first()
  await delayPlot.scrollIntoViewIfNeeded()
  const box = (await delayPlot.boundingBox())!
  const x = (fraction: number) => box.x + 34 + (box.width - 45) * fraction
  await page.mouse.move(x(0.36), box.y + 50)
  await page.mouse.down()
  await page.mouse.move(x(0.61), box.y + 50)
  await page.mouse.up()
  await expect(page.locator('.finding')).toContainText('of 100')
  await expect(page.getByRole('button', { name: /Reset zoom/ })).toContainText('2–4 s')
  for (const plot of await page.locator('.chart').all()) {
    await expect(plot).not.toContainText('6s')
    await expect(plot).toContainText('2s')
  }
  await page.getByRole('button', { name: /Reset zoom/ }).click()
  await page.getByLabel('Scenario').selectOption('fjordlink')
  await expect(page.locator('.finding')).toContainText('1500 vs. 764 of 1500')
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect(page.locator('.timestamp b')).not.toHaveText('0.00')
  await page.getByRole('button', { name: 'Pause' }).click()
  await page.getByLabel('Restart replay').click()
  await expect(page.locator('.timestamp b')).toHaveText('0.00')
})

test('zoom ends on the selected second and exports its comparison settings', async ({ page }) => {
  const time = page.getByLabel('Replay time')
  const right = page.getByTestId('policy-1')
  async function zoomToEnd(at: string) {
    await time.fill(at)
    await page.getByRole('button', { name: 'Zoom in' }).click()
    await time.press('End')
  }
  async function download() {
    await page.getByText('Run details and data').click()
    const ready = page.waitForEvent('download')
    await page.getByRole('button', { name: /Download selected/ }).click()
    return JSON.parse(await readFile(await (await ready).path(), 'utf8'))
  }
  await page.goto('/')
  await page.getByLabel('Increase deadline').click()
  await zoomToEnd('1.500')
  await expect(time).toHaveValue('2')
  await expect(page.locator('.status')).toContainText('Upload · 12 Mbps')
  await expect(right.locator('.diagram')).toContainText('Link · 12 Mbps')
  await expect(right.locator('.capacity')).toContainText('12 Mbps capacity')
  const queue = await download()
  expect(queue.view).toEqual({ alarm_deadline_ms: 110, start_s: 1, end_s: 2 })
  expect(queue.definition.alarm_deadline_ms).toBe(100)
  expect(queue.trials[0].raw.tcp_bytes_per_second).toHaveLength(6)

  await page.getByRole('link', { name: 'Gateways' }).click()
  await page.getByLabel('Gateway', { exact: true }).selectOption('0')
  await zoomToEnd('3.500')
  await expect(time).toHaveValue('4')
  await expect(page.locator('.status')).toContainText('Provider 12 Mbps')
  await expect(right.locator('.usage')).toContainText('TCP received · 3–4 s')
  await expect(right.locator('.capacity')).toContainText('12 Mbps capacity')
  const shared = await download()
  expect(shared.view).toEqual({
    alarm_deadline_ms: shared.definition.alarm_deadline_ms, start_s: 3, end_s: 4, gateway: 'A',
  })
  await page.getByRole('button', { name: /Reset zoom/ }).click()
  await time.fill('4')
  await expect(page.locator('.status')).toContainText('Provider 8 Mbps')
  await expect(right.locator('.usage')).toContainText('TCP received · 4–5 s')
})

test('zoom counts only alarms sent in the window and includes late arrivals at the end', async ({ page }) => {
  await page.goto('/')
  const time = page.getByLabel('Replay time')
  const fifo = page.getByTestId('policy-0').locator('.readout')
  const priority = page.getByTestId('policy-1').locator('.readout')
  await time.fill('2.500')
  await page.getByRole('button', { name: 'Zoom in' }).click()
  await expect(priority).toContainText('2–3 s')
  await expect(priority).toContainText('0 on time')
  await time.press('End')
  await expect(priority).toContainText('50 on time')
  await expect(fifo).toContainText('49 late')
  await expect(page.getByTestId('policy-0').locator('.interval')).toContainText('49 late · 1 lost')
  await time.press('Home')
  await expect(fifo).toContainText('0 late')
})

test('each controller follows its own outage even after swapping policies', async ({ page }) => {
  await page.goto('/#gateways')
  await page.getByLabel('Left policy').selectOption('equal_shares')
  const left = page.getByTestId('policy-0').locator('.readout')
  const right = page.getByTestId('policy-1').locator('.readout')
  // The recorded controllers stopped at 5.016379 and 5.014904 seconds.
  await page.getByLabel('Replay time').fill('5.015')
  await expect(left).toContainText('Controller online')
  await expect(right).toContainText('Controller offline')
  await page.getByLabel('Swap policies').click()
  await expect(left).toContainText('Controller offline')
  await expect(right).toContainText('Controller online')
  await page.getByLabel('Replay time').fill('6.100')
  await expect(left).toContainText('Controller restarted')
})

test('a shared batch with one policy shows and exports one trial', async ({ page }) => {
  await page.route('**/replays/shared.json', async (route) => {
    const response = await route.fetch()
    const data: Batch = await response.json()
    data.definition.allocation_policies = ['fixed_caps']
    data.trials = data.trials.filter((t) => t.policy === 'fixed_caps')
    await route.fulfill({ response, json: data })
  })
  await page.goto('/#gateways')
  await expect(page.getByLabel('Left policy')).toBeDisabled()
  await expect(page.locator('.policy')).toHaveCount(1)
  await expect(page.getByLabel('Swap policies')).toHaveCount(0)
  await expect(page.getByText('Watch the outage')).toHaveCount(0)
  await expect(page.locator('.finding')).toContainText('415 of 600 alarms')
  await page.getByText('Run details and data').click()
  const ready = page.waitForEvent('download')
  await page.getByRole('button', { name: /Download selected/ }).click()
  const result = JSON.parse(await readFile(await (await ready).path(), 'utf8'))
  expect(result.trials).toHaveLength(1)
})

test('slow motion follows the same alarm across both policies and the delay plots', async ({
  page,
}) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Follow alarm #103' }).click()
  await page.getByRole('button', { name: 'Pause' }).click()
  const slider = page.getByLabel('Replay time')
  const left = page.getByTestId('policy-0')
  const right = page.getByTestId('policy-1')
  await slider.fill('2.120')
  await expect(left.locator('.readout')).toContainText('In transit')
  await expect(right.locator('.readout')).toContainText('On time · 12.4 ms')
  const alarm = left.locator('.scene g:has(> .bang)')
  const position = await alarm.getAttribute('transform')
  await slider.fill('2.200')
  await expect(alarm).not.toHaveAttribute('transform', position!)
  await expect(left.locator('.readout')).toContainText('Overdue')
  await expect(left.locator('.plot-head').first()).toContainText('242.2 ms')
  await slider.press('End')
  await expect(left.locator('.readout')).toContainText('Late · 242.2 ms')
  await page.getByRole('button', { name: 'Back to full replay' }).click()
  await expect(slider).toHaveValue('0')
  await slider.press('End')
  await expect(left.locator('.readout')).toContainText('186 on time')
  await expect(right.locator('.readout')).toContainText('300 on time')
})

test('shows measured fallback, both gateways and a single accepted result', async ({ page }) => {
  await page.goto('/#gateways')
  await expect(page.getByTestId('policy-1')).toContainText('Fallback')
  const fixed = page.getByTestId('policy-0').locator('.scene')
  const adaptive = page.getByTestId('policy-1').locator('.scene')
  await expect(fixed).toContainText('Over capacity')
  await expect(adaptive).toContainText('Controller offline')
  await expect(adaptive).toContainText('Fallback A')
  await expect(adaptive).toContainText('Fallback B')
  await page.getByRole('button', { name: 'Watch the outage' }).click()
  await page.getByRole('button', { name: 'Pause' }).click()
  await page.getByLabel('Replay time').fill('5.100')
  await expect(adaptive).toContainText('Existing grants')
  await page.getByLabel('Replay time').fill('6.700')
  await expect(adaptive).toContainText('Controller · grants')
  await expect(adaptive).toContainText('Limits · 8 Mbps')
  await expect(fixed).not.toContainText('Controller')
  for (const chart of await page.locator('.chart[aria-label$="TCP goodput"]').all()) {
    const ticks = (await chart.locator('text').allTextContents())
      .map(Number)
      .filter(Number.isFinite)
    expect(Math.max(...ticks)).toBeLessThanOrEqual(15)
    expect(Math.max(...ticks)).toBeGreaterThanOrEqual(10)
  }
  await page.getByLabel('Gateway', { exact: true }).selectOption('0')
  await expect(page.getByTestId('policy-1')).toContainText('2.918')
  await page.getByRole('link', { name: 'Worker recovery' }).click()
  await page.getByRole('button', { name: /late result/ }).click()
  await expect(page.locator('[aria-current=step]')).toContainText('rejected')
  await expect(page.locator('.controls')).toContainText('1 trial · 2 attempts · 1 accepted result')
})

test('recovery shows the handoff and blocks a stale write without changing the result', async ({
  page,
}) => {
  await page.goto('/#recovery')
  const time = page.getByLabel('Replay time')
  const scene = page.getByRole('group', { name: 'Trial ownership and stored results' })
  const record = scene.locator('.store')
  const step = page.locator('[aria-current=step]')
  const guided = page.getByLabel('Slow down key events')
  await expect(guided).toBeChecked()
  await expect(record).toContainText('0 results')
  await expect(scene.locator('.worker-b')).toContainText('Waiting')
  await time.fill('1.500')
  await expect(scene.locator('.worker-a')).toContainText('Paused')
  await time.fill('3.122')
  await expect(scene).toContainText('Reassigning')
  await expect(step).toContainText('expired lease')
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect(scene).toContainText('B owns trial')
  await expect(record).toContainText('0 results')
  await time.fill('7.683')
  await expect(scene.locator('.worker-b')).toContainText('Accepted')
  await expect(record).toContainText('1 result')
  await time.press('End')
  await expect(scene.locator('.worker-a')).toContainText('Rejected')
  await expect(record).toContainText('1 result')
  await guided.uncheck()
  await page.getByRole('button', { name: /Worker B takes over/ }).click()
  await expect(time).toHaveValue('3.123')
  await expect(record).toContainText('0 results')
  await expect(scene.locator('.worker-b')).toContainText('Running')
  await page.getByRole('button', { name: 'Restart replay' }).click()
  await expect(time).toHaveValue('0')
  await expect(scene.locator('.worker-a')).toContainText('Claimed')
})

test('each queue and gateway stream advances one dash per MB received', async ({ page }) => {
  const time = page.getByLabel('Replay time')
  const right = page.getByTestId('policy-1')
  const streams = right.locator('.diagram path[stroke-dashoffset]')
  async function distances(at: number) {
    await time.fill(String(at))
    return streams.evaluateAll((paths) =>
      paths.map((path) => {
        const [dash, gap] = path.getAttribute('stroke-dasharray')!.split(' ').map(Number)
        return -Number(path.getAttribute('stroke-dashoffset')) / (dash + gap)
      }),
    )
  }
  for (const name of ['drop', 'shared']) {
    await page.goto(name === 'drop' ? '/#queues' : '/#gateways')
    await expect(streams).toHaveCount(name === 'drop' ? 1 : 2)
    const batch: Batch = await (await page.request.get('/replays/' + name + '.json')).json()
    const policy = await page.getByLabel('Right policy').inputValue()
    const { raw } = batch.trials.find((t) => t.repetition === 1 && t.policy === policy)!
    const flows = raw.gateways ?? [raw]
    const start = await distances(1)
    const boundary = await distances(2)
    const after = await distances(2.5)
    expect(after).toHaveLength(flows.length)
    flows.forEach((flow, i) => {
      const bytes = flow.tcp_bytes_per_second!
      expect(boundary[i] - start[i]).toBeCloseTo(bytes[1] / 1e6, 6)
      expect(after[i] - boundary[i]).toBeCloseTo(bytes[2] / 2e6, 6)
    })
    expect(await distances(1)).toEqual(start)
  }
})

test('queue blocks stay aligned with upload speed as their gaps narrow', async ({ page }) => {
  await page.goto('/')
  const time = page.getByLabel('Replay time')
  const right = page.getByTestId('policy-1')
  async function frame(at: number) {
    await time.fill(String(at))
    return right.locator('.diagram').evaluate((svg) => {
      const tile = svg.querySelectorAll<SVGRectElement>('.packet')[2]
      const width = tile.width.baseVal.value
      const stream = svg.querySelector('path[stroke-dashoffset]')!
      const distance = -Number(stream.getAttribute('stroke-dashoffset'))
      return { width, center: tile.x.baseVal.value + width / 2, distance }
    })
  }
  const before = await frame(1.5)
  const after = await frame(2.5)
  expect(after.width).toBeGreaterThan(before.width)
  for (const [start, end] of [[before, await frame(1.55)], [after, await frame(2.55)]]) {
    expect(end.center - start.center).toBeCloseTo(end.distance - start.distance, 4)
  }
  expect(await frame(1.5)).toEqual(before)
})

test('gateway meters follow the same clock as the charts', async ({ page }) => {
  await page.goto('/')
  const time = page.getByLabel('Replay time')
  const right = page.getByTestId('policy-1')
  await page.getByRole('link', { name: 'Gateways' }).click()
  await expect(right.locator('.usage')).toContainText('4.33 / 8 Mbps')
  await expect(right.locator('.readout')).toContainText('Limits · 2 Mbps')
  await expect(right.locator('.diagram .offline circle')).toHaveCount(0)
  await time.fill('2.000')
  await expect(right.locator('.usage')).toContainText('TCP received · 2–3 s')
  await expect(right.locator('.arrow-label')).toHaveCount(2)
  const meter = await right.locator('.meter').getAttribute('aria-label')
  await page.getByLabel('Gateway', { exact: true }).selectOption('0')
  await expect(right.locator('.meter')).toHaveAttribute('aria-label', meter!)
})

test('portable HTML plays all three views offline', async ({ page, context }) => {
  await context.setOffline(true)
  await page.goto(pathToFileURL('dist/UplinkLab.html').href)
  await expect(page.locator('.finding')).toContainText('300 vs. 186 of 300')
  await page.getByLabel('Scenario').selectOption('fjordlink')
  await expect(page.locator('.finding')).toContainText('of 1500')
  await page.getByRole('link', { name: 'Gateways' }).click()
  await expect(page.getByTestId('policy-1')).toContainText('Fallback')
  await page.getByRole('link', { name: 'Worker recovery' }).click()
  await expect(page.locator('.controls')).toContainText('1 accepted result')
  await page.getByLabel('Replay time').press('End')
  await expect(page.locator('.handoff .store')).toContainText('1 result')
})

test('mobile replays fit the viewport', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  for (const route of ['queues', 'gateways', 'recovery']) {
    await page.goto('/#' + route)
    await expect(page.locator('.player')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  }
})

test('local editor submits an embedded definition and opens accepted results', async ({ page }) => {
  const data = await (await page.request.get('/replays/drop.json')).json()
  let submitted = ''
  const trials = data.trials.map(({ id, raw, ...trial }: (typeof data.trials)[number]) => ({
    id,
    trial,
    state: 'completed',
  }))
  if (process.env.UPLINK_LIVE) {
    test.setTimeout(90000)
    await page.goto('http://127.0.0.1:4182/#lab')
    const editor = page.getByLabel('Experiment YAML')
    await expect(editor).toHaveValue(/rates_kbit_s/)
    const yaml = (await editor.inputValue())
      .replace('repetitions: 2', 'repetitions: 1')
      .replace('stage_seconds: 2', 'stage_seconds: 1')
    await editor.fill(yaml)
    await page.getByRole('button', { name: 'Submit' }).click()
    await expect(page.locator('.jobs')).toContainText('trials complete', { timeout: 15000 })
    await expect(page.locator('.jobs')).toContainText('3 / 3 trials complete', { timeout: 65000 })
    await expect(page.locator('.finding')).toContainText('of 150')
    await page.getByText('Run details and data').click()
    await expect(page.locator('.details')).toContainText('browser-check')
    return
  }
  await page.route('**/api/experiments**', async (route) => {
    const req = route.request()
    if (req.method() === 'POST') {
      submitted = req.postData()!
      expect(req.headers()['idempotency-key']).toBeTruthy()
      await route.fulfill({ json: { id: 'example' } })
    } else if (req.url().endsWith('/results')) {
      await route.fulfill({
        json: data.trials.map(({ id, raw }: (typeof data.trials)[number]) => ({
          trial: id,
          evidence: { raw: JSON.stringify(raw) },
        })),
      })
    } else await route.fulfill({ json: { id: 'example', definition: data.definition, trials } })
  })
  await page.goto('http://127.0.0.1:4182/#lab')
  await page.getByRole('button', { name: 'Submit' }).click()
  await expect(page.locator('.finding')).toContainText('300 vs. 186 of 300')
  expect(submitted).toContain('rates_kbit_s')
})
