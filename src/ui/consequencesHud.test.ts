import { createElement, createRef } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { createPlayback } from '../scene/playback'
import type { Automation, ClimateView, Community, Connection, Crisis, PlaceFrame, Snapshot, StoryEvent } from '../sim/protocol'
import type { WorldMap } from '../world/types'
import { routeGeometry } from './HistoryRoutes'
import { OrbitHud } from './OrbitHud'
import { PlaceHistory, placeForHistoryEvent } from './PlaceHistory'

const world: WorldMap = {
  seed: 'eyra', seaLevel: 0, generatorVersion: 1, starts: [], faces: [], usedFallback: false,
  cells: [[0, 0, 1], [1, 0, 0], [0, 1, 0], [0, -1, 0]].map((direction, id) => ({
    id, direction: direction as [number, number, number], height: 0.02, moisture: 0, biome: 'beach',
    food: 0, freshWater: false, neighbors: [], downstream: null,
  })),
}
const weather: ClimateView = { temperature: 12, rain: 0, snow: 0, ice: 0, regions: [], rivers: [] }
const help: StoryEvent = {
  id: 'help-10000', tick: 10000, cellId: 0, kind: 'help', title: 'Огни на воде',
  participants: ['aru', 'neya'], reason: 'Лодки нашли безопасную бухту.', causeIds: [],
}
const action: StoryEvent = {
  id: 'response-17700', tick: 17700, cellId: 1, kind: 'automation-response', title: 'Лодки вышли на воду',
  participants: ['aru', 'neya'], reason: 'Рыбаки подали сигнал с другого берега.', causeIds: [],
}
const community: Community = {
  tribeId: 'aru', cellId: 0, nextCellId: null, progress: 0, trail: [], route: [], boats: false,
  population: 120, food: 80, mood: 'Надежда', goal: 'Восстановление', reason: 'Жители возвращаются.',
  memory: {
    moodReason: 'Соседи помогли вывезти семьи.',
    relations: [{ tribeId: 'neya', trust: 1, sourceEventId: help.id, reason: 'Нэя подали знак лодкам.' }],
    beliefs: [{
      name: 'Хранители переправы', cellId: 0, sourceEventId: help.id, foundedAt: help.tick,
      hospitality: true, reason: 'В память о спасении.', practice: 'В годовщину зажигают фонари.',
    }],
  },
}
const uprising: Automation = {
  checked: true, level: 'city', uprising: true, blackout: ['aru'], cities: [{ tribeId: 'aru', level: 'city', forecasts: 1 }],
}
const before: PlaceFrame = {
  tick: 17400, seaLevel: 0, weather, events: [], communities: [community],
  links: [{ from: 'aru', to: 'neya', mode: 'bridge', path: [0], span: [0], trips: 4, closed: true }],
  crises: [{
    kind: 'damBreak', phase: 'recovery', eventId: 'dam', tribeId: 'aru', cellId: 0, cells: [0],
    startedAt: 17350, until: 17600, losses: 0, evacuated: 18, refuge: 0, blackout: true, forecast: true,
  }],
  automation: uprising,
}
const after: PlaceFrame = {
  ...before, tick: 17700, crises: [],
  automation: { ...uprising, eventId: action.id },
}
const end: PlaceFrame = {
  ...after, tick: 18000,
  links: before.links.map(link => ({ ...link, ferryActive: true })),
  automation: { ...uprising, response: 'ferry' },
}
const noop = () => {}

function hud(snapshot: Snapshot, selected: Community['tribeId'] | null = 'aru') {
  return renderToStaticMarkup(createElement(OrbitHud, {
    world, snapshot, stock: null, selected, finished: false,
    eventRef: createRef<HTMLElement>(), resetSeed: noop, onRestart: noop, onAlternate: noop, onOpenHistory: noop,
  }))
}

