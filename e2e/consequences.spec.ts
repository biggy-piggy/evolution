import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Automation, PlaceFrame, Reply, Snapshot, StoryEvent } from '../src/sim/protocol'
import type { TribeId } from '../src/world/types'

type Ready = Extract<Reply, { type: 'ready' }>
type Playback = Extract<Reply, { type: 'snapshot' | 'finished' }>
type Milestone = Pick<PlaceFrame, 'tick' | 'automation' | 'events' | 'links'>

declare global {
  interface Window {
    consequencesProbe: {
      worker?: Worker
      ready?: Ready
      latest?: Playback
      error?: string
      ticks: number[]
      events: StoryEvent[]
      frames: Milestone[]
    }
  }
}

test.use({ channel: process.env.EVOLUTION_E2E_SYSTEM_CHROME === '1' ? 'chrome' : undefined })

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.route(/\/assets\/world\.worker-[\w-]+\.js$/, async route => {
    const response = await route.fetch()
    expect(response.ok(), 'Доступен production Worker').toBe(true)
    // Keep the production runtime, its interval and its messages. Only control elapsed time.
    const clock = `
      (() => {
        let milliseconds = 0;
        Object.defineProperty(performance, 'now', { value: () => milliseconds });
        self.addEventListener('message', event => {
          if (event.data?.type !== 'consequences-e2e-clock') return;
          event.stopImmediatePropagation();
          milliseconds = Math.max(milliseconds, event.data.milliseconds);
        });
      })();
    `
    await route.fulfill({ response, body: clock + await response.text() })
  })

  await page.addInitScript(() => {
    const probe: Window['consequencesProbe'] = { ticks: [], events: [], frames: [] }
    const milestones = ({ history }: Snapshot): Milestone[] =>
      (history ?? []).filter(frame => [17_400, 17_700, 18_000].includes(frame.tick))
        .map(({ tick, automation, events, links }) => ({ tick, automation, events, links }))
    window.consequencesProbe = probe
    window.Worker = new Proxy(window.Worker, {
      construct(Worker, args) {
        const worker = new Worker(...args as [string | URL, WorkerOptions?])
        worker.addEventListener('message', ({ data, isTrusted }: MessageEvent<Reply>) => {
          if (!isTrusted) return
          if (data.type === 'ready') {
            probe.worker = worker
            probe.ready = data
            probe.latest = undefined
            probe.error = undefined
            probe.ticks = []
            probe.events = [...data.snapshot.events]
            probe.frames = milestones(data.snapshot)
          }
          if (worker !== probe.worker || data.sessionId !== probe.ready?.sessionId) return
          if (data.type === 'error') probe.error = data.message
          if (data.type !== 'snapshot' && data.type !== 'finished') return
          probe.latest = data
          probe.ticks.push(data.snapshot.tick)
          // Each append packet carries only new events and historical frames.
          probe.events = data.append ? [...probe.events, ...data.snapshot.events] : [...data.snapshot.events]
          const frames = milestones(data.snapshot)
          probe.frames = data.append ? [...probe.frames, ...frames] : frames
        })
        return worker
      },
    })
  })
})

const tribeNames: Record<TribeId, string> = { aru: 'Ару', neya: 'Нэя', toro: 'Торо', kai: 'Кай', siv: 'Сив' }
const authorityNames = {
  advice: 'Прогнозы и советы',
  city: 'Управление городскими службами',
  defense: 'Управление службами и обороной',
}
const ferryText = 'Между берегами снова ходит паром.'
const peaceText = 'Восстания не произошло.'
const uprisingText = 'Машины перестали выполнять распоряжения людей.'
const button = (parent: Page | Locator, name: string) => parent.getByRole('button', { name, exact: true })
const region = (parent: Page | Locator, name: string) => parent.getByRole('region', { name, exact: true })
const timer = (page: Page) => page.getByRole('timer', { name: 'Время мира', exact: true })
const rail = (page: Page) => region(page, 'Мир и события')
const archive = (page: Page) => region(page, 'История места')
const moment = (page: Page) => archive(page).getByRole('combobox', { name: 'Момент партии', exact: true })

