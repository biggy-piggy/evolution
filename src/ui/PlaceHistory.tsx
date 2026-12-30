import { useLayoutEffect, useMemo, useRef, type Ref } from 'react'
import { weatherAt } from '../sim/climate'
import { buildingsAt } from '../sim/history'
import type { PlaceFrame, Snapshot } from '../sim/protocol'
import { finalTick } from '../sim/time'
import { tribes, type WorldMap } from '../world/types'
import { historyMilestones, historyMoment, historyTime, type HistoryPlace } from './historyView'
import { buildingNames, connectionNames, number, weatherLabel } from './SocietyDetails'
import styles from '../App.module.css'

export function PlaceHistory({ world, place, frames, frame, events, eventRef, onSelect, onClose }: {
  world: WorldMap
  place: HistoryPlace
  frames: readonly PlaceFrame[]
  frame: PlaceFrame
  events: Snapshot['events']
  eventRef: Ref<HTMLElement>
  onSelect: (tick: number) => void
  onClose: () => void
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => { heading.current?.focus() }, [])

  const eventsById = useMemo(() => new Map(events.map(event => [event.id, event])), [events])
  const site = world.cells[place.cellId]
  const height = site?.height
  const shoreChanges = useMemo(() => {
    const changes = new Map<number, string>()
    if (height === undefined) return changes
    for (let i = 1; i < frames.length; i++) {
      const dry = height > frames[i].seaLevel
      if (dry !== (height > frames[i - 1].seaLevel)) {
        changes.set(frames[i].tick, dry ? 'Берег обнажился' : 'Берег под водой')
      }
    }
    return changes
  }, [frames, height])
  const occupants = frame.communities.flatMap(group => {
    const buildings = buildingsAt(group, place.cellId).map(building => buildingNames[building]).reverse()
    const atHome = group.society?.home === place.cellId && !group.society.mergedInto
    const population = atHome ? group.population : 0
    return buildings.length || population > 0 ? [{ tribeId: group.tribeId, buildings, population }] : []
  })
  const original = frame.communities.find(group => group.tribeId === place.tribeId)
  const links = frame.links.filter(link => link.path.includes(place.cellId) || link.span.includes(place.cellId))
  const event = place.event
  const localEvents = frame.events.flatMap(id => {
    const localEvent = eventsById.get(id)
    if (!localEvent || (localEvent.id === event?.id && localEvent.kind !== 'finished')) return []
    if (localEvent.cellId === place.cellId ||
      (localEvent.kind !== 'finished' && place.tribeId && localEvent.participants.includes(place.tribeId))) return [localEvent]
    return []
  })

  function option(row: PlaceFrame) {
    const selectedEvent = event && event.kind !== 'finished' && row.events.includes(event.id) ? event : undefined
    const localEvent = row.events.map(id => eventsById.get(id)).find(item => item?.cellId === place.cellId)
    const label = selectedEvent?.title ?? historyMoment(row.tick) ?? localEvent?.title ?? shoreChanges.get(row.tick)
    return <option key={row.tick} value={row.tick}>{historyTime(row.tick)}{label && ` · ${label}`}</option>
  }

  const milestones = frames.filter(row => historyMilestones.includes(row.tick))
  const otherFrames = frames.filter(row => !historyMilestones.includes(row.tick))
  const comparison = milestones.filter(row => row.tick === 7500 || row.tick === finalTick)
  const participants = event?.participants.map(id => tribes[id].name).join(', ')
  const placeName = place.tribeId ? `Первая стоянка · ${tribes[place.tribeId].name}` :
    event?.kind === 'finished' ? (place.framing === 'bridge' ? 'Переправа между берегами' : 'Место финального события') :
      [event?.title, participants].filter(Boolean).join(' · ')
  return (
    <section className={styles.placeHistory} ref={eventRef} data-event-cell={place.cellId} aria-labelledby="place-history-title">
      <div className={styles.historyHeader}>
        <h2 id="place-history-title" ref={heading} tabIndex={-1}>История места</h2>
        <button type="button" className={styles.control} onClick={onClose}>К настоящему</button>
      </div>
      <p className={styles.historyPlace}>{placeName}</p>
      <label className={styles.historyPicker}>
        <span>Момент партии</span>
        <select value={frame.tick} onChange={event => onSelect(Number(event.target.value))}>
          <optgroup label="Эпохи и ключевые моменты">{milestones.map(option)}</optgroup>
          {otherFrames.length > 0 && <optgroup label="Изменения мира">{otherFrames.map(option)}</optgroup>}
        </select>
      </label>
      {comparison.length > 0 && (
        <div className={styles.historyCompare} role="group" aria-label="Сравнить моменты">
          {comparison.map(row => (
            <button key={row.tick} type="button" className={styles.control} aria-pressed={frame.tick === row.tick}
              onClick={() => onSelect(row.tick)}>{historyTime(row.tick)}</button>
          ))}
        </div>
      )}
      <div className={styles.historyFacts}>
        <p className={styles.historyWeather}>
          <span>{weatherLabel(weatherAt(world, place.cellId, frame.weather))}</span>
          {site && <span>{site.height <= frame.seaLevel ? 'Под водой' : 'На суше'}</span>}
        </p>
        {occupants.length ? (
          <ul className={styles.historyOccupants}>
            {occupants.map(({ tribeId, buildings, population }) => (
              <li key={tribeId}>
                <strong>{tribes[tribeId].name}</strong>{population > 0 && ` · ${number.format(population)} чел.`}
                {buildings.length > 0 && <span>{buildings.slice(0, 3).join(', ')}</span>}
                {buildings.length > 3 && (
                  <details key={frame.tick} className={styles.archiveBuildings}>
                    <summary>Все постройки · {buildings.length}</summary>
                    <span>{buildings.slice(3).join(', ')}</span>
                  </details>
                )}
              </li>
            ))}
          </ul>
        ) : <p>{original?.society?.mergedInto ? `Община объединилась с ${tribes[original.society.mergedInto].name}.` : 'Здесь нет поселения.'}</p>}
        {links.length > 0 && (
          <ul className={styles.historyOccupants}>
            {links.map(link => (
              <li key={`${link.from}-${link.to}-${link.mode}`}>
                {connectionNames[link.mode]} · {tribes[link.from].name} и {tribes[link.to].name}
              </li>
            ))}
          </ul>
        )}
        {localEvents.map(event => <p key={event.id} className={styles.historyEvent}>{event.title}</p>)}
      </div>
    </section>
  )
}