function archive(frame: PlaceFrame, frames: readonly PlaceFrame[], tribeId: Community['tribeId'] | undefined,
  events: readonly StoryEvent[] = [help], cellId = 0) {
  return renderToStaticMarkup(createElement(PlaceHistory, {
    world, place: { cellId, tribeId }, frame, frames, events,
    eventRef: createRef<HTMLElement>(), onSelect: noop, onClose: noop, onNavigate: noop,
  }))
}

it('показывает настроение, влияние обычая и ссылку на конкретный источник доверия', () => {
  const html = hud({ ...before, history: [before], events: [help] })
  expect(html).toContain('Надежда')
  expect(html).toContain('Соседи помогли вывезти семьи.')
  expect(html).toContain('Хранители переправы')
  expect(html).toContain('В годовщину зажигают фонари.')
  expect(html).toContain('даже при нейтральных отношениях')
  expect(html).toContain('Священное место · Побережье')
  expect(html).toMatch(/<a[^>]*aria-label="Источник доверия · Огни на воде"[^>]*>/)
})

it('показывает последствия и полномочия машин из выбранного кадра', () => {
  const frames = [before, after, end]
  const events = [help, action]
  const early = archive(before, frames, 'aru', events)
  expect(early).toContain('Соседи помогли вывезти семьи.')
  expect(early).toContain('Прорыв плотины')
  expect(early).toContain('Эвакуировано · 18')
  expect(early).toContain('Без электричества')
  expect(early).toContain('Мост · Ару и Нэя · Закрыт')
  expect(early).toContain('Управление городскими службами')
  expect(early).toContain('Машины перестали выполнять распоряжения людей.')
  expect(early).not.toContain('Между берегами снова ходит паром.')
  expect(early).not.toContain(action.reason)
  expect(early).toMatch(/<button[^>]*aria-pressed="true"[^>]*>29:00<\/button>/)
  const late = archive(after, frames, undefined, events)
  expect(late).not.toContain('Между берегами снова ходит паром.')
  expect(late).toContain('Без электричества · Ару')
  expect(late).toContain(action.reason)
  expect(late).not.toContain('Прорыв плотины')
  expect(late).toMatch(/<button[^>]*aria-pressed="true"[^>]*>29:30<\/button>/)
  const finished = archive(end, frames, undefined, events)
  expect(finished).toContain('Между берегами снова ходит паром.')
  expect(finished).toContain('Мост · Ару и Нэя · Закрыт · Ходит независимый паром')
})

it.each([
  {
    response: 'restored', title: 'Переселение сняло блокаду',
    reason: 'Жители переселились, и их новые адреса остались вне машинной блокады.',
    oldReason: 'Независимые бригады восстановили связь, питание и доступ к проездам.',
    misleading: 'Службы вернули управление и открыли пути.', fallback: 'Блокада снята.',
  },
  {
    response: 'isolated', title: 'Связь с прежними городами не восстановлена',
    reason: 'По захваченным адресам больше нет действующих служб.',
    oldReason: 'Лодки и независимые службы не смогли восстановить сообщение. Блокада продолжается.',
    misleading: 'Города остались отрезаны.', fallback: 'Сообщение не восстановлено.',
  },
] as const)('показывает фактическую причину финального исхода $response', ({ response, title, reason, oldReason, misleading, fallback }) => {
  const episode = { ...action, id: `outcome-${response}`, tick: end.tick, kind: `automation-${response}`, title, reason }
  const frame: PlaceFrame = {
    ...end, links: [], automation: { ...uprising, blackout: [], response, eventId: episode.id },
  }
  for (const html of [hud({ ...frame, events: [episode] }), archive(frame, [frame], 'aru', [episode])]) {
    expect(html).toContain(reason)
    expect(html).not.toContain(misleading)
    expect(html).not.toContain(fallback)
  }
  const legacy = response === 'isolated' ? { ...frame, automation: { ...uprising, response, eventId: episode.id } } : frame
  expect(archive(legacy, [legacy], 'aru', [{ ...episode, reason: oldReason }])).toContain(oldReason)
  expect(archive(frame, [frame], 'aru', [])).toContain(fallback)
  expect(archive(frame, [frame], 'aru', [{ ...episode, reason: ' ' }])).toContain(fallback)
})

