import { expect, test, type Page } from '@playwright/test'
import { startNewWorld } from './newWorld'
import type { Reply, Snapshot } from '../src/sim/protocol'

type Stock = 80 | 10
type ReadyReply = Extract<Reply, { type: 'ready' }>
type SnapshotReply = Extract<Reply, { type: 'snapshot' | 'finished' }>

declare global {
  interface Window {
    crossingProbe: {
      worker?: Worker
      ready?: ReadyReply
      running?: { reply: SnapshotReply; receivedAt: number }
      finished?: SnapshotReply
    }
  }
}

test.use({ viewport: { width: 960, height: 540 } })

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.addInitScript(() => {
    const probe: Window['crossingProbe'] = {}
    window.crossingProbe = probe
    window.Worker = new Proxy(window.Worker, {
      construct(Worker, args) {
        const worker = new Worker(...args as [string | URL, WorkerOptions?])
        worker.addEventListener('message', ({ data, isTrusted }: MessageEvent<Reply>) => {
          if (!isTrusted) return
          if (data.type === 'ready') {
            probe.worker = worker
            probe.ready = data
            probe.running = undefined
            probe.finished = undefined
          }
          if (worker !== probe.worker || data.sessionId !== probe.ready?.sessionId) return
          if (data.type === 'snapshot') {
            probe.running = { reply: data, receivedAt: performance.now() }
          }
          if (data.type === 'finished') probe.finished = data
        })
        return worker
      },
    })
  })
})

const timer = (page: Page) => page.getByRole('timer')
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

async function openCrossing(page: Page, stock: Stock) {
  await page.goto(`./?scene=eyra&stock=${stock}`)
  await expect(timer(page)).toContainText('12:00')
  await expect(button(page, 'Пуск')).toBeEnabled()
}

async function shownTime(page: Page) {
  const text = await timer(page).innerText()
  const match = text.match(/\b\d{2}:\d{2}\b/)
  expect(match, 'Таймер показывает время в формате ММ:СС').not.toBeNull()
  return match![0]
}

async function expectFrozen(page: Page, time: string) {
  // An unchanged timer must stay unchanged across at least one full real second.
  await expect.poll(() => shownTime(page)).toBe(time)
  await page.waitForTimeout(1_200)
  expect(await shownTime(page)).toBe(time)
}

async function expectRate(page: Page, stepsPerSecond: number) {
  const sample = await page.evaluate(() => performance.now())
  const first = await page.waitForFunction(since => {
    const running = window.crossingProbe.running
    if (running && running.receivedAt > since) {
      return { tick: running.reply.snapshot.tick, time: running.receivedAt }
    }
  }, sample, { polling: 50, timeout: 5_000 })
  const start = await first.jsonValue()
  if (!start) throw new Error('Worker не отправил первый снимок')

  const last = await page.waitForFunction(minTick => {
    const running = window.crossingProbe.running
    if (running && running.reply.snapshot.tick >= minTick) {
      return { tick: running.reply.snapshot.tick, time: running.receivedAt }
    }
  }, start.tick + 30, { polling: 50, timeout: 7_000 })
  const end = await last.jsonValue()
  if (!end) throw new Error('Worker не отправил второй снимок')

  // Allow for uneven delivery in headless CI while keeping the speed ranges disjoint.
  const rate = 1_000 * (end.tick - start.tick) / (end.time - start.time)
  expect(rate, `Номинальная скорость ${stepsPerSecond} шагов/с`).toBeGreaterThan(stepsPerSecond * 0.7)
  expect(rate, `Номинальная скорость ${stepsPerSecond} шагов/с`).toBeLessThan(stepsPerSecond * 1.4)
}

function opening(page: Page) {
  return page.evaluate(() => {
    const ready = window.crossingProbe.ready
    if (!ready) return null
    return {
      sessionId: ready.sessionId,
      tick: ready.snapshot.tick,
      food: ready.snapshot.communities.find(community => community.tribeId === 'neya')?.food,
      seed: ready.map.seed,
      starts: ready.map.starts,
    }
  })
}

async function setHidden(page: Page, hidden: boolean) {
  // Headless tabs do not reliably emit visibility changes on a tab switch.
  await page.evaluate(hidden => {
    Object.defineProperties(document, {
      hidden: { configurable: true, get: () => hidden },
      visibilityState: { configurable: true, get: () => hidden ? 'hidden' : 'visible' },
    })
    document.dispatchEvent(new Event('visibilitychange'))
  }, hidden)
}

