import type { useSound } from '../audio/useSound'
import styles from '../App.module.css'

export function SoundControl({ sound }: { sound: ReturnType<typeof useSound> }) {
  const label = sound.failed ? 'Звук недоступен. Повторить' : sound.level ? 'Выключить звук' : 'Включить звук'
  return (
    <div className={styles.sound}>
      <button type="button" className={styles.control} aria-label={label} title={label} onClick={event => {
        event.currentTarget.focus({ preventScroll: true })
        sound.toggle()
      }}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 9h4l5-4v14l-5-4H3z" />
          {sound.level ? <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9.25 9.25 0 0 1 0 13" />
            : <path d="m16 10 5 5m0-5-5 5" />}
        </svg>
      </button>
      <label className={styles.volume}>
        <input type="range" min="0" max="100" step="1" value={sound.level} aria-label="Громкость"
          onChange={event => sound.setVolume(Number(event.target.value))} />
        <span>{sound.level}%</span>
      </label>
    </div>
  )
}
