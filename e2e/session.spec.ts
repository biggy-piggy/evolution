import { expect, test, type Locator, type Page } from '@playwright/test'
import { startNewWorld } from './newWorld'
import type { SimState } from '../src/sim/engine'
import type { Reply, Snapshot } from '../src/sim/protocol'
import type { TribeId } from '../src/world/types'

type Save =
  | { kind: 'saved' | 'restored'; tick: number; pauseId?: number }
  | { kind: 'warning'; message: string }
type WorkerReply = Reply | { type: 'save'; sessionId: number; save: Save }
type RecordV1 = { schemaVersion: number; rulesVersion: number; carryMicros?: number; state: SimState }

declare global {
  interface Window {
    sessionProbe: {
      worker?: Worker
      seed?: string
      latest?: Snapshot
      saves: Save[]
      finishes: number
      error?: string
    }
  }
}

const seed = '9'
const tribes: Record<TribeId, string> = { aru: 'Ару', neya: 'Нэя', toro: 'Торо', kai: 'Кай', siv: 'Сив' }
const button = (parent: Page | Locator, name: string) => parent.getByRole('button', { name, exact: true })
const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true })
const timer = (page: Page) => page.getByRole('timer', { name: 'Время мира', exact: true })
const status = (page: Page, text: RegExp) => page.getByRole('status').filter({ hasText: text })
const history = (page: Page) => region(page, 'История места')
const tribeButton = (page: Page, name: string) => button(page.getByRole('group', { name: 'Племена' }), name)
const time = (tick: number) => [Math.floor(tick / 600), Math.floor(tick / 10) % 60]
  .map(part => String(part).padStart(2, '0')).join(':')

test.use({ viewport: { width: 1440, height: 810 } })
test.beforeEach(async ({ page }) => {
  test.setTimeout(90_000)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.route(/\/assets\/world\.worker-[\w-]+\.js$/, async route => {
    const response = await route.fetch()
    expect(response.ok(), 'Доступен production Worker').toBe(true)
    // As in consequences.spec.ts, keep the production logic and control only elapsed time.
    const clock = `
      (() => {
        let milliseconds = 0;
        Object.defineProperty(performance, 'now', { value: () => milliseconds });
        self.addEventListener('message', event => {
          if (event.data?.type !== 'session-e2e-clock') return;
          event.stopImmediatePropagation();
          milliseconds += event.data.elapsed;
        });
      })();
    `
    await route.fulfill({ response, body: clock + await response.text() })
  })
  await page.addInitScript(() => {
    window.Worker = new Proxy(window.Worker, {
      construct(Worker, args) {
        const worker = new Worker(...args as [string | URL, WorkerOptions?])
        const probe: Window['sessionProbe'] = { worker, saves: [], finishes: 0 }
        window.sessionProbe = probe
        worker.addEventListener('message', ({ data, isTrusted }: MessageEvent<WorkerReply>) => {
          if (!isTrusted || window.sessionProbe !== probe) return
          if (data.type === 'save') probe.saves.push(data.save)
          if (data.type === 'error') probe.error = data.message
          if (data.type === 'ready') probe.seed = data.map.seed
          if (data.type === 'finished') probe.finishes++
          if (data.type !== 'ready' && data.type !== 'snapshot' && data.type !== 'finished') return
          const last = probe.latest
          const { snapshot } = data
          probe.latest = data.type !== 'ready' && data.append && last ? {
            ...snapshot,
            events: [...last.events, ...snapshot.events],
            history: [...(last.history ?? []), ...(snapshot.history ?? [])],
          } : snapshot
        })
        return worker
      },
    })
  })
})

async function waitForTick(page: Page, tick: number) {
  await expect.poll(() => page.evaluate(() => {
    const probe = window.sessionProbe
    if (probe?.error) throw new Error(probe.error)
    return probe?.latest?.tick
  }), { timeout: 20_000 }).toBe(tick)
  await expect(timer(page)).toHaveText(time(tick))
}

async function openWorld(page: Page, world = seed) {
  await page.goto(`./?${new URLSearchParams({ seed: world })}`)
  await expect(button(page, 'Пуск')).toBeEnabled({ timeout: 15_000 })
  await waitForTick(page, 0)
  expect(await page.evaluate(() => window.sessionProbe.seed)).toBe(world)
}

