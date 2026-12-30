import { expect, it } from 'vitest'
import { markerDiameter, markerPositions } from './markerLayout'

it('puts the entire marker below an anchor at the top of the window', () => {
  const anchor = { x: 420, y: 12 }
  const [center] = markerPositions([anchor], 844, 390, 15, [])
  expect(center?.x).toBe(anchor.x)
  expect(center!.y - markerDiameter / 2).toBeGreaterThan(anchor.y)
})

it('keeps nearby markers separate and clear of HUD panels', () => {
  const anchors = [{ x: 120, y: 95 }, { x: 126, y: 96 }, { x: 132, y: 95 }]
  const header = { left: 0, top: 0, right: 240, bottom: 86 }
  const placements = markerPositions(anchors, 300, 240, 15, [header])

  for (const [index, center] of placements.entries()) {
    expect(center).not.toBeNull()
    expect(center!.y - markerDiameter / 2).toBeGreaterThan(header.bottom)
    for (const other of placements.slice(0, index)) {
      expect(Math.hypot(center!.x - other!.x, center!.y - other!.y)).toBeGreaterThan(markerDiameter)
    }
  }
})

it.each([
  { width: 667, height: 375, anchorY: 344.82, footerTop: 279.8 },
  { width: 568, height: 320, anchorY: 292, footerTop: 227 },
  { width: 740, height: 360, anchorY: 332, footerTop: 265 },
])('finds the nearest free grid position above the footer at $width × $height', ({
  width, height, anchorY, footerTop,
}) => {
  const anchor = { x: width / 2, y: anchorY }
  const footer = { left: 0, top: footerTop, right: width, bottom: height }
  const [center] = markerPositions([anchor], width, height, 15, [footer])
  const clearanceFromFooter = footerTop - center!.y - markerDiameter / 2

  expect(center?.x).toBe(anchor.x)
  expect(clearanceFromFooter).toBeGreaterThanOrEqual(3)
  expect(clearanceFromFooter).toBeLessThan(9)
  expect(center!.y - markerDiameter / 2).toBeGreaterThanOrEqual(0)
})

it('preserves a preferred position when another marker needs the grid', () => {
  const footer = { left: 0, top: 279.8, right: 667, bottom: 375 }
  const anchors = [{ x: 320, y: 344.82 }, { x: 320, y: 285 }]
  const [usual] = markerPositions([anchors[1]], 667, 375, 15, [footer])
  const [fallback, preferred] = markerPositions(anchors, 667, 375, 15, [footer])

  expect(fallback).not.toBeNull()
  expect(preferred).toEqual(usual)
  expect(Math.hypot(fallback!.x - preferred!.x, fallback!.y - preferred!.y))
    .toBeGreaterThanOrEqual(markerDiameter + 3)
})

it('leaves a marker unplaced when the screen has no free space', () => {
  const obstacle = { left: 0, top: 0, right: 90, bottom: 75 }
  expect(markerPositions([{ x: 45, y: 40 }], 90, 75, 15, [obstacle])).toEqual([null])
})
