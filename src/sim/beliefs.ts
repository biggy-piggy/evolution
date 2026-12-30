import type { Belief, StoryEvent } from './protocol'
import type { Settlement } from './settlements'

export function crossingBelief(rescue: StoryEvent): Belief {
  return {
    name: 'Хранители переправы',
    cellId: rescue.cellId,
    sourceEventId: rescue.id,
    foundedAt: rescue.tick,
    hospitality: true,
    reason: rescue.reason,
    practice: 'В память о спасении зажигать огни у воды и давать приют путникам.',
  }
}

export function shareBeliefs(group: Settlement, beliefs: readonly Belief[]): Settlement {
  const known = group.memory?.beliefs ?? []
  const inherited = beliefs.filter(belief => !known.some(existing => sameBranch(existing, belief)))
  if (!inherited.length) return group
  return { ...group, memory: { relations: [], ...group.memory, beliefs: [...known, ...inherited] } }
}

function sameBranch(left: Belief, right: Belief): boolean {
  return left.sourceEventId === right.sourceEventId && left.name === right.name
}

export function splitBeliefs(group: Settlement): Settlement {
  const memory = group.memory
  if (!memory?.beliefs.some(belief => belief.name === 'Хранители переправы' && belief.cellId !== group.home)) return group
  return { ...group, memory: { ...memory, beliefs: memory.beliefs.map(belief => {
    if (belief.name !== 'Хранители переправы' || belief.cellId === group.home) return belief
    return { ...belief, name: 'Хранители переправы в новом доме',
      practice: 'В новом поселении зажигать фонарь у входа и давать приют тем, кто лишился дома.' }
  }) } }
}
