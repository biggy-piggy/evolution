import type { TribeId } from '../world/types'
import type { Crisis } from './protocol'

type Parties = Pick<Crisis, 'tribeId' | 'home' | 'other' | 'otherHome'>

/** Older records identify a people but have no permanent address. */
export function crisisAt(c: Parties, tribe: TribeId, home: number) {
  return (c.tribeId === tribe && (c.home === undefined || c.home === home))
    || (c.other === tribe && (c.otherHome === undefined || c.otherHome === home))
}

export function atWar(c: Crisis, from: TribeId, first: number, to: TribeId, second: number) {
  return c.kind === 'war' && from !== to && crisisAt(c, from, first) && crisisAt(c, to, second)
}

export function floodedAt(sites: readonly { tribeId: TribeId; home: number }[] | undefined, tribeId: TribeId, home: number) {
  return sites?.some(site => site.tribeId === tribeId && site.home === home) ?? false
}

export function crisisBlackout(crises: readonly Crisis[] | undefined, tribeId: TribeId, home: number, port?: number) {
  return crises?.some(c => c.blackout && (c.phase === 'impact' || c.phase === 'recovery')
    && (crisisAt(c, tribeId, home) || c.cells.includes(home) || (port !== undefined && c.cells.includes(port)))) ?? false
}