async function play(page: Page) {
  await button(page, 'Пуск').click()
  await expect(button(page, 'Пауза')).toBeEnabled()
}

async function passTime(page: Page, elapsed: number) {
  await page.evaluate(elapsed => {
    const { worker } = window.sessionProbe
    if (!worker) throw new Error('Production Worker партии не подключён')
    worker.postMessage({ type: 'session-e2e-clock', elapsed })
  }, elapsed)
}

async function advance(page: Page, from: number, to: number, speed = 1) {
  await passTime(page, (to - from) * 100 / speed)
  await waitForTick(page, to)
}

function live(page: Page) {
  return page.evaluate(() => {
    const snapshot = window.sessionProbe.latest
    if (!snapshot) throw new Error('Нет снимка production Worker')
    const { tick, events, automation, links } = snapshot
    return {
      tick, events, automation, links,
      population: snapshot.communities.map(({ tribeId, population }) => ({ tribeId, population })),
      history: snapshot.history?.map(frame => ({ tick: frame.tick, events: frame.events })),
    }
  })
}

function readSave(page: Page, world: string) {
  return page.evaluate(world => new Promise<{
    version: number
    keys: IDBValidKey[]
    record?: { schemaVersion: number; rulesVersion: number; seed: string; tick: number; rngState: number }
    carryMicros?: number
    population?: { tribeId: TribeId; population: number }[]
    history?: { tick: number; events: readonly string[] }[]
    events?: Snapshot['events']
  } | null>((resolve, reject) => {
    const open = indexedDB.open('evolution')
    // A read must not create IndexedDB or its object store on D or in the B demo.
    open.onupgradeneeded = () => open.transaction!.abort()
    open.onerror = () => {
      if (open.error?.name === 'AbortError') resolve(null)
      else reject(open.error)
    }
    open.onsuccess = () => {
      const db = open.result
      if (!db.objectStoreNames.contains('games')) {
        db.close()
        resolve(null)
        return
      }
      const tx = db.transaction('games', 'readonly')
      const store = tx.objectStore('games')
      const value = store.get(world)
      const keys = store.getAllKeys()
      tx.onabort = () => { db.close(); reject(tx.error) }
      tx.oncomplete = () => {
        db.close()
        const saved: RecordV1 | undefined = value.result
        if (!saved) {
          resolve({ version: db.version, keys: keys.result })
          return
        }
        const { schemaVersion, rulesVersion, carryMicros, state } = saved
        resolve({
          version: db.version,
          keys: keys.result,
          record: { schemaVersion, rulesVersion, seed: state.seed, tick: state.tick, rngState: state.rngState },
          carryMicros,
          population: state.communities.map(({ tribeId, population }) => ({ tribeId, population })),
          history: state.history?.map(frame => ({ tick: frame.tick, events: frame.events })),
          events: state.events,
        })
      }
    }
  }), world)
}

async function savedAt(page: Page, world: string, tick: number) {
  await expect.poll(() => page.evaluate(tick => window.sessionProbe.saves.some(save =>
    save.kind === 'saved' && save.tick === tick), tick), { timeout: 10_000 }).toBe(true)
  const saved = await readSave(page, world)
  expect(saved?.version).toBe(1)
  expect(saved?.record).toEqual({ schemaVersion: 1, rulesVersion: expect.any(Number), seed: world, tick, rngState: expect.any(Number) })
  return saved!
}

async function pauseAndSave(page: Page, tick: number, world = seed) {
  await button(page, 'Пауза').click()
  await expect(button(page, 'Пуск')).toBeEnabled()
  const saved = await savedAt(page, world, tick)
  await expect(status(page, /^Сохранено/)).toBeVisible()
  return saved
}

async function reloadAt(page: Page, tick: number) {
  await page.reload()
  await waitForTick(page, tick)
  await expect.poll(() => page.evaluate(tick => window.sessionProbe.saves.some(save =>
    save.kind === 'restored' && save.tick === tick), tick)).toBe(true)
  await expect(status(page, /^Партия восстановлена/)).toBeVisible()
}

async function expectPopulation(page: Page, name: string, population: number) {
  await tribeButton(page, name).click()
  const card = region(page, 'Мир и события').getByRole('region', { name, exact: true })
  await expect(card).toBeVisible()
  const count = card.locator('dl > div').filter({ has: page.getByText('Население', { exact: true }) }).locator('dd')
  await expect(count).toHaveText(new Intl.NumberFormat('ru', { maximumFractionDigits: 1 }).format(population))
  return card
}

