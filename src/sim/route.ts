import type { WorldMap } from '../world/types'

export function isBlocked(map: WorldMap & { hazards?: ReadonlySet<number> }, id: number): boolean {
  return map.hazards?.has(id) ?? false
}

export function isDry(map: WorldMap, id: number): boolean {
  return map.cells[id].height > map.seaLevel
}

function shortestPath(map: WorldMap, from: number, to: number, passable: (id: number) => boolean): number[] | null {
  if (!map.cells[from] || !map.cells[to] || !passable(from) || !passable(to)) return null

  const previous = new Int32Array(map.cells.length).fill(-1)
  const queue = [from]
  previous[from] = from
  for (const id of queue) {
    if (id === to) {
      const path = [id]
      while (path.at(-1) !== from) path.push(previous[path.at(-1)!])
      return path.reverse()
    }

    for (const next of map.cells[id].neighbors) {
      if (previous[next] !== -1 || isBlocked(map, next) || !passable(next)) continue
      previous[next] = id
      queue.push(next)
    }
  }
  return null
}

/** Includes both endpoints. Without boats, even endpoints must be above the waterline. */
export function route(map: WorldMap, from: number, to: number, boats: boolean): number[] | null {
  return shortestPath(map, from, to, id => boats || isDry(map, id))
}

/** A boat can beach at either end of its route. */
export function waterRoute(map: WorldMap, from: number, to: number): number[] | null {
  return shortestPath(map, from, to, id => id === from || id === to || !isDry(map, id))
}
