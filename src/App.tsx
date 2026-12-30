import {
  Component,
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from 'react'
import { canRender } from './graphics'
import { Logo, OrbitHud } from './ui/OrbitHud'
import { WorldMarkers, type MarkerElements } from './ui/WorldMarkers'
import { returnToOrbit, useView } from './ui/view'
import { worldName } from './ui/worldName'
import styles from './App.module.css'

const originalSeed = 'eyra'
type SceneModule = typeof import('./ui/WorldScene')
type GraphicsStatus = 'checking' | 'unavailable' | 'ready' | 'lost'

function seedFromUrl() {
  return new URL(window.location.href).searchParams.get('seed') || originalSeed
}

function worldUrl(seed: string) {
  const url = new URL(window.location.href)
  url.searchParams.set('seed', seed)
  return url.href
}

class GraphicsBoundary extends Component<{ children: ReactNode; fallback: ReactNode }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}

function Feedback({ children, onRetry }: { children: ReactNode; onRetry: () => void }) {
  return (
    <section className={styles.feedback}>
      <p role="alert">{children}</p>
      <button className={styles.control} type="button" onClick={onRetry}>Повторить</button>
    </section>
  )
}

export default function App() {
  const [seed, setSeed] = useState(seedFromUrl)
  const [scene, setScene] = useState<SceneModule>()
  const [moduleFailed, setModuleFailed] = useState(false)
  const [graphics, setGraphics] = useState<GraphicsStatus>('checking')
  const [attempt, setAttempt] = useState(0)
  const [copied, setCopied] = useState<string>()
  const copyRevision = useRef(0)
  const [pending, startTransition] = useTransition()
  const markers = useRef<MarkerElements>({ viewport: null, camps: new Map(), stems: new Map(), line: null, event: null, layoutVersion: 0 })
  const selected = useView(state => state.selected)
  const world = useMemo(() => scene?.generateWorld(seed), [scene, seed])
  const Scene = scene?.WorldScene

  useEffect(() => {
    let active = true
    import('./ui/WorldScene').then(
      module => { if (active) setScene(module) },
      () => { if (active) setModuleFailed(true) },
    )
    return () => { active = false }
  }, [])

  useEffect(() => {
    setGraphics(canRender(document.createElement('canvas')) ? 'ready' : 'unavailable')
  }, [attempt])

  useEffect(() => {
    function restoreHistory() {
      copyRevision.current += 1
      setSeed(seedFromUrl())
      setCopied(undefined)
      returnToOrbit()
    }
    window.addEventListener('popstate', restoreHistory)
    return () => {
      copyRevision.current += 1
      window.removeEventListener('popstate', restoreHistory)
    }
  }, [])

  const onContextChange = useCallback((lost: boolean) => {
    setGraphics(lost ? 'lost' : 'ready')
  }, [])

  function retryGraphics() {
    setGraphics('checking')
    setAttempt(value => value + 1)
  }

  function changeSeed(next: string) {
    copyRevision.current += 1
    const nextUrl = worldUrl(next)
    if (window.location.href !== nextUrl) window.history.pushState(null, '', nextUrl)
    setCopied(undefined)
    startTransition(() => {
      returnToOrbit()
      setSeed(next)
    })
  }

  function newWorld() {
    const random = crypto.getRandomValues(new Uint32Array(2))
    changeSeed(Array.from(random, value => value.toString(36).padStart(7, '0')).join(''))
  }

  async function copyLink() {
    const request = ++copyRevision.current
    const url = worldUrl(seed)
    try {
      await navigator.clipboard.writeText(url)
      if (request === copyRevision.current) setCopied('Ссылка скопирована')
    } catch {
      if (request !== copyRevision.current) return
      setCopied('Скопируйте ссылку из адресной строки')
      if (window.location.href !== url) window.history.replaceState(null, '', url)
    }
  }

  const graphicsError = (
    <Feedback onRetry={retryGraphics}>
      Не удалось запустить WebGL 2. Проверьте аппаратное ускорение в настройках браузера.
    </Feedback>
  )
  const loading = graphics === 'checking' || (!scene && !moduleFailed && graphics !== 'unavailable')
  const viewportRef = useCallback((node: HTMLElement | null) => { markers.current.viewport = node }, [])
  const eventRef = useCallback((node: HTMLElement | null) => { markers.current.event = node }, [])

  return (
    <main className={styles.app} ref={viewportRef} data-focused={selected !== null}>
      <div className={styles.dawn} aria-hidden="true" />
      <header className={styles.header}>
        <div className={styles.identity} data-marker-obstacle>
          <Logo />
          <h1>{worldName(seed)}</h1>
          <p>500 000 лет назад</p>
        </div>
        <div className={styles.actions} data-marker-obstacle>
          <button type="button" className={styles.control} onClick={newWorld} disabled={pending}>Новый мир</button>
          <button type="button" className={styles.control} onClick={() => void copyLink()} disabled={pending} aria-label="Скопировать ссылку с seed">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
              <path d="M10 14a4 4 0 0 0 6 0l4-4a4 4 0 0 0-6-6l-2 2m0 12-2 2a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0" />
            </svg>
            <span>Скопировать ссылку</span>
          </button>
          {copied && <p className={styles.copyStatus} role="status">{copied}</p>}
        </div>
      </header>

      {Scene && world && (graphics === 'ready' || graphics === 'lost') && (
        <GraphicsBoundary key={attempt} fallback={graphicsError}>
          <div className={styles.scene} data-lost={graphics === 'lost'}>
            <Scene world={world} markers={markers} onContextChange={onContextChange} />
          </div>
          <div className={styles.hud} data-lost={graphics === 'lost'}>
            <Fragment key={world.seed}>
              <WorldMarkers world={world} elements={markers} selected={selected} />
              <OrbitHud world={world} eventRef={eventRef} resetSeed={() => changeSeed(originalSeed)} />
            </Fragment>
          </div>
        </GraphicsBoundary>
      )}

      {moduleFailed ? (
        <Feedback onRetry={() => window.location.reload()}>
          Не удалось загрузить модуль сцены. Повторите загрузку страницы.
        </Feedback>
      ) : graphics === 'lost' ? (
        <Feedback onRetry={retryGraphics}>
          Браузер потерял контекст WebGL 2. Повторите запуск сцены.
        </Feedback>
      ) : graphics === 'unavailable' ? graphicsError : loading && (
        <p className={styles.feedback} role="status">Загрузка сцены…</p>
      )}
    </main>
  )
}