it('не предлагает точные отметки без кадров и сохраняет текст при отсутствии события-источника', () => {
  const early = { ...before, tick: 17399 }
  const html = archive(early, [early], 'aru', [])
  expect(html).not.toContain('29:00')
  expect(html).not.toContain('29:30')
  expect(html).not.toContain('Огни на воде')
  expect(html).toContain('Нэя подали знак лодкам.')
})

it('показывает мирный исход и пользу предупреждений без ложного отключения', () => {
  const peaceful: PlaceFrame = {
    ...before, crises: [],
    automation: { ...uprising, uprising: false, blackout: [] },
    links: before.links.map(link => ({ ...link, closed: false })),
  }
  const html = archive(peaceful, [peaceful], 'aru')
  expect(html).toContain('Восстания не произошло.')
  expect(html).toContain('Сбывшиеся предупреждения · 1')
  expect(html).not.toContain('Без электричества')
  expect(html).toContain('Мост · Ару и Нэя</li>')
})

it('различает два города одного народа по дому в HUD и архиве', () => {
  const town = (home: number, mood: string): Community => ({
    ...community, cellId: home, mood,
    society: {
      home, ancestry: ['aru'], skills: [], buildings: ['city'], generation: 1, endurance: 0, adaptation: 0,
      trips: 0, local: { ...weather, biome: 'beach', freshWater: true, food: 1 },
    },
  })
  const safe = town(0, 'Спокойствие')
  const captured = town(1, 'Тревога')
  const frame: PlaceFrame = {
    ...before, communities: [safe, captured], links: [],
    automation: { ...uprising, cities: [
      { tribeId: 'aru', home: 0, level: 'advice', forecasts: 1 },
      { tribeId: 'aru', home: 1, level: 'defense', forecasts: 7 },
    ] },
    crises: [{ ...before.crises![0], home: 1, cellId: 1, cells: [1] }],
  }
  for (const html of [hud({ ...frame, events: [] }), archive(frame, [frame], 'aru')]) {
    expect(html).toContain('Ару · Прогнозы и советы')
    expect(html).not.toContain('Ару · Управление службами и обороной')
    expect(html).not.toContain('Сбывшиеся предупреждения · 7')
    expect(html).not.toContain('Без электричества')
    expect(html).not.toContain('Ару · Тревога')
  }
  const remote = archive(frame, [frame], 'aru', [], 1)
  expect(remote).toContain('Ару · Управление службами и обороной')
  expect(remote).toContain('Без электричества · Ару')
  expect(remote).toContain('Ару · Тревога')
  expect(remote).not.toContain('Ару · Прогнозы и советы')

  const between: PlaceFrame = {
    ...frame, links: [{ from: 'aru', to: 'aru', mode: 'road', path: [0, 2, 1], span: [], trips: 1 }],
  }
  const roadHistory = archive(between, [between], undefined, [], 2)
  expect(roadHistory).toContain('<li><strong>Ару · Прогнозы и советы</strong><p>Сбывшиеся предупреждения · 1</p></li>')
  expect(roadHistory).toContain('<li><strong>Ару · Управление службами и обороной</strong><p>Сбывшиеся предупреждения · 7</p><p>Без электричества</p></li>')

  const legacy = { ...frame, communities: [safe], crises: before.crises, automation: uprising }
  expect(archive(legacy, [legacy], 'aru')).toContain('Без электричества · Ару')
})

function neyaCity(home: number, port?: number): Community {
  return {
    ...community, tribeId: 'neya', cellId: home, memory: undefined,
    society: {
      home, port, ancestry: ['neya'], skills: [], buildings: port === undefined ? ['city'] : ['city', 'port'],
      generation: 1, endurance: 0, adaptation: 0, trips: 0,
      local: { ...weather, biome: 'beach', freshWater: true, food: 1 },
    },
  }
}

