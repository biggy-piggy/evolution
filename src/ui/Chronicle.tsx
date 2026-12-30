import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { chapters } from '../sim/chapters'
import { framesAt } from '../sim/history'
import type { Snapshot } from '../sim/protocol'
import { tribes, type TribeId, type WorldMap } from '../world/types'
import { historyTime, type HistoryPlace } from './historyView'
import { placeForHistoryEvent } from './PlaceHistory'
import { TribeGlyph } from './Tribes'
import appStyles from '../App.module.css'
import styles from './Chronicle.module.css'

export function Chronicle({ world, snapshot, onPlace, onParticipant }: {
  world: WorldMap
  snapshot: Snapshot
  onPlace?: (place: HistoryPlace, trigger: HTMLButtonElement, tick: number) => void
  onParticipant: (id: TribeId) => void
}) {
  const [copy, setCopy] = useState<'copied' | 'manual'>()
  const heading = useRef<HTMLHeadingElement>(null)
  const seedField = useRef<HTMLTextAreaElement>(null)
  const seed = world.seed
  const events = useMemo(() => chapters(snapshot).map(event => {
    const cell = world.cells[event.cellId]
    const archived = cell && framesAt(snapshot, cell.height).some(frame =>
      frame.tick === event.tick && frame.events.includes(event.id))
    return { event, archived }
  }), [snapshot, world])

  useLayoutEffect(() => {
    const title = heading.current
    title?.focus({ preventScroll: true })
    if (window.matchMedia('(max-width: 520px) and (orientation: portrait)').matches) {
      title?.scrollIntoView({ block: 'start' })
    }
  }, [])
  useLayoutEffect(() => {
    if (copy === 'manual') seedField.current?.focus()
  }, [copy])

  async function copySeed() {
    try {
      await navigator.clipboard.writeText(seed)
      setCopy('copied')
    } catch {
      setCopy('manual')
      seedField.current?.focus()
    }
  }

  return (
    <div className={styles.card}>
      <h2 id="world-chronicle-title" ref={heading} tabIndex={-1}>Хроника мира</h2>
      {events.length ? events.map(({ event, archived }) => {
        const openPlace = archived ? onPlace : undefined
        return (
          <article className={styles.chapter} key={event.id}>
            <h3>
              <button type="button" className={styles.chapterLink} disabled={!openPlace}
                aria-label={`Место события · ${event.title}`}
                onClick={click => openPlace?.(placeForHistoryEvent(event, snapshot), click.currentTarget, event.tick)}>
                <time>{historyTime(event.tick)}</time>
                <span>{event.title}</span>
              </button>
            </h3>
            {!openPlace && <p className={styles.hint}>Архив места недоступен.</p>}
            {event.participants.length > 0 && (
              <div className={styles.participants} role="group" aria-label={`Участники · ${event.title}`}>
                {event.participants.map(id => (
                  <button type="button" key={id} style={{ '--tribe-color': tribes[id].color } as CSSProperties}
                    onClick={() => onParticipant(id)}>
                    <TribeGlyph id={id} />
                    {tribes[id].name}
                  </button>
                ))}
              </div>
            )}
          </article>
        )
      }) : <p className={styles.hint}>В этой партии нет глав.</p>}
      <div className={styles.share}>
        <button type="button" className={appStyles.control} onClick={() => void copySeed()}>Скопировать seed</button>
        <div className={styles.hint} role="status">
          {copy === 'copied' ? 'Seed скопирован' : copy === 'manual' ? 'Выделите и скопируйте seed вручную.' : ''}
        </div>
        {copy === 'manual' && (
          <textarea ref={seedField} aria-label="Seed мира" readOnly rows={2} value={seed}
            onFocus={event => event.currentTarget.select()} />
        )}
      </div>
    </div>
  )
}
