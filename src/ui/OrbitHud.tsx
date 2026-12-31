import { useLayoutEffect, useRef, useState, type CSSProperties, type Ref } from 'react'
import type { Crisis, PlaceFrame, Snapshot, StoryEvent } from '../sim/protocol'
import { tribes, type Cell, type TribeId, type WorldMap } from '../world/types'
import { Chronicle } from './Chronicle'
import chronicleStyles from './Chronicle.module.css'
import { affectsSite, CommunityMemory, communitySite, CrisisDetails, MachineAuthority } from './ConsequencesDetails'
import type { HistoryPlace } from './historyView'
import { PlaceHistory, placeForHistoryEvent } from './PlaceHistory'
import { biomeNames, number, SocietyDetails, weatherLabel } from './SocietyDetails'
import { StoryRail } from './StoryRail'
import Tribes, { TribeGlyph } from './Tribes'
import { formatTime, type SessionOptions } from './session'
import { EpochTimeline, epochTicks, epochs, PlaybackActions } from './Timeline'
import { resetPlaceCamera, returnToOrbit, selectTribe, useView, zoomCamera } from './view'
import styles from '../App.module.css'

function foodLabel(food: number) {
  if (food >= 0.7) return 'В изобилии'
  if (food >= 0.35) return 'Достаточно'
  return 'Мало'
}

function terrainLabel(site: Cell, seaLevel: number, boats: boolean) {
  if (site.height <= seaLevel) return boats ? 'Пролив' : 'Под водой'
  if (site.biome === 'ocean' || site.biome === 'shallow') return 'Песчаная отмель'
  return biomeNames[site.biome]
}

function storyPriority(event: StoryEvent, crises: readonly Crisis[]) {
  if (event.kind === 'finished') return 4
  if ((event.tick === 17400 && event.kind === 'automation-check')
    || (event.tick === 17700 && (event.kind === 'automation-response' || event.kind === 'automation-benefit'))) return 3
  if (crises.some(crisis => crisis.kind === event.kind && crisis.impactId === event.id)) return 2
  if (crises.some(crisis => crisis.kind === event.kind && crisis.cellId === event.cellId)) return 1
  return 0
}

function featuredStory({ tick, events, crises, history }: Snapshot) {
  const latest = events.at(-1)
  if (!latest) return undefined

  const eventTick = latest.tick
  // One worker packet can contain events from several simulation ticks.
  const eventFrame = eventTick !== tick ? history?.find(frame => frame.tick === eventTick) : undefined
  const eventCrises = eventFrame ? eventFrame.crises ?? [] : crises ?? []
  let featured = latest
  let priority = storyPriority(latest, eventCrises)
  for (let index = events.length - 2; index >= 0 && events[index].tick === eventTick; index--) {
    const candidate = events[index]
    const candidatePriority = storyPriority(candidate, eventCrises)
    if (candidatePriority > priority) {
      featured = candidate
      priority = candidatePriority
    }
  }
  return featured
}

export function Logo() {
  return (
    <div className={styles.brand}>
      <svg viewBox="0 0 57 40" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
        <circle cx="27" cy="20" r="13" />
        <path d="M37 9c10-3 17-3 17 0 0 4-9 10-24 16C16 31 5 33 4 30c-1-2 2-5 8-9" />
        <circle cx="52" cy="9" r="2" fill="currentColor" />
      </svg>
      <span>Evolution</span>
    </div>
  )
}

function Sunrise() {
  return (
    <svg className={styles.sunrise} viewBox="0 0 52 34" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
      <path d="M2 32h48M10 28a16 16 0 0 1 32 0M26 2v5M12 5l3 5M3 15l5 3M40 5l-3 5m12 5-5 3" />
    </svg>
  )
}