test('E1 · IndexedDB на границе эпохи, на ходу и на паузе, затем восстановление', async ({ page }) => {
  await openWorld(page)
  await play(page)
  await advance(page, 0, 3_000)
  await savedAt(page, seed, 3_000)
  await advance(page, 3_000, 3_299)
  expect((await readSave(page, seed))?.record?.tick).toBe(3_000)
  await advance(page, 3_299, 3_300)
  await savedAt(page, seed, 3_300)
  await expect(status(page, /^Сохранено/)).toHaveCount(0)
  await advance(page, 3_300, 3_452)
  const saved = await pauseAndSave(page, 3_452)
  const before = await live(page)
  expect(before.population).toHaveLength(5)
  expect(before.events.length).toBeGreaterThan(0)
  expect(before.history?.some(frame => frame.tick === 3_000)).toBe(true)
  expect(saved).toMatchObject({ population: before.population, events: before.events, history: before.history })

  await reloadAt(page, 3_452)
  await expect(button(page, 'Пуск')).toBeEnabled()
  expect(await live(page)).toEqual(before)
  const aru = before.population.find(group => group.tribeId === 'aru')!
  const card = await expectPopulation(page, tribes.aru, aru.population)
  const openHistory = button(card, 'История места')
  await openHistory.click()
  const archive = history(page)
  await archive.getByRole('combobox', { name: 'Момент партии', exact: true }).selectOption('3000')
  await expect(page.getByRole('timer', { name: 'Время архива', exact: true })).toHaveText('05:00')
  await button(archive, 'К настоящему').click()
  await expect(openHistory).toBeFocused()
  await waitForTick(page, 3_452)

  await passTime(page, 5_000)
  await play(page)
  await advance(page, 3_452, 3_462)
  const continued = await live(page)
  expect(continued.events.slice(0, before.events.length)).toEqual(before.events)
  expect(continued.history?.slice(0, before.history?.length)).toEqual(before.history)
})

for (const checkpoint of [17_399, 17_401]) {
  test(`E1 · восстановление с шага ${checkpoint} и единственное решение в 29:00`, async ({ page }) => {
    await openWorld(page)
    await play(page)
    await advance(page, 0, checkpoint)
    await pauseAndSave(page, checkpoint)
    const before = await live(page)
    const checked = checkpoint > 17_400
    expect(before.automation?.checked).toBe(checked)
    const previousDecisions = before.events.filter(event => event.kind === 'automation-check')
    expect(previousDecisions).toHaveLength(checked ? 1 : 0)

    await reloadAt(page, checkpoint)
    expect(await live(page)).toEqual(before)
    await play(page)
    if (!checked) await advance(page, checkpoint, 17_400)
    const decisionState = await live(page)
    expect(decisionState.automation).toMatchObject({ checked: true, uprising: true })
    const decisions = decisionState.events.filter(event => event.kind === 'automation-check')
    expect(decisions).toMatchObject([{ tick: 17_400, id: decisionState.automation?.eventId }])
    if (checked) expect(decisions).toEqual(previousDecisions)

    await advance(page, Math.max(checkpoint, 17_400), 18_000)
    const final = await live(page)
    expect(final.events.filter(event => event.kind === 'automation-check')).toEqual(decisions)
    expect(final.automation).toMatchObject({ checked: true, uprising: true, response: 'ferry' })
    const response = final.events.filter(event => event.kind === 'automation-response')
    expect(response).toMatchObject([{ tick: 17_700, causeIds: expect.arrayContaining([decisions[0].id]) }])
    expect(final.events.filter(event => event.kind === 'automation-ferry')).toMatchObject([
      { tick: 18_000, causeIds: expect.arrayContaining([response[0].id]) },
    ])
    expect(final.events.filter(event => event.kind === 'finished')).toMatchObject([{ tick: 18_000 }])
    expect(await page.evaluate(() => window.sessionProbe.finishes)).toBe(1)
  })
}

async function finish(page: Page) {
  await play(page)
  await advance(page, 0, 18_000)
  await expect(status(page, /^Партия завершена$/)).toBeVisible()
}

async function showChapters(page: Page) {
  await button(page, 'Три главы').click()
  const chronicle = region(page, 'Хроника мира')
  await expect(chronicle).toBeVisible()
  await expect(chronicle.getByRole('article')).toHaveCount(3)
  return chronicle
}

