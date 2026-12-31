import { useLayoutEffect, useMemo, useRef, type Ref } from 'react'
import { weatherAt } from '../sim/climate'
import { buildingsAt } from '../sim/history'
import type { PlaceFrame, Snapshot, StoryEvent } from '../sim/protocol'
import { finalTick } from '../sim/time'
import { tribes, type WorldMap } from '../world/types'
import { connectionAt } from './connectionView'
import { affectsSite, CommunityMemory, communitySite, CrisisDetails, MachineAuthority } from './ConsequencesDetails'
import { archiveSnapshot, eventHistoryPlace, historyMilestones, historyMoment, historyTime, type HistoryPlace } from './historyView'
import { biomeNames, buildingNames, connectionLabel, connectionNames, number, weatherLabel } from './SocietyDetails'
import { consequencesMoments } from './Timeline'
import styles from '../App.module.css'

export function placeForHistoryEvent(event: StoryEvent, snapshot: Snapshot): HistoryPlace {
  const place = eventHistoryPlace(event, snapshot)
  if (event.kind !== 'automation-check' && event.kind !== 'automation-response' && event.kind !== 'automation-ferry') return place

  const links = snapshot.history?.find(frame => frame.tick === event.tick)?.links ?? snapshot.links
  const bridge = links?.some(link => link.mode === 'bridge' && link.span[Math.floor(link.span.length / 2)] === event.cellId)
  return bridge ? { ...place, framing: 'bridge' } : place
}

