import { expect, test, type Page } from '@playwright/test'
import { startNewWorld } from './newWorld'
import type { Reply } from '../src/sim/protocol'

type ReadyReply = Extract<Reply, { type: 'ready' }>
type PlaybackReply = Extract<Reply, { type: 'snapshot' | 'finished' }>
type ClockReply = { type: 'ages-e2e-clock-applied'; milliseconds: number }

declare global {
  interface Window {
    agesProbe: {
      worker?: Worker
      ready?: ReadyReply
      playback?: PlaybackReply
      clockApplied?: number
    }
  }
}

test.use({ viewport: { width: 1440, height: 810 } })

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.route(/\/assets\/world\.worker-[\w-]+\.js$/, async route => {
    const response = await route.fetch()
    expect(response.ok(), 'Собранный Worker доступен').toBe(true)
    // Let the real Worker timers drive the simulation, with a controlled monotonic clock.
    const clock = `
      (() => {
        let milliseconds = 0;
        let acknowledge = false;
        Object.defineProperty(performance, 'now', { value: () => {
          if (acknowledge) {
            acknowledge = false;
            const applied = milliseconds;
            queueMicrotask(() => self.postMessage({ type: 'ages-e2e-clock-applied', milliseconds: applied }));
          }
          return milliseconds;
        } });
        self.addEventListener('message', event => {
          if (event.data?.type !== 'ages-e2e-clock') return;
          event.stopImmediatePropagation();
          milliseconds = Math.max(milliseconds, event.data.milliseconds);
          acknowledge = true;
        });
      })();
    `
    await route.fulfill({ response, body: clock + await response.text() })
  })

  await page.addInitScript(() => {
    const probe: Window['agesProbe'] = {}
    window.agesProbe = probe
    window.Worker = new Proxy(window.Worker, {
      construct(Worker, args) {
        const worker = new Worker(...args as [string | URL, WorkerOptions?])
        worker.addEventListener('message', (event: MessageEvent<Reply | ClockReply>) => {
          if (!event.isTrusted) return
          const { data } = event
          if (data.type === 'ages-e2e-clock-applied') {
            event.stopImmediatePropagation()
            if (worker === probe.worker) probe.clockApplied = data.milliseconds
            return
          }
          if (data.type === 'ready') {
            probe.worker = worker
            probe.ready = data
            probe.playback = undefined
            probe.clockApplied = undefined
          }
          if (worker !== probe.worker || data.sessionId !== probe.ready?.sessionId) return
          if (data.type === 'snapshot' || data.type === 'finished') probe.playback = data
        })
        return worker
      },
    })
  })
})

const tribes = ['Ару', 'Нэя', 'Торо', 'Кай', 'Сив'] as const
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const timer = (page: Page) => page.getByRole('timer')
const epochs = (page: Page) => page.getByRole('navigation', { name: 'Эпохи', exact: true })
const tribeButton = (page: Page, name: string) => page.getByRole('group', { name: 'Племена', exact: true })
  .getByRole('button', { name, exact: true })

function worldTime(page: Page) {
  return page.evaluate(() => {
    const { ready, playback } = window.agesProbe
    const reply = playback ?? ready
    return reply && { sessionId: reply.sessionId, type: reply.type, tick: reply.snapshot.tick }
  })
}

function opening(page: Page) {
  return page.evaluate(() => {
    const { ready } = window.agesProbe
    return ready && { sessionId: ready.sessionId, seed: ready.map.seed, starts: ready.map.starts.length }
  })
}

async function openEyra(page: Page) {
  await page.goto('./?seed=eyra')
  await expect(button(page, 'Пуск')).toBeEnabled({ timeout: 15_000 })
  await expect(button(page, '1×')).toHaveAttribute('aria-pressed', 'true')
  await expect(timer(page)).toHaveText('00:00')
  const start = await opening(page)
  if (!start) throw new Error('Worker не прислал ready')
  expect(start).toMatchObject({ seed: 'eyra', starts: 5 })
  expect(await worldTime(page)).toEqual({ sessionId: start.sessionId, type: 'ready', tick: 0 })
  return start.sessionId
}

