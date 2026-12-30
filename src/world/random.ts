/** Independent streams for each purpose and retry, including for Unicode seeds. */
export function randomStream(seed: string, purpose: string, attempt: number): () => number {
  const key = JSON.stringify([seed, purpose, attempt])
  let state = 0x811c9dc5
  for (let index = 0; index < key.length; index++) {
    state = Math.imul(state ^ key.charCodeAt(index), 0x01000193)
  }

  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = Math.imul(state ^ (state >>> 15), state | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 0x100000000
  }
}