export function PlaceHistory({ world, place, frames, frame, events, eventRef, onSelect, onClose, onNavigate, onPlay, inReplay }: {
  onPlay?: (tick: number) => void
  inReplay?: boolean
  world: WorldMap
  place: HistoryPlace
  frames: readonly PlaceFrame[]
  frame: PlaceFrame
  events: Snapshot['events']
  eventRef: Ref<HTMLElement>
  onSelect: (tick: number) => void
  onClose: () => void
  onNavigate: (place: HistoryPlace, tick: number) => void
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => { heading.current?.focus() }, [place])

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
    return buildings.length || population > 0 ? [{ group, buildings, population }] : []
  })
  const ofTribe = frame.communities.filter(group => group.tribeId === place.tribeId)
  const original = ofTribe.find(group => communitySite(group).home === place.cellId)
    ?? occupants.find(({ group }) => group.tribeId === place.tribeId)?.group
    ?? (ofTribe.length === 1 ? ofTribe[0] : undefined)
  const links = frame.links.filter(link => connectionAt(link, place.cellId))
  const localCommunities = frame.communities.filter(group => group === original || occupants.some(row => row.group === group))
  const localSites = localCommunities.map(communitySite)
  if (place.tribeId && !original) localSites.push({ tribeId: place.tribeId, home: place.cellId })
  const linkedSites = links.flatMap(link => [
    { tribeId: link.from, home: link.path[0] },
    { tribeId: link.to, home: link.path.at(-1) ?? link.path[0] },
  ]).filter(site => !localSites.some(local => local.tribeId === site.tribeId))
  const crises = frame.crises?.filter(crisis =>
    localSites.some(site => affectsSite(crisis, site))
    || ((crisis.kind !== 'war' || !localSites.length) && (crisis.cellId === place.cellId || crisis.cells.includes(place.cellId)))) ?? []
  const event = place.event
  const automationEvent = frame.automation?.eventId && eventsById.get(frame.automation.eventId)
  const episode = automationEvent && automationEvent.tick <= frame.tick ? automationEvent : undefined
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
    const label = selectedEvent?.title ?? consequencesMoments.get(row.tick) ?? historyMoment(row.tick)
      ?? localEvent?.title ?? shoreChanges.get(row.tick)
    return <option key={row.tick} value={row.tick}>{historyTime(row.tick)}{label && ` · ${label}`}</option>
  }

  function openEvent(source: StoryEvent) {
    onNavigate(placeForHistoryEvent(source, { ...archiveSnapshot(frame, events), history: frames }), source.tick)
  }

  const isMilestone = (row: PlaceFrame) => historyMilestones.includes(row.tick) || consequencesMoments.has(row.tick)
  const milestones = frames.filter(isMilestone)
  const otherFrames = frames.filter(row => !isMilestone(row))
  const comparison = milestones.filter(row => row.tick === 7500 || row.tick === finalTick || consequencesMoments.has(row.tick))
  const participants = event?.participants.map(id => tribes[id].name).join(', ')
  const placeName = place.tribeId ? `Первая стоянка · ${tribes[place.tribeId].name}` :
    event?.kind === 'finished' ? (place.framing === 'bridge' ? 'Переправа между берегами' : 'Место финального события') :
      event ? [event.title, participants].filter(Boolean).join(' · ') : site && biomeNames[site.biome]
  return (
    <section className={styles.placeHistory} ref={eventRef} data-event-cell={place.cellId} aria-labelledby="place-history-title">
      <div className={styles.historyHeader}>
        <h2 id="place-history-title" ref={heading} tabIndex={-1}>История места</h2>
        <button type="button" className={styles.control} onClick={onClose}>{inReplay ? 'К записи' : 'К настоящему'}</button>
      </div>
      <p className={styles.historyPlace}>{placeName}</p>
      <label className={styles.historyPicker}>
        <span>Момент партии</span>
        <select value={frame.tick} onChange={event => onSelect(Number(event.target.value))}>
          <optgroup label="Эпохи и ключевые моменты">{milestones.map(option)}</optgroup>
          {otherFrames.length > 0 && <optgroup label="Изменения мира">{otherFrames.map(option)}</optgroup>}
        </select>
      </label>
      {onPlay && <button type="button" className={styles.control} onClick={() => onPlay(frame.tick)}>
        Смотреть отсюда
      </button>}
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
            {occupants.map(({ group, buildings, population }) => (
              <li key={`${group.tribeId}:${communitySite(group).home}`}>
                <strong>{tribes[group.tribeId].name}</strong>{population > 0 && ` · ${number.format(population)} чел.`}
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
              <li key={`${link.from}-${link.to}-${link.mode}-${link.path[0]}-${link.path.at(-1)}`}>
                {connectionLabel(link, `${connectionNames[link.mode]} · ${tribes[link.from].name} и ${tribes[link.to].name}`)}
              </li>
            ))}
          </ul>
        )}
        {localEvents.map(event => <p key={event.id} className={styles.historyEvent}>{event.title}</p>)}
        {event?.tick === frame.tick && event.id !== frame.automation?.eventId && <p>{event.reason}</p>}
        {localCommunities.filter(group => group.memory || group.tribeId === place.tribeId).map(group => (
          <section key={`${group.tribeId}:${communitySite(group).home}`} className={styles.consequenceDetails} aria-label={`Община · ${tribes[group.tribeId].name}`}>
            <h3>{tribes[group.tribeId].name} · {group.mood}</h3>
            {group.memory?.moodReason && <p>{group.memory.moodReason}</p>}
            <CommunityMemory community={group} world={world} eventTarget="#place-history-title"
              findEvent={id => {
                const source = eventsById.get(id)
                return source && source.tick <= frame.tick && world.cells[source.cellId] ? source : undefined
              }}
              onEvent={openEvent}
              onSacredPlace={(cellId, tick) => onNavigate({ cellId }, tick)} />
          </section>
        ))}
        <CrisisDetails crises={crises} world={world} sites={localSites} />
        <MachineAuthority automation={frame.automation} sites={[...localSites, ...linkedSites]} episode={episode}
          onEpisode={episode && episode.cellId !== place.cellId && world.cells[episode.cellId] ? openEvent : undefined} />
      </div>
    </section>
  )
}
