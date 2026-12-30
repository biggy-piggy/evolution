import { isDeepStrictEqual } from 'node:util'
import { expect, it } from 'vitest'
import { eyra } from '../sim/crossing'
import { advance, newGame } from '../sim/engine'
import { finalTick, tickMicros } from '../sim/time'
import { decode, decodeCheckpoint, encode } from './snapshot'

it.each([
  { seed: 'eyra', uprising: false },
  { seed: '9', uprising: true },
])('продолжает мир $seed до исходного финала', { timeout: 30_000 }, ({ seed, uprising }) => {
  const start = newGame(seed)
  const expected = advance(start, finalTick)
  expect(expected.automation).toMatchObject({ checked: true, uprising })

  const impact = expected.history?.find(frame => frame.crises?.some(crisis => crisis.phase === 'impact'))
  expect(impact).toBeDefined()
  const firstCityTick = expected.events.find(event => event.kind === 'build-city')!.tick
  const checkpoints = [...new Set([0, 7500, impact!.tick, 11451, firstCityTick, firstCityTick + 1,
    17399, 17400, 17401, 17700, finalTick])]
    .sort((a, b) => a - b)
  let part = start
  for (const tick of checkpoints) {
    part = advance(part, tick - part.tick)
    if (seed === 'eyra' && tick === 11451) expect(part.crises?.some(crisis => crisis.phase === 'impact')).toBe(true)
    const snapshot = encode(part)
    expect(snapshot.state).toBe(part)
    const stored = structuredClone(snapshot)
    const restored = decode(stored)
    expect(restored).toBe(stored.state)
    expect(isDeepStrictEqual(restored, part), `Снимок мира ${seed}, шаг ${tick}`).toBe(true)
    const finished = advance(restored, finalTick - tick)
    expect(isDeepStrictEqual(finished, expected), `Финал мира ${seed} из шага ${tick}`).toBe(true)
    if (tick === firstCityTick) expect(restored.automation).toBeUndefined()
    if (tick === firstCityTick + 1) expect(restored.automation?.checked).toBe(false)
    if (tick === 17399 && seed === '9') {
      expect(restored.automation?.checked).toBe(false)
      expect(() => decode(encode({ ...restored, automation: { ...restored.automation!, checked: true } })))
        .toThrow(/автоматики/)
      expect(() => decode(encode({ ...restored, automation: undefined }))).toThrow(/автоматики/)
    }
    if (tick === 17400) {
      expect(() => decode(encode({ ...restored, automation: undefined }))).toThrow(/решение автоматики/)
      const { automation } = restored
      expect(automation?.eventId).toBeDefined()
      expect(() => decode(encode({ ...restored, automation: {
        ...automation!, eventId: undefined, level: undefined, uprising: false, blackout: [],
      } }))).toThrow(/автоматики/)
      expect(restored.history?.find(frame => frame.tick === tick)?.automation?.uprising).toBe(uprising)
      expect(() => decode(encode({ ...restored, automation: {
        ...automation!, uprising: !uprising, blackout: [],
      } }))).toThrow(/автоматики/)
      const aliased = structuredClone(encode(restored))
      const shared = aliased.state.automation!
      expect(aliased.state.history?.find(frame => frame.tick === tick)?.automation).toBe(shared)
      shared.uprising = !uprising
      shared.blackout = []
      expect(() => decode(aliased)).toThrow(/автоматики/)
    }
    if (tick === 17700) {
      const decision = restored.events.find(event => event.kind === 'automation-check')!
      expect(() => decode(encode({ ...restored, automation: { ...restored.automation!, eventId: decision.id } })))
        .toThrow(/автоматики/)
    }
    if (tick === finalTick) {
      const history = restored.history!
      expect(() => decode(encode({ ...restored, communities: restored.communities.slice(1) }))).toThrow(/общин/)
      expect(() => decode(encode({ ...restored, history: [history[0], history.at(-1)!] }))).toThrow(/архив/)
      const eventFrame = history.find(frame => frame.events.length > 0)!
      const missingEvent = history.map(frame => frame === eventFrame ? { ...frame, events: frame.events.slice(1) } : frame)
      expect(() => decode(encode({ ...restored, history: missingEvent }))).toThrow(/архив/)
      const missingTribe = history.map(frame => frame === eventFrame ? { ...frame, communities: frame.communities.slice(1) } : frame)
      expect(() => decode(encode({ ...restored, history: missingTribe }))).toThrow(/архив/)
      expect(() => decode(encode({ ...restored, history: restored.history?.slice(0, -1) }))).toThrow(/финал/)
      expect(() => decode(encode({ ...restored, events: restored.events.filter(event => event.id !== 'finished') })))
        .toThrow(/архив/)
      expect(() => decode(encode(restored, 1))).toThrow(/неполного шага/)
    }
  }
})