test('E1 · неполный шаг у финиша восстанавливается, три главы открываются при 568×320', async ({ page }) => {
  const lastTick = 17_999
  await page.setViewportSize({ width: 568, height: 320 })

  async function pauseAtLastTick(carryMicros: number) {
    await button(page, 'Пауза').click()
    await expect.poll(() => page.evaluate(tick => {
      return window.sessionProbe.saves.some(save =>
        save.kind === 'saved' && save.tick === tick && typeof save.pauseId === 'number')
    }, lastTick), { timeout: 10_000, message: 'Worker подтвердил сохранение после последней паузы' }).toBe(true)
    await expect(status(page, /^Сохранено/)).toBeVisible()
    await waitForTick(page, lastTick)
    expect(await readSave(page, seed)).toMatchObject({ record: { tick: lastTick }, carryMicros })
  }

  await openWorld(page)
  await play(page)
  await advance(page, 0, lastTick)
  expect((await savedAt(page, seed, lastTick)).carryMicros).toBe(0)
  await passTime(page, 50)
  await pauseAtLastTick(50_000)

  await reloadAt(page, lastTick)
  await play(page)
  await passTime(page, 49)
  // The pause acknowledgment proves the Worker has processed the clock change.
  await pauseAtLastTick(99_000)
  await play(page)
  await passTime(page, 1)
  await waitForTick(page, 18_000)
  await expect(status(page, /^Партия завершена$/)).toBeVisible()
  expect(await page.evaluate(() => window.sessionProbe.finishes)).toBe(1)

  await expect(button(page, 'Три главы')).toBeInViewport({ ratio: 1 })
  const chronicle = await showChapters(page)
  for (const chapter of await chronicle.getByRole('article').all()) {
    await chapter.getByRole('heading').getByRole('button').click()
    const archive = history(page)
    await expect(archive).toBeVisible()
    await button(archive, 'К настоящему').click()
    await expect(archive).toHaveCount(0)
    await expect(chronicle).toBeVisible()
  }
})

test('E1 · финиш переживает перезагрузку, три главы ведут в архив и обратно', async ({ page }) => {
  if (process.env.CI) test.setTimeout(240_000)
  const written: string[] = []
  await page.exposeFunction('captureSessionSeed', (value: string) => { written.push(value) })
  await page.addInitScript(() => {
    // Capture only the page clipboard write to avoid touching the device clipboard.
    const { captureSessionSeed } = window as Window & { captureSessionSeed?: (value: string) => Promise<void> }
    Object.defineProperty(navigator.clipboard, 'writeText', { value: captureSessionSeed })
  })
  await openWorld(page)
  await play(page)
  for (const boundary of [3_000, 6_000, 9_000, 12_000, 15_000]) {
    await advance(page, boundary - 3_000, boundary)
    await savedAt(page, seed, boundary)
  }
  await advance(page, 15_000, 18_000)
  await expect(status(page, /^Партия завершена$/)).toBeVisible()
  const final = await live(page)
  const saved = await savedAt(page, seed, 18_000)
  await expect(status(page, /^Сохранено/)).toBeVisible()
  expect(saved).toMatchObject({ population: final.population, history: final.history, events: final.events })
  expect(final.events.filter(event => event.kind === 'finished')).toMatchObject([{ tick: 18_000 }])

  await reloadAt(page, 18_000)
  await expect(status(page, /^Партия завершена$/)).toBeVisible()
  await expect(button(page, 'Пуск')).toBeDisabled()
  expect(await live(page)).toEqual(final)

  const chronicle = await showChapters(page)
  const chapters = chronicle.getByRole('article')
  const visited = new Set<string>()
  for (const chapter of await chapters.all()) {
    const heading = chapter.getByRole('heading')
    const anchor = heading.getByRole('button')
    await expect(anchor).toBeEnabled()
    const title = await anchor.innerText()
    const matches = final.events.filter(event => title.includes(event.title))
    expect(matches.length, 'В заголовке главы есть название реального события Worker').toBeGreaterThan(0)

    await anchor.click()
    const archive = history(page)
    await expect(archive).toBeVisible()
    const cell = await archive.getAttribute('data-event-cell')
    const moment = await archive.getByRole('combobox', { name: 'Момент партии', exact: true }).inputValue()
    const event = matches.find(event => String(event.cellId) === cell && String(event.tick) === moment)
    expect(event, 'Архив главы открыт на ячейке и шаге её события').toBeDefined()
    if (!event) throw new Error(`В архиве ${cell}/${moment} нет события главы «${title}»`)
    expect(event.participants.length).toBeGreaterThan(0)
    visited.add(event.id)

    await button(archive, 'К настоящему').click()
    await expect(archive).toHaveCount(0)
    await expect(timer(page)).toHaveText('30:00')
    await expect(anchor).toBeFocused()
    const participants = chapter.getByRole('group', { name: /Участники/ }).getByRole('button')
    await expect(participants).toHaveCount(event.participants.length)
    for (const id of event.participants) {
      await expect(participants.and(button(chapter, tribes[id]))).toBeVisible()
    }
  }
  expect(visited.size).toBe(3)
  const ferry = final.events.find(event => event.kind === 'automation-ferry')
  expect(ferry).toBeDefined()
  expect(visited.has(ferry!.id)).toBe(true)

  await button(chronicle, 'Скопировать seed').click()
  await expect.poll(() => written).toEqual([seed])
  await button(page, 'Закрыть хронику').click()
  await expect(chronicle).toHaveCount(0)
  for (const [id, name] of Object.entries(tribes)) {
    const group = final.population.find(group => group.tribeId === id)
    expect(group, `В финале есть судьба племени ${name}`).toBeDefined()
    await expectPopulation(page, name, group!.population)
  }
  await waitForTick(page, 18_000)
})

