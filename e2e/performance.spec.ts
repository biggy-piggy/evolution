import { chromium, expect, test, type Browser, type Page } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { arch, cpus, platform, release } from 'node:os'
import {
  beginSample, browserEnvironment, displayProfile, prepareMeasurement, profileMs, readSample, sampleMs,
} from './performance/frames'
import { frameMetrics, minFps } from './performance/metrics'
import {
  cameraRoute, checkpoint, finishScene, prepareScene, readWorld, scenes, waitForProfile, waitForSample, type Scene,
} from './performance/scenes'

const contextOptions = { viewport: { width: 1440, height: 810 }, deviceScaleFactor: 2 }

const chromeOptions = { channel: 'chrome', headless: false }
const launchOptions = { args: [] }

test.use({
  ...contextOptions,
  ...chromeOptions,
  launchOptions,
  screenshot: 'off',
  video: 'off',
  trace: 'off',
})

function monitorErrors(page: Page) {
  const errors: { at: string; source: string; message: string }[] = []
  const record = (source: string, message: string) => errors.push({ at: new Date().toISOString(), source, message })
  page.on('pageerror', error => record('page', String(error)))
  page.on('console', message => {
    if (message.type() === 'error') record('console', message.text())
  })
  page.on('requestfailed', request => record('request', `${request.url()} ${request.failure()?.errorText}`))
  page.on('response', response => {
    if (response.status() >= 400) record('http', `${response.status()} ${response.url()}`)
  })
  page.on('crash', () => record('page', 'Crashed'))
  return errors
}

type Evidence = Awaited<ReturnType<typeof readWorld>>
type Checkpoint = Awaited<ReturnType<typeof checkpoint>>

function verifyWorld(scene: Scene, data: Evidence, before: Checkpoint, after: Checkpoint, timestamps: number[]) {
  const inSample = data.episodes.filter(({ receivedAtMs }) =>
    receivedAtMs >= timestamps[0] && receivedAtMs <= timestamps.at(-1)!)
  const events = data.episodes.map(({ event }) => event)
  if (scene === 'flood') {
    const crossing = events.find(event => event.kind === 'crossing' && event.tick === 7_500)
    const flood = inSample.find(({ event }) => event.kind === 'flood' && event.tick === 10_200)?.event
    const exchange = events.find(event => event.kind === 'exchange' && event.participants.includes('aru'))
    const rescue = inSample.find(({ event }) => event.kind === 'rescue' && event.participants.includes('aru'))?.event
    expect.soft(crossing, 'Открытие перешейка').toBeDefined()
    expect.soft(flood, 'Возвращение воды на тот же перешеек внутри минуты').toMatchObject({
      cellId: crossing?.cellId, participants: [], causeIds: expect.arrayContaining([crossing?.id]),
    })
    expect.soft(exchange, 'Обмен Ару и Нэя').toBeDefined()
    expect.soft(rescue?.causeIds, 'Спасение в результате обмена и подъёма воды').toEqual(
      expect.arrayContaining([exchange?.id, flood?.id]),
    )
    expect.soft(data.finished, 'Финальный пакет Переправы').toBe(true)
  }
  if (scene === 'city') {
    expect.soft(before.aruCity, 'Город Ару до замера').not.toBeNull()
    expect.soft(before.bridges ?? 0, 'Мосты до замера').toBeGreaterThan(0)
  }
  if (scene === 'deluge') {
    const hit = inSample.find(({ event, impact }) => impact && event.participants.includes('aru'))?.event
    expect.soft(hit, 'Воздействие паводка на Ару внутри минуты').toMatchObject({ tick: 11_450, cellId: 5_101 })
    for (const kind of ['recovery', 'restored']) {
      const followup = hit && inSample.find(({ event }) =>
        event.kind === kind && event.tick > hit.tick && event.cellId === hit.cellId
        && event.participants.includes('aru') && event.causeIds.includes(hit.id))
      expect.soft(followup, `Этап ${kind} связан с тем же паводком и местом`).toBeDefined()
    }
  }
  if (scene === 'revolt') {
    const blockade = inSample.find(({ event, closedBridge }) =>
      event.tick === 17_400 && event.kind === 'automation-check' && closedBridge?.cellId === event.cellId)?.event
    const response = inSample.find(({ event }) => event.tick === 17_700 && event.kind === 'automation-response')?.event
    expect.soft(blockade, 'Закрытый мост на участке события блокады').toBeDefined()
    expect.soft(response, 'Ответ на блокаду').toMatchObject({
      cellId: blockade?.cellId, causeIds: expect.arrayContaining([blockade?.id]),
    })
    expect.soft(after.uprising).toBe(true)
  }
  if (scene === 'city' || scene === 'deluge' || scene === 'revolt') {
    const elapsedTicks = (after.tick ?? 0) - (before.tick ?? 0)
    expect.soft(Math.abs(elapsedTicks - 600), 'Минута симуляции на скорости 1×').toBeLessThanOrEqual(3)
  }
}

