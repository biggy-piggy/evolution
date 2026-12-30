import type { TribeId } from '../world/types'
import type { Automation, Connection } from './protocol'

/** Unaddressed records in older snapshots apply to the tribe as a whole. */
export function capturedCity(automation: Automation | undefined, tribeId: TribeId, home: number): boolean {
  if (!automation?.blackout.includes(tribeId)) return false
  const sites = automation.cities.filter(city => city.tribeId === tribeId && city.home !== undefined)
  return !sites.length || sites.some(city => city.home === home && city.level !== 'advice')
}

export function capturedRoute(automation: Automation | undefined, link: Connection): boolean {
  return capturedCity(automation, link.from, link.path[0]) || capturedCity(automation, link.to, link.path.at(-1)!)
}
