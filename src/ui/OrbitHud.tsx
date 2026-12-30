import { useRef, useState, type CSSProperties, type Ref } from 'react'
import type { Snapshot, StoryEvent } from '../sim/protocol'
import { tribes, type Biome, type Cell, type TribeId, type WorldMap } from '../world/types'
import Tribes, { TribeGlyph } from './Tribes'
import { formatTime, type SessionOptions } from './session'
import { EpochTimeline, epochTicks, epochs, PlaybackActions } from './Timeline'
import { returnToOrbit, selectTribe, zoomCamera } from './view'
import styles from '../App.module.css'

const biomes: Record<Biome, string> = {
  ocean: 'Океан',
  shallow: 'Мелководье',
  beach: 'Побережье',
  grass: 'Равнина',
  forest: 'Лес',
  desert: 'Пустыня',
  rock: 'Скалы',
  snow: 'Снега',
}
function foodLabel(food: number) {
  if (food >= 0.7) return 'В изобилии'
  if (food >= 0.35) return 'Достаточно'
  return 'Мало'
}

function terrainLabel(site: Cell, seaLevel: number, boats: boolean) {
  if (site.height <= seaLevel) return boats ? 'Пролив' : 'Под водой'
  if (site.biome === 'ocean' || site.biome === 'shallow') return 'Песчаная отмель'
  return biomes[site.biome]
}

const number = new Intl.NumberFormat('ru', { maximumFractionDigits: 1 })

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

export function OrbitHud({ world, snapshot, stock, selected, finished, eventRef, resetSeed, onRestart, onAlternate }: {
  world: WorldMap
  snapshot: Snapshot
  stock: SessionOptions['stock']
  selected: TribeId | null
  finished: boolean
  eventRef: Ref<HTMLElement>
  resetSeed: () => void
  onRestart: () => void
  onAlternate: () => void
}) {
  const [moreOpen, setMoreOpen] = useState(false)
  const moreButton = useRef<HTMLButtonElement>(null)
  const [epoch, setEpoch] = useState<number | null>(null)
  const [inspectedId, setInspectedId] = useState<string>()
  const storyHeading = useRef<HTMLHeadingElement>(null)
  const historySummary = useRef<HTMLElement>(null)
  const tribesPanel = useRef<HTMLElement>(null)
  const { tick, events, communities } = snapshot
  const latest = events.at(-1)
  const community = communities.find(item => item.tribeId === selected)
  const camp = world.starts.find(start => start.tribeId === selected)
  const cellId = community?.cellId ?? camp?.cellId
  const site = cellId === undefined ? undefined : world.cells[cellId]
  const inspected = events.find(item => item.id === inspectedId)
  const details = selected && (community || site)
  const story = inspected ?? (!details && epoch === null ? latest : undefined)
  const intro = stock === null && !details && !story && (epoch === 0 || (epoch === null && tick === 0))
  const causes = story?.causeIds.flatMap(id => {
    const cause = events.find(item => item.id === id)
    return cause ? [cause] : []
  })
  const epochInfo = epochs[epoch ?? Math.min(epochs.length - 1, Math.floor(tick / epochTicks))]

  function showLive() {
    setInspectedId(undefined)
    setEpoch(null)
    returnToOrbit()
    historySummary.current?.focus()
  }

  function inspectEvent(event: StoryEvent) {
    setInspectedId(event.id)
    setEpoch(null)
    if (selected) returnToOrbit()
  }

  return (
    <>
      <Tribes starts={world.starts} communities={communities} selected={selected} panelRef={tribesPanel} />
      <footer className={styles.footer} data-marker-obstacle onKeyDown={event => {
        if (event.key === 'Escape' && moreOpen) {
          setMoreOpen(false)
          moreButton.current?.focus()
        }
      }}>
        <div className={styles.cameraControls} role="group" aria-label="Управление камерой">
          <button type="button" aria-label="Отдалить" onClick={() => zoomCamera(1)}>−</button>
          <button type="button" aria-label="Приблизить" onClick={() => zoomCamera(-1)}>+</button>
          <button type="button" className={styles.resetCamera} aria-label="Вернуть исходный ракурс" onClick={returnToOrbit}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
              <path d="M4 10a8 8 0 1 1 2 7M4 4v6h6" />
            </svg>
          </button>
          <button type="button" ref={moreButton} className={styles.moreButton} aria-expanded={moreOpen}
            aria-controls="world-options" onClick={() => setMoreOpen(open => !open)}>Ещё</button>
        </div>
        <div id="world-options" className={styles.footerOptions} data-open={moreOpen} data-marker-obstacle>
          <PlaybackActions stock={stock} onRestart={onRestart} onAlternate={onAlternate} />
          <EpochTimeline tick={tick} inspected={epoch} onInspect={index => {
            if (selected) returnToOrbit()
            setInspectedId(undefined)
            setEpoch(epoch === index ? null : index)
            if (moreOpen) {
              setMoreOpen(false)
              moreButton.current?.focus()
            }
          }} />
          {stock === null && <button type="button" className={`${styles.control} ${styles.restoreEyra}`} onClick={resetSeed}>Вернуть Эйру</button>}
        </div>
      </footer>
      <aside className={styles.storyRail} aria-label="Мир и события" tabIndex={0} data-marker-obstacle>
        {story ? (
          <section className={styles.event} ref={eventRef} data-event-cell={story.cellId} aria-labelledby="story-title">
            <p className={styles.epochTime}>{formatTime(story.tick)} · {inspected ? 'Из хроники' : 'Событие'}</p>
            <h2 id="story-title" ref={storyHeading} tabIndex={-1}>{story.title}</h2>
            <p>{story.reason}</p>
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
                {causes.map(cause => (
                  <button type="button" key={cause.id} onClick={() => {
                    inspectEvent(cause)
                    storyHeading.current?.focus()
                  }}>{cause.title}</button>
                ))}
              </div>
            )}
          </section>
        ) : intro ? (
          <section className={styles.event} ref={eventRef} data-dawn="true">
            <Sunrise />
            <h2>Первый рассвет</h2>
            <p>{world.seed === 'eyra' ? 'Пять племён. Два берега.' : 'Пять племён начинают свой путь.'}</p>
            <p className={styles.scenarioHint}>Откройте «Переправу», чтобы увидеть одну встречу при разных запасах Нэя.</p>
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
          <section className={styles.event} data-camp="true" aria-labelledby="camp-title">
            <h2 id="camp-title">{tribes[selected].name}</h2>
            <dl className={styles.campDetails}>
              {site && (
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
                  <div><dt>Цель</dt><dd>{community.goal}</dd></div>
                  {community.boats && <div><dt>Путь</dt><dd>На лодках</dd></div>}
                </>
              )}
            </dl>
            {community?.reason && <p className={styles.campReason}>{community.reason}</p>}
            <button type="button" className={styles.control} onClick={() => {
              const tribeButton = tribesPanel.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')
              returnToOrbit()
              tribeButton?.focus()
            }}>На орбиту</button>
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
      </aside>


    </>
  )
}
