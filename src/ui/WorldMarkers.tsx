import { useLayoutEffect, type CSSProperties, type RefObject } from 'react'
import { tribes, type TribeId, type WorldMap } from '../world/types'
import { markerDiameter } from './markerLayout'
import { TribeGlyph } from './Tribes'
import { selectTribe } from './view'
import styles from '../App.module.css'

export interface MarkerElements {
  viewport: HTMLElement | null
  camps: Map<TribeId, HTMLButtonElement>
  stems: Map<TribeId, SVGLineElement>
  line: SVGPolylineElement | null
  event: HTMLElement | null
  layoutVersion: number
}

export function WorldMarkers({ world, elements, selected }: {
  world: WorldMap
  elements: RefObject<MarkerElements>
  selected: TribeId | null
}) {
  useLayoutEffect(() => {
    const viewport = elements.current.viewport
    if (!viewport) return
    const resize = new ResizeObserver(() => { elements.current.layoutVersion += 1 })
    resize.observe(viewport)
    viewport.querySelectorAll('[data-marker-obstacle]').forEach(panel => resize.observe(panel))
    return () => resize.disconnect()
  }, [elements])

  return (
    <div className={styles.markers} style={{ '--marker-size': `${markerDiameter}px` } as CSSProperties}>
      <svg className={styles.eventLine} aria-hidden="true">
        <polyline ref={node => { elements.current.line = node }} visibility="hidden" />
      </svg>
      <svg className={styles.markerStems} aria-hidden="true">
        {world.starts.map(({ tribeId, cellId }) => world.cells[cellId] && (
          <line
            key={tribeId}
            stroke={tribes[tribeId].color}
            visibility="hidden"
            ref={node => {
              if (node) elements.current.stems.set(tribeId, node)
              else elements.current.stems.delete(tribeId)
            }}
          />
        ))}
      </svg>
      {world.starts.map(({ tribeId, cellId }) => world.cells[cellId] && (
        <button
          key={tribeId}
          type="button"
          className={styles.marker}
          style={{ '--tribe-color': tribes[tribeId].color } as CSSProperties}
          ref={node => {
            if (node) elements.current.camps.set(tribeId, node)
            else elements.current.camps.delete(tribeId)
          }}
          aria-label={`Стоянка ${tribes[tribeId].name}`}
          aria-pressed={selected === tribeId}
          onClick={() => selectTribe(tribeId)}
          hidden
        >
          <TribeGlyph id={tribeId} />
        </button>
      ))}
    </div>
  )
}
