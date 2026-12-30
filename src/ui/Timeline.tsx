import type { CSSProperties, ReactNode } from 'react'
import type { Speed } from '../sim/protocol'
import { finalTick } from '../sim/time'
import { formatTime, type SessionOptions } from './session'
import styles from '../App.module.css'

export const crossingStart = 7200
const crossingEnd = 10800
export const epochTicks = 3000
export const consequencesMoments: ReadonlyMap<number, string> = new Map([
  [17400, 'Проверка полномочий машин'],
  [17700, 'После проверки'],
])
const speeds = [1, 2, 4] as const

export const epochs = [
  ['Истоки', '500 000–200 000 лет назад', 'Первые племена ищут воду, обрабатывают камень и учатся добывать пищу сообща.'],
  ['Огонь', '200 000–40 000 лет назад', 'У костров осваивают холодные долины и передают детям первые предания.'],
  ['Переселения', '40 000–10 000 лет назад', 'Лёд меняет берега. Охотники идут за стадами и встречают соседей.'],
  ['Земледелие', '10 000–2 500 лет назад', 'В поймах возделывают поля, а рыбацкие стоянки становятся деревнями.'],
  ['Города', '2 500–250 лет назад', 'Порты связывают торговые пути. За воду спорят и заключают договоры.'],
  ['Современность', 'Последние 250 лет', 'Мосты и электросети соединяют города, которые решают, что доверить нейросетям.'],
] as const

export function EpochTimeline({ tick, inspected, available, onInspect }: {
  tick: number
  inspected: number | null
  available?: readonly number[]
  onInspect: (index: number) => void
}) {
  const active = Math.min(epochs.length - 1, Math.floor(tick / epochTicks))
  const progress = Math.min(100, 100 * tick / ((epochs.length - 1) * epochTicks))

  return (
    <nav className={styles.epochs} aria-label="Эпохи" style={{ '--epoch-progress': `${progress}%` } as CSSProperties}>
      {epochs.map(([name], index) => (
        <button
          type="button"
          key={name}
          aria-current={active === index ? 'time' : undefined}
          aria-pressed={inspected === index}
          data-past={index < active}
          data-epoch={index}
          disabled={available !== undefined && !available.includes(index * epochTicks)}
          onClick={() => onInspect(index)}
        >
          <span>{name}</span>
        </button>
      ))}
    </nav>
  )
}

export function PlaybackActions({ stock, onRestart, onAlternate, inline = false }: {
  stock: SessionOptions['stock']
  onRestart: () => void
  onAlternate: () => void
  inline?: boolean
}) {
  return (
    <div className={styles.replayButtons} data-inline={inline}>
      <button type="button" className={styles.control} onClick={onRestart}>Сначала</button>
      {stock !== null && <button type="button" className={styles.control} onClick={onAlternate}>Другой исход</button>}
    </div>
  )
}

export function PlaybackControls({ stock, tick, speed, paused, finished, available, historicalTime, saveStatus, onToggle, onSpeed, onRestart, onAlternate }: {
  stock: SessionOptions['stock']
  tick?: number
  speed: Speed
  paused: boolean
  finished: boolean
  available: boolean
  historicalTime?: string
  saveStatus?: ReactNode
  onToggle: () => void
  onSpeed: (speed: Speed) => void
  onRestart: () => void
  onAlternate: () => void
}) {
  if (historicalTime !== undefined) {
    return (
      <section className={styles.transport} aria-label="Время места">
        <div className={`${styles.transportInner} ${styles.archiveTransport}`} data-marker-obstacle>
          <div className={styles.transportClock} aria-live="polite" aria-atomic="true">
            <span>Архив</span>
            <span role="timer" aria-label="Время архива">{historicalTime}</span>
          </div>
          {tick !== undefined && <span className={styles.liveTime}>Настоящее · {formatTime(tick)}</span>}
          {saveStatus}
        </div>
      </section>
    )
  }

  const limit = stock === null ? finalTick : crossingEnd
  const label = paused ? 'Пуск' : 'Пауза'
  return (
    <section className={styles.transport} aria-label="Ход времени">
      <div className={styles.transportInner} data-marker-obstacle>
        <div className={styles.transportClock}>
          {tick === undefined ? <span aria-hidden="true">–:–</span> : <span role="timer" aria-label="Время мира">{formatTime(tick)}</span>}
          <span className={styles.timeLimit}>/ {formatTime(limit)}</span>
        </div>
        <div className={styles.playbackButtons}>
          <button type="button" className={`${styles.control} ${styles.playButton}`} onClick={onToggle} disabled={!available}>
            <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              {paused ? <path d="m8 4 13 8-13 8Z" /> : <path d="M6 4h4v16H6zm8 0h4v16h-4z" />}
            </svg>
            {label}
          </button>
          <div className={styles.speeds} role="group" aria-label="Скорость времени">
            {speeds.map(value => (
              <button type="button" key={value} aria-pressed={speed === value} onClick={() => onSpeed(value)} disabled={!available}>
                {value}×
              </button>
            ))}
          </div>
        </div>
        <PlaybackActions stock={stock} onRestart={onRestart} onAlternate={onAlternate} inline />
        {finished && <span className={styles.finished} role="status">{stock === null ? 'Партия завершена' : 'Переправа завершена'}</span>}
        {saveStatus}
      </div>
    </section>
  )
}