test('E1 · мир без моста и восстания не получает вымышленных глав', async ({ page }) => {
  await openWorld(page, '4')
  await finish(page)
  const final = await live(page)
  expect(final.automation).toMatchObject({ checked: true, uprising: false })
  expect(final.events.some(event => event.kind === 'bridge')).toBe(false)
  expect(final.links?.some(link => link.mode === 'bridge')).toBe(false)
  const chronicle = await showChapters(page)
  const headings = chronicle.getByRole('article').getByRole('heading')
  for (const heading of await headings.all()) {
    await expect(heading).not.toContainText(/мост|восстание|машины перестали подчиняться/i)
  }
  const peace = final.events.find(event => event.kind === 'automation-peace')
  expect(peace).toBeDefined()
  await expect(headings.filter({ hasText: peace!.title })).toHaveCount(1)
})

test('E1 · «Сначала» сбрасывает только текущий seed', async ({ page }) => {
  await openWorld(page, '2')
  await play(page)
  await advance(page, 0, 20)
  await pauseAndSave(page, 20, '2')
  await openWorld(page)
  await play(page)
  await advance(page, 0, 10)
  await pauseAndSave(page, 10)

  await button(page, 'Сначала').click()
  await waitForTick(page, 0)
  await expect(button(page, 'Пуск')).toBeEnabled()
  await expect(page).toHaveURL(/[?&]seed=9(?:&|$)/)
  await page.reload()
  await waitForTick(page, 0)
  await expect(button(page, 'Пуск')).toBeEnabled()

  await page.goto('./?seed=2')
  await waitForTick(page, 20)
  await expect(button(page, 'Пуск')).toBeEnabled()
  expect((await readSave(page, '2'))?.record?.tick).toBe(20)
})

test('E1 · B «Переправа» не читает и не перезаписывает партию того же seed', async ({ page }) => {
  await openWorld(page, 'eyra')
  await play(page)
  await advance(page, 0, 10)
  const saved = await pauseAndSave(page, 10, 'eyra')
  await page.goto('./?scene=eyra&stock=80')
  await waitForTick(page, 7_200)
  await expect(button(page, '2×')).toHaveAttribute('aria-pressed', 'true')
  await play(page)
  await advance(page, 7_200, 8_000, 2)
  await button(page, 'Пауза').click()
  await expect(button(page, 'Пуск')).toBeEnabled()
  await play(page)
  await advance(page, 8_000, 10_800, 2)
  await expect(status(page, /^Переправа завершена$/)).toBeVisible()
  await expect(button(page, 'Три главы')).toHaveCount(0)
  expect(await page.evaluate(() => window.sessionProbe.saves)).toEqual([])
  expect(await readSave(page, 'eyra')).toEqual(saved)
  await page.reload()
  await waitForTick(page, 7_200)
})

