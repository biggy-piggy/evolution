export const minFps = 60
const usPerSecond = 1_000_000

export function frameMetrics(timestamps: readonly number[], unitsPerSecond = 1_000, windowLimitSeconds = Infinity) {
  if (timestamps.length < 2) return null
  const toUs = usPerSecond / unitsPerSecond
  const offsetsUs = timestamps.map(timestamp => Math.round((timestamp - timestamps[0]) * toUs))
  const elapsedUs = offsetsUs.at(-1)!
  if (elapsedUs <= 0) return null
  const intervals = offsetsUs.length - 1
  // A fractional period can round up to this microsecond. The next whole microsecond fails.
  const limitUs = Math.ceil(intervals * usPerSecond / minFps)
  const gapsUs = offsetsUs.slice(1).map((timestamp, i) => timestamp - offsetsUs[i]).sort((a, b) => a - b)
  const windows5s: { fromSecond: number; frames: number; fps: number }[] = []
  const endUs = Math.min(elapsedUs, windowLimitSeconds * usPerSecond)
  for (let fromSecond = 0; (fromSecond + 5) * usPerSecond <= endUs; fromSecond++) {
    const startUs = fromSecond * usPerSecond
    const stopUs = (fromSecond + 5) * usPerSecond
    const frames = offsetsUs.filter(timestamp => timestamp >= startUs && timestamp < stopUs).length
    windows5s.push({ fromSecond, frames, fps: frames / 5 })
  }
  const worst5s = windows5s.reduce<typeof windows5s[number] | null>(
    (worst, window) => !worst || window.frames < worst.frames ? window : worst, null,
  )
  return {
    durationMs: elapsedUs / 1_000,
    averageFps: intervals * usPerSecond / elapsedUs,
    averageAtLeast60: elapsedUs <= limitUs,
    worst5s,
    windows5s,
    p95Ms: gapsUs[Math.ceil(gapsUs.length * 0.95) - 1] / 1_000,
    p99Ms: gapsUs[Math.ceil(gapsUs.length * 0.99) - 1] / 1_000,
  }
}

export type DisplayStream = {
  name: 'Display::FrameDisplayed' | 'DroppedFrame'
  pid: number
  tid: number
  timestampsUs: number[]
}

export function displayMetrics(streams: readonly DisplayStream[]) {
  // Use one display thread with the longest span. Gaps within it stay in the denominator.
  let primary: { pid: number; tid: number; frames: number; metrics: NonNullable<ReturnType<typeof frameMetrics>> } | null = null
  let dropped = 0
  for (const { name, pid, tid, timestampsUs } of streams) {
    if (name === 'DroppedFrame') {
      dropped += timestampsUs.length
      continue
    }
    const timestamps = [...new Set(timestampsUs)].sort((a, b) => a - b)
    const metrics = frameMetrics(timestamps, 1_000_000)
    if (!metrics) continue
    if (!primary || metrics.durationMs > primary.metrics.durationMs
      || (metrics.durationMs === primary.metrics.durationMs && timestamps.length > primary.frames)) {
      primary = { pid, tid, frames: timestamps.length, metrics }
    }
  }
  return { primary, dropped }
}
