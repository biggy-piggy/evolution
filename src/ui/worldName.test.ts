import { expect, it } from 'vitest'
import { worldName } from './worldName'

it('reserves the name of the starting planet', () => {
  expect(worldName('eyra')).toBe('Эйра')
})

it('produces short, reproducible names from saved seeds', () => {
  const seeds = ['winter-woods', 'aurora', 'длинное имя 🌍'.repeat(100)]
  const names = seeds.map(worldName)

  expect([...seeds].reverse().map(worldName)).toEqual([...names].reverse())
  expect(new Set(names).size).toBe(seeds.length)
  expect(names.every(name => /^[А-ЯЁ][а-яё]{3,8}$/.test(name))).toBe(true)
})
