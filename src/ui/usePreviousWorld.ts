import { useEffect, useLayoutEffect, useState } from 'react'
import { onlyOtherSavedWorld } from '../save/storage'

const key = 'evolution-recent-worlds'

function readVisits(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (Array.isArray(value) && value.length <= 2 && value.every(seed => typeof seed === 'string' && seed.length > 0)) {
      return value
    }
  } catch { /* Local storage may be blocked or malformed. */ }
  return []
}

function remember(visits: string[]) {
  try { localStorage.setItem(key, JSON.stringify(visits)) } catch { /* Keep the tab's in-memory history. */ }
  return visits
}

// Only full worlds that reached ready count as visits. The two most recent
// distinct seeds let a reload keep its return destination.
export function usePreviousWorld(seed: string | undefined) {
  const [visits, setVisits] = useState(readVisits)
  const previous = seed && visits.find(value => value !== seed)

  useLayoutEffect(() => {
    if (seed && visits[0] !== seed) setVisits(remember(previous ? [seed, previous] : [seed]))
  }, [seed, previous, visits])

  useEffect(() => {
    if (!seed || previous) return
    const controller = new AbortController()
    void onlyOtherSavedWorld(seed, controller.signal).then(other => {
      if (other && !controller.signal.aborted) setVisits(remember([seed, other]))
    }).catch(() => { /* The game can still run without IndexedDB. */ })
    return () => controller.abort()
  }, [seed, previous])

  return previous
}