async function setClock(page: Page, milliseconds: number) {
  await page.evaluate(milliseconds => {
    const { worker } = window.agesProbe
    if (!worker) throw new Error('Worker партии не подключён')
    worker.postMessage({ type: 'ages-e2e-clock', milliseconds })
  }, milliseconds)
}

async function sampleClock(page: Page, milliseconds: number) {
  await setClock(page, milliseconds)
  // The acknowledgement arrives after the real Worker sampled the new clock.
  await expect.poll(() => page.evaluate(() => window.agesProbe.clockApplied)).toBe(milliseconds)
}

async function expectTime(page: Page, sessionId: number, tick: number, time: string, type: PlaybackReply['type'] = 'snapshot') {
  await expect.poll(() => worldTime(page), { timeout: 15_000 }).toEqual({ sessionId, type, tick })
  await expect(timer(page)).toHaveText(time)
}

async function expectEpoch(page: Page, name: string) {
  await expect(epochs(page).getByRole('button', { exact: true, name })).toBeVisible()
  await expect(epochs(page).locator('[aria-current="time"]')).toHaveAccessibleName(name)
}

test('C3: обычная Эйра проходит шесть эпох, останавливается и запускает новый мир', async ({ page }) => {
  test.setTimeout(120_000)
  const sessionId = await openEyra(page)
  await expect(epochs(page).getByRole('button')).toHaveCount(6)
  await expectEpoch(page, 'Истоки')
  await button(page, 'Пуск').click()

  for (const [tick, time, epoch] of [
    [2_999, '04:59', 'Истоки'],
    [3_000, '05:00', 'Огонь'],
    [6_000, '10:00', 'Переселения'],
    [7_500, '12:30', 'Переселения'],
    [9_000, '15:00', 'Земледелие'],
    [12_000, '20:00', 'Города'],
    [15_000, '25:00', 'Современность'],
    [17_999, '29:59', 'Современность'],
  ] as const) {
    await test.step(`${time} · ${epoch}`, async () => {
      await setClock(page, tick * 100)
      await expectTime(page, sessionId, tick, time)
      await expectEpoch(page, epoch)
    })
  }

  await test.step('После запроса за пределами партии мир останавливается на 30:00', async () => {
    await setClock(page, 1_802_000)
    await expectTime(page, sessionId, 18_000, '30:00', 'finished')
    await expect(page.getByRole('status').filter({ hasText: /^Партия завершена$/ })).toBeVisible()
    await expect(button(page, 'Пуск')).toBeDisabled()
    await expect(button(page, '1×')).toBeDisabled()
    await expectEpoch(page, 'Современность')
  })

  await test.step('Новый мир получает новый seed и начинает с 00:00', async () => {
    await startNewWorld(page)
    await expect(page).toHaveURL(url => {
      const seed = url.searchParams.get('seed')
      return Boolean(seed && seed !== 'eyra' && !url.searchParams.has('scene') && !url.searchParams.has('stock'))
    })
    const seed = new URL(page.url()).searchParams.get('seed')
    await expect.poll(() => opening(page), { timeout: 15_000 }).toMatchObject({ seed })
    const next = await opening(page)
    expect(next?.starts).toBeGreaterThanOrEqual(5)
    expect(next?.starts).toBeLessThanOrEqual(15)
    await expect(page.getByRole('group', { name: 'Племена' }).getByRole('button')).toHaveCount(next!.starts)
    expect(next?.sessionId).not.toBe(sessionId)
    expect(await worldTime(page)).toMatchObject({ type: 'ready', tick: 0 })
    await expect(timer(page)).toHaveText('00:00')
    await expect(button(page, 'Пуск')).toBeEnabled()
    await expectEpoch(page, 'Истоки')
  })
})

