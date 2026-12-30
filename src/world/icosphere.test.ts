import { expect, it, vi } from 'vitest'
import { icosphere } from './icosphere'

it('keeps climate boundary cells in place when the browser rounds vector lengths differently', async () => {
  // A one-ulp shift can put a cell on the opposite side of a regional bisector.
  vi.resetModules()
  const hypot = vi.spyOn(Math, 'hypot').mockImplementation((...values) =>
    Math.sqrt(values.reduce((sum, value) => sum + value * value, 0)))
  try {
    const { icosphere: other } = await import('./icosphere')
    const moved = icosphere.directions.findIndex((direction, id) =>
      direction.some((coordinate, axis) => coordinate !== other.directions[id][axis]))
    expect(moved).toBe(-1)
  } finally {
    hypot.mockRestore()
    vi.resetModules()
  }
})