async function openWorld(page: Page, seed: string) {
  const query = new URLSearchParams({ seed })
  await page.goto(`./?${query}`)
  await expect(button(page, 'Пуск')).toBeEnabled({ timeout: 15_000 })
  await expect(button(page, '1×')).toHaveAttribute('aria-pressed', 'true')
  await expect(timer(page)).toHaveText('00:00')
  const ready = await page.evaluate(() => {
    const { ready } = window.consequencesProbe
    return ready && { seed: ready.map.seed, starts: ready.map.starts.length, tick: ready.snapshot.tick }
  })
  expect(ready, 'Production Worker прислал начальное состояние выбранного мира')
    .toEqual({ seed, starts: 5, tick: 0 })
  await button(page, 'Пуск').click()
  await expect(button(page, 'Пауза')).toBeEnabled()
}

async function advanceTo(page: Page, tick: number, time: string) {
  await page.evaluate(tick => {
    const { worker } = window.consequencesProbe
    if (!worker) throw new Error('Production Worker партии не подключён')
    worker.postMessage({ type: 'consequences-e2e-clock', milliseconds: tick * 100 })
  }, tick)
  await expect.poll(() => page.evaluate(() => {
    const { latest, error } = window.consequencesProbe
    if (error) throw new Error(`Production Worker: ${error}`)
    return latest && { tick: latest.snapshot.tick, type: latest.type }
  }), { timeout: 15_000 }).toEqual({ tick, type: tick === 18_000 ? 'finished' : 'snapshot' })
  await expect(timer(page)).toHaveText(time)
}

function readWorker(page: Page) {
  return page.evaluate(() => {
    const { latest, events, ticks, frames } = window.consequencesProbe
    if (!latest) throw new Error('Production Worker не прислал снимок партии')
    const { automation, communities, links } = latest.snapshot
    return {
      automation, events, ticks, frames,
      communities: communities.map(({ tribeId, memory }) => ({ tribeId, memory })),
      links: links ?? [],
    }
  })
}

function readAruFlood(page: Page) {
  return page.evaluate(() => {
    const { ready, latest, events } = window.consequencesProbe
    const snapshot = latest?.snapshot
    const flood = snapshot?.crises?.find(crisis => crisis.kind === 'flood' && crisis.tribeId === 'aru')
    const aru = snapshot?.communities.find(group => group.tribeId === 'aru')
    if (!ready || !snapshot || !flood || !aru?.society) throw new Error('В снимке Worker нет паводка Ару или поселения')
    const refuge = flood.refuge === undefined ? undefined : ready.map.cells[flood.refuge]
    const ferry = snapshot.links?.find(link => link.from === 'aru' && link.to === 'neya' && link.mode === 'ferry')
    return {
      flood,
      aru: { cellId: aru.cellId, home: aru.society.home, route: aru.route },
      dryRefuge: refuge !== undefined && refuge.height > snapshot.seaLevel,
      ferry: ferry && { closed: !!ferry.closed, crossesFlood: ferry.path.some(id => flood.cells.includes(id)) },
      event: events.find(event => event.kind === 'flood' && event.causeIds.includes(flood.eventId)),
      archived: snapshot.history?.find(frame => frame.tick === snapshot.tick)?.crises
        ?.find(crisis => crisis.eventId === flood.eventId),
    }
  })
}

async function selectTribe(page: Page, tribeId: TribeId) {
  const name = tribeNames[tribeId]
  const tribe = button(page.getByRole('group', { name: 'Племена', exact: true }), name)
  if (await tribe.getAttribute('aria-pressed') !== 'true') await tribe.click()
  await expect(tribe).toHaveAttribute('aria-pressed', 'true')
  const card = region(rail(page), name)
  await expect(card).toBeVisible()
  return card
}

