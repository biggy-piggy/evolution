import type { Connection } from '../sim/protocol'

export function activeDetour(link: Connection) {
  return link.closed && link.detour && link.detour.length > 1 ? link.detour : undefined
}

export function connectionAt(link: Connection, cellId: number) {
  return link.path.includes(cellId) || link.span.includes(cellId) || Boolean(activeDetour(link)?.includes(cellId))
}