export function OrbitHud({ world, snapshot, stock, selected, finished, eventRef, onPrevious, onRestart, onAlternate,
  history, onOpenHistory, onSeek, seekId }: {
  onSeek?: (tick: number) => void
  seekId?: number
  world: WorldMap
  snapshot: Snapshot
  stock: SessionOptions['stock']
  selected: TribeId | null
  finished: boolean
  eventRef: Ref<HTMLElement>
  onPrevious?: () => void
  onRestart: () => void
  onAlternate: () => void
  history?: {
    place: HistoryPlace
    frame: PlaceFrame
    frames: readonly PlaceFrame[]
    close: () => void
    inReplay?: boolean
    play?: (tick: number) => void
    select: (tick: number) => void
    navigate: (place: HistoryPlace, tick: number) => void
  }
  onOpenHistory?: (place: HistoryPlace, trigger: HTMLButtonElement, tick?: number) => void
}) {
  const [moreOpen, setMoreOpen] = useState(false)
  const moreButton = useRef<HTMLButtonElement>(null)
  const chronicleButton = useRef<HTMLButtonElement>(null)
  const [chronicleFocusRequest, setChronicleFocusRequest] = useState<number | null>(null)
  const focusRequest = useView(state => state.focusRequest)
  const chronicleAvailable = finished && stock === null
  const chronicleOpen = chronicleAvailable && chronicleFocusRequest === focusRequest
  const [epoch, setEpoch] = useState<number | null>(null)
  const [inspectedId, setInspectedId] = useState<string>()
  const storyHeading = useRef<HTMLHeadingElement>(null)
  const campHeading = useRef<HTMLHeadingElement>(null)
  const focusHeading = useRef<'camp' | 'story' | null>(null)
  const historySummary = useRef<HTMLElement>(null)
  const tribesPanel = useRef<HTMLElement>(null)
  const { tick, events, communities } = snapshot
  const latest = featuredStory(snapshot)
  const community = communities.find(item => item.tribeId === selected)
  const society = community?.society
  const camp = world.starts.find(start => start.tribeId === selected)
  const cellId = community?.cellId ?? camp?.cellId
  const site = cellId === undefined ? undefined : world.cells[cellId]
  const selectedSite = community ? communitySite(community) : camp && { tribeId: camp.tribeId, home: camp.cellId }
  const inspected = events.find(item => item.id === inspectedId)
  const details = selected && (community || site)
  const story = details && stock === null ? undefined : inspected ?? (!details && epoch === null ? latest : undefined)
  const intro = stock === null && !details && !story && (epoch === 0 || (epoch === null && tick === 0))
  const causes = story?.causeIds.flatMap(id => {
    const cause = events.find(item => item.id === id)
    return cause ? [cause] : []
  })
  const epochInfo = epochs[epoch ?? Math.min(epochs.length - 1, Math.floor(tick / epochTicks))]
  const archiveAvailable = stock === null && Boolean(snapshot.history?.length && onOpenHistory)
  const storyPlace = archiveAvailable && story && world.cells[story.cellId] ? placeForHistoryEvent(story, snapshot) : undefined

  useLayoutEffect(() => {
    if (focusHeading.current) {
      const heading = focusHeading.current === 'camp' ? campHeading : storyHeading
      focusHeading.current = null
      heading.current?.focus()
    }
  }, [selected, story?.id, focusRequest])

  useLayoutEffect(() => {
    if (seekId === undefined) return
    setInspectedId(undefined)
    setEpoch(null)
    setChronicleFocusRequest(null)
  }, [seekId])

  function closeChronicle() {
    setChronicleFocusRequest(null)
    chronicleButton.current?.focus()
  }

  function showLive() {
    setInspectedId(undefined)
    setEpoch(null)
    returnToOrbit()
    historySummary.current?.focus()
  }

  function inspectEvent(event: StoryEvent, focus = stock === null) {
    if (focus) {
      if (story?.id === event.id) storyHeading.current?.focus()
      else focusHeading.current = 'story'
    }
    setInspectedId(event.id)
    setEpoch(null)
    if (selected) returnToOrbit()
  }

  function showPlace(place: HistoryPlace, trigger: HTMLButtonElement, tick?: number) {
    setMoreOpen(false)
    onOpenHistory?.(place, trigger, tick)
  }

  return (
    <>
      <Tribes key={world.seed} global={world.generatorVersion >= 3} starts={world.starts} communities={communities} selected={selected} panelRef={tribesPanel}
        historical={Boolean(history)} />
      <footer className={styles.footer} data-more-open={moreOpen} data-marker-obstacle onKeyDown={event => {
        if (event.key === 'Escape' && moreOpen) {
          event.preventDefault()
          setMoreOpen(false)
          moreButton.current?.focus()
        }
      }}>
        <div className={styles.cameraControls} role="group" aria-label="Управление камерой">
          <button type="button" aria-label="Отдалить" onClick={() => zoomCamera(1)}>−</button>
          <button type="button" aria-label="Приблизить" onClick={() => zoomCamera(-1)}>+</button>
          <button type="button" className={styles.resetCamera}
            aria-label={history ? 'Вернуть ракурс места' : 'Вернуть исходный ракурс'}
            onClick={history ? resetPlaceCamera : returnToOrbit}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
              <path d="M4 10a8 8 0 1 1 2 7M4 4v6h6" />
            </svg>
          </button>
          <button type="button" ref={moreButton} className={styles.moreButton} aria-expanded={moreOpen}
            aria-controls="world-options" onClick={() => setMoreOpen(open => !open)}>Ещё</button>
        </div>
        <div id="world-options" className={styles.footerOptions} data-open={moreOpen} data-marker-obstacle>
          <PlaybackActions stock={stock} onRestart={onRestart} onAlternate={onAlternate} />
          {stock === null && onPrevious && (
            <button type="button" className={`${styles.control} ${styles.previousWorld}`} onClick={onPrevious}>
              Вернуть прошлый мир
            </button>
          )}
        </div>
        <EpochTimeline tick={history?.frame.tick ?? tick} inspected={history ? null : epoch}
          available={history?.frames.map(frame => frame.tick)}
          onInspect={index => {
            if (history) {
              history.select(index * epochTicks)
              return
            }
            setChronicleFocusRequest(null)
            if (selected) returnToOrbit()
            setInspectedId(undefined)
            setEpoch(epoch === index ? null : index)
          }} />
      </footer>
      <StoryRail label={history ? 'Обзор прошлого' : 'Мир и события'} chronicleOpen={chronicleOpen && !history} onKeyDown={event => {
        if (chronicleOpen && !history && !event.defaultPrevented && event.key === 'Escape') {
          event.preventDefault()
          closeChronicle()
        }
      }}>
        {chronicleAvailable && (
          <div hidden={Boolean(history)}>
            <button type="button" className={`${styles.control} ${chronicleStyles.toggle}`} ref={chronicleButton}
              aria-expanded={chronicleOpen} aria-controls="world-chronicle"
              onClick={() => chronicleOpen ? closeChronicle() : setChronicleFocusRequest(focusRequest)}>
              {chronicleOpen ? 'Закрыть хронику' : 'Три главы'}
            </button>
            <section id="world-chronicle" aria-labelledby="world-chronicle-title" hidden={!chronicleOpen}>
              {chronicleOpen && <Chronicle world={world} snapshot={snapshot}
                onPlace={onOpenHistory ? showPlace : undefined} onParticipant={id => {
                  focusHeading.current = 'camp'
                  selectTribe(id)
                }} />}
            </section>
          </div>
        )}
        <div hidden={Boolean(history) || chronicleOpen}>
          {story ? (
            <section className={styles.event} ref={history || chronicleOpen ? undefined : eventRef}
              data-event-cell={story.cellId} aria-labelledby="story-title">
              <p className={styles.epochTime}>{formatTime(story.tick)} · {inspected ? 'Из хроники' : 'Событие'}</p>
              <h2 id="story-title" ref={storyHeading} tabIndex={-1}>{story.title}</h2>
              <p>{story.reason}</p>
              {onSeek && inspected && story.tick < tick && (
                <button type="button" className={`${styles.control} ${styles.historyAction}`}
                  onClick={() => onSeek(story.tick)}>К событию · {formatTime(story.tick)}</button>
              )}
              {storyPlace && (story.kind !== 'finished' || inspected || storyPlace.framing === 'bridge') && (
                <button type="button" className={`${styles.control} ${styles.historyAction}`}
                  onClick={event => showPlace(storyPlace, event.currentTarget)}>История места</button>
              )}
              {story.participants.length > 0 && (
                <div className={styles.participants} role="group" aria-label="Участники события">
                  {story.participants.map(id => (
                    <button
                      key={id}
                      type="button"
                      className={styles.participant}
                      style={{ '--tribe-color': tribes[id].color } as CSSProperties}
                      aria-label={`Выбрать ${tribes[id].name} из участников события`}
                      aria-pressed={selected === id}
                      onClick={() => {
                        if (stock === null) focusHeading.current = 'camp'
                        setInspectedId(story.id)
                        selectTribe(id)
                      }}
                    >
                      <TribeGlyph id={id} />
                      {tribes[id].name}
                    </button>
                  ))}
                </div>
              )}
              {causes && causes.length > 0 && (
                <div className={styles.causes} role="group" aria-label="Предыдущие причины">
                  <span>Перед этим</span>
                  {causes.map(cause => {
                    const duplicates = causes.filter(item => item.title === cause.title)
                    const participants = cause.participants.map(id => tribes[id].name).join(', ')
                    const uniqueNames = participants && duplicates.filter(item => item.participants.join() === cause.participants.join()).length === 1
                    const detail = duplicates.length > 1 ? uniqueNames ? participants : formatTime(cause.tick) : ''
                    return (
                      <button type="button" key={cause.id} onClick={() => {
                        inspectEvent(cause)
                        if (stock !== null) storyHeading.current?.focus()
                      }}>{detail ? `${detail} · ${cause.title}` : cause.title}</button>
                    )
                  })}
                </div>
              )}
            </section>
          ) : intro ? (
            <section className={styles.event} ref={history ? undefined : eventRef} data-dawn="true">
              <Sunrise />
              <h2>Первый рассвет</h2>
              <p>{world.seed === 'eyra' ? 'Пять племён. Два берега.' : `${world.starts.length} племён начинают свой путь.`}</p>
              <p className={styles.scenarioHint}>{world.generatorVersion >= 3
                ? 'Вращайте планету или выберите племя в списке, чтобы увидеть его стоянку за горизонтом.'
                : 'Выберите племя в списке или нажмите на его знак на планете, чтобы приблизиться к стоянке.'}</p>
            </section>
          ) : !details && (
            <section className={styles.event}>
              {stock !== null && epoch === null ? (
                <>
                  <p className={styles.epochTime}>{epochInfo[0]} · {formatTime(tick)}</p>
                  <h2>Переправа</h2>
                  <p>Нажмите «Пуск» и наблюдайте за Ару и Нэя на двух берегах.</p>
                  <p className={styles.scenarioHint}>Запасы Нэя на старте — {stock}. «Другой исход» начнёт тот же мир с {stock === 80 ? 10 : 80} единицами запасов.</p>
                </>
              ) : (
                <>
                  <p className={styles.epochTime}>{epochInfo[1]}</p>
                  <h2>{epochInfo[0]}</h2>
                  <p>{epochInfo[2]}</p>
                </>
              )}
            </section>
          )}
          {details && (
            <section className={styles.event} data-camp="true" data-society={Boolean(society)} aria-labelledby="camp-title"
              style={{ '--tribe-color': tribes[selected].color } as CSSProperties}>
              <h2 id="camp-title" ref={campHeading} tabIndex={-1} className={styles.campTitle}>
                <TribeGlyph id={selected} />{tribes[selected].name}
              </h2>
              {society && (
                <p className={styles.generation}>
                  {society.mergedInto ? `В составе ${tribes[society.mergedInto].name}` :
                    community?.population === 0 ? 'Община исчезла' : `Поколение ${number.format(society.generation)}`}
                </p>
              )}
              <dl className={styles.campDetails}>
                {society ? (
                  <>
                    <div><dt>Погода</dt><dd>{weatherLabel(society.local)}</dd></div>
                    <div><dt>Местность</dt><dd>{biomeNames[society.local.biome]}</dd></div>
                    <div><dt>Пресная вода</dt><dd>{society.local.freshWater ? 'Есть' : 'Нет'}</dd></div>
                  </>
                ) : site && (
                  <>
                    <div><dt>Местность</dt><dd>{terrainLabel(site, snapshot.seaLevel, community?.boats ?? false)}</dd></div>
                    <div><dt>Пресная вода</dt><dd>{site.freshWater ? 'Есть' : 'Нет'}</dd></div>
                    <div><dt>Пища</dt><dd>{foodLabel(site.food)}</dd></div>
                  </>
                )}
                {community && (
                  <>
                    <div><dt>Население</dt><dd>{number.format(community.population)}</dd></div>
                    <div><dt>Запасы</dt><dd>{number.format(community.food)}</dd></div>
                    <div><dt>Настроение</dt><dd>{community.mood}</dd></div>
                    {community.memory?.moodReason && <div><dt>Причина настроения</dt><dd>{community.memory.moodReason}</dd></div>}
                    <div><dt>Цель</dt><dd>{community.goal}</dd></div>
                    {community.boats && <div><dt>Путь</dt><dd>На лодках</dd></div>}
                  </>
                )}
              </dl>
              {community?.reason && <p className={styles.campReason}>{community.reason}</p>}
              <div className={styles.campActions}>
                {archiveAvailable && camp && (
                  <button type="button" className={`${styles.control} ${styles.historyAction}`}
                    onClick={event => showPlace({ cellId: camp.cellId, tribeId: selected }, event.currentTarget)}>История места</button>
                )}
                <button type="button" className={styles.control} onClick={() => {
                  const tribeButton = tribesPanel.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')
                  returnToOrbit()
                  tribeButton?.focus()
                }}>На орбиту</button>
              </div>
              {community && <CommunityMemory community={community} world={world} eventTarget="#story-title"
                findEvent={id => events.find(event => event.id === id)} onEvent={event => inspectEvent(event, true)}
                onSacredPlace={archiveAvailable ? (cellId, tick, trigger) => showPlace({ cellId }, trigger, tick) : undefined} />}
              {selectedSite && (
                <>
                  <CrisisDetails world={world} sites={[selectedSite]}
                    crises={snapshot.crises?.filter(crisis => affectsSite(crisis, selectedSite)) ?? []} />
                  <MachineAuthority automation={snapshot.automation} sites={[selectedSite]}
                    episode={events.find(event => event.id === snapshot.automation?.eventId)} />
                </>
              )}
              {community && society && <SocietyDetails community={community} links={snapshot.links ?? []} />}
            </section>
          )}
          {events.length > 0 && (
            <details className={styles.chronicle}>
              <summary ref={historySummary}>Хроника <span>{events.length}</span></summary>
              {inspected && <button type="button" className={styles.backToLive} onClick={showLive}>К текущим событиям</button>}
              <ol>
                {[...events].reverse().map(event => (
                  <li key={event.id}>
                    <button type="button" aria-pressed={inspectedId === event.id} onClick={() => inspectEvent(event)}>
                      <time aria-hidden="true">{formatTime(event.tick)}</time>
                      <span>{event.title}</span>
                    </button>
                  </li>
                ))}
              </ol>
            </details>
          )}
          {latest && <p className={styles.srOnly} role="status">{latest.title}. {latest.reason}</p>}
          {finished && !latest && <p className={styles.scenarioHint}>За эту партию событий не произошло.</p>}
        </div>
        {history && (
          <PlaceHistory world={world} place={history.place} frames={history.frames} frame={history.frame} events={events}
            eventRef={eventRef} onSelect={history.select} onClose={history.close} onNavigate={history.navigate}
            onPlay={history.play} inReplay={history.inReplay} />
        )}
      </StoryRail>
    </>
  )
}