async function expectWarning(page: Page, expectedMessage?: string) {
  // The Worker reports load warnings before sending ready.
  const warning = await page.evaluate(() => window.sessionProbe.saves.find(save => save.kind === 'warning')?.message)
  if (!warning?.trim()) throw new Error('Worker не прислал непустое предупреждение к моменту готовности мира')
  if (expectedMessage !== undefined) expect(warning).toBe(expectedMessage)
  const alert = page.getByRole('alert').filter({ hasText: warning })
  await expect(alert).toBeVisible()
  await expect(alert).toHaveText(warning)
}

async function startAnotherWorld(page: Page) {
  const previous = new URL(page.url()).searchParams.get('seed')
  await startNewWorld(page)
  await expect.poll(() => new URL(page.url()).searchParams.get('seed')).not.toBe(previous)
  const next = new URL(page.url()).searchParams.get('seed')
  expect(next).toBeTruthy()
  await waitForTick(page, 0)
  await expect(button(page, 'Пуск')).toBeEnabled()
  expect(await page.evaluate(() => window.sessionProbe.seed)).toBe(next)
  await play(page)
  await advance(page, 0, 10)
  return next!
}

for (const [damage, expectedWarning] of [
  ['состояние', 'Сохранение повреждено: неверный шаг, уровень моря или генератор случайных чисел.'],
  ['версия правил', 'Сохранение несовместимо с текущей версией игры.'],
] as const) {
  test(`E1 · повреждённое сохранение (${damage}) предупреждает и позволяет начать новый мир`, async ({ page }) => {
    await openWorld(page)
    await play(page)
    await advance(page, 0, 10)
    await pauseAndSave(page, 10)
    await page.evaluate(({ seed, damage }) => new Promise<void>((resolve, reject) => {
      const open = indexedDB.open('evolution', 1)
      open.onerror = () => reject(open.error)
      open.onsuccess = () => {
        const db = open.result
        const tx = db.transaction('games', 'readwrite')
        const store = tx.objectStore('games')
        const read = store.get(seed)
        read.onsuccess = () => {
          const saved: RecordV1 | undefined = read.result
          if (!saved) {
            tx.abort()
            return
          }
          store.put(damage === 'версия правил'
            ? { ...saved, rulesVersion: saved.rulesVersion + 1 }
            : { ...saved, state: { ...saved.state, rngState: null } }, seed)
        }
        tx.onabort = () => { db.close(); reject(tx.error ?? new Error('Нет записи для повреждения')) }
        tx.oncomplete = () => { db.close(); resolve() }
      }
    }), { seed, damage })

    await page.reload()
    await waitForTick(page, 0)
    await expectWarning(page, expectedWarning)
    await expect(status(page, /^Партия восстановлена/)).toHaveCount(0)
    const next = await startAnotherWorld(page)
    await pauseAndSave(page, 10, next)
  })
}

test('E1 · отказ открытия IndexedDB виден, новая партия по-прежнему играет', async ({ page }) => {
  // Origin-local test fixture: an existing v2 database causes a genuine VersionError on open(v1).
  await page.route('**/__e1-storage-fixture__', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
  await page.goto('./__e1-storage-fixture__')
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('evolution', 2)
    open.onerror = () => reject(open.error)
    open.onsuccess = () => { open.result.close(); resolve() }
  }))

  await openWorld(page)
  await expectWarning(page)
  await startAnotherWorld(page)
  await button(page, 'Пауза').click()
  await expect(button(page, 'Пуск')).toBeEnabled()
  await expectWarning(page)
  expect(await page.evaluate(() => window.sessionProbe.saves.every(save => save.kind === 'warning'))).toBe(true)
})

const scrubber = (page: Page) => page.getByRole('slider', { name: 'Перемотка времени' })