test('B3: Переправа стартует с паузы и продолжает ход после ручной паузы', async ({ page }) => {
  test.setTimeout(45_000)
  const progressTimeout = 15_000
  await openCrossing(page, 80)
  await expectFrozen(page, '12:00')

  await button(page, 'Пуск').click()
  await expect.poll(async () => {
    const [minutes, seconds] = (await shownTime(page)).split(':').map(Number)
    return minutes * 60 + seconds
  }, {
    timeout: progressTimeout,
    message: 'После первого пуска игровое время достигает 12:02',
  }).toBeGreaterThanOrEqual(12 * 60 + 2)
  await button(page, 'Пауза').click()
  await expect(button(page, 'Пуск')).toBeEnabled()
  const pausedAt = await shownTime(page)
  await expectFrozen(page, pausedAt)

  await button(page, 'Пуск').click()
  expect(await shownTime(page) >= pausedAt, 'Пуск сохраняет время до паузы').toBe(true)
  await expect.poll(async () => await shownTime(page) > pausedAt, {
    timeout: progressTimeout,
    message: 'После пуска таймер продолжает ход',
  }).toBe(true)
})

test('B1/B3: скорости меняют темп реальных шагов Worker в открытой Переправе', async ({ page }) => {
  await openCrossing(page, 80)
  await button(page, 'Пуск').click()
  await expectRate(page, 20)

  for (const [label, rate] of [['1×', 10], ['4×', 40], ['2×', 20]] as const) {
    await test.step(`Скорость ${label}`, async () => {
      await button(page, label).click()
      await expectRate(page, rate)
    })
  }
})

test('B1/B2/B3: повтор сохраняет условия, поздний снимок игнорируется, другой исход меняет запасы', async ({ page }) => {
  await openCrossing(page, 80)
  const first = await opening(page)
  expect(first).toMatchObject({ tick: 7_200, food: 80 })
  if (!first) throw new Error('Worker не прислал ready')

  await button(page, 'Пуск').click()
  await expect(timer(page)).toContainText(/12:0[2-9]/, { timeout: 15_000 })
  const oldSnapshot = await page.evaluate(() => window.crossingProbe.running?.reply)
  expect(oldSnapshot).toMatchObject({ type: 'snapshot', sessionId: first.sessionId })
  expect(oldSnapshot?.snapshot.tick).toBeGreaterThanOrEqual(7_220)

  await button(page, 'Сначала').click()
  await expect(timer(page)).toContainText('12:00')
  await expect(button(page, 'Пуск')).toBeEnabled()
  await expect.poll(async () => (await opening(page))?.sessionId).not.toBe(first.sessionId)
  const replay = await opening(page)
  expect(replay).toMatchObject({ tick: 7_200, food: 80, seed: first.seed, starts: first.starts })

  // Deliver an actual old reply to the current listener after the new session is ready.
  await page.evaluate(reply => {
    const worker = window.crossingProbe.worker
    if (!worker || !reply) throw new Error('Нет Worker или старого снимка')
    worker.dispatchEvent(new MessageEvent('message', { data: reply }))
  }, oldSnapshot)
  await expectFrozen(page, '12:00')

  await button(page, 'Другой исход').click()
  await expect.poll(() => opening(page)).toMatchObject({ tick: 7_200, food: 10, seed: first.seed, starts: first.starts })
  expect((await opening(page))?.sessionId).not.toBe(replay?.sessionId)
  await expect(timer(page)).toContainText('12:00')
  await expect(button(page, 'Пуск')).toBeEnabled()
})

async function controlWorkerClock(page: Page) {
  await page.route(/\/assets\/world\.worker-[\w-]+\.js$/, async route => {
    const response = await route.fetch()
    const code = await response.text()
    // Keep the built Worker and its real timers. Control only its monotonic clock.
    const clock = `
      (() => {
        let milliseconds = 0;
        Object.defineProperty(performance, 'now', { value: () => milliseconds });
        self.addEventListener('message', event => {
          if (event.data?.type !== 'crossing-e2e-clock') return;
          event.stopImmediatePropagation();
          milliseconds = Math.max(milliseconds, event.data.milliseconds);
        });
      })();
    `
    await route.fulfill({ response, body: clock + code })
  })
}

