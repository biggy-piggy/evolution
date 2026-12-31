import { useLayoutEffect, useRef, type CSSProperties, type Ref } from 'react'
import type { Community } from '../sim/protocol'
import { tribes, type CampStart, type TribeId } from '../world/types'
import { selectTribe } from './view'
import styles from '../App.module.css'

export function TribeGlyph({ id }: { id: TribeId }) {
  const shape = {
    sun: <><circle cx="12" cy="12" r="4.3" /><path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M19 5l-2 2M7 17l-2 2" /></>,
    wave: <path d="M2 10c3-4 6-4 10-1s7 3 10-1M2 16c3-4 6-4 10-1s7 3 10-1" />,
    flame: <path d="M12 2c1 5 5 6 4 11 2-1 3-3 3-4 4 6 0 12-5 13 2-3 0-5-2-7-1 2-4 4-2 7-5-1-8-5-6-10 1 2 2 2 3 2-1-5 3-7 5-12Z" />,
    mountain: <path d="m2 19 5-8 3 4 5-11 7 15M12 12l3 2 2-3M4 19h2m4 0h2" />,
    feather: <path d="M3 22 17 7m-12 9C5 8 13 2 22 2c0 3-2 7-4 9l-5 1 3 1c-3 3-6 4-10 4" />,
    moon: <path d="M19 17A9 9 0 0 1 9 3a9.5 9.5 0 1 0 10 14Z M17 3v6m-3-3h6" />,
    pine: <path d="M12 2 6 10h3l-5 7h16l-5-7h3ZM12 17v5" />,
    flower: <><circle cx="12" cy="12" r="2" /><path d="M8 8c0-8 8-8 8 0 8 0 8 8 0 8 0 8-8 8-8 0-8 0-8-8 0-8Z" /></>,
    star: <path d="m12 2 2.4 7.6L22 12l-7.6 2.4L12 22l-2.4-7.6L2 12l7.6-2.4ZM5 5l1 1m12 12 1 1m0-14-1 1M6 18l-1 1" />,
    fish: <path d="M2 12q8-11 16 0L22 7v10l-4-5q-8 11-16 0Zm6-1v1" />,
    peak: <path d="m12 2 8 10-8 10-8-10Zm0 6 3 4-3 4-3-4Z" />,
    eye: <><path d="M2 12q10-14 20 0-10 14-20 0Z" /><circle cx="12" cy="12" r="3" /></>,
    reed: <path d="M12 22V9q-4-4 0-7 4 3 0 7ZM12 16Q4 16 4 8q8 0 8 8Zm0 3q8 0 8-8-8 0-8 8Z" />,
    shell: <path d="M11 21C0 18 2 4 12 3s13 14 2 15C6 19 5 9 12 9c4 0 4 5 1 5" />,
    wing: <path d="M2 6q7 0 10 7 3-7 10-7l-4 8h-3l-3 6-3-6H6ZM2 6l7 6m13-6-7 6" />,
  }[tribes[id].emblem]

  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {shape}
    </svg>
  )
}

export default function Tribes({ starts, communities, selected, panelRef, historical, global }: {
  starts: readonly CampStart[]
  communities: readonly Community[]
  selected: TribeId | null
  panelRef: Ref<HTMLElement>
  historical?: boolean
  global?: boolean
}) {
  const ids = [...new Set([...starts, ...communities].map(group => group.tribeId))]
  const list = useRef<HTMLUListElement>(null)
  useLayoutEffect(() => {
    const menu = list.current
    if (!menu || !global) return
    const update = () => {
      menu.toggleAttribute('data-scrollable', menu.scrollHeight > menu.clientHeight + 1)
    }
    const observer = new ResizeObserver(update)
    observer.observe(menu)
    update()
    return () => observer.disconnect()
  }, [global, ids.length])

  useLayoutEffect(() => {
    const menu = list.current
    if (!menu || !selected) return
    const button = menu.querySelector<HTMLButtonElement>('[aria-pressed="true"]')
    if (!button) return
    const bounds = menu.getBoundingClientRect()
    const active = button.getBoundingClientRect()
    if (active.top < bounds.top) menu.scrollTop += active.top - bounds.top
    if (active.bottom > bounds.bottom) menu.scrollTop += active.bottom - bounds.bottom
  }, [selected, historical])

  return (
    <section ref={panelRef} className={styles.tribes} data-many={ids.length > 5 || undefined} data-global={global || undefined}
      data-marker-obstacle role="group" aria-labelledby="tribes-title">
      <h2 id="tribes-title">Племена{global && <span aria-hidden="true"> · {ids.length}</span>}</h2>
      {ids.length ? (
        <ul ref={list}>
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
