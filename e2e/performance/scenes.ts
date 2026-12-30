import { expect, type Page } from '@playwright/test'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Reply, Snapshot, StoryEvent } from '../../src/sim/protocol'

export const scenes = ['orbit', 'coast', 'flood', 'city', 'deluge', 'revolt'] as const
export type Scene = typeof scenes[number]

const seekTicks = { city: 16_800, deluge: 10_950, revolt: 17_170 } as const
type Episode = {
  event: StoryEvent
  receivedAtMs: number
  impact: boolean
  closedBridge?: Pick<NonNullable<Snapshot['links']>[number], 'from' | 'to'> & { cellId: number }
}

declare global {
  interface Window {
    perfWorld: {
      worker?: Worker
      sessionId?: number
      seed?: string
      latest?: Snapshot
      finished: boolean
      episodes: Map<string, Episode>
      errors: string[]
    }
  }
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const aru = (page: Page) => page.getByRole('group', { name: 'Племена' }).getByRole('button', { name: 'Ару', exact: true })

async function installWorldProbe(page: Page, seek: boolean) {
  if (seek) {
    await page.route(/\/assets\/world\.worker-[\w-]+\.js$/, async route => {
      const response = await route.fetch()
      if (!response.ok()) {
        await route.fulfill({ response })
        return
      }
      // A single offset advances the real runtime during setup. Its clock then runs in real time.
      const clock = `
        (() => {
          const now = performance.now.bind(performance);
          let offset = 0;
          Object.defineProperty(performance, 'now', { value: () => now() + offset });
          self.addEventListener('message', function seek(event) {
            if (event.data?.type !== 'performance-e2e-seek') return;
            event.stopImmediatePropagation();
            offset = event.data.offsetMs;
            self.removeEventListener('message', seek);
          });
        })();
      `
      await route.fulfill({ response, body: clock + await response.text() })
    })
  }
  await page.addInitScript(() => {
    const probe: Window['perfWorld'] = { finished: false, episodes: new Map(), errors: [] }
    window.perfWorld = probe
    window.Worker = new Proxy(Worker, {
      construct(Worker, args) {
        const worker = new Worker(...args as [string | URL, WorkerOptions?])
        if (!/world\.worker/.test(String(args[0]))) return worker
        worker.addEventListener('error', event => probe.errors.push(event.message))
        worker.addEventListener('messageerror', () => probe.errors.push('Worker messageerror'))
        worker.addEventListener('message', ({ data, isTrusted }: MessageEvent<Reply>) => {
          if (!isTrusted) return
          if (data.type === 'ready') {
            probe.worker = worker
            probe.sessionId = data.sessionId
            probe.seed = data.map.seed
            probe.finished = false
            probe.episodes.clear()
          }
          if (data.type === 'error') probe.errors.push(data.message)
          if (data.type === 'save' && data.save.kind === 'warning') probe.errors.push(data.save.message)
          if (worker !== probe.worker || data.sessionId !== probe.sessionId || !('snapshot' in data)) return
          const { snapshot } = data
          probe.latest = snapshot
          probe.finished = data.type === 'finished'
          for (const event of snapshot.events) {
            if (probe.episodes.has(event.id)) continue
            const bridge = event.kind === 'automation-check' ? snapshot.links?.find(link =>
              link.mode === 'bridge' && link.closed && link.span[Math.floor(link.span.length / 2)] === event.cellId)
              : undefined
            probe.episodes.set(event.id, {
              event,
              receivedAtMs: performance.now(),
              impact: event.kind === 'flood' && !!snapshot.crises?.some(crisis =>
                crisis.kind === 'flood' && crisis.phase === 'impact' && crisis.tribeId === 'aru'
                && crisis.impactId === event.id && crisis.cellId === event.cellId),
              closedBridge: bridge && { from: bridge.from, to: bridge.to, cellId: event.cellId },
            })
          }
        })
        return worker
      },
    })
  })
}

async function waitForTick(page: Page, tick: number, timeout = 45_000) {
  await page.waitForFunction(tick => (window.perfWorld.latest?.tick ?? -1) >= tick, tick, { polling: 100, timeout })
}

export async function prepareScene(page: Page, scene: Scene) {
  const flood = scene === 'flood'
  const seed = scene === 'revolt' ? '9' : 'eyra'
  const seek = scene in seekTicks ? seekTicks[scene as keyof typeof seekTicks] : undefined
  await installWorldProbe(page, seek !== undefined)
  await page.goto(flood ? './?scene=eyra&stock=80' : './?seed=' + seed)
  await page.bringToFront()
  await page.locator('canvas').waitFor({ state: 'visible', timeout: 30_000 })
  await expect(button(page, 'Пуск')).toBeEnabled({ timeout: 30_000 })
  await waitForTick(page, flood ? 7_200 : 0)
  expect(await checkpoint(page)).toMatchObject({ seed, tick: flood ? 7_200 : 0 })

  await sleep(flood ? 3_500 : 2_200)
  if (flood) {
    await expect(page.getByRole('timer')).toHaveText('12:00')
    expect(await checkpoint(page)).toMatchObject({ neyaFood: 80 })
    await button(page, 'Пуск').click()
  } else if (seek !== undefined) {
    await button(page, 'Пуск').click()
    await waitForTick(page, 1)
    await page.evaluate(tick => {
      window.perfWorld.worker!.postMessage({ type: 'performance-e2e-seek', offsetMs: tick * 100 })
    }, seek)
    await waitForTick(page, seek)
    if (scene !== 'revolt') await aru(page).click()
    await sleep(20_000)
  } else {
    await aru(page).click()
    await sleep(2_800)
    await button(page, 'На орбиту').click()
    await sleep(17_200)
  }
}

export async function checkpoint(page: Page) {
  return page.evaluate(() => {
    const { latest, seed, finished } = window.perfWorld
    const aruSociety = latest?.communities.find(group => group.tribeId === 'aru' && group.population > 0)?.society
    return {
      seed,
      tick: latest?.tick,
      clock: document.querySelector('[role=timer]')?.textContent,
      finished,
      neyaFood: latest?.communities.find(group => group.tribeId === 'neya')?.food,
      aruCity: aruSociety?.buildings.includes('city') && !aruSociety.mergedInto ? aruSociety.home : null,
      bridges: latest?.links?.filter(link => link.mode === 'bridge').length,
      uprising: latest?.automation?.uprising,
    }
  })
}

export async function waitForSample(page: Page, scene: Scene) {
  // 119 real seconds at 2×, matching the B reference minute around the flood.
  if (scene === 'flood') await waitForTick(page, 9_580, 150_000)
}

export async function waitForProfile(page: Page, scene: Scene) {
  if (scene === 'flood') await waitForTick(page, 10_150, 175_000)
  if (scene === 'deluge') await waitForTick(page, 11_410)
  if (scene === 'revolt') await waitForTick(page, 17_385)
}

export async function cameraRoute(page: Page, scene: Scene, durationMs: number, offsetMs = 0) {
  const start = performance.now() - offsetMs
  const until = (ms: number) => sleep(Math.max(0, start + ms - performance.now()))
  const end = offsetMs + durationMs
  if (scene === 'orbit') {
    for (const from of [10_000, 30_000]) {
      if (from >= end) break
      await until(from)
      await page.mouse.move(922, 404)
      await page.mouse.down()
      try {
        const steps = Math.floor(Math.min(20_000, end - from) * 600 / 20_000)
        for (let i = 1; i <= steps; i++) {
          await until(from + i * 20_000 / 600)
          await page.mouse.move(922 - 405 * i / 600, 404)
        }
      } finally {
        await page.mouse.up()
      }
    }
  }
  if (scene === 'coast') {
    for (const from of [0, 20_000, 40_000]) {
      if (from >= end) break
      await until(from)
      await aru(page).click()
      if (from + 15_000 >= end) break
      await until(from + 15_000)
      await button(page, 'На орбиту').click()
    }
  }
}

export async function readWorld(page: Page) {
  return page.evaluate(() => ({
    episodes: Array.from(window.perfWorld.episodes.values()),
    workerErrors: window.perfWorld.errors,
    finished: window.perfWorld.finished,
  }))
}

export async function finishScene(page: Page, scene: Scene) {
  if (scene === 'flood') {
    await waitForTick(page, 10_800, 12_000)
    await expect(page.getByRole('timer')).toHaveText('18:00')
  }
  return readWorld(page)
}