async function finishCrossing(page: Page, stock: Stock) {
  await expect(timer(page)).toHaveText('12:00', { timeout: 12_000 })
  await expect(button(page, 'Пуск')).toBeEnabled()
  const start = await opening(page)
  expect(start).toMatchObject({ tick: 7_200, food: stock })
  await button(page, 'Пуск').click()

  for (const [milliseconds, time] of [[15_000, '12:30'], [150_000, '17:00'], [180_000, '18:00']] as const) {
    await page.evaluate(milliseconds => {
      const worker = window.crossingProbe.worker
      if (!worker) throw new Error('Production Worker не подключён')
      worker.postMessage({ type: 'crossing-e2e-clock', milliseconds })
    }, milliseconds)
    await expect(timer(page)).toHaveText(time, { timeout: 12_000 })
  }

  await expect(page.getByRole('status').filter({ hasText: /^Переправа завершена$/ })).toBeVisible()
  await expect(button(page, 'Пуск')).toBeDisabled()
  const finished = await page.evaluate(() => window.crossingProbe.finished)
  if (!finished || !start) throw new Error('Нет начального или финального снимка Worker')
  expect(finished).toMatchObject({ type: 'finished', sessionId: start.sessionId, snapshot: { tick: 10_800 } })
  return { ...finished, starts: start.starts }
}

const outcomes = {
  80: {
    causeKind: 'exchange', causeTitle: 'Рыба за камень',
    outcomeKind: 'rescue', outcomeTitle: 'Спасение на воде', partner: 'neya',
    reason: /помощь после обмена/i, finalTitle: 'Нэя спасли Ару',
  },
  10: {
    causeKind: 'refusal', causeTitle: 'Запас на свои нужды',
    outcomeKind: 'detour', outcomeTitle: 'Путь к Сив', partner: 'siv',
    reason: /после отказа община идёт к Сив за водой и пищей/i, finalTitle: 'Ару добрались до Сив',
  },
} as const

async function expectOutcome(page: Page, snapshot: Snapshot, stock: Stock) {
  const expected = outcomes[stock]
  const cause = snapshot.events.find(event => event.kind === expected.causeKind && event.participants.includes('aru'))
  const outcome = snapshot.events.find(event => event.kind === expected.outcomeKind && event.participants.includes('aru'))
  expect(cause).toMatchObject({ title: expected.causeTitle, participants: ['aru', 'neya'] })
  expect(outcome).toMatchObject({ title: expected.outcomeTitle, participants: ['aru', expected.partner] })
  expect(outcome?.causeIds).toContain(cause?.id)
  expect(snapshot.events.at(-1)).toMatchObject({ kind: 'finished', title: expected.finalTitle, causeIds: [outcome?.id] })
  if (stock === 10) {
    const kinds = snapshot.events.map(event => event.kind)
    expect(kinds).not.toContain('exchange')
    expect(kinds).not.toContain('rescue')
  }

  await expect(page.getByRole('heading', { name: expected.finalTitle, exact: true })).toBeVisible()
  const chronicle = page.locator('details').filter({ has: page.locator('summary', { hasText: 'Хроника' }) })
  await chronicle.locator('summary').click()
  await chronicle.getByRole('button', { name: expected.outcomeTitle, exact: true }).click()
  const entry = page.getByRole('region', { name: expected.outcomeTitle, exact: true })
  await expect(entry).toContainText('Из хроники')
  await expect(entry).toContainText(expected.reason)
  await expect(entry.getByRole('group', { name: 'Предыдущие причины' })
    .getByRole('button', { name: expected.causeTitle, exact: true })).toBeVisible()
}

