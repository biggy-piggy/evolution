import { expect, it } from 'vitest'
import { generateWorld } from './generate'
import { tribes } from './types'
import { readSession, sessionUrl } from '../ui/session'

it('creates a new shareable seed at the bare URL and keeps it through reloads', () => {
  const page = 'https://example.test/evolution/?keep=yes#view'
  const first = readSession(page)
  expect(first.seed).not.toBe('eyra')
  expect(first.seed.length).toBeGreaterThan(0)
  expect(readSession(page).seed).not.toBe(first.seed)
  expect(readSession(sessionUrl(page, first))).toEqual(first)
  expect(readSession(page.replace('keep=yes', 'seed=0'))).toEqual({ seed: '0', stock: null })
})

it('settles both sides of the sphere with distinct peoples and markers, including on fallback terrain', () => {
  const sizes = new Set<number>()
  const names = new Set<string>()
  for (let i = 0; i < 80; i++) {
    const seed = 'population-' + i
    const world = generateWorld(seed, i === 0 ? { maxAttempts: 0 } : {})
    const sites = world.starts.map(start => world.cells[start.cellId])
    const roster = world.starts.map(start => tribes[start.tribeId])
    const n = sites.length
    sizes.add(n)
    expect(n).toBeGreaterThanOrEqual(5)
    expect(n).toBeLessThanOrEqual(15)
    expect(new Set(roster.map(t => t.name)).size).toBe(n)
    expect(new Set(roster.map(t => t.color)).size).toBe(n)
    expect(new Set(roster.map(t => t.emblem)).size).toBe(n)
    roster.forEach(t => names.add(t.name))
    expect(sites.filter(c => c.direction[2] < -0.15).length, seed).toBeGreaterThanOrEqual(Math.floor(n / 4))
    expect(sites.filter(c => c.direction[2] > 0.5).length, seed).toBeGreaterThanOrEqual(2)
    expect(sites.every(c => c.freshWater && c.height > 0.008 && c.food > 0), seed).toBe(true)
    for (const [j, a] of sites.entries()) {
      const [x, y, z] = a.direction
      expect(sites.slice(0, j).every(({ direction: [u, v, w] }) => Math.hypot(u - x, v - y, w - z) >= 0.3), seed).toBe(true)
    }
    if (i < 5) expect(generateWorld(seed).starts.map(c => c.tribeId)).toEqual(world.starts.map(c => c.tribeId))
  }
  expect([...sizes].sort((a, b) => a - b)).toEqual([5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15])
  expect(names.size).toBeGreaterThan(60)
}, 15000)
