import { useState, type Ref } from 'react'
import { tribes, type Biome, type WorldMap } from '../world/types'
import Tribes from './Tribes'
import { returnToOrbit, useView, zoomCamera } from './view'
import styles from '../App.module.css'

const epochs = [
  ['Истоки', '500 000–200 000 лет назад', 'Первые племена ищут воду, обрабатывают камень и учатся добывать пищу сообща.'],
  ['Огонь', '200 000–40 000 лет назад', 'У костров осваивают холодные долины и передают детям первые предания.'],
  ['Переселения', '40 000–10 000 лет назад', 'Лёд меняет берега. Охотники идут за стадами и встречают соседей.'],
  ['Земледелие', '10 000–2 500 лет назад', 'В поймах возделывают поля, а рыбацкие стоянки становятся деревнями.'],
  ['Города', '2 500–250 лет назад', 'Порты связывают торговые пути. За воду спорят и заключают договоры.'],
  ['Современность', 'Последние 250 лет', 'Мосты и электросети соединяют города, которые решают, что доверить нейросетям.'],
] as const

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

export function OrbitHud({ world, eventRef, resetSeed }: {
  world: WorldMap
  eventRef: Ref<HTMLElement>
  resetSeed: () => void
}) {
  const selected = useView(state => state.selected)
  const [epoch, setEpoch] = useState(0)
  const camp = world.starts.find(start => start.tribeId === selected)
  const site = camp && world.cells[camp.cellId]
  const [epochName, epochTime, epochDescription] = epochs[epoch]
  const intro = epoch === 0 && !site

  return (
    <>
      <Tribes starts={world.starts} />
      <section className={styles.event} ref={eventRef} data-dawn={intro} data-camp={Boolean(site)} data-marker-obstacle aria-live="polite">
        {camp && site ? (
          <>
            <h2>{tribes[camp.tribeId].name}</h2>
            <dl className={styles.campDetails}>
              <div><dt>Местность</dt><dd>{biomes[site.biome]}</dd></div>
              <div><dt>Пресная вода</dt><dd>{site.freshWater ? 'Есть' : 'Нет'}</dd></div>
              <div><dt>Пища</dt><dd>{foodLabel(site.food)}</dd></div>
            </dl>
            <button type="button" className={styles.control} onClick={returnToOrbit}>На орбиту</button>
          </>
        ) : intro ? (
          <>
            <Sunrise />
            <h2>Первый рассвет</h2>
            <p>{world.seed === 'eyra' ? 'Пять племён. Два берега.' : 'Пять племён начинают свой путь.'}</p>
          </>
        ) : (
          <>
            <p className={styles.epochTime}>{epochTime}</p>
            <h2>{epochName}</h2>
            <p>{epochDescription}</p>
          </>
        )}
      </section>
      <footer className={styles.footer} data-marker-obstacle>
        <div className={styles.cameraControls} role="group" aria-label="Управление камерой">
          <button type="button" aria-label="Отдалить" onClick={() => zoomCamera(1)}>−</button>
          <button type="button" aria-label="Приблизить" onClick={() => zoomCamera(-1)}>+</button>
          <button type="button" className={styles.resetCamera} aria-label="Вернуть исходный ракурс" onClick={returnToOrbit}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
              <path d="M4 10a8 8 0 1 1 2 7M4 4v6h6" />
            </svg>
          </button>
        </div>
        <nav className={styles.epochs} aria-label="Эпохи">
          {epochs.map(([name], index) => (
            <button
              type="button"
              key={name}
              aria-pressed={epoch === index}
              onClick={() => {
                if (useView.getState().selected) returnToOrbit()
                setEpoch(index)
              }}
            >
              <span>{name}</span>
            </button>
          ))}
        </nav>
        <button type="button" className={styles.control} onClick={() => {
          returnToOrbit()
          setEpoch(0)
          resetSeed()
        }}>Вернуть Эйру</button>
      </footer>
    </>
  )
}
