import { expect, test } from 'vitest'
import type { Cell, WorldMap } from '../world/types'
import { advance, initializeGame, newGame } from './engine'
import type { SimState } from './engine'
import { chronicle } from './events'
import { foundSocieties } from './evolution'
import { affectedMap } from './impact'
import { historyAt, remember } from './history'
import { foundSociety } from './population'
import { live } from './societyTravel'
import { updateSocieties } from './society'
import type { ClimateView, Crisis, CrisisKind } from './protocol'
import { walk, type Settlement } from './settlements'
import { createCrisisStepper, eligibleCrises } from './disasters'
import type { RiskFactors } from './disasters'

const noRisk: RiskFactors = {
  fault: false, volcano: false, underwaterQuake: false, lowCoast: false, drought: false,
  forest: false, flood: false, operatingPlant: false, dam: false, reservoirFull: false, resourceConflict: false,
}
const cases = [
  ['earthquake', { fault: true }, 'fault'],
  ['eruption', { volcano: true }, 'volcano'],
  ['tsunami', { underwaterQuake: true, lowCoast: true }, 'underwaterQuake'],
  ['flood', { flood: true }, 'flood'],
  ['fire', { drought: true, forest: true }, 'drought'],
  ['war', { resourceConflict: true }, 'resourceConflict'],
  ['damBreak', { dam: true, reservoirFull: true }, 'reservoirFull'],
  ['plantAccident', { operatingPlant: true }, 'operatingPlant'],
] as const

test.each(cases)('%s requires its own regional conditions', (kind, factors, missing) => {
  expect(eligibleCrises({ ...noRisk, ...factors })).toEqual([kind])
  expect(eligibleCrises({ ...noRisk, ...factors, [missing]: false })).toEqual([])
})

const mild: ClimateView = { temperature: 24, rain: 0.6, snow: 0, ice: 0, rivers: [0, 1, 5], regions: [] }
const wet = { ...mild, rain: 0.96 }
const dry = { ...mild, rain: 0.23 }
const options = Object.fromEntries(cases.map(([kind]) => [kind, 0])) as Record<CrisisKind, number>
const start = 16100

function fixture(kind: CrisisKind): WorldMap {
  const heights = [0.012, 0.008, 0.041, 0.085, -0.02, 0.006, -0.056, 0.045]
  const neighbors = [[1, 2, 3, 4], [0, 5, 7], [0, 7], [0], [0, 6], [1], [4], [1, 2]]
  const cells: Cell[] = heights.map((height, id) => ({
    id, height, direction: [id * 0.01, 0, 1], moisture: 0.7,
    biome: id === 4 || id === 6 ? 'ocean' : id === 3 ? 'rock' : kind === 'fire' && id === 0 ? 'forest' : 'grass',
    freshWater: id === 0 || id === 1 || id === 5 || id === 2, river: mild.rivers.includes(id),
    food: id === 4 || id === 6 ? 0 : 0.84, neighbors: neighbors[id],
    downstream: id === 0 ? 1 : id === 1 ? 5 : id === 5 ? 4 : null,
  }))
  return {
    cells, seaLevel: 0, faces: [], seed: 'D2 fixture', generatorVersion: 1, usedFallback: false,
    starts: [{ tribeId: 'aru', cellId: 0 }, { tribeId: 'neya', cellId: kind === 'war' ? 1 : 2 }],
  }
}

