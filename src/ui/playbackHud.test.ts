import { createElement, createRef } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import type { Snapshot } from '../sim/protocol'
import type { TribeId, WorldMap } from '../world/types'
import { OrbitHud } from './OrbitHud'
import { PlaybackControls } from './Timeline'

const world: WorldMap = {
  seed: 'eyra', seaLevel: 0, generatorVersion: 1, cells: [], starts: [], faces: [], usedFallback: false,
}
const snapshot: Snapshot = {
  tick: 7500,
  seaLevel: 0,
  communities: [{
    tribeId: 'neya', cellId: 0, nextCellId: null, progress: 0, trail: [], route: [], boats: false,
    population: 120, food: 80, mood: 'Спокойствие', goal: 'Рыболовство', reason: 'Есть запасы.',
  }],
  events: [
    { id: 'shore', tick: 7490, cellId: 0, kind: 'land', title: 'Показался берег', participants: [], reason: 'Море отступило.', causeIds: [] },
    { id: 'walk', tick: 7500, cellId: 3, kind: 'walk', title: 'Ару в пути', participants: ['aru'], reason: 'Не хватает пищи.', causeIds: ['shore'] },
  ],
}
const noop = () => {}

function hud(mode: 80 | 10 | null, current = snapshot, selected: TribeId | null = null, map = world) {
  return renderToStaticMarkup(createElement(OrbitHud, {
    world: map, snapshot: current, selected, stock: mode, finished: false, eventRef: createRef<HTMLElement>(), resetSeed: noop, onRestart: noop, onAlternate: noop,
  }))
}

it('показывает календарь на финише и оставляет доступным повтор', () => {
  const html = renderToStaticMarkup(createElement(PlaybackControls, {
    stock: 10, tick: 10800, paused: true, speed: 2, finished: true, available: false,
    onToggle: noop, onSpeed: noop, onRestart: noop, onAlternate: noop,
  }))
  expect(html).toMatch(/role="timer"[^>]*>18:00<\/span>/)
  expect(html).toMatch(/<button[^>]*>Сначала<\/button>/)
  expect(html).toMatch(/<button[^>]*>Другой исход<\/button>/)
})

it('связывает подпись на карте с последним событием и его причиной', () => {
  const html = hud(80)
  expect(html).toContain('data-event-cell="3"')
  expect(html).toContain('Не хватает пищи.')
  expect(html).toContain('aria-label="Выбрать Ару из участников события"')
  expect(html).toContain('Показался берег')
})

it('даёт подробности из снимка даже при отсутствии исходной стоянки', () => {
  const html = hud(80, snapshot, 'neya')
  expect(html).toContain('Рыболовство')
  expect(html).toContain('Спокойствие')
  expect(html).toContain('120')
  expect(html).toContain('Есть запасы.')
  expect(html).not.toContain('data-event-cell')
})

it('сохраняет выноску первого рассвета в обычном мире', () => {
  const html = hud(null, { ...snapshot, tick: 0, events: [] })
  expect(html).toContain('data-dawn="true"')
  expect(html).not.toContain('data-event-cell')
})

it('показывает осушенное мелководье как отмель, а затопленное — как пролив для лодок', () => {
  const map: WorldMap = {
    ...world, cells: [{
      id: 0, direction: [0, 0, 1], height: 0.02, moisture: 0, biome: 'shallow',
      food: 0, freshWater: false, neighbors: [], downstream: null,
    }],
  }
  expect(hud(80, snapshot, 'neya', map)).toContain('Песчаная отмель')
  const flooded = { ...snapshot, seaLevel: 0.02, communities: [{ ...snapshot.communities[0], boats: true }] }
  expect(hud(80, flooded, 'neya', map)).toContain('Пролив')
})

it('называет и показывает знаки всех племён нового мира, в том числе за горизонтом', async () => {
  const { newGame, snapshotOf } = await import('../sim/engine')
  const { tribes } = await import('../world/types')
  const state = newGame('19')
  const html = hud(null, snapshotOf(state), null, state.map)
  expect(html).toContain('15 племён')
  for (const { tribeId } of state.map.starts) {
    expect(html).toContain(tribes[tribeId].name)
  }
  expect(html.match(/<svg[^>]*><\/svg>/g)).toBeNull()
})