it('принимает финал без решения, если к проверке у автоматики нет городов', { timeout: 15_000 }, () => {
  const before = advance(newGame('eyra'), 17399)
  const communities = before.communities.map(group => ({ ...group, population: 0 }))
  const checked = advance({ ...before, communities }, 1)
  expect(checked.automation).toEqual({ checked: true, cities: [], uprising: false, blackout: [] })
  expect(checked.events.some(event => event.kind === 'automation-check')).toBe(false)
  const restored = decode(structuredClone(encode(checked)))
  const finished = advance(restored, finalTick - restored.tick)
  expect(finished.automation).toEqual(checked.automation)
  expect(decode(encode(finished))).toBe(finished)
})

it('восстанавливает переходы паводка из сохранений на предыдущем шаге', { timeout: 15_000 }, () => {
  let state = newGame('eyra')
  for (const [tick, phase] of [[11400, 'warning'], [11450, 'impact'], [11498, 'recovery'], [11603, 'trace']] as const) {
    state = advance(state, tick - state.tick - 1)
    const next = advance(decode(structuredClone(encode(state))), 1)
    state = advance(state, 1)
    expect(next.crises?.find(crisis => crisis.tribeId === 'aru' && crisis.kind === 'flood')?.phase).toBe(phase)
    expect(isDeepStrictEqual(next, state), `Переход в фазу ${phase}`).toBe(true)
    expect(isDeepStrictEqual(decode(structuredClone(encode(next))), next)).toBe(true)
  }
})

it('продолжает сценарий перешейка с заданным расписанием воды', () => {
  const part = advance(eyra(80), 300)
  const restored = decode(structuredClone(encode(part)))
  const steps = part.endTick - part.tick
  expect(isDeepStrictEqual(advance(restored, steps), advance(part, steps))).toBe(true)
})

it('различает несовместимые версии и повреждённую запись', () => {
  const snapshot = encode(newGame('eyra'))
  expect(() => decode({ ...snapshot, schemaVersion: snapshot.schemaVersion + 1 })).toThrow(/несовместимо/)
  expect(() => decode({ ...snapshot, rulesVersion: snapshot.rulesVersion + 1 })).toThrow(/несовместимо/)
  for (const input of [null, {}, { ...snapshot, schemaVersion: '1' }, { ...snapshot, state: null }]) {
    expect(() => decode(input)).toThrow(/повреждено/)
  }
})

it('отклоняет повреждённые ссылки, архив и данные для следующего шага', () => {
  const state = newGame('eyra')
  const { map, communities: [first, ...others], history } = state
  const [frame] = history!
  const wrongCell = map.cells.length
  const cases = [
    { patch: { tick: finalTick + 1 }, message: /шаг/ },
    { patch: { rngState: 2 ** 32 }, message: /генератор/ },
    { patch: { endTick: finalTick - 1 }, message: /длительность/ },
    { patch: { geography: undefined }, message: /география/ },
    { patch: { geography: { ...map, generatorVersion: 2 } }, message: /версия генератора/ },
    { patch: { geography: { ...map, cells: [] } }, message: /карт/ },
    { patch: { map: { ...map, hazards: new Set([wrongCell]) }, seasonalMap: map }, message: /карт/ },
    { patch: { map: { ...map, hazards: [0] }, seasonalMap: map }, message: /карт/ },
    { patch: { communities: [{ ...first, route: [wrongCell] }, ...others] }, message: /общин/ },
    { patch: { communities: [others[0], ...others] }, message: /общин/ },
    { patch: { communities: [{ ...first, development: undefined }, ...others] }, message: /общин/ },
    { patch: { links: [{ from: 'aru', to: 'neya', path: [-1], mode: 'trail', trips: 0, span: [] }] }, message: /маршрут/ },
    { patch: { history: [{ ...frame, events: ['несуществующее-событие'] }] }, message: /архив/ },
    { patch: { history: [frame, frame] }, message: /архив/ },
    { patch: { events: [{ id: 'walk', tick: 0, cellId: 0, kind: 'walk', title: '', reason: '',
      participants: ['aru'], causeIds: ['walk'] }] }, message: /событий/ },
    { patch: { risks: { rain: {}, homeward: [{ tribeId: 'aru', site: wrongCell, cause: 'walk' }] } }, message: /рисков/ },
    { patch: { automation: { checked: false, uprising: true, blackout: [], cities: [] } }, message: /автоматики/ },
  ]
  for (const { patch, message } of cases) {
    expect(() => decode({ ...encode(state), state: { ...state, ...patch } })).toThrow(message)
  }
})

it('восстанавливает накопленную часть шага и читает старый снимок без неё', () => {
  const state = newGame('eyra')
  const { carryMicros, ...legacy } = encode(state)
  expect(carryMicros).toBe(0)
  expect(decodeCheckpoint(legacy)).toEqual({ state, carryMicros: 0 })
  expect(decodeCheckpoint(encode(state, tickMicros - 1))).toEqual({ state, carryMicros: tickMicros - 1 })
  for (const invalid of [-1, 0.5, tickMicros, NaN, Infinity, '1', null]) {
    expect(() => decode({ ...legacy, carryMicros: invalid })).toThrow(/неполного шага/)
  }
})