test('E2 frame metrics respect the microsecond threshold', () => {
  for (const units of [1_000, 1_000_000]) {
    const timestamps = (hz: number, intervals: number, start: number) => Array.from(
      { length: intervals + 1 },
      (_, i) => {
        const timestamp = start + i * (units / hz)
        return units === 1_000_000 ? Math.round(timestamp) : timestamp
      },
    )
    for (const start of [0, 0.0005, 0.1, 20_000.143, 1_234_567.89, 386_720_859]) {
      for (const hz of [30, 59, 59.99, 60, 120]) {
        const intervals = units === 1_000 ? 3_600 : hz === 120 ? 836 : 418
        const metrics = frameMetrics(timestamps(hz, intervals, start), units)!
        const label = `${hz} Hz, ${units} units/sec, start ${start}`
        expect(metrics.averageAtLeast60, label).toBe(hz >= minFps)
        if (hz >= minFps) {
          expect(metrics.windows5s.length, label).toBeGreaterThan(0)
          for (const window of metrics.windows5s) expect(window.frames, label).toBe(hz * 5)
        }
      }
      for (const intervals of units === 1_000 ? [3_600] : [418, 420]) {
        // Set the last frame to the rounded-up limit plus exactly one measurable microsecond.
        const frames = timestamps(60, intervals, start)
        const extraUs = Math.ceil(intervals * 1_000_000 / 60) + 1
        frames[intervals] = frames[0] + extraUs * units / 1_000_000
        expect(frameMetrics(frames, units)?.averageAtLeast60).toBe(false)
      }
    }
  }
})