test('C3: история места сохраняет контекст и доступна всем пяти племенам после финиша', async ({ page }) => {
  test.setTimeout(process.env.CI ? 360_000 : 120_000)
  const sessionId = await openEyra(page)
  const history = button(page, 'История места')
  const present = button(page, 'К настоящему')
  const aru = tribeButton(page, 'Ару')
  await aru.click()
  await expect(aru).toHaveAttribute('aria-pressed', 'true')
  await button(page, 'Пуск').click()
  await setClock(page, 750_000)
  await expectTime(page, sessionId, 7_500, '12:30')

  await test.step('На паузе история открывается, возврат сохраняет паузу и выбор Ару', async () => {
    await button(page, 'Пауза').click()
    await expect(button(page, 'Пуск')).toBeEnabled()
    await sampleClock(page, 751_000)
    await expectTime(page, sessionId, 7_500, '12:30')
    await history.click({ timeout: 8_000 })
    await button(page, '12:30').click()
    await expect(present).toBeVisible()
    await sampleClock(page, 752_000)
    await expectTime(page, sessionId, 7_500, '12:30')

    await present.click()
    await expect(present).toBeHidden()
    await expect(aru).toHaveAttribute('aria-pressed', 'true')
    await expect(button(page, 'Пуск')).toBeEnabled()
    await sampleClock(page, 753_000)
    await expectTime(page, sessionId, 7_500, '12:30')
  })

  await test.step('По возвращении из прошлого часы продолжают ход с настоящего', async () => {
    await button(page, 'Пуск').click()
    await setClock(page, 754_000)
    await expectTime(page, sessionId, 7_510, '12:31')
    await history.click()
    await button(page, '12:30').click()
    await present.click()
    await expect(present).toBeHidden()
    await expect(aru).toHaveAttribute('aria-pressed', 'true')
    await expect(button(page, 'Пауза')).toBeEnabled()
    await expectTime(page, sessionId, 7_510, '12:31')
    await setClock(page, 755_000)
    await expectTime(page, sessionId, 7_520, '12:32')
  })

  await setClock(page, 1_803_000)
  await expectTime(page, sessionId, 18_000, '30:00', 'finished')

  for (const tribe of tribes) {
    await test.step(`История после финиша · ${tribe}`, async () => {
      const selected = tribeButton(page, tribe)
      if (tribe !== 'Ару') await selected.click()
      await expect(selected).toHaveAttribute('aria-pressed', 'true')
      await history.click()
      await expect(present).toBeVisible()

      if (tribe === 'Ару') {
        const past = button(page, '12:30')
        const end = button(page, '30:00')
        await past.click()
        await expect(past).toHaveAttribute('aria-pressed', 'true')
        await end.click()
        await expect(end).toHaveAttribute('aria-pressed', 'true')
        await expect(past).toHaveAttribute('aria-pressed', 'false')
      } else {
        await page.getByRole('button', { name: /^\d{2}:\d{2}$/ }).first().click()
      }

      await present.click()
      await expect(present).toBeHidden()
      await expect(selected).toHaveAttribute('aria-pressed', 'true')
      await expect(button(page, 'Пуск')).toBeDisabled()
      await expectTime(page, sessionId, 18_000, '30:00', 'finished')
    })
  }
})