function scenario(kind: CrisisKind, config: {
  nuclear?: 'operating' | 'stopped'; accepts?: boolean; isolated?: boolean; probability?: number; boatEscape?: boolean; trade?: boolean; slowEvacuation?: boolean; distantHost?: boolean; automated?: boolean; draw?: number; tools?: boolean; hospitality?: boolean; pastTrust?: boolean; hostFood?: number
  automationHomes?: readonly (number | undefined)[]; damSource?: number
  outpost?: boolean; lowHome?: boolean; archive?: boolean; floodBasin?: boolean; vacantSlope?: boolean
} = {}) {
  const map = fixture(kind)
  if (config.floodBasin) {
    const heights = [0.012, 0.017, 0.04, config.vacantSlope ? 0.06 : 0.022]
    const neighbors = config.boatEscape ? [[1, 4], [0, 3], [4], [1], [0, 2]] : [[1, 2], [0, 2, 3], [0, 1, 3], [1, 2]]
    if (config.boatEscape) heights.push(-0.02)
    Object.assign(map, { ...(config.boatEscape && { seed: '80' }), cells: map.cells.slice(0, heights.length).map((cell, id) => ({
      ...cell, height: heights[id], neighbors: neighbors[id], river: id === 1, downstream: null,
    })) })
  }
  if (config.slowEvacuation || config.distantHost) {
    Object.assign(map, { cells: map.cells.map(cell => {
      if (cell.id === 0) return { ...cell, neighbors: config.slowEvacuation ? [1] : [1, 3, 4] }
      if (cell.id === 2) return { ...cell, neighbors: [7] }
      if (cell.id === 3 && config.slowEvacuation) return { ...cell, neighbors: [] }
      return cell
    }) })
  }
  if (config.isolated) {
    const cells = map.cells.map(cell => cell.id === 0 ? { ...cell, neighbors: [1, 4] }
      : cell.id === 1 ? { ...cell, neighbors: [0, 5] }
        : cell.id === 2 ? { ...cell, neighbors: [7] }
          : cell.id === 4 && config.boatEscape ? { ...cell, neighbors: [0, 6, 7] }
            : cell.id === 7 && config.boatEscape ? { ...cell, neighbors: [2, 4] } : cell)
    Object.assign(map, { cells })
  }
  if (config.outpost) Object.assign(map, {
    starts: [...map.starts, { tribeId: 'neya', cellId: 6 }],
    cells: map.cells.map(cell => cell.id === 6 ? { ...cell, height: 0.045, biome: 'grass', neighbors: [] }
      : cell.id === 4 ? { ...cell, neighbors: [0] } : cell),
  })
  if (config.lowHome) Object.assign(map, { cells: map.cells.map(cell => cell.id === 0 ? { ...cell, height: 0.008 } : cell) })
  const weather = kind === 'fire' || kind === 'war' ? dry : kind === 'flood' || kind === 'damBreak' ? wet : mild
  const base = initializeGame(map, { tick: start - 1 })
  const custom = { kind: 'custom', participants: ['neya'] as const, cellId: 2,
    title: 'Открытые ворота', reason: 'Гостям дают приют.' }
  const founding = chronicle(start - 1, [])
  const customId = config.hospitality ? founding.occur(custom).id : undefined
  const trustEvent = config.pastTrust ? founding.occur({ kind: 'exchange', participants: ['aru', 'neya'], cellId: 2,
    title: 'Прежняя помощь', reason: 'Ару поделились припасами с Нэя.' }) : undefined
  const damSource = config.damSource ?? 0
  const communities: readonly Settlement[] = foundSocieties(map, weather, base.communities).map(group => ({
    ...group, population: 100,
    food: kind === 'war' ? 58 : group.tribeId === 'aru' ? (config.hospitality ? 60 : 250)
      : config.hostFood ?? (config.accepts === false ? 25 : 250),
    trust: group.tribeId === 'neya' && kind !== 'war' && config.accepts !== false && !config.hospitality ? ['aru'] : [],
    memory: group.tribeId === 'neya' && kind !== 'war' && config.accepts !== false && !config.hospitality ? {
      relations: [{ tribeId: 'aru', trust: 1, sourceEventId: 'past', reason: 'Помощь' }], beliefs: [],
    } : group.tribeId === 'neya' && customId ? {
      relations: trustEvent ? [{ tribeId: 'aru', trust: 1, sourceEventId: trustEvent.id, reason: trustEvent.reason }] : [],
      beliefs: [{
        name: custom.title, cellId: custom.cellId, sourceEventId: customId, foundedAt: start - 1,
        hospitality: true, reason: custom.reason, practice: custom.reason,
      }],
    } : undefined,
    society: {
      ...group.society!,
      buildings: group.tribeId === 'aru' && kind === 'damBreak' ? ['city', 'dam'] : ['city', 'plant'],
      skills: config.boatEscape ? ['power', 'boats'] : config.tools ? ['power', 'tools'] : ['power'],
      waterworks: group.tribeId === 'aru' && kind === 'damBreak' ? { source: damSource, outlet: map.cells[damSource].downstream! } : undefined,
      nuclear: group.tribeId === 'aru' ? config.nuclear : undefined,
    },
  }))
  let state: SimState = {
    ...base, communities, weather, events: founding.events,
    links: config.trade ? [{ from: 'aru', to: 'neya', path: [0, 1], span: [], mode: 'road', trips: 4 }] : [],
    automation: config.automated === false ? undefined : {
      checked: false, uprising: false, blackout: [],
      cities: (config.automationHomes ?? [undefined]).map(home => ({
        tribeId: 'aru', level: 'advice', forecasts: 0, ...(home === undefined ? {} : { home }),
      })),
    },
  }
  const step = createCrisisStepper({
    interval: 1, probabilities: { ...options, [kind]: config.probability ?? 1 }, random: () => config.draw ?? 0,
  })
  if (config.archive) state = remember(state)
  return {
    get state() { return state },
    addTrace(crisis: Crisis) {
      state = { ...state, crises: [...(state.crises ?? []), crisis] }
    },
    setSeaLevel(seaLevel: number) {
      Object.assign(map, { seaLevel })
    },
    reviseCommunities(edit: (groups: readonly Settlement[]) => readonly Settlement[]) {
      state = { ...state, communities: edit(state.communities) }
    },
    updateHome(home: number) {
      state = { ...state, communities: state.communities.map((group, index) => index === 0
        ? { ...group, home, society: { ...group.society!, home } } : group) }
    },
    step(target: number, climate = weather) {
      while (state.tick < target) {
        const tick = state.tick + 1
        const log = chronicle(tick, state.events)
        const result = step(state, map, climate, tick, log)
        const affected = affectedMap(map, result.crises, undefined, tick)
        const communities = result.communities.map((group, index) => {
          expect(group.cellId, `planned tick ${tick}`).toBe(state.communities[index].cellId)
          const moving = config.boatEscape && group.tribeId === 'aru'
            ? live(foundSociety(group, affected, climate), affected, affected, climate, tick, () => 0, log)
            : walk(group, affected, { footTicks: config.tools ? 21 : 31 })
          if (moving.cellId !== group.cellId) {
            expect(map.cells[group.cellId].neighbors, `walked tick ${tick}`).toContain(moving.cellId)
            expect(affected.hazards?.has(moving.cellId) ?? false).toBe(false)
          }
          return moving
        })
        const next = { ...state, ...result, tick, map: affected, seaLevel: affected.seaLevel, weather: climate, communities, events: log.events }
        const updated = config.hospitality ? { ...next, communities: updateSocieties(state, next, log), events: log.events } : next
        state = config.archive ? remember(updated, state) : updated
      }
      return state.crises?.filter(crisis => crisis.kind === kind).at(-1)
    },
  }
}

