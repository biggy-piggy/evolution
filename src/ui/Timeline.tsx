import type { CSSProperties, ReactNode } from 'react'
import type { Speed, StoryEvent } from '../sim/protocol'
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

interface RecordingControls {
  live: number
  exactFrom: number
  events: readonly StoryEvent[]
  seek: (tick: number) => void
}

function Scrubber({ recording, tick, start, pause }: {
  recording: RecordingControls
  tick: number
  start: number
  pause?: () => void
}) {
  const { live, exactFrom, events, seek } = recording
  const playingPast = tick < live
  const previous = events.slice().reverse().find(e => e.tick < tick)
  const next = events.find(e => e.tick > tick)
  const span = live - start
  const position = (time: number) => span ? (time - start) * 100 / span + '%' : '0%'
  const stamp = formatTime(tick) + ',' + (tick % 10)
  const status = tick < exactFrom ? 'Архив' : playingPast ? 'Запись' : 'Перемотка'

  return (
    <div className={styles.scrubber} role="group" aria-label="Запись партии" data-past={playingPast}>
      <span className={styles.scrubLabel} title={tick < exactFrom ? 'В старом сохранении доступны только отдельные кадры' : undefined}>
        {status}
      </span>
      <button type="button" className={styles.stepEvent} aria-label="Предыдущее событие" disabled={!previous}
        title={previous && formatTime(previous.tick) + ' · ' + previous.title} onClick={() => previous && seek(previous.tick)}>
        <svg viewBox="0 0 18 18" fill="currentColor" aria-hidden="true"><path d="M3 3h2v12H3zm12 0L6 9l9 6z" /></svg>
      </button>
      <div className={styles.seekBar} style={{ '--cursor': position(tick) } as CSSProperties}>
        <div className={styles.eventTicks} aria-hidden="true">
          {events.map(event => <i key={event.id} style={{ left: position(event.tick) }} />)}
        </div>
        <input aria-label="Перемотка времени" type="range" min={start} max={live} step={1} value={tick}
          aria-valuetext={stamp + ' из ' + formatTime(live)} disabled={!span}
          title="Перетащите для просмотра прошлого. Стрелки — по секунде, с Shift — по шагу."
          onPointerDown={pause}
          onKeyDown={event => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
            event.preventDefault()
            seek(tick + (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 1 : 10))
          }}
          onChange={event => seek(Number(event.target.value))} />
        {playingPast && <span className={styles.seekHint}>{stamp}</span>}
      </div>
      <button type="button" className={styles.stepEvent} aria-label="Следующее событие" disabled={!next}
        title={next && formatTime(next.tick) + ' · ' + next.title} onClick={() => next && seek(next.tick)}>
        <svg viewBox="0 0 18 18" fill="currentColor" aria-hidden="true"><path d="M13 3h2v12h-2zM3 3l9 6-9 6z" /></svg>
      </button>
      <button type="button" className={styles.toPresent} disabled={!playingPast}
        aria-label={playingPast ? 'К настоящему' : 'Текущее время'} title={'К настоящему · ' + formatTime(live)}
        onClick={() => seek(live)}>
        <span>{formatTime(live)}</span>
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="m3 5 5 5-5 5m7-10 5 5-5 5m7-12v14" />
        </svg>
      </button>
    </div>
  )
}

export function PlaybackControls({ stock, tick, speed, paused, finished, available, historicalTime, saveStatus, recording, onToggle, onSpeed, onRestart, onAlternate }: {
  stock: SessionOptions['stock']
  tick?: number
  speed: Speed
  paused: boolean
  finished: boolean
  available: boolean
  recording?: RecordingControls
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
          {tick !== undefined && <span className={styles.liveTime}>{recording && recording.live > tick ? 'Запись' : 'Настоящее'} · {formatTime(tick)}</span>}
          {saveStatus && <div className={styles.saveStatus}>{saveStatus}</div>}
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
          {recording && tick !== undefined && tick < recording.live &&
            <span className={styles.replayTag}>{tick < recording.exactFrom ? 'Архив' : 'Запись'}</span>}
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
        {(finished || saveStatus) && <div className={styles.saveStatus}>
          {finished && <span role="status">{stock === null ? 'Партия завершена' : 'Переправа завершена'}</span>}
          {saveStatus}
        </div>}
        {recording && tick !== undefined && <Scrubber recording={recording} tick={tick}
          start={stock === null ? 0 : crossingStart} pause={paused ? undefined : onToggle} />}
      </div>
    </section>
  )
}