test('C3: архив события показывает отдельный порт и затопление будущего моста', async ({ page }) => {
  test.setTimeout(120_000)
  const sessionId = await openEyra(page)
  await button(page, 'Пуск').click()
  await setClock(page, 750_000)
  await expectTime(page, sessionId, 7_500, '12:30')
  await setClock(page, 1_802_000)
  await expectTime(page, sessionId, 18_000, '30:00', 'finished')

  const archive = await page.evaluate(() => {
    const { ready, playback } = window.agesProbe
    const snapshot = playback?.snapshot
    const bridge = snapshot?.events.find(event => event.kind === 'bridge' && event.participants.includes('aru'))
    const port = snapshot?.events.find(event => event.kind === 'build-port' && event.participants[0] === 'aru')
    if (!ready || !snapshot || !bridge || !port) return

    const aru = snapshot.history?.find(frame => frame.tick === port.tick)?.communities
      .find(group => group.tribeId === 'aru')?.society
    const height = ready.map.cells[bridge.cellId].height
    const flood = [...(snapshot.history ?? []), ...(snapshot.coastline ?? [])]
      .sort((a, b) => a.tick - b.tick)
      .find(frame => frame.tick > 7_500 && frame.seaLevel >= height)
    return { bridge, port, aru, floodTick: flood?.tick }
  })
  if (!archive?.aru || archive.floodTick === undefined) {
    throw new Error('В production Worker нет снимка строительства порта или отметки затопления')
  }
  expect(archive.aru.port).toBe(archive.port.cellId)
  expect(archive.aru.home).not.toBe(archive.port.cellId)
  expect(archive.bridge.cellId).not.toBe(archive.port.cellId)
  expect(archive.floodTick).toBeLessThan(archive.bridge.tick)

  const rail = page.getByRole('region', { name: 'Мир и события', exact: true })
  const panel = page.getByRole('region', { name: 'История места', exact: true })
  const history = rail.getByRole('button', { name: 'История места', exact: true })
  const moment = panel.getByRole('combobox', { name: 'Момент партии', exact: true })
  const archiveTime = page.getByRole('timer', { name: 'Время архива', exact: true })
  const present = panel.getByRole('button', { name: 'К настоящему', exact: true })
  const causes = rail.getByRole('group', { name: 'Предыдущие причины', exact: true })
  await causes.getByRole('button', { name: 'Мост между берегами', exact: true }).click()

  await test.step('Одна и та же точка моста показывает тропу, затопление и мост', async () => {
    await history.click()
    await expect(panel).toHaveAttribute('data-event-cell', String(archive.bridge.cellId))
    await expect(moment).toHaveValue(String(archive.bridge.tick))

    await panel.getByRole('button', { name: '12:30', exact: true }).click()
    await expect(archiveTime).toHaveText('12:30')
    await expect(panel.getByText('На суше', { exact: true })).toBeVisible()
    await expect(panel.getByText('Тропа · Ару и Нэя', { exact: true })).toBeVisible()

    const flooding = moment.getByRole('option', { name: /· Берег под водой$/ })
    await expect(flooding).toHaveAttribute('value', String(archive.floodTick))
    await moment.selectOption(String(archive.floodTick))
    await expect(moment).toHaveValue(String(archive.floodTick))
    await expect(panel.getByText('Под водой', { exact: true })).toBeVisible()
    await expect(panel.getByText('Мост · Ару и Нэя', { exact: true })).toHaveCount(0)

    await panel.getByRole('button', { name: '30:00', exact: true }).click()
    await expect(archiveTime).toHaveText('30:00')
    await expect(panel).toHaveAttribute('data-event-cell', String(archive.bridge.cellId))
    await expect(panel.getByText('Под водой', { exact: true })).toBeVisible()
    await expect(panel.getByText('Мост · Ару и Нэя', { exact: true })).toBeVisible()
    await present.click()
    await expect(panel).toBeHidden()
    await expect(history).toBeFocused()
    await expect(rail.getByRole('heading', { name: archive.bridge.title, exact: true })).toBeVisible()
  })

  await test.step('Из причины моста открывается удалённый порт Ару в момент строительства', async () => {
    await causes.getByRole('button', { name: 'Ару · Порт', exact: true }).click()
    await expect(rail.getByRole('heading', { name: archive.port.title, exact: true })).toBeVisible()
    await history.click()
    await expect(panel).toHaveAttribute('data-event-cell', String(archive.port.cellId))
    await expect(moment).toHaveValue(String(archive.port.tick))
    await expect(panel.getByText('Порт · Ару', { exact: true })).toBeVisible()
    await expect(panel.getByRole('listitem').filter({ hasText: /^Ару\s*Порт$/ })).toBeVisible()

    await panel.getByRole('button', { name: '12:30', exact: true }).click()
    await expect(panel.getByText('Здесь нет поселения.', { exact: true })).toBeVisible()
    await expect(panel.getByText('Порт', { exact: true })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(panel).toBeHidden()
    await expect(history).toBeFocused()
    await expect(rail.getByRole('heading', { name: archive.port.title, exact: true })).toBeVisible()
    await expectTime(page, sessionId, 18_000, '30:00', 'finished')
  })
})