test.each(cases)('%s moves through one impact, recovery and trace with exact causes', (kind) => {
  const sim = scenario(kind, { nuclear: kind === 'plantAccident' ? 'operating' : undefined })
  const initial = sim.state.communities.reduce((sum, group) => sum + group.population, 0)
  const first = sim.step(start) ?? sim.step(start + 1)!
  expect(first).toBeDefined()
  const impact = first.phase === 'warning' ? sim.step(first.until)! : first
  expect(impact).toMatchObject({ kind, phase: 'impact', tribeId: 'aru' })
  expect(impact.cells).not.toHaveLength(0)
  const population = () => sim.state.communities.reduce((sum, group) => sum + group.population, 0)
  expect(population()).toBe(initial - impact.losses!)
  const strike = sim.state.events.find(event => event.id === impact.impactId)
  expect(strike).toMatchObject({ kind, tick: impact.startedAt })
  if (first.phase === 'warning') expect(strike?.causeIds).toContain(first.eventId)
  expect(sim.state.communities[0].population).toBeGreaterThan(90)
  const after = sim.state.communities[0]
  expect(sim.step(impact.until - 1)?.phase).toBe('impact')
  expect(sim.state.communities[0].population).toBe(after.population)
  const recovery = sim.step(impact.until)!
  expect(recovery).toMatchObject({ phase: 'recovery', eventId: first.eventId, impactId: impact.impactId })
  expect(sim.state.events.find(event => event.kind === 'recovery')?.causeIds).toContain(impact.impactId)
  const trace = sim.step(recovery.until + 1)!
  expect(trace).toMatchObject({ phase: 'trace', blackout: false, eventId: first.eventId })
  expect(sim.state.events.filter(event => event.kind === kind)).toHaveLength(1)
  expect(trace.impactId).toBe(impact.impactId)
  expect(sim.state.events.find(event => event.kind === (kind === 'war' ? 'peace' : 'restored'))?.causeIds)
    .toContain(impact.impactId)
  expect(sim.state.communities[0].population).toBe(after.population)
  expect(initial).toBe(200)
})

test.each([undefined, 'stopped'] as const)('plant building with nuclear=%s cannot cause a nuclear accident', (nuclear) => {
  const sim = scenario('plantAccident', { nuclear })
  expect(sim.step(start)).toBeUndefined()
  expect(sim.step(start + 1)).toBeUndefined()
})

test('an operating nuclear station stops, leaves an exclusion zone and relocates its community', () => {
  const sim = scenario('plantAccident', { nuclear: 'operating' })
  const impact = sim.step(start)!
  expect(impact).toMatchObject({ phase: 'impact', blackout: true, cells: expect.arrayContaining([0]) })
  expect(sim.state.communities[0].society).toMatchObject({ nuclear: 'stopped', buildings: expect.arrayContaining(['plant']) })
  expect(sim.state.communities[0]).toMatchObject({ cellId: 0, home: 0, nextCellId: 3 })
  expect(sim.state.events.some(event => event.kind === 'resettled')).toBe(false)
  const recovery = sim.step(impact.until)!
  const trace = sim.step(recovery.until)!
  expect(trace).toMatchObject({ phase: 'trace', blackout: false, cells: impact.cells })
  expect(sim.state.communities[0]).toMatchObject({ home: 3, cellId: 3 })
  expect(impact.refuge).toBe(3)
})

test('an evacuation does not replace a home already moved outside the exclusion zone', () => {
  const sim = scenario('plantAccident', { nuclear: 'operating' })
  const impact = sim.step(start)!
  sim.updateHome(7)
  const recovery = sim.step(impact.until)!
  sim.step(recovery.until + 100)
  expect(sim.state.communities[0]).toMatchObject({ home: 7, cellId: 3, nextCellId: null, society: { home: 7 } })
  expect(sim.state.events.some(event => event.kind === 'resettled' && event.participants[0] === 'aru')).toBe(false)
})

test('a breached dam inundates the downstream channel and interrupts power until its recovery', () => {
  const sim = scenario('damBreak')
  const warning = sim.step(start) ?? sim.step(start + 1)!
  const impact = sim.step(warning.until)!
  expect(impact).toMatchObject({ phase: 'impact', blackout: true, cells: [0, 1, 5] })
  const recovery = sim.step(impact.until)!
  expect(recovery.blackout).toBe(true)
  expect(sim.step(recovery.until)?.blackout).toBe(false)
})

test.each([0.3, 0.1])('the same draw %s starts the same hazard regardless of automation', (draw) => {
  const ordinary = scenario('flood', { probability: 0.2, draw, automated: false })
  const automated = scenario('flood', { probability: 0.2, draw, automated: true })
  const first = ordinary.step(start + 1)
  const second = automated.step(start + 1)
  expect(second?.startedAt).toBe(first?.startedAt)
  expect(second?.until).toBe(first?.until)
  expect(second?.kind).toBe(first?.kind)
  if (draw < 0.2) expect(first).toMatchObject({ phase: 'warning' })
  else expect(first).toBeUndefined()
})