it('показывает отключение у соседа при затоплении дома или порта только в активных фазах', () => {
  const neighbor = neyaCity(1, 2)
  for (const flooded of [1, 2]) {
    for (const phase of ['impact', 'recovery', 'warning', 'trace'] as const) {
      const crisis: Crisis = { ...before.crises![0], home: 0, phase, cells: [0, flooded] }
      const frame = { ...before, communities: [community, neighbor], crises: [crisis], automation: undefined }
      const active = phase === 'impact' || phase === 'recovery'
      for (const html of [hud({ ...frame, events: [] }, 'neya'), archive(frame, [frame], 'neya', [], 1)]) {
        expect(html.includes('Без электричества'), `ячейка ${flooded}, фаза ${phase}`).toBe(active)
        if (active) expect(html).toContain('Прорыв плотины')
      }
      if (flooded === 2 && active) expect(archive(frame, [frame], undefined, [], 2)).toContain('Без электричества')
      if (!active) expect(hud({ ...frame, events: [] })).not.toContain('Без электричества')
    }
  }
})

it('учитывает адрес второй стороны войны и показывает мир до боёв без следа бедствия', () => {
  const participant = neyaCity(1)
  const bystander = neyaCity(3)
  const war: Crisis = {
    kind: 'war', phase: 'trace', eventId: 'war-warning', tribeId: 'aru', home: 0, other: 'neya', otherHome: 1,
    cellId: 0, cells: [0, 3], startedAt: 17400, until: 17400,
  }
  const frame = { ...before, communities: [community, participant, bystander], crises: [war], automation: undefined, links: [] }
  for (const html of [hud({ ...frame, events: [] }, 'neya'), archive(frame, [frame], 'neya', [], 1)]) {
    expect(html).toContain('Мирное соглашение')
    expect(html).toContain('Ару и Нэя')
    expect(html).not.toContain('След бедствия')
    expect(html).not.toContain('Торговля между общинами приостановлена.')
  }
  expect(archive(frame, [frame], 'neya', [], 3)).not.toContain('Бедствия и восстановление')
  expect(hud({ ...frame, communities: [bystander, participant], events: [] }, 'neya')).not.toContain('Бедствия и восстановление')

  const fought = { ...frame, crises: [{ ...war, impactId: 'war-impact' }] }
  expect(archive(fought, [fought], 'neya', [], 1)).toContain('Война · След бедствия')
})

it('при двух мостах открывает место события по пролёту из его кадра', () => {
  const secondBridge = { ...before.links[0], from: 'siv', to: 'toro', path: [1], span: [1] } as const
  const response = { ...action, participants: ['siv', 'toro'] } as const
  const responseFrame = { ...after, links: [...after.links, secondBridge] }
  const html = archive(responseFrame, [before, responseFrame], undefined, [response])
  expect(html).toContain('Мост · Ару и Нэя · Закрыт')
  expect(html).not.toContain('Мост · Сив и Торо')
  expect(html).toContain(`Место события · ${response.title}`)
  expect(placeForHistoryEvent(response, { ...end, history: [responseFrame], events: [response] }))
    .toMatchObject({ cellId: secondBridge.span[0], event: response, framing: 'bridge' })
})

const warning: StoryEvent = { ...help, id: 'warning', tick: 11400, kind: 'warning', title: 'Предупреждение о паводке' }
const flood: StoryEvent = { ...help, id: 'impact', tick: 11450, kind: 'flood', title: 'Паводок', causeIds: [warning.id] }
const cancelled: StoryEvent = { ...flood, id: 'cancelled', kind: 'trade-paused', title: 'Рейс остановлен' }
const floodCrisis: NonNullable<PlaceFrame['crises']>[number] = {
  ...before.crises![0], kind: 'flood', eventId: warning.id, startedAt: flood.tick,
}