async function expectDecision(panel: Locator, automation: Automation) {
  const hud = region(panel, 'Полномочия машин')
  await expect(hud.getByText(automation.uprising ? uprisingText : peaceText, { exact: true })).toBeVisible()
  await expect(hud.getByText(automation.uprising ? peaceText : uprisingText, { exact: true })).toHaveCount(0)
  const level = automation.level
  if (level) await expect(hud.getByText(`На планете · ${authorityNames[level]}`, { exact: true })).toBeVisible()
  return hud
}

test.describe('1440×810', () => {
  test.use({ viewport: { width: 1440, height: 810 } })

  test('D1 · карточка Ару связывает обычай с реальным спасением и его местом', async ({ page }) => {
    test.setTimeout(45_000)
    await openWorld(page, 'eyra')
    await advanceTo(page, 18_000, '30:00')
    const card = await selectTribe(page, 'aru')
    const { communities, events } = await readWorker(page)
    const custom = communities.find(group => group.tribeId === 'aru')?.memory?.beliefs.find(belief => belief.hospitality)
    const customs = region(card, 'Обычаи')
    await expect.soft(customs, 'В карточке Ару виден обычай гостеприимства').toBeVisible()
    expect(custom, 'Production Worker сохранил обычай гостеприимства Ару').toBeDefined()
    if (!custom) return

    const source = events.find(event => event.id === custom.sourceEventId)
    expect(source).toMatchObject({ kind: 'rescue', cellId: custom.cellId })
    if (!source) return
    expect(source.participants).toEqual(expect.arrayContaining(['aru', 'neya']))
    expect(custom.foundedAt).toBe(source.tick)
    const item = customs.getByRole('listitem').filter({ hasText: custom.name })
    for (const text of [custom.name, custom.reason, custom.practice]) {
      await expect(item.getByText(text, { exact: true })).toBeVisible()
    }
    await expect(item.getByText(/даже при нейтральных отношениях/)).toBeVisible()

    const sacredPlace = item.getByRole('button', { name: /^Священное место/ })
    await sacredPlace.click()
    await expect(archive(page)).toHaveAttribute('data-event-cell', String(custom.cellId))
    await expect(moment(page)).toHaveValue(String(custom.foundedAt))
    await expect(archive(page).getByText(source.title, { exact: true })).toBeVisible()
    await button(archive(page), 'К настоящему').click()
    await expect(sacredPlace).toBeFocused()
    await expect(timer(page)).toHaveText('30:00')
  })

  test('D2 · паводок Ару закрывает переправу, остаётся в архиве и даёт вернуться домой', async ({ page }) => {
    test.setTimeout(process.env.CI ? 150_000 : 45_000)
    const liveTime = (tick: number) => {
      const seconds = Math.floor(tick / 10)
      return [Math.floor(seconds / 60), seconds % 60].map(value => String(value).padStart(2, '0')).join(':')
    }
    const floodItem = (panel: Locator, phase: string) => region(panel, 'Бедствия и восстановление')
      .getByRole('listitem').filter({ has: page.getByText(`Наводнение · ${phase}`, { exact: true }) })
    const closedPaths = 'Пути через пострадавший район закрыты.'

    await openWorld(page, 'eyra')
    await advanceTo(page, 11_400, '19:00')
    const warning = await readAruFlood(page)
    expect(warning.flood).toMatchObject({ phase: 'warning', startedAt: 11_400 })
    expect(warning.ferry).toEqual({ closed: false, crossesFlood: true })

    const impactTick = warning.flood.until
    await advanceTo(page, impactTick, liveTime(impactTick))
    const impact = await readAruFlood(page)
    expect(impact.flood).toMatchObject({ phase: 'impact', eventId: warning.flood.eventId, startedAt: impactTick })
    expect(impact.archived).toEqual(impact.flood)
    expect(impact.ferry).toEqual({ closed: true, crossesFlood: true })
    expect(impact.dryRefuge).toBe(true)
    expect(impact.flood.cells).toContain(impact.aru.home)
    expect(impact.flood.cells).not.toContain(impact.aru.cellId)
    expect(impact.aru.cellId).toBe(impact.flood.refuge)
    expect(impact.flood.evacuated).toBeGreaterThan(0)
    const episode = impact.event
    if (!episode) throw new Error('Worker не записал эпизод паводка в хронику')
    expect(episode).toMatchObject({ tick: impactTick, cellId: impact.flood.cellId, participants: ['aru'] })

    const card = await selectTribe(page, 'aru')
    const evacuated = `Эвакуировано · ${new Intl.NumberFormat('ru').format(impact.flood.evacuated!)}`
    await expect(floodItem(card, 'В разгаре').getByText(evacuated, { exact: true })).toBeVisible()
    await expect(card.getByText('Нэя · Паром · Закрыт', { exact: true })).toBeVisible()

    const recoveryTick = impact.flood.until
    await advanceTo(page, recoveryTick, liveTime(recoveryTick))
    const recovery = await readAruFlood(page)
    expect(recovery.flood).toMatchObject({ phase: 'recovery', eventId: warning.flood.eventId })
    expect(recovery.archived).toEqual(recovery.flood)
    expect(recovery.ferry).toEqual({ closed: true, crossesFlood: true })

    const traceTick = recovery.flood.until
    await advanceTo(page, traceTick, liveTime(traceTick))
    const trace = await readAruFlood(page)
    expect(trace.flood).toMatchObject({ phase: 'trace', eventId: warning.flood.eventId })
    expect(trace.ferry).toEqual({ closed: false, crossesFlood: true })
    expect(trace.aru.route.at(-1)).toBe(warning.aru.home)
    await expect(card.getByText('Нэя · Паром', { exact: true })).toBeVisible()
    await expect(floodItem(card, 'След бедствия')).toBeVisible()
    await expect(floodItem(card, 'След бедствия').getByText(closedPaths, { exact: true })).toHaveCount(0)

    await rail(page).locator('summary').filter({ hasText: /^Хроника\s+\d+$/ }).click()
    const entry = rail(page).getByRole('listitem').filter({
      has: page.locator('time').filter({ hasText: new RegExp(`^${liveTime(impactTick)}$`) }),
    })
    await button(entry, episode.title).click()
    const history = button(region(rail(page), episode.title), 'История места')
    await history.click()
    const past = archive(page)
    await expect(past).toHaveAttribute('data-event-cell', String(impact.flood.cellId))
    await expect(moment(page)).toHaveValue(String(impactTick))
    await expect(floodItem(past, 'В разгаре').getByText(evacuated, { exact: true })).toBeVisible()
    await expect(floodItem(past, 'В разгаре').getByText(closedPaths, { exact: true })).toBeVisible()

    await moment(page).selectOption(String(recoveryTick))
    await expect(moment(page)).toHaveValue(String(recoveryTick))
    await expect(floodItem(past, 'Восстановление').getByText(closedPaths, { exact: true })).toBeVisible()
    await button(past, 'К настоящему').click()
    await expect(past).toBeHidden()
    await expect(history).toBeFocused()
    await expect(timer(page)).toHaveText(liveTime(traceTick))

    const returnTick = traceTick + 30
    await advanceTo(page, returnTick, liveTime(returnTick))
    expect((await readAruFlood(page)).aru.cellId).toBe(warning.aru.home)
  })
})