test('a published forecast gives enough extra time for the same two-edge evacuation', () => {
  const setup = { slowEvacuation: true, tools: true, draw: 0.1, probability: 0.2 }
  const ordinary = scenario('flood', { ...setup, automated: false })
  const automated = scenario('flood', { ...setup, automated: true })
  const threat = ordinary.step(start + 1)!
  automated.step(start + 1)
  expect(threat.phase).toBe('warning')
  const forecast = automated.state.events.find(event => event.kind === 'crisis-forecast')
  expect(forecast).toMatchObject({ tick: threat.startedAt, participants: ['aru'] })
  expect(automated.state.communities[0].nextCellId).toBeNull()
  automated.step(threat.startedAt + 1)
  ordinary.step(threat.startedAt + 1)
  expect(automated.state.communities[0].nextCellId).toBe(1)
  expect(ordinary.state.communities[0].nextCellId).toBeNull()
  expect(ordinary.step(threat.until)).toMatchObject({ startedAt: threat.until, evacuated: 0, losses: 3 })
  expect(automated.step(threat.until)).toMatchObject({ startedAt: threat.until, forecast: true, evacuated: 100, losses: 0 })
  const warning = ordinary.state.events.find(event => event.kind === 'warning')
  expect(warning?.tick).toBeGreaterThan(forecast!.tick)
  expect(ordinary.state.events.some(event => event.kind === 'crisis-forecast')).toBe(false)
})

test('both sides of a war contribute losses and evacuees once each', () => {
  const sim = scenario('war', { automated: false })
  const threat = sim.step(start)!
  const impact = sim.step(threat.until)!
  expect(impact).toMatchObject({ phase: 'impact', losses: 10, evacuated: 0 })
  expect(sim.state.communities.map(group => group.population)).toEqual([95, 95])
  const evacuated = sim.step(threat.until + 32)!
  expect(evacuated).toMatchObject({ losses: 10, evacuated: 190 })
  const recovery = sim.step(impact.until)!
  expect(recovery.evacuated).toBe(190)
  expect(sim.state.events.filter(event => event.kind === 'loss').map(event => event.participants))
    .toEqual([['aru'], ['neya']])
})

test('an addressed water war survives reversed order and excludes a remote namesake city', () => {
  const sim = scenario('war', { outpost: true })
  const threat = sim.step(start)!
  expect(threat).toMatchObject({ tribeId: 'aru', home: 0, other: 'neya', otherHome: 1 })
  sim.reviseCommunities(groups => [...groups].reverse().map(group => group.home === 6
    ? { ...group, foragePhase: groups[1].foragePhase } : group))
  const remote = sim.state.communities[0]
  const combat = sim.step(threat.until)!
  expect(combat).toMatchObject({ phase: 'impact', home: 0, otherHome: 1, losses: 10 })
  expect(sim.state.communities[0]).toBe(remote)
  expect(sim.step(combat.until)?.evacuated).toBe(190)
  const peace = sim.step(combat.until + 80)!
  expect(peace).toMatchObject({ phase: 'trace', home: 0, otherHome: 1, impactId: combat.impactId })
  expect(sim.state.communities[0]).toBe(remote)
  expect(sim.state.events.find(event => event.kind === 'peace')?.causeIds).toEqual([combat.impactId])
  expect(sim.step(peace.until + 1999)?.eventId).toBe(peace.eventId)
})

test('an addressed water war ends without impact if only a different city disputes the river', () => {
  const sim = scenario('war')
  const threat = sim.step(start)!
  sim.reviseCommunities(groups => groups.map(group => group.tribeId === 'neya'
    ? { ...group, home: 7, cellId: 7, society: { ...group.society!, home: 7 } } : group))
  const peace = sim.step(threat.until)!
  expect(peace).toMatchObject({ phase: 'trace', home: 0, otherHome: 1 })
  expect(peace.impactId).toBeUndefined()
  expect(sim.state.events.find(event => event.kind === 'peace')?.causeIds).toEqual([threat.eventId])
  const renewed = sim.step(peace.until + 135)!
  expect(renewed).toMatchObject({ phase: 'warning', home: 0, otherHome: 7 })
  expect(sim.state.crises).toContain(peace)
})

test.each([
  { kind: 'flood', lowHome: false, rainAtImpact: 0.96, relocates: false },
  { kind: 'flood', lowHome: false, rainAtImpact: 1, relocates: true },
  { kind: 'tsunami', lowHome: false, rainAtImpact: 0.6, relocates: false },
  { kind: 'tsunami', lowHome: true, rainAtImpact: 0.6, relocates: true },
] as const)('water damage uses the impact level at the home ($kind, lowHome=$lowHome, rain=$rainAtImpact)',
  ({ kind, lowHome, rainAtImpact, relocates }) => {
    const sim = scenario(kind, { lowHome, accepts: false, archive: true })
    const warning = sim.step(start + 1)!
    sim.step(warning.until - 1)
    const impact = sim.step(warning.until, { ...mild, rain: rainAtImpact })!
    expect(impact.cells).toContain(0)
    expect(sim.state.communities[0].home).toBe(0)
    const recovery = sim.step(impact.until)!
    sim.step(recovery.until + 50)
    const group = sim.state.communities[0]
    const event = sim.state.events.find(entry => entry.kind === 'resettled' && entry.participants[0] === 'aru')
    if (relocates) {
      expect(group).toMatchObject({ home: 3, cellId: 3, society: { home: 3 } })
      expect(event).toMatchObject({ cellId: 3, causeIds: [impact.impactId] })
      expect(historyAt(sim.state, 0).find(frame => frame.tick === impact.startedAt)?.buildings).toContain('city')
      const moved = sim.state.history?.find(frame => frame.tick === event!.tick)
      expect(moved?.communities[0]).toMatchObject({ cellId: 3, society: { home: 3 } })
      expect(historyAt(sim.state, 0).find(frame => frame.tick === event!.tick)?.buildings).toEqual([])
    } else {
      expect(event).toBeUndefined()
      expect(group).toMatchObject({ home: 0, cellId: 0, society: { home: 0 } })
    }
  })

