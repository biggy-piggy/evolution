import { expect, it, vi } from 'vitest'
import { canRender } from './graphics'

it('reports when WebGL 2 is unavailable', () => {
  const getContext = vi.fn(() => null)
  const canvas = { getContext } as unknown as HTMLCanvasElement

  expect(canRender(canvas)).toBe(false)
  expect(getContext).toHaveBeenCalledWith('webgl2')
})