test.describe('E2 performance', () => {
  test.skip(process.env.FULL_PERF !== '1', 'Run explicitly with FULL_PERF=1 on the control machine')
  test.describe.configure({ mode: 'default', retries: 0, timeout: 480_000 })

  for (const scene of scenes) {
    test(scene, async ({ page, browser, baseURL }, testInfo) => {
      const file = testInfo.outputPath(`performance-${scene}.json`)
      const errors = monitorErrors(page)
      const failures: { phase: string; message: string }[] = []
      const host = {
        timestamp: new Date().toISOString(), platform: platform(), release: release(), arch: arch(),
        cpu: cpus()[0]?.model, node: process.version, chrome: browser.version(),
        powerMode: process.env.PERF_POWER_MODE ?? null,
      }
      let environment: Awaited<ReturnType<typeof browserEnvironment>> | undefined
      let sample: Awaited<ReturnType<typeof readSample>> | undefined
      let metrics: ReturnType<typeof frameMetrics> = null
      let before: Checkpoint | undefined
      let after: Checkpoint | undefined
      let world: Evidence | undefined
      let profile: Awaited<ReturnType<typeof displayProfile>> | undefined
      let profileBefore: Checkpoint | undefined
      let profileAfter: Checkpoint | undefined
      let profileWorld: Evidence | undefined
      let profileErrors: ReturnType<typeof monitorErrors> = []

      try {
        expect(process.env.PLAYTEST_URL, 'Set PLAYTEST_URL to a built preview').toBeTruthy()
        await prepareMeasurement(page)
        await prepareScene(page, scene)
        environment = await browserEnvironment(page)
        expect(environment.visibility).toBe('visible')
        expect(environment.focused, 'Chrome foreground window').toBe(true)
        expect(environment.viewport).toEqual([1440, 810])
        expect(environment.dpr).toBe(2)
        expect(environment.renderer, 'Unmasked WebGL2 renderer').toBeTruthy()
        expect(environment.renderer).not.toMatch(/swiftshader|llvmpipe|softpipe|software|basic render/i)
        await waitForSample(page, scene)
        before = await checkpoint(page)
        await beginSample(page)
        const [captured] = await Promise.all([readSample(page), cameraRoute(page, scene, sampleMs)])
        sample = captured
        metrics = frameMetrics(sample.timestampsMs, 1_000, sampleMs / 1_000)
        after = await checkpoint(page)
        world = await finishScene(page, scene)
      } catch (error) {
        failures.push({ phase: 'sample', message: String(error) })
      } finally {
        await page.close()
      }

      if (sample) {
        // Tracing is browser-wide, so give the replay its own Chrome process and storage.
        let profileBrowser: Browser | undefined
        try {
          profileBrowser = await chromium.launch({ ...chromeOptions, ...launchOptions })
          const replay = await profileBrowser.newPage({ ...contextOptions, baseURL })
          profileErrors = monitorErrors(replay)
          const profileCdp = await prepareMeasurement(replay)
          await prepareScene(replay, scene)
          await waitForProfile(replay, scene)
          profileBefore = await checkpoint(replay)
          profile = await displayProfile(replay, profileCdp, () => cameraRoute(replay, scene, profileMs, scene === 'orbit' ? 10_000 : 0))
          profileAfter = await checkpoint(replay)
          profileWorld = await readWorld(replay)
        } catch (error) {
          failures.push({ phase: 'display profile', message: String(error) })
        } finally {
          await profileBrowser?.close()
        }
      }

      const displayed = profile?.primary?.metrics
      await writeFile(file, JSON.stringify({
        scene, host, environment, before, after, world, metrics, sample, errors, failures,
        display: { profile, before: profileBefore, after: profileAfter, world: profileWorld, errors: profileErrors },
      }, null, 2) + '\n')
      console.log(`[E2 ${scene}] ${file} ${JSON.stringify({
        raf: { averageFps: metrics?.averageFps, worst5s: metrics?.worst5s, p95Ms: metrics?.p95Ms, p99Ms: metrics?.p99Ms },
        display: { averageHz: displayed?.averageFps, worst5s: displayed?.worst5s, durationMs: displayed?.durationMs,
          dropped: profile?.dropped },
      })}`)

      expect.soft(failures).toEqual([])
      expect.soft(errors).toEqual([])
      expect.soft(profileErrors).toEqual([])
      expect.soft(world?.workerErrors).toEqual([])
      expect.soft(profileWorld?.workerErrors).toEqual([])
      expect.soft(sample?.foreground.every(point => point.visibility === 'visible' && point.focused),
        'Видимость и фокус в течение замера rAF').toBe(true)
      expect.soft(metrics?.durationMs ?? 0).toBeGreaterThanOrEqual(sampleMs)
      expect.soft(metrics?.averageAtLeast60, 'Средний FPS rAF').toBe(true)
      expect.soft(metrics?.worst5s?.fps ?? 0, 'FPS rAF в худшем пятисекундном окне').toBeGreaterThanOrEqual(minFps)
      expect.soft(profile?.dataLoss).toBe(false)
      expect.soft(profile?.foreground.every(point => point.visibility === 'visible' && point.focused),
        'Видимость и фокус в течение трассы CDP').toBe(true)
      expect.soft(displayed?.durationMs ?? 0, 'Длительность основного потока CDP').toBeGreaterThanOrEqual(5_000)
      expect.soft(displayed?.averageAtLeast60, 'Средний FPS CDP Display::FrameDisplayed').toBe(true)
      expect.soft(displayed?.worst5s?.fps ?? 0, 'FPS CDP в худшем пятисекундном окне').toBeGreaterThanOrEqual(minFps)
      if (world && before && after && sample) verifyWorld(scene, world, before, after, sample.timestampsMs)
    })
  }
})
