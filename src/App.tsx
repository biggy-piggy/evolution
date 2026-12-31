import {
  Component,
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type NamedExoticComponent,
  type ReactNode,
  type SyntheticEvent,
} from 'react'
import { useSound } from './audio/useSound'
import { SoundControl } from './ui/SoundControl'
import { canRender } from './graphics'
import { framesAt } from './sim/history'
import type { PlaceFrame, Snapshot } from './sim/protocol'
import { yearsLeft } from './sim/time'
import { archiveSnapshot, historyTime, type HistoryPlace, type HistorySelection } from './ui/historyView'
import { Logo, OrbitHud } from './ui/OrbitHud'
import { createSession, formatTime, randomWorld, readSession, sessionUrl, type SessionOptions } from './ui/session'
import { crossingStart, PlaybackControls } from './ui/Timeline'
import { WorldMarkers, type MarkerElements } from './ui/WorldMarkers'
import { returnToOrbit, useView } from './ui/view'
import { worldName } from './ui/worldName'
import { usePreviousWorld } from './ui/usePreviousWorld'
import styles from './App.module.css'

const crossing = { seed: 'eyra', stock: 80 } as const
const years = new Intl.NumberFormat('ru')
type SceneProps = ComponentProps<typeof import('./ui/WorldScene').WorldScene>
const MapMarkers = memo(WorldMarkers)

type GraphicsStatus = 'checking' | 'unavailable' | 'ready' | 'lost'

