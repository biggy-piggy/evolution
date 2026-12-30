export const tickMicros = 100_000
export const finalTick = 18000

const epochTicks = 3000
const epochYears = [500000, 200000, 40000, 10000, 2500, 250, 0]

export function yearsLeft(tick: number): number {
  const elapsed = Math.max(0, Math.min(tick, finalTick))
  if (elapsed === finalTick) return 0
  const epoch = Math.floor(elapsed / epochTicks)
  const offset = elapsed % epochTicks
  return Math.round((epochYears[epoch] * (epochTicks - offset) + epochYears[epoch + 1] * offset) / epochTicks)
}