test('B2/B3: production Worker завершает оба исхода и воспроизводит каждый при повторе', async ({ page }) => {
  test.setTimeout(75_000)
  await controlWorkerClock(page)
  await openCrossing(page, 80)

  const richCell = await test.step('80 запасов: обмен, спасение и повтор', async () => {
    const first = await finishCrossing(page, 80)
    await expectOutcome(page, first.snapshot, 80)
    const aru = first.snapshot.communities.find(community => community.tribeId === 'aru')
    const rescue = first.snapshot.events.find(event => event.kind === 'rescue' && event.participants.includes('aru'))
    expect(aru).toMatchObject({ cellId: rescue?.cellId, boats: false })

    await button(page, 'Сначала').click()
    const replay = await finishCrossing(page, 80)
    expect(replay.sessionId).not.toBe(first.sessionId)
    expect(replay.snapshot).toEqual(first.snapshot)
    return aru?.cellId
  })

  await test.step('10 запасов: отказ, стоянка Сив и повтор', async () => {
    await button(page, 'Другой исход').click()
    const other = await finishCrossing(page, 10)
    await expectOutcome(page, other.snapshot, 10)
    const aru = other.snapshot.communities.find(community => community.tribeId === 'aru')
    const sivCamp = other.starts.find(camp => camp.tribeId === 'siv')
    expect(sivCamp).toBeDefined()
    expect(aru).toMatchObject({ cellId: sivCamp?.cellId, boats: false })
    expect(aru?.cellId).not.toBe(richCell)

    await button(page, 'Сначала').click()
    const replay = await finishCrossing(page, 10)
    expect(replay.sessionId).not.toBe(other.sessionId)
    expect(replay.snapshot).toEqual(other.snapshot)
  })
})

test('B3: вход по прямой ссылке, Новый мир и возврат через историю браузера', async ({ page }) => {
  // This route initializes several full scenes in software WebGL.
  test.setTimeout(60_000)
  await page.goto('./?seed=29')
  await expect(timer(page)).toContainText('00:00')
  const entry = button(page, 'Переправа').or(page.getByRole('link', { name: 'Переправа', exact: true }))
  await expect(entry).toHaveCount(0)
  await page.goto('./?scene=eyra&stock=80')
  await expect(timer(page)).toContainText('12:00')
  const crossingUrl = page.url()
  const crossing = await opening(page)
  expect(crossing).toMatchObject({ tick: 7_200 })
  await button(page, 'Пуск').click()
  await expect(timer(page)).toContainText(/12:0[2-9]/, { timeout: 15_000 })

  await startNewWorld(page)
  await expect(page).toHaveURL(url => {
    const seed = url.searchParams.get('seed')
    return Boolean(seed && seed !== '29' && seed !== crossing?.seed
      && !url.searchParams.has('scene') && !url.searchParams.has('stock'))
  })
  await expect(timer(page)).toContainText('00:00')
  await expect(button(page, 'Пуск')).toBeEnabled()
  await expectFrozen(page, '00:00')
  await button(page, 'Пуск').click()
  await expectRate(page, 10)

  await page.goBack()
  await expect(page).toHaveURL(crossingUrl)
  await expect(timer(page)).toContainText('12:00')
  await expect(button(page, 'Пуск')).toBeEnabled()
  const restored = await opening(page)
  expect(restored).toMatchObject({ tick: 7_200, seed: crossing?.seed, food: crossing?.food })
})

test('B1/B3: скрытие замораживает ход без догоняющего скачка и сохраняет ручную паузу', async ({ page }) => {
  await openCrossing(page, 10)
  expect(await opening(page)).toMatchObject({ tick: 7_200, food: 10 })
  await button(page, 'Пуск').click()
  await expect(timer(page)).toContainText(/12:0[2-9]/, { timeout: 15_000 })

  await setHidden(page, true)
  // Let the visibility command and any in-flight snapshot reach the UI.
  await page.waitForTimeout(250)
  const hiddenAt = await shownTime(page)
  const before = await page.evaluate(() => window.crossingProbe.running?.reply.snapshot.tick)
  if (before === undefined) throw new Error('Нет снимка перед возвратом во вкладку')
  await expectFrozen(page, hiddenAt)
  expect(await page.evaluate(() => window.crossingProbe.running?.reply.snapshot.tick)).toBe(before)
  await setHidden(page, false)
  const resumed = await page.waitForFunction(tick => {
    const current = window.crossingProbe.running?.reply.snapshot.tick
    if (current !== undefined && current > tick) return current
  }, before, { polling: 25, timeout: 5_000 })
  expect(await resumed.jsonValue()).toBeLessThan(before + 20)

  await button(page, 'Пауза').click()
  await expect(button(page, 'Пуск')).toBeEnabled()
  const pausedAt = await shownTime(page)
  await setHidden(page, true)
  await expectFrozen(page, pausedAt)
  await setHidden(page, false)
  await expectFrozen(page, pausedAt)
  await expect(button(page, 'Пуск')).toBeEnabled()
})
