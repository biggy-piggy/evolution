import type { CSSProperties, Ref } from 'react'
import type { Community } from '../sim/protocol'
import { tribes, type CampStart, type TribeId } from '../world/types'
import { selectTribe } from './view'
import styles from '../App.module.css'

export function TribeGlyph({ id }: { id: TribeId }) {
  const shape = {
    aru: <><circle cx="12" cy="12" r="4.3" /><path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M19 5l-2 2M7 17l-2 2" /></>,
    neya: <path d="M2 10c3-4 6-4 10-1s7 3 10-1M2 16c3-4 6-4 10-1s7 3 10-1" />,
    toro: <path d="M12 2c1 5 5 6 4 11 2-1 3-3 3-4 4 6 0 12-5 13 2-3 0-5-2-7-1 2-4 4-2 7-5-1-8-5-6-10 1 2 2 2 3 2-1-5 3-7 5-12Z" />,
    kai: <path d="m2 19 5-8 3 4 5-11 7 15M12 12l3 2 2-3M4 19h2m4 0h2" />,
    siv: <path d="M3 22 17 7m-12 9C5 8 13 2 22 2c0 3-2 7-4 9l-5 1 3 1c-3 3-6 4-10 4" />,
  }[id]

  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {shape}
    </svg>
  )
}

export default function Tribes({ starts, communities, selected, panelRef, historical }: {
  starts: readonly CampStart[]
  communities: readonly Community[]
  selected: TribeId | null
  panelRef: Ref<HTMLElement>
  historical?: boolean
}) {
  const ids = (Object.keys(tribes) as TribeId[]).filter(id => starts.some(start => start.tribeId === id) || communities.some(community => community.tribeId === id))

  return (
    <section ref={panelRef} className={styles.tribes} data-marker-obstacle role="group" aria-labelledby="tribes-title">
      <h2 id="tribes-title">Племена</h2>
      {ids.length ? (
        <ul>
          {ids.map(id => (
            <li key={id} style={{ '--tribe-color': tribes[id].color } as CSSProperties}>
              {historical ? (
                <span className={`${styles.tribeButton} ${styles.tribeLegend}`}>
                  <TribeGlyph id={id} />
                  <span>{tribes[id].name}</span>
                </span>
              ) : (
                <button type="button" className={styles.tribeButton} aria-pressed={selected === id} onClick={() => selectTribe(id)}>
                  <TribeGlyph id={id} />
                  <span>{tribes[id].name}</span>
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : <p>Стоянки не найдены.</p>}
    </section>
  )
}
