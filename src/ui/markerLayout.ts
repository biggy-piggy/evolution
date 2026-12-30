export interface ScreenPoint {
  x: number
  y: number
}

export interface ScreenRect {
  left: number
  top: number
  right: number
  bottom: number
}

export const markerDiameter = 44
const radius = markerDiameter / 2
const viewportInset = radius + 4
const clearance = 3

function overlaps(point: ScreenPoint, rect: ScreenRect) {
  const x = Math.max(rect.left, Math.min(rect.right, point.x))
  const y = Math.max(rect.top, Math.min(rect.bottom, point.y))
  return (x - point.x) ** 2 + (y - point.y) ** 2 < (radius + clearance) ** 2
}

function gridAxis(anchor: number, limit: number) {
  const edge = limit - viewportInset
  const samples = new Set([edge, Math.max(viewportInset, Math.min(edge, anchor))])
  for (let point = viewportInset; point < edge; point += 6) samples.add(point)
  return [...samples].sort((a, b) => Math.abs(a - anchor) - Math.abs(b - anchor))
}

function nearestFreeCenter(
  anchor: ScreenPoint,
  width: number,
  height: number,
  obstacles: readonly ScreenRect[],
  clearsMarkers: (center: ScreenPoint) => boolean,
) {
  const columns = gridAxis(anchor.x, width)
  const rows = gridAxis(anchor.y, height)
  let best: ScreenPoint | null = null
  let bestDistance = Infinity

  for (const y of rows) {
    const verticalDistance = (y - anchor.y) ** 2
    if (verticalDistance >= bestDistance) break
    for (const x of columns) {
      const distance = verticalDistance + (x - anchor.x) ** 2
      if (distance >= bestDistance) break
      if (distance < (radius + 2) ** 2) continue

      const center = { x, y }
      if (obstacles.some(rect => overlaps(center, rect)) || !clearsMarkers(center)) continue
      best = center
      bestDistance = distance
    }
  }
  return best
}

export function markerPositions(
  anchors: readonly ScreenPoint[],
  width: number,
  height: number,
  stem: number,
  obstacles: readonly ScreenRect[],
) {
  if (width < 2 * viewportInset || height < 2 * viewportInset) return anchors.map(() => null)

  const options = anchors.map(anchor => {
    const candidates: { center: ScreenPoint; cost: number }[] = []
    function add(x: number, y: number, below: boolean) {
      const center = {
        x: Math.max(viewportInset, Math.min(width - viewportInset, x)),
        y: Math.max(viewportInset, Math.min(height - viewportInset, y)),
      }
      const dx = center.x - anchor.x
      const dy = center.y - anchor.y
      const length = Math.hypot(dx, dy)
      if (length < radius + 2 || obstacles.some(rect => overlaps(center, rect))) return

      const cost = Math.abs(dx) * 1.15 + Math.abs(length - (radius + stem)) + (below ? 9 : 0)
      candidates.push({ center, cost })
    }

    for (const offset of [0, -30, 30, -58, 58, -86, 86]) {
      for (const gap of [stem, 3, stem + 19]) {
        add(anchor.x + offset, anchor.y - radius - gap, false)
        add(anchor.x + offset, anchor.y + radius + gap, true)
      }
    }
    add(anchor.x - radius - stem, anchor.y, false)
    add(anchor.x + radius + stem, anchor.y, false)
    return candidates.sort((a, b) => a.cost - b.cost)
  })

  const order = Array.from(anchors.keys()).sort((a, b) => options[a].length - options[b].length)
  const occupied: ScreenPoint[] = []
  const centers = anchors.map<ScreenPoint | null>(() => null)
  const unplaced: number[] = []
  const clearsMarkers = (center: ScreenPoint) => occupied.every(previous =>
    (center.x - previous.x) ** 2 + (center.y - previous.y) ** 2 >= (markerDiameter + clearance) ** 2,
  )

  for (const index of order) {
    const placement = options[index].find(({ center }) => clearsMarkers(center))
    if (placement) {
      centers[index] = placement.center
      occupied.push(placement.center)
    } else {
      unplaced.push(index)
    }
  }

  for (const index of unplaced) {
    const center = nearestFreeCenter(anchors[index], width, height, obstacles, clearsMarkers)
    if (center) {
      centers[index] = center
      occupied.push(center)
    }
  }
  return centers
}