test('flood displacement waits for a vacant slope after temporary refuge with neighbours', () => {
  const sim = scenario('flood')
  const warning = sim.step(start + 1)!
  sim.step(warning.until - 1)
  expect(sim.state.communities[0]).toMatchObject({ home: 0, cellId: 2 })
  const impact = sim.step(warning.until, { ...wet, rain: 1 })!
  sim.step(impact.startedAt + 2)
  expect(sim.state.communities[0]).toMatchObject({ home: 0, cellId: 2, nextCellId: 7 })
  expect(sim.state.events.some(event => event.kind === 'resettled')).toBe(false)
  sim.step(impact.until)
  expect(sim.state.communities.map(group => group.home)).toEqual([7, 2])
  expect(sim.state.events.find(event => event.kind === 'resettled')).toMatchObject({ cellId: 7, causeIds: [impact.impactId] })
})

test.each([false, true])('a flood without a vacant slope rebuilds the original home (water lingers: %s)', (lingers) => {
  const sim = scenario('flood', { floodBasin: true, archive: true })
  const warning = sim.step(start + 1)!
  sim.step(warning.until - 1)
  expect(sim.state.communities[0]).toMatchObject({ cellId: 2, home: 0 })
  const impact = sim.step(warning.until, { ...wet, rain: 1 })!
  if (lingers) sim.setSeaLevel(0.014)
  const recovery = sim.step(impact.until)!
  sim.step(recovery.until)
  expect(sim.state.risks?.floodedHomes).toMatchObject([{ tribeId: 'aru', home: 0 }])
  if (lingers) {
    expect(sim.state.communities[0]).toMatchObject({ cellId: 2, nextCellId: null, home: 0 })
    expect(sim.state.events.some(event => event.kind === 'return-home')).toBe(false)
    sim.setSeaLevel(0)
    sim.step(recovery.until + 1)
  }
  expect(sim.state.communities[0]).toMatchObject({ cellId: 2, nextCellId: 0, home: 0, boats: false })
  expect(sim.state.communities[0]).toMatchObject({ goal: 'Вернуться и отстроить дом' })
  expect(sim.state.risks?.floodedHomes).toHaveLength(1)
  sim.step(recovery.until + 32)
  expect(sim.state.communities.map(group => [group.cellId, group.home])).toEqual([[0, 0], [2, 2]])
  expect(sim.state.events.filter(event => event.kind === 'resettled')).toHaveLength(0)
  expect(sim.state.events.find(event => event.kind === 'return-home')).toMatchObject({ cellId: 0 })
  expect(sim.state.risks?.floodedHomes ?? []).toHaveLength(0)
})

test.each(['open', 'no boat skill', 'exclusion zone'] as const)('flood rebuild by boat with passage %s', passage => {
  const sim = scenario('flood', { floodBasin: true, boatEscape: true })
  const warning = sim.step(start + 1)!
  sim.step(warning.startedAt + 12)
  expect(sim.state.communities[0]).toMatchObject({ cellId: 4, nextCellId: 2, boats: true })
  const impact = sim.step(warning.until, { ...wet, rain: 1 })!
  expect(sim.state.communities[0]).toMatchObject({ cellId: 2, home: 0 })
  expect(impact).toMatchObject({ evacuated: 100, losses: 0 })
  sim.setSeaLevel(0.014)
  const recovery = sim.step(impact.until)!
  sim.step(recovery.until)
  expect(sim.state.communities[0]).toMatchObject({ cellId: 2, nextCellId: null, home: 0 })
  if (passage === 'no boat skill') sim.reviseCommunities(groups => groups.map(group => group.tribeId === 'aru'
    ? { ...group, society: { ...group.society!, skills: ['power'] } } : group))
  if (passage === 'exclusion zone') sim.addTrace({
    kind: 'plantAccident', phase: 'trace', eventId: 'exclusion', tribeId: 'siv',
    cellId: 4, cells: [4], startedAt: recovery.until, until: recovery.until,
  })
  sim.setSeaLevel(0)
  sim.step(recovery.until + 1)
  if (passage !== 'open') {
    expect(sim.state.communities[0]).toMatchObject({ cellId: 2, nextCellId: null, home: 0 })
    expect(sim.state.risks?.floodedHomes).toHaveLength(1)
    return
  }
  expect(sim.state.communities[0]).toMatchObject({ cellId: 2, nextCellId: 4, route: [4, 0], boats: true, progress: 1 / 12 })
  sim.step(recovery.until + 6)
  expect(sim.state.communities[0]).toMatchObject({ cellId: 2, nextCellId: 4, route: [4, 0], boats: true, progress: 0.5 })
  sim.step(recovery.until + 12)
  expect(sim.state.communities[0]).toMatchObject({ cellId: 4, nextCellId: 0, route: [0], boats: true, progress: 0 })
  expect(sim.state.risks?.floodedHomes).toHaveLength(1)
  sim.step(recovery.until + 25)
  expect(sim.state.communities[0]).toMatchObject({ cellId: 0, home: 0, boats: false })
  expect(sim.state.events.filter(event => event.kind === 'return-home')).toEqual([
    expect.objectContaining({ cellId: 0, causeIds: [impact.impactId] }),
  ])
  expect(sim.state.risks?.floodedHomes).toHaveLength(0)
})