it('показывает паводок, оставляя его причину и остановленный рейс доступными в HUD', () => {
  const html = hud({ ...before, tick: 11451, events: [warning, flood, cancelled], crises: [floodCrisis] }, null)
  expect(html).toMatch(/id="story-title"[^>]*>Паводок<\/h2>/)
  expect(html).toMatch(/aria-label="Предыдущие причины"[\s\S]*?<button[^>]*>Предупреждение о паводке<\/button>/)
  expect(html).toMatch(/<summary[^>]*>Хроника <span>3<\/span>[\s\S]*?<span>Рейс остановлен<\/span>/)
})

it('берёт точный ID бедствия из кадра события и сохраняет порядок событий по времени', () => {
  const otherFlood = { ...flood, id: 'another-flood', title: 'Другой паводок' }
  const snapshot = {
    ...before, tick: 11451, events: [warning, flood, otherFlood, cancelled], crises: [],
    history: [{ ...before, tick: flood.tick, crises: [{ ...floodCrisis, impactId: flood.id }] }],
  }
  expect(hud(snapshot, null)).toMatch(/id="story-title"[^>]*>Паводок<\/h2>/)
  expect(hud({ ...snapshot, events: [...snapshot.events, { ...cancelled, tick: snapshot.tick }] }, null))
    .toMatch(/id="story-title"[^>]*>Рейс остановлен<\/h2>/)
})

it.each([[17400, 'automation-check'], [17700, 'automation-response'], [17700, 'automation-benefit']] as const)(
  'на %s ставит событие %s между финалом и бедствием', (tick, kind) => {
    const machine = { ...action, tick, kind }
    const events = [machine, { ...flood, tick }, { ...cancelled, tick }]
    const snapshot = { ...before, tick, events, crises: [{ ...floodCrisis, impactId: flood.id }] }
    expect(hud(snapshot, null)).toMatch(/id="story-title"[^>]*>Лодки вышли на воду<\/h2>/)
    const finished = { ...machine, id: 'finished', title: 'Финал', kind: 'finished' }
    expect(hud({ ...snapshot, events: [finished, ...events] }, null)).toMatch(/id="story-title"[^>]*>Финал<\/h2>/)
    expect(hud({ ...snapshot, events: events.map(event => ({ ...event, tick: tick + 1 })) }, null))
      .toMatch(/id="story-title"[^>]*>Паводок<\/h2>/)
  },
)

const road: Connection = { ...before.links[0], mode: 'road', path: [0, 2, 1], span: [], closed: false }
const bypass: Connection = { ...road, closed: true, detour: [0, 3, 1] }

it('в архиве показывает обход со старой дороги и с ячейки обхода', () => {
  const frame = { ...before, links: [bypass] }
  for (const cellId of [0, 2, 3]) {
    expect(archive(frame, [frame], undefined, [], cellId)).toContain('Дорога · Ару и Нэя · Закрыта · Временный обход')
  }
  const reopened = { ...frame, links: [road] }
  expect(archive(reopened, [reopened], undefined)).not.toContain('Временный обход')
})

it('рисует только обход, сохраняя исходные входы в историю дороги', () => {
  function positions(link: Connection, cellId: number) {
    const frame = createPlayback(world, { ...before, communities: [], events: [], links: [link] })
    const geometry = routeGeometry(frame, { cellId })
    const coordinates = geometry.getAttribute('position').array
    geometry.dispose()
    return coordinates
  }

  const expected = positions({ ...road, path: bypass.detour! }, 0)
  expect(expected.length).toBeGreaterThan(0)
  expect(positions(road, 0)).not.toEqual(expected)
  for (const cellId of [0, 1, 2, 3]) expect(positions(bypass, cellId)).toEqual(expected)
  expect(positions({ ...road, closed: true }, 0)).toHaveLength(0)
  expect(bypass.path).toEqual([0, 2, 1])
})