class GraphicsBoundary extends Component<{ children: ReactNode; onError: () => void }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch() {
    this.props.onError()
  }

  render() {
    return this.state.failed ? null : this.props.children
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
  const [session] = useState(() => createSession(
    () => new Worker(new URL('./sim/world.worker.ts', import.meta.url), { type: 'module' }),
    readSession(window.location.href),
  ))
  const state = useSyncExternalStore(session.subscribe, session.getState)
  const { options, status, world, snapshot, paused, speed, error, save, present } = state
  const live = present ?? snapshot
  const finished = status === 'finished' && !present
  const { seed, stock } = options
  const previous = usePreviousWorld(stock === null && (status === 'ready' || status === 'finished') ? seed : undefined)
  const navigation = useRef(0)
  const [Scene, setScene] = useState<NamedExoticComponent<SceneProps>>()
  const [moduleFailed, setModuleFailed] = useState(false)
  const [graphics, setGraphics] = useState<GraphicsStatus>('checking')
  const graphicsBlocked = useRef(true)
  const [attempt, setAttempt] = useState(0)
  const [copied, setCopied] = useState<string>()
  const [unconfirmedCheckpoint, setUnconfirmedCheckpoint] = useState<string>()
  const copyRevision = useRef(0)
  const newWorldDialog = useRef<HTMLDialogElement>(null)
  const [history, setHistory] = useState<HistorySelection | null>(null)
  const historyActive = useRef(false)
  const historyPlayback = useRef<Snapshot | null>(null)
  const historyTrigger = useRef<HTMLButtonElement | null>(null)
  const markers = useRef<MarkerElements>({ viewport: null, camps: new Map(), stems: new Map(), line: null, event: null, layoutVersion: 0 })
  const selected = useView(state => state.selected)

  const updateVisibility = useCallback(() => {
    session.setHidden(document.hidden || graphicsBlocked.current || historyActive.current || Boolean(newWorldDialog.current?.open))
  }, [session])

  const updateGraphics = useCallback((next: GraphicsStatus) => {
    graphicsBlocked.current = next !== 'ready'
    updateVisibility()
    setGraphics(next)
  }, [updateVisibility])

  const restart = useCallback((next: SessionOptions, fresh = false) => {
    navigation.current += 1
    newWorldDialog.current?.close()
    copyRevision.current += 1
    setCopied(undefined)
    historyActive.current = false
    historyTrigger.current = null
    setHistory(null)
    returnToOrbit()
    session.start(next, document.hidden || graphicsBlocked.current, fresh)
  }, [session])

  useEffect(() => {
    let active = true
    import('./ui/WorldScene').then(
      module => { if (active) setScene(memo<SceneProps>(module.WorldScene)) },
      () => { if (active) setModuleFailed(true) },
    )
    return () => { active = false }
  }, [])

  useEffect(() => {
    function restoreSession(initial?: SessionOptions) {
      const url = new URL(window.location.href)
      const next = initial ?? readSession(url.href)
      if (next.stock === null && !url.searchParams.get('seed')) {
        url.searchParams.set('seed', next.seed)
        window.history.replaceState(window.history.state, '', url.href)
      }
      restart(next)
    }
    restoreSession(session.getState().options)
    const onPopState = () => restoreSession()
    window.addEventListener('popstate', onPopState)
    document.addEventListener('visibilitychange', updateVisibility)
    return () => {
      navigation.current += 1
      copyRevision.current += 1
      window.removeEventListener('popstate', onPopState)
      document.removeEventListener('visibilitychange', updateVisibility)
      session.dispose()
    }
  }, [restart, session, updateVisibility])

  useEffect(() => {
    updateGraphics(canRender(document.createElement('canvas')) ? 'ready' : 'unavailable')
  }, [attempt, updateGraphics])

  const onContextChange = useCallback((lost: boolean) => {
    updateGraphics(lost ? 'lost' : 'ready')
  }, [updateGraphics])

  function retryGraphics() {
    updateGraphics('checking')
    setAttempt(value => value + 1)
  }

  async function changeSession(next: SessionOptions, fresh = false) {
    const request = ++navigation.current
    await session.saveBeforeSwitch()
    if (request !== navigation.current) return
    const nextUrl = sessionUrl(window.location.href, next)
    if (window.location.href !== nextUrl) window.history.pushState(null, '', nextUrl)
    restart(next, fresh)
  }

  function alternateOutcome() {
    changeSession({ ...crossing, stock: stock === 80 ? 10 : 80 })
  }

  function requestNewWorld(event: SyntheticEvent<HTMLButtonElement>) {
    navigation.current += 1
    // WebKit does not focus a clicked button before the dialog saves its return target.
    event.currentTarget.focus({ preventScroll: true })
    newWorldDialog.current?.showModal()
    updateVisibility()
  }

  function cancelNewWorld(event: SyntheticEvent) {
    event.preventDefault()
    navigation.current += 1
    newWorldDialog.current?.close()
    updateVisibility()
  }

  async function shareWorld() {
    const request = ++copyRevision.current
    setCopied(undefined)
    const url = sessionUrl(window.location.href, options)
    if (navigator.share) {
      try {
        await navigator.share({ title: `Evolution · ${worldName(seed)}`, url })
        return
      } catch (error) {
        if (request !== copyRevision.current || (error instanceof DOMException && error.name === 'AbortError')) return
      }
    }
    try {
      await navigator.clipboard.writeText(url)
      if (request === copyRevision.current) setCopied('Ссылка скопирована')
    } catch {
      if (request !== copyRevision.current) return
      setCopied('Скопируйте ссылку из адресной строки')
      if (window.location.href !== url) window.history.replaceState(null, '', url)
    }
  }

  const viewportRef = useCallback((node: HTMLElement | null) => { markers.current.viewport = node }, [])
  const eventRef = useCallback((node: HTMLElement | null) => {
    markers.current.event = node
    markers.current.layoutVersion += 1
  }, [])

  const historyHeight = status !== 'error' && history ? world?.map.cells[history.place.cellId]?.height : undefined
  const historyFrames = useMemo(() =>
    snapshot && typeof historyHeight === 'number' ? framesAt(snapshot, historyHeight) : undefined,
  [snapshot, historyHeight])
  const historyFrame = history && historyFrames?.reduce<PlaceFrame | undefined>((latest, frame) =>
    frame.tick <= history.tick ? frame : latest, undefined)
  const liveEvents = snapshot?.events
  const historicalSnapshot = useMemo(() =>
    historyFrame && liveEvents ? archiveSnapshot(historyFrame, liveEvents) : null,
  [historyFrame, liveEvents])
  const browsingHistory = Boolean(history && historyFrame && status !== 'error')

  useLayoutEffect(() => {
    historyPlayback.current = browsingHistory ? historicalSnapshot : null
    markers.current.layoutVersion += 1
    if (!history && historyTrigger.current) {
      const trigger = historyTrigger.current
      if (trigger.isConnected) trigger.focus()
      else markers.current.viewport?.querySelector<HTMLElement>('[aria-label="Мир и события"]')?.focus()
      historyTrigger.current = null
    }
  }, [browsingHistory, historicalSnapshot, history])

  function openHistory(place: HistoryPlace, trigger: HTMLButtonElement, requestedTick?: number) {
    const current = session.getState()
    if (!current.snapshot?.history?.length || (current.status !== 'ready' && current.status !== 'finished')) return
    const tick = requestedTick ?? place.event?.tick ?? current.world?.playback.current.tick ?? current.snapshot.tick
    historyTrigger.current = trigger
    historyActive.current = true
    setHistory({ place, tick })
    updateVisibility()
  }

  function closeHistory() {
    historyActive.current = false
    setHistory(null)
    updateVisibility()
  }

  function playFromHistory(tick: number) {
    session.seek(tick)
    closeHistory()
    if (session.getState().present) session.togglePause()
  }

  const sound = useSound(state, browsingHistory ? historicalSnapshot : null, graphics !== 'ready' || !Scene)
  const showScene = Scene && world && (graphics === 'ready' || graphics === 'lost')
  const loading = status === 'loading' || graphics === 'checking' || !Scene
  const year = yearsLeft((browsingHistory ? historicalSnapshot?.tick : snapshot?.tick) ?? (stock === null ? 0 : crossingStart))
  const atCheckpoint = live && (status === 'finished' || (status === 'ready' && (paused || present)))
  const saveWarning = save?.kind === 'warning' ? save.message : undefined
  const confirmedSave = atCheckpoint && save && save.kind !== 'warning' && save.tick === live.tick ? save : undefined
  const pendingCheckpoint = stock === null && world && atCheckpoint && live.tick > 0 && !confirmedSave && !saveWarning
    ? `${world.id}:${live.tick}`
    : undefined
  const awaitingSave = status === 'ready' ? pendingCheckpoint : undefined

  useEffect(() => {
    if (!awaitingSave) return
    const timer = window.setTimeout(() => setUnconfirmedCheckpoint(awaitingSave), 6_000)
    return () => window.clearTimeout(timer)
  }, [awaitingSave])

  const saveWaitEnded = status === 'finished' || unconfirmedCheckpoint === pendingCheckpoint
  const saveMessage = confirmedSave
    ? `${confirmedSave.kind === 'restored' ? 'Партия восстановлена' : 'Сохранено'} · ${formatTime(confirmedSave.tick)}`
    : pendingCheckpoint
      ? saveWaitEnded ? 'Сохранение не подтверждено.' : 'Сохранение…'
      : ''

  return (
    <main className={styles.app} ref={viewportRef} onClickCapture={event => {
      if (event.target instanceof Element && !event.target.closest('header, dialog')) sound.interact()
    }} data-focused={selected !== null || browsingHistory}
      data-crossing={stock !== null} data-history={browsingHistory} data-finished={finished} onKeyDown={event => {
        if (browsingHistory && !newWorldDialog.current?.open && !event.defaultPrevented && event.key === 'Escape') closeHistory()
      }}>
      <div className={styles.dawn} aria-hidden="true" />
      <header className={styles.header}>
        <div className={styles.identity} data-marker-obstacle>
          <Logo />
          <h1>{worldName(seed)}</h1>
          <p>{year ? `${years.format(year)} лет назад` : 'Настоящее время'}</p>
        </div>
        <div className={styles.actions} data-marker-obstacle>
          <button type="button" className={styles.control} onClick={requestNewWorld} aria-haspopup="dialog">Новый мир</button>
          <button type="button" className={styles.control} onClick={() => void shareWorld()} aria-label="Поделиться">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
              <circle cx="5" cy="12" r="3" /><circle cx="18" cy="5" r="3" /><circle cx="18" cy="19" r="3" />
              <path d="M7.65 10.6 15.35 6.4m-7.7 7 7.7 4.2" />
            </svg>
            <span>Поделиться</span>
          </button>
          <SoundControl sound={sound} />
          {copied && <p className={styles.copyStatus} role="status">{copied}</p>}
        </div>
      </header>

      <dialog ref={newWorldDialog} className={styles.worldDialog} onCancel={cancelNewWorld}
        aria-labelledby="new-world-title" aria-describedby="new-world-warning">
        <h2 id="new-world-title">Создать новый мир?</h2>
        <p id="new-world-warning">Текущий мир будет сброшен. Игра создаст новый мир с другими племенами.</p>
        <div>
          <button type="button" className={styles.control} onClick={cancelNewWorld}>Отмена</button>
          <button type="button" className={styles.control} onClick={() => changeSession(randomWorld(), true)}>Создать мир</button>
        </div>
      </dialog>

      <PlaybackControls
        stock={stock}
        tick={snapshot?.tick}
        speed={speed}
        paused={paused}
        available={!browsingHistory && (status === 'ready' || Boolean(present)) && graphics === 'ready' && Boolean(Scene)}
        finished={finished}
        recording={live && !loading && graphics === 'ready' && status !== 'error' ? {
          live: live.tick, events: live.events, exactFrom: state.recordingFrom ?? live.tick, seek: session.seek,
        } : undefined}
        historicalTime={browsingHistory && historyFrame ? historyTime(historyFrame.tick) : undefined}
        onToggle={session.togglePause}
        onSpeed={session.setSpeed}
        onRestart={() => restart(options, true)}
        onAlternate={alternateOutcome}
        saveStatus={stock === null && (
          <>
            {saveWarning && <div className={styles.saveWarning} role="alert" tabIndex={0}>{saveWarning}</div>}
            <div role="status">{saveWarning ? '' : saveMessage}</div>
          </>
        )}
      />

      {showScene && (
        <GraphicsBoundary key={attempt} onError={() => updateGraphics('unavailable')}>
          <div className={styles.scene} data-lost={graphics === 'lost'}>
            <Scene listener={sound.listener} world={world.map} playback={world.playback} historyPlayback={historyPlayback}
              historyPlace={browsingHistory ? history?.place : undefined}
              markers={markers} onContextChange={onContextChange} />
          </div>
        </GraphicsBoundary>
      )}

      {showScene && status !== 'error' && snapshot && (
        <div className={styles.hud} data-lost={graphics === 'lost'}>
          <Fragment key={world.id}>
            <div className={styles.markerLayer} inert={browsingHistory}>
              <MapMarkers world={world.map} elements={markers} selected={browsingHistory ? null : selected} />
            </div>
            <OrbitHud
              world={world.map} snapshot={snapshot} stock={stock} selected={selected} finished={finished}
              onSeek={session.seek} seekId={state.seekId}
              eventRef={eventRef}
              onPrevious={previous ? () => changeSession({ seed: previous, stock: null }) : undefined}
              onOpenHistory={openHistory}
              history={browsingHistory && history && historyFrame && historyFrames ? {
                place: history.place, frame: historyFrame, frames: historyFrames, close: closeHistory,
                inReplay: Boolean(present), play: historyFrame.tick < (live?.tick ?? 0) ? playFromHistory : undefined,
                select: tick => setHistory(current => current && { ...current, tick }),
                navigate: (place, tick) => setHistory({ place, tick }),
              } : undefined}
              onRestart={() => restart(options, true)} onAlternate={alternateOutcome}
            />
          </Fragment>
        </div>
      )}

      {moduleFailed ? (
        <Feedback onRetry={() => window.location.reload()}>
          Не удалось загрузить модуль сцены. Повторите загрузку страницы.
        </Feedback>
      ) : graphics === 'lost' ? (
        <Feedback onRetry={retryGraphics}>
          Браузер потерял контекст WebGL 2. Повторите запуск сцены.
        </Feedback>
      ) : graphics === 'unavailable' ? (
        <Feedback onRetry={retryGraphics}>
          Не удалось запустить WebGL 2. Проверьте аппаратное ускорение в настройках браузера.
        </Feedback>
      ) : status === 'error' ? (
        <Feedback onRetry={() => restart(options)}>
          {error || 'Не удалось рассчитать мир.'}
        </Feedback>
      ) : loading && (
        <p className={styles.feedback} role="status">{status === 'loading' ? 'Подготовка мира…' : 'Загрузка сцены…'}</p>
      )}
    </main>
  )
}