test('a redirected flood refuge agrees with the route, arrival and archive', () => {
  const sim = scenario('flood', { floodBasin: true, vacantSlope: true, archive: true })
  const warning = sim.step(start + 1)!
  sim.step(warning.until - 1)
  const impact = sim.step(warning.until, { ...wet, rain: 1 })!
  expect(impact.refuge).toBe(2)
  const redirected = sim.step(impact.startedAt + 1)!
  expect(sim.state.communities[0]).toMatchObject({ cellId: 2, nextCellId: 3, home: 0 })
  expect(redirected.refuge).toBe(3)
  expect(sim.state.history?.find(frame => frame.tick === impact.startedAt + 1)?.crises?.at(-1)?.refuge).toBe(3)
  const recovery = sim.step(impact.until)!
  const trace = sim.step(recovery.until)!
  expect(trace).toMatchObject({ phase: 'trace', refuge: 3 })
  expect(sim.state.communities[0]).toMatchObject({ cellId: 3, home: 3 })
  expect(sim.state.events.find(event => event.kind === 'resettled')?.cellId).toBe(3)
  expect(sim.state.events.some(event => event.kind === 'return-home')).toBe(false)
})

test('a planned flood move to a vacant slope continues when the old home becomes reachable', () => {
  const sim = scenario('flood', { floodBasin: true, vacantSlope: true })
  const warning = sim.step(start + 1)!
  sim.step(warning.until - 1)
  sim.reviseCommunities(groups => groups.map(group => group.tribeId === 'neya' ? { ...group, cellId: 3 } : group))
  const impact = sim.step(warning.until, { ...wet, rain: 1 })!
  const recovery = sim.step(impact.until)!
  sim.step(recovery.until - 2)
  sim.reviseCommunities(groups => groups.map(group => group.tribeId === 'neya' ? { ...group, cellId: 2 } : group))
  expect(sim.step(recovery.until - 1)).toMatchObject({ refuge: 3 })
  sim.step(recovery.until)
  expect(sim.state.communities[0]).toMatchObject({ cellId: 2, nextCellId: 3, home: 0 })
  expect(sim.state.events.some(event => event.kind === 'rebuild-planned')).toBe(false)
  sim.step(recovery.until + 31)
  expect(sim.state.communities[0]).toMatchObject({ home: 3, cellId: 3 })
})

test('later war negotiations preserve one battle trace and renew the ceasefire', () => {
  const sim = scenario('war', { archive: true })
  const warning = sim.step(start)!
  const impact = sim.step(warning.until)!
  const recovery = sim.step(impact.until)!
  const battle = sim.step(recovery.until)!
  const negotiate = (after: number) => {
    const threat = sim.step(after + 2000)!
    expect(threat.phase).toBe('warning')
    expect(sim.state.crises).toContain(battle)
    sim.step(threat.until - 1)
    const peace = sim.step(threat.until, wet)!
    expect(peace).toMatchObject({ phase: 'trace', home: battle.home, otherHome: battle.otherHome })
    expect(peace.impactId).toBeUndefined()
    expect(sim.state.crises).toEqual([battle, peace])
    expect(sim.state.history?.find(frame => frame.tick === peace.until)?.crises).toEqual([battle, peace])
    expect(sim.step(peace.until + 1999)?.eventId).toBe(peace.eventId)
    return peace.until
  }
  const latestPeace = negotiate(negotiate(battle.until))
  const renewed = sim.step(latestPeace + 2000)!
  const strike = sim.step(renewed.until)!
  const repairs = sim.step(strike.until)!
  const latestBattle = sim.step(repairs.until)!
  expect(latestBattle.impactId).toBe(strike.impactId)
  expect(latestBattle.impactId).not.toBe(battle.impactId)
  expect(sim.state.crises).toEqual([latestBattle])
})

test.each([
  { source: 'custom', hostFood: 100, guestAfter: 55.8, hostAfter: 100 },
  { source: 'custom', hostFood: 250, guestAfter: 65.5, hostAfter: 240.3 },
  { source: 'exchange', hostFood: 100, guestAfter: 55.8, hostAfter: 100 },
  { source: 'exchange', hostFood: 250, guestAfter: 65.5, hostAfter: 240.3 },
])('earthquake refuge from $source records one rescue with host food $hostFood', ({ source, hostFood, guestAfter, hostAfter }) => {
  const priorTrust = source === 'exchange'
  const sim = scenario('earthquake', { hospitality: true, pastTrust: priorTrust, hostFood })
  const precedent = sim.state.events.find(event => event.kind === source)!
  const impact = sim.step(start)!
  expect(impact).toMatchObject({ losses: 3, refuge: 2 })
  sim.step(start + 30)
  expect(sim.state.communities[0]).toMatchObject({ cellId: 2, food: 55.8 })
  expect(sim.state.events.some(event => event.kind === 'rescue' || event.kind === 'shelter')).toBe(false)
  sim.step(impact.until + 1)
  const [aru, neya] = sim.state.communities
  expect(aru.food).toBeCloseTo(guestAfter)
  expect(neya.food).toBeCloseTo(hostAfter)
  const help = sim.state.events.filter(event => event.kind === 'rescue' || event.kind === 'shelter')
  expect(help).toHaveLength(1)
  expect(help[0]).toMatchObject({ kind: 'rescue', participants: ['aru', 'neya'], title: 'Соседи дали убежище' })
  expect(/поделил(?:ась|ись) запасами/.test(help[0].reason)).toBe(hostAfter < hostFood)
  expect(help[0].causeIds).toEqual([impact.impactId, precedent.id])
  expect(aru.memory?.relations).toMatchObject([{ tribeId: 'neya', trust: 1, sourceEventId: help[0].id }])
  expect(neya.memory?.relations).toMatchObject([{ tribeId: 'aru', trust: priorTrust ? 2 : 1, sourceEventId: help[0].id }])
})