async function checkLastMinute(page: Page, seed: string, uprising: boolean) {
  await openWorld(page, seed)
  const chronicle = rail(page).locator('details').filter({
    has: page.locator('summary').filter({ hasText: /^Хроника\s+\d+$/ }),
  })

  const decision = await test.step('Один пакет 17 399 → 17 401 пересекает 29:00', async () => {
    await advanceTo(page, 17_399, '28:59')
    const before = await readWorker(page)
    expect(before.automation?.checked).toBeFalsy()
    expect(before.events.filter(event => event.kind === 'automation-check')).toHaveLength(0)

    await advanceTo(page, 17_401, '29:00')
    const after = await readWorker(page)
    expect(after.ticks.slice(before.ticks.length)).toEqual([17_401])
    expect({
      checked: after.automation?.checked,
      uprising: after.automation?.uprising,
      response: after.automation?.response,
    }, 'Production Worker принял планетарное решение после пересечения 29:00')
      .toEqual({ checked: true, uprising, response: undefined })
    const automation = after.automation!
    const checks = after.events.filter(event => event.kind === 'automation-check')
    expect(checks).toMatchObject([{ id: automation.eventId, tick: 17_400 }])
    expect(after.frames.filter(frame => frame.tick === 17_400))
      .toMatchObject([{ automation, events: expect.arrayContaining([checks[0].id]) }])
    if (uprising) {
      expect(automation.blackout.length).toBeGreaterThan(0)
      const affected = after.links.filter(link => [link.from, link.to].some(id => automation.blackout.includes(id)))
      expect(affected.filter(link => link.mode === 'bridge').length, 'Seed воспроизводит захват моста')
        .toBeGreaterThan(0)
      for (const link of affected.filter(link => link.mode === 'road' || link.mode === 'bridge')) {
        expect(link.closed).toBe(true)
        expect(link.ferryActive).toBeFalsy()
      }
    } else {
      expect(automation.blackout).toEqual([])
      expect(automation.level).toBe('city')
      expect(automation.cities.some(city => city.forecasts > 0), 'В мирном мире есть успешный прогноз').toBe(true)
    }

    const tribeId = automation.blackout[0] ?? automation.cities.find(city => city.forecasts > 0)?.tribeId ?? 'aru'
    const hud = await expectDecision(await selectTribe(page, tribeId), automation)
    if (uprising) {
      await expect(hud.getByText(`Без электричества · ${tribeNames[tribeId]}`, { exact: true })).toBeVisible()
    } else {
      const city = automation.cities.find(city => city.tribeId === tribeId)!
      const forecasts = new Intl.NumberFormat('ru-RU').format(city.forecasts)
      await expect(hud.getByText(`Сбывшиеся предупреждения · ${forecasts}`, { exact: true })).toBeVisible()
    }
    return checks[0]
  })

  const action = await test.step('Действие ветки появляется в 29:30', async () => {
    const kind = uprising ? 'automation-response' : 'automation-benefit'
    await advanceTo(page, 17_699, '29:29')
    expect((await readWorker(page)).events.filter(event => event.kind === kind)).toHaveLength(0)
    await advanceTo(page, 17_700, '29:30')
    const party = await readWorker(page)
    const actions = party.events.filter(event => event.kind === kind)
    expect(actions).toMatchObject([{ tick: 17_700, causeIds: expect.arrayContaining([decision.id]) }])
    expect(party.automation?.response).toBeUndefined()
    if (!uprising) {
      expect(party.events.some(event =>
        ['automation-forecast', 'automation-evacuation'].includes(event.kind) && actions[0].causeIds.includes(event.id),
      ), 'Хроника связывает мирное действие с подтверждённым предупреждением').toBe(true)
    }
    expect(party.frames.filter(frame => frame.tick === 17_700))
      .toMatchObject([{ automation: { checked: true, uprising }, events: expect.arrayContaining([actions[0].id]) }])
    await chronicle.locator('summary').click()
    await button(chronicle, actions[0].title).click()
    const story = region(rail(page), actions[0].title)
    await expect(story.getByText(actions[0].reason, { exact: true })).toBeVisible()
    return actions[0]
  })

  await test.step('После финиша архив 29:00 показывает исход из сохранённого кадра', async () => {
    await advanceTo(page, 18_000, '30:00')
    const final = await readWorker(page)
    expect(final.events.filter(event => event.kind === 'automation-check')).toEqual([decision])
    expect(final.frames.map(frame => frame.tick)).toEqual([17_400, 17_700, 18_000])
    const [checked, acted, finished] = final.frames
    expect(finished.automation).toEqual(final.automation)
    expect(finished.automation).toMatchObject({ checked: true, uprising })
    let anchor = decision
    let bridgeName: string | undefined
    if (uprising) {
      expect(finished.automation?.response).toBe('ferry')
      const ferry = final.events.find(event => event.kind === 'automation-ferry')
      expect(ferry).toMatchObject({ tick: 18_000, causeIds: expect.arrayContaining([action.id]) })
      anchor = ferry!
      const bridge = final.links.find(link => link.mode === 'bridge' && link.span.includes(anchor.cellId))
      expect(bridge, 'Переправа восстановлена независимым паромом у закрытого моста')
        .toMatchObject({ closed: true, ferryActive: true })
      const { from, to } = bridge!
      const sameBridge = (link: typeof bridge) => link?.mode === 'bridge' && link.from === from && link.to === to
      expect(finished.links.find(sameBridge)).toMatchObject({ closed: true, ferryActive: true })
      const earlier = checked.links.find(sameBridge)
      expect(earlier).toMatchObject({ closed: true })
      expect(earlier?.ferryActive).toBeFalsy()
      bridgeName = `Мост · ${tribeNames[from]} и ${tribeNames[to]} · Закрыт`
    } else {
      expect(finished.automation?.response).toBeUndefined()
      expect(final.events.find(event => event.kind === 'automation-peace'))
        .toMatchObject({ tick: 18_000, causeIds: expect.arrayContaining([action.id]) })
    }

    await button(chronicle, anchor.title).click()
    await expect(rail(page).getByRole('heading', { name: anchor.title, exact: true })).toBeVisible()
    const history = button(rail(page), 'История места')
    await history.click()
    await expect(archive(page)).toHaveAttribute('data-event-cell', String(anchor.cellId))

    for (const [frame, time] of [[finished, '30:00'], [checked, '29:00'], [acted, '29:30']] as const) {
      const frameButton = button(archive(page), time)
      await frameButton.click()
      await expect(frameButton).toHaveAttribute('aria-pressed', 'true')
      await expect(moment(page)).toHaveValue(String(frame.tick))
      await expect(page.getByRole('timer', { name: 'Время архива', exact: true })).toHaveText(time)
      const hud = await expectDecision(archive(page), frame.automation!)
      const ferryOutcome = hud.getByText(ferryText, { exact: true })
      if (uprising && time === '30:00') await expect(ferryOutcome).toBeVisible()
      else await expect(ferryOutcome).toHaveCount(0)
      if (bridgeName && (time === '30:00' || time === '29:00')) {
        const label = time === '30:00' ? `${bridgeName} · Ходит независимый паром` : bridgeName
        await expect(archive(page).getByText(label, { exact: true })).toBeVisible()
      }
    }
    await button(archive(page), 'К настоящему').click({ timeout: 8_000 })
    await expect(history).toBeFocused()
    await expect(timer(page)).toHaveText('30:00')
    await expect(button(page, 'Пуск')).toBeDisabled()
  })
}

test.describe('390×844', () => {
  test.use({ viewport: { width: 390, height: 844 } })
  test('D3 · мирная ветка показывает пользу прогноза и сохраняет архив', async ({ page }) => {
    test.setTimeout(process.env.CI ? 150_000 : 60_000)
    await checkLastMinute(page, 'eyra', false)
  })
})

test.describe('844×390', () => {
  test.use({ viewport: { width: 844, height: 390 } })
  test('D3 · кризисная ветка закрывает мост, а паром восстанавливает переправу', async ({ page }) => {
    test.setTimeout(45_000)
    await checkLastMinute(page, '9', true)
  })
})
