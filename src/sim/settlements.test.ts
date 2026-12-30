import { expect, test } from 'vitest'
import { canBridge } from './settlements'

test.each([
  [2, 3, true, true],
  [1, 3, true, false],
  [2, 0, true, false],
  [2, 2, true, false],
  [2, 3, false, false],
] as const)('bridge eligibility with %i ports, %i completed trips and engineering=%s', (ports, trips, engineering, eligible) => {
  expect(canBridge(ports, trips, engineering)).toBe(eligible)
})