test('Eyra retains the ordinary Aru flood frames from warning through trace', () => {
  let state = newGame('eyra')
  for (const [tick, phase] of [[11400, 'warning'], [11450, 'impact'], [11498, 'recovery'], [11603, 'trace']] as const) {
    state = advance(state, tick - state.tick)
    expect(state.history?.find(frame => frame.tick === tick)?.crises).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase, kind: 'flood', tribeId: 'aru' }),
    ]))
    expect(state.crises?.find(crisis => crisis.kind === 'flood' && crisis.tribeId === 'aru')?.forecast).toBeFalsy()
  }
})

test.each([
  { homes: [2, 1], eventKind: 'crisis-threat' },
  { homes: [2, 0], eventKind: 'crisis-forecast' },
  { homes: [undefined], eventKind: 'crisis-forecast' },
])('a two-city dam forecast matches the permanent home with service records $homes', ({ homes, eventKind }) => {
  const sim = scenario('damBreak', { damSource: 1, automationHomes: homes })
  const warning = sim.step(start + 1)!
  expect(sim.state.events.find(event => event.id === warning.eventId)?.kind).toBe(eventKind)
  expect(warning).toMatchObject({ home: 0, cellId: 1, phase: 'warning' })
  expect(sim.step(warning.until)).toMatchObject({ home: 0, cellId: 1, phase: 'impact' })
})

test('a city forecast is confirmed once at impact after a successful evacuation', () => {
  const sim = scenario('flood')
  const warning = sim.step(start) ?? sim.step(start + 1)!
  expect(warning).toMatchObject({ phase: 'warning' })
  expect(warning.forecast).toBeFalsy()
  sim.step(warning.startedAt + 1)
  expect(sim.state.communities[0]).toMatchObject({ cellId: 0, nextCellId: 2, home: 0 })
  expect(sim.state.events.some(event => event.kind === 'rescue')).toBe(false)
  const impact = sim.step(warning.until)!
  expect(impact).toMatchObject({ phase: 'impact', forecast: true, evacuated: 100, losses: 0, refuge: 2 })
  expect(sim.state.communities[0]).toMatchObject({ cellId: 2, home: 0, mood: 'Надежда' })
  expect(sim.state.events.some(event => event.kind === 'rescue' && event.participants.includes('neya'))).toBe(true)
  const recovery = sim.step(impact.until)!
  sim.step(recovery.until)
  expect(sim.state.communities[0]).toMatchObject({ cellId: 2, nextCellId: 0, home: 0 })
  sim.step(recovery.until + 31)
  expect(sim.state.communities[0]).toMatchObject({ cellId: 0, nextCellId: null, home: 0 })
})

test('a refusing host is skipped and evacuation uses reachable high ground', () => {
  const sim = scenario('flood', { accepts: false })
  const warning = sim.step(start) ?? sim.step(start + 1)!
  const impact = sim.step(warning.until)!
  expect(impact).toMatchObject({ forecast: true, refuge: 3 })
  expect(sim.state.events.some(event => event.kind === 'rescue' && event.participants.includes('neya'))).toBe(false)
})

test('a nearby dry refuge takes priority over a welcoming host farther away', () => {
  const sim = scenario('flood', { distantHost: true })
  const warning = sim.step(start) ?? sim.step(start + 1)!
  sim.step(warning.startedAt + 1)
  expect(sim.state.communities[0]).toMatchObject({ cellId: 0, nextCellId: 3 })
  const impact = sim.step(warning.until)!
  expect(impact).toMatchObject({ forecast: true, evacuated: 100, losses: 0, refuge: 3 })
})

test('a warning cannot protect a caravan still in the flood zone at impact', () => {
  const sim = scenario('flood', { slowEvacuation: true })
  const warning = sim.step(start) ?? sim.step(start + 1)!
  sim.step(warning.startedAt + 1)
  expect(sim.state.communities[0]).toMatchObject({ cellId: 0, nextCellId: 1 })
  const impact = sim.step(warning.until)!
  expect(sim.state.communities[0]).toMatchObject({ cellId: 1, nextCellId: 7, population: 97 })
  expect(impact).toMatchObject({ evacuated: 0, losses: 3, refuge: 7 })
  expect(impact.forecast).toBeFalsy()
  const after = sim.step(warning.until + 31)!
  expect(sim.state.communities[0].cellId).toBe(7)
  expect(after).toMatchObject({ evacuated: 97, losses: 3 })
  expect(after.forecast).toBeFalsy()
  const recovery = sim.step(impact.until)!
  sim.step(recovery.until)
  expect(sim.state.communities[0]).toMatchObject({ cellId: 7, nextCellId: 1 })
  sim.step(recovery.until + 31)
  expect(sim.state.communities[0]).toMatchObject({ cellId: 1, nextCellId: 0 })
  expect(sim.state.events.some(event => event.kind === 'return-home')).toBe(false)
  sim.step(recovery.until + 62)
  expect(sim.state.communities[0]).toMatchObject({ cellId: 0, nextCellId: null })
  expect(sim.state.events.find(event => event.kind === 'return-home')).toMatchObject({ cellId: 0 })
})

test('an isolated city cannot confirm a forecast without evacuation', () => {
  const sim = scenario('flood', { isolated: true })
  const warning = sim.step(start) ?? sim.step(start + 1)!
  const impact = sim.step(warning.until)!
  expect(impact.forecast).toBeFalsy()
  expect(impact.evacuated).toBe(0)
  expect(impact.losses).toBeGreaterThan(0)
})

