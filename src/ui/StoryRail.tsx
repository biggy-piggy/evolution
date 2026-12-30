import { useId, useLayoutEffect, useRef, type KeyboardEventHandler, type ReactNode } from 'react'
import styles from '../App.module.css'

export function StoryRail({ label, children, onKeyDown, chronicleOpen }: {
  label: string
  children: ReactNode
  onKeyDown?: KeyboardEventHandler<HTMLElement>
  chronicleOpen?: boolean
}) {
  const rail = useRef<HTMLElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const hint = useId()

  useLayoutEffect(() => {
    const panel = rail.current
    const viewport = scroll.current
    const body = content.current
    if (!panel || !viewport || !body) return

    function update() {
      if (!panel || !viewport) return
      const { scrollHeight, scrollTop, clientHeight } = viewport
      panel.toggleAttribute('data-scroll-above', scrollTop > 1)
      panel.toggleAttribute('data-scroll-below', scrollHeight - clientHeight - scrollTop > 1)
      if (scrollHeight - clientHeight > 1) viewport.setAttribute('aria-describedby', hint)
      else viewport.removeAttribute('aria-describedby')
    }

    update()
    const size = new ResizeObserver(update)
    size.observe(viewport)
    size.observe(body)
    viewport.addEventListener('scroll', update, { passive: true })
    return () => {
      size.disconnect()
      viewport.removeEventListener('scroll', update)
    }
  }, [hint])

  return (
    <aside ref={rail} className={styles.storyRail} onKeyDown={onKeyDown} data-chronicle-open={chronicleOpen || undefined}
      data-marker-obstacle>
      <div ref={scroll} className={styles.storyScroll} role="region" aria-label={label} tabIndex={0}>
        <div ref={content}>{children}</div>
      </div>
      <span className={styles.scrollChevron} aria-hidden="true" />
      <span id={hint} className={styles.srOnly}>Прокрутите карточку стрелками вверх и вниз.</span>
    </aside>
  )
}