test('Запись · доступно только прошлое, сохранение остаётся на дальнем шаге при просмотре', async ({ page }) => {
  await openWorld(page)
  const slider = scrubber(page)
  await expect(slider).toBeDisabled()
  await play(page)
  await advance(page, 0, 7_500)
  const earlier = await live(page)
  await advance(page, 7_500, 7_510)
  const saved = await pauseAndSave(page, 7_510)
  await expect(slider).toHaveAttribute('max', '7510')
  await slider.press('ArrowLeft')
  await expect(timer(page)).toHaveText('12:30')
  await expect(slider).toHaveValue('7500')
  await expectPopulation(page, 'Ару', earlier.population.find(p => p.tribeId === 'aru')!.population)
  await slider.press('Home')
  await expect(timer(page)).toHaveText('00:00')
  expect((await live(page)).tick).toBe(7510)
  expect((await readSave(page, seed))?.record).toEqual(saved.record)
  await reloadAt(page, 7_510)
  await slider.press('ArrowLeft')
  await expect(slider).toHaveValue('7500')
  await button(page, '4×').click()
  await play(page)
  await expect(button(page, 'К настоящему')).toHaveCount(0)
  await expect(timer(page)).toHaveText('12:31')
  await advance(page, 7510, 7550, 4)
  expect((await live(page)).events.filter(e => e.tick <= 7500)).toEqual(earlier.events)
})

test('Запись · перемотка финала после перезагрузки сохраняет единственное решение машин', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openWorld(page)
  await play(page)
  await advance(page, 0, 18_000)
  const saved = await savedAt(page, seed, 18_000)
  await reloadAt(page, 18_000)
  const slider = scrubber(page)
  await expect(slider).toBeEnabled()
  await slider.press('ArrowLeft')
  await expect(button(page, 'Три главы')).toHaveCount(0)
  await expect(timer(page)).toHaveText('29:59')
  await button(page, '4×').click()
  await play(page)
  await expect(button(page, 'Три главы')).toBeVisible()
  expect((await live(page)).events.filter(e => e.kind === 'automation-check')).toHaveLength(1)
  await slider.press('Home')
  await expect(timer(page)).toHaveText('00:00')
  await button(page, 'К настоящему').click()
  await expect(timer(page)).toHaveText('30:00')
  expect((await readSave(page, seed))?.events).toEqual(saved.events)
})

test('Запись · перетаскивание и переходы по событиям в Переправе, пауза Worker', async ({ page }) => {
  await page.goto('./?scene=eyra&stock=80')
  await waitForTick(page, 7200)
  await play(page)
  await advance(page, 7200, 7800, 2)
  const slider = scrubber(page)
  await expect(slider).toHaveAttribute('min', '7200')
  await expect(slider).toHaveAttribute('max', '7800')
  const box = (await slider.boundingBox())!
  await page.mouse.move(box.x + box.width - 8, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * .35, box.y + box.height / 2, { steps: 6 })
  await page.mouse.up()
  await expect(button(page, 'Пуск')).toBeEnabled()
  await passTime(page, 60_000)
  await button(page, 'Следующее событие').click()
  await expect(slider).toHaveValue('7500')
  await expect(page.getByRole('heading', { name: 'Открылся перешеек' })).toBeVisible()
  await button(page, 'Предыдущее событие').click()
  await expect(slider).toHaveValue('7201')
  await expect(page.getByRole('heading', { name: 'Открылся перешеек' })).toHaveCount(0)
  await button(page, 'К настоящему').click()
  await waitForTick(page, 7800)
  await button(page, 'Другой исход').click()
  await waitForTick(page, 7200)
  await expect(slider).toBeDisabled()
})

test('Запись · на маленьком экране ползунок не перекрывает карточку и шкалу эпох', async ({ page }) => {
  await page.goto('./?scene=eyra&stock=80')
  await waitForTick(page, 7200)
  await play(page)
  await advance(page, 7200, 7800, 2)
  await button(page, 'Пауза').click()
  await tribeButton(page, 'Сив').click()
  await scrubber(page).press('ArrowLeft')
  for (const [width, height] of [[568, 300], [667, 375], [844, 390], [1024, 600]]) {
    await page.setViewportSize({ width, height })
    const card = region(page, 'Мир и события').getByRole('heading', { name: 'Сив', exact: true })
    await expect(card).toBeInViewport({ ratio: 1, timeout: 2000 })
    await expect(scrubber(page)).toBeInViewport({ ratio: 1 })
    await expect(region(page, 'Ход времени').getByText('Запись', { exact: true }).filter({ visible: true })).toBeInViewport({ ratio: 1, timeout: 1500 })
    const panel = (await region(page, 'Мир и события').boundingBox())!
    const controls = (await region(page, 'Ход времени').locator('> div').boundingBox())!
    const epochs = (await page.getByRole('navigation', { name: 'Эпохи' }).boundingBox())!
    expect(panel.x + panel.width <= controls.x || controls.x + controls.width <= panel.x
      || controls.y + controls.height <= panel.y || panel.y + panel.height <= controls.y).toBe(true)
    expect(controls.y + controls.height).toBeLessThanOrEqual(epochs.y)
  }
})