test('boats provide an escape and a return when the floodplain has no safe footpath', () => {
  const sim = scenario('flood', { isolated: true, boatEscape: true, accepts: false })
  const warning = sim.step(start) ?? sim.step(start + 1)!
  sim.step(warning.startedAt + 12)
  expect(sim.state.communities[0]).toMatchObject({ cellId: 4, nextCellId: 7, boats: true })
  const impact = sim.step(warning.until)!
  expect(impact).toMatchObject({ forecast: true, evacuated: 100, losses: 0, refuge: 7 })
  expect(sim.state.communities[0].cellId).toBe(7)
  const recovery = sim.step(impact.until)!
  sim.step(recovery.until)
  expect(sim.state.communities[0]).toMatchObject({ cellId: 7, nextCellId: 4, boats: true })
  sim.step(recovery.until + 24)
  expect(sim.state.communities[0]).toMatchObject({ cellId: 0, boats: false })
})

test('an active trading relationship can keep a shared water dispute from escalating', () => {
  const sim = scenario('war', { trade: true })
  expect(sim.step(start)).toBeUndefined()
  expect(sim.state.events).toHaveLength(0)
})

test('a shared water dispute can end in peace without an embargo if conditions recover during the warning', () => {
  const sim = scenario('war', { accepts: false })
  const warning = sim.step(start) ?? sim.step(start + 1)!
  expect(warning).toMatchObject({ other: 'neya', phase: 'warning' })
  sim.step(warning.until - 1)
  expect(sim.step(warning.until, wet)).toMatchObject({ phase: 'trace', other: 'neya' })
  expect(sim.state.events.find(event => event.kind === 'peace')?.causeIds).toContain(warning.eventId)
  expect(sim.state.events.some(event => event.kind === 'war')).toBe(false)
})

test('an eligible hazard obeys a zero occurrence probability', () => {
  const sim = scenario('flood', { probability: 0 })
  expect(sim.step(start)).toBeUndefined()
  expect(sim.step(start + 1)).toBeUndefined()
  expect(sim.state.events).toHaveLength(0)
})

test('a ceasefire prevents a renewed war over the same river for 2000 ticks', () => {
  const sim = scenario('war', { accepts: false })
  const threat = sim.step(start)!
  const impact = sim.step(threat.until)!
  expect(impact.phase).toBe('impact')
  expect(impact.until - impact.startedAt).toBeGreaterThan(300)
  const recovery = sim.step(impact.until)!
  const peace = sim.step(recovery.until)!
  expect(peace.phase).toBe('trace')
  expect(sim.step(peace.until + 1999)?.eventId).toBe(peace.eventId)
  const renewed = sim.step(peace.until + 2000)!
  expect(renewed.phase).toBe('warning')
  expect(renewed.eventId).not.toBe(peace.eventId)
})

test('legacy worlds can stay at peace or go to war and survive to tick 18000', { timeout: process.env.CI ? 45000 : 20000 }, () => {
  let worldsAtPeace = 0
  let worldsAtWar = 0
  let worldsWithConfirmedEvacuations = 0
  const crisisKinds = new Set<string>()
  for (const seed of ['eyra', '1', '4', '9', '20', '70', '80', '194']) {
    let final = newGame(seed, { legacy: true })
    while (final.tick < final.endTick) {
      const next = advance(final, 1)
      for (const [index, group] of next.communities.entries()) {
        const before = final.communities[index]
        const from = before.cellId
        if (from === group.cellId) continue
        const context = `${seed}, ${group.tribeId}, tick ${next.tick}: ${from} → ${group.cellId}`
        expect(final.map.cells[from].neighbors, context).toContain(group.cellId)
        if (!before.boats && !group.boats && group.population > 0) {
          expect(next.map.cells[group.cellId].height, context).toBeGreaterThan(next.seaLevel)
        }
      }
      if (seed === '1' && next.tick === 9700) {
        const war = next.crises?.find(crisis => crisis.kind === 'war' && crisis.phase === 'impact')
        expect(war).toBeDefined()
        const participants = [war!.tribeId, war!.other]
        const lossRecords = next.events.slice(final.events.length).filter(event => event.kind === 'loss'
          && event.causeIds.includes(war!.impactId!))
        expect(lossRecords.flatMap(event => event.participants)).toEqual(expect.arrayContaining(participants))
        const drop = next.communities.reduce((total, group, index) => participants.includes(group.tribeId)
          ? total + final.communities[index].population - group.population : total, 0)
        expect(war!.losses).toBe(drop)
      }
      final = next
    }
    const wars = final.events.filter(event => event.kind === 'war')
    const confirmed = final.events.filter(event => event.kind === 'automation-evacuation')
    if (wars.length) worldsAtWar++
    else worldsAtPeace++
    if (confirmed.length) worldsWithConfirmedEvacuations++
    expect(final.communities.every(group => group.population > 0), seed).toBe(true)
    const episodes = final.events.filter(event => cases.some(([kind]) => kind === event.kind))
    expect(episodes.length, seed).toBeLessThan(16)
    episodes.forEach(event => crisisKinds.add(event.kind))
    for (const [index, war] of wars.entries()) {
      const pair = war.participants
      const next = wars.slice(index + 1).find(event => pair.every(id => event.participants.includes(id)))
      if (!next) continue
      const peace = final.events.find(event => event.kind === 'peace' && event.tick > war.tick
        && pair.every(id => event.participants.includes(id)))
      expect(peace).toBeDefined()
      expect(next.tick - peace!.tick).toBeGreaterThanOrEqual(2000)
    }
  }
  expect(worldsAtWar).toBeGreaterThan(0)
  expect(worldsAtPeace).toBeGreaterThan(0)
  expect(worldsWithConfirmedEvacuations).toBeGreaterThanOrEqual(4)
  expect(crisisKinds.size).toBeGreaterThanOrEqual(4)
})