test('Запись · запуск из истории места и возврат из архива к тому же месту записи', async ({ page }) => {
  await openWorld(page)
  await play(page)
  await advance(page, 0, 7_510)
  const saved = await pauseAndSave(page, 7_510)
  const aru = saved.population!.find(group => group.tribeId === 'aru')!
  const card = await expectPopulation(page, tribes.aru, aru.population)
  await button(card, 'История места').click()
  const archive = history(page)
  await archive.getByRole('combobox', { name: 'Момент партии' }).selectOption('3000')
  await button(archive, 'Смотреть отсюда').click({ timeout: 3000 })
  await expect(timer(page)).toHaveText(/^05:0[1-9]$/)
  await button(page, 'Пауза').click()
  const stopped = await scrubber(page).inputValue()
  await button(card, 'История места').click()
  await button(archive, 'К записи').click()
  await expect(scrubber(page)).toHaveValue(stopped)
  await button(page, 'К настоящему').click()
  await waitForTick(page, 7510)
  expect((await readSave(page, seed))?.record).toEqual(saved.record)
})

test('Народы · 15 племён сохраняют имена и позиции во время перемотки и после загрузки', async ({ page }) => {
  await openWorld(page, '19')
  const rows = page.getByRole('group', { name: 'Племена' }).getByRole('button')
  await expect(rows).toHaveCount(15)
  const names = await rows.allTextContents()
  expect(new Set(names).size).toBe(15)
  const start = await live(page)
  await play(page)
  await advance(page, 0, 18_000)
  const saved = await savedAt(page, '19', 18_000)
  await reloadAt(page, 18_000)
  await expect(rows).toHaveText(names)
  expect((await live(page)).population).toEqual(saved.population)
  await scrubber(page).press('Home')
  await expect(timer(page)).toHaveText('00:00')
  await expect(rows).toHaveText(names)
  await expectPopulation(page, names[14], start.population[14].population)
  await button(page, 'К настоящему').click()
  expect((await live(page)).events).toEqual(saved.events)
})

test('Новый мир · во время подтверждения время стоит, после отмены продолжается', async ({ page }) => {
  await openWorld(page)
  await play(page)
  await advance(page, 0, 30)
  for (const [i, escape] of [false, true].entries()) {
    await button(page, 'Новый мир').click()
    const dialog = page.getByRole('dialog', { name: 'Создать новый мир?' })
    await expect(dialog).toBeVisible()
    await passTime(page, 10_000)
    if (escape) await page.keyboard.press('Escape')
    else await button(dialog, 'Отмена').click()
    await expect(button(page, 'Пауза')).toBeEnabled()
    const from = 30 + 10 * i
    await advance(page, from, from + 10)
  }
})

test('Прошлый мир · возвращает обе партии с сохранённого шага, в том числе после перезагрузки', async ({ page }) => {
  const back = button(page, 'Вернуть прошлый мир')
  await openWorld(page, '19')
  await expect(back).toHaveCount(0)
  await play(page)
  await advance(page, 0, 75)
  const first = await live(page)
  const second = await startAnotherWorld(page)
  const other = await live(page)
  await back.click({ timeout: 5000 })
  await expect(page).toHaveURL(/[?&]seed=19$/)
  await waitForTick(page, 75)
  expect(await live(page)).toEqual(first)
  await reloadAt(page, 75)
  await page.setViewportSize({ width: 390, height: 844 })
  await button(page, 'Ещё').click()
  await back.click()
  await expect(page).toHaveURL(url => url.searchParams.get('seed') === second)
  await waitForTick(page, 10)
  expect(await live(page)).toEqual(other)
  await expect(button(page, 'Пуск')).toBeEnabled()
})

test('Прошлый мир · единственное старое сохранение доступно и без истории посещений', async ({ page }) => {
  await openWorld(page, '20')
  await play(page)
  await advance(page, 0, 30)
  await pauseAndSave(page, 30, '20')
  await page.evaluate(() => localStorage.clear())
  await openWorld(page, '19')
  await button(page, 'Вернуть прошлый мир').click({ timeout: 5000 })
  await expect(page).toHaveURL(/[?&]seed=20$/)
  await waitForTick(page, 30)
})
