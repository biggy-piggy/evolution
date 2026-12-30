import type { CDPSession, Page } from '@playwright/test'
import { setTimeout as sleep } from 'node:timers/promises'
import { displayMetrics, type DisplayStream } from './metrics'

export const sampleMs = 60_000
export const profileMs = 7_000

type Foreground = { atMs: number; visibility: DocumentVisibilityState; focused: boolean }

type Sample = {
  timestampsMs: number[]
  buffers: { atMs: number; width: number; height: number }[]
  foreground: Foreground[]
}

declare global {
  interface Window {
    perfFrames: Promise<Sample>
    startPerfForeground: () => () => Foreground[]
  }
}

export async function prepareMeasurement(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: false })
  await page.addInitScript(() => {
    window.startPerfForeground = () => {
      const changes: Foreground[] = []
      const record = () => changes.push({
        atMs: performance.now(), visibility: document.visibilityState, focused: document.hasFocus(),
      })
      const blurred = () => changes.push({
        atMs: performance.now(), visibility: document.visibilityState, focused: false,
      })
      record()
      document.addEventListener('visibilitychange', record)
      window.addEventListener('focus', record)
      window.addEventListener('blur', blurred)
      return () => {
        document.removeEventListener('visibilitychange', record)
        window.removeEventListener('focus', record)
        window.removeEventListener('blur', blurred)
        record()
        return changes
      }
    }
  })
  return cdp
}

export function browserEnvironment(page: Page) {
  return page.evaluate(() => {
    const canvas = document.querySelector('canvas')!
    const gl = canvas.getContext('webgl2')
    const debug = gl?.getExtension('WEBGL_debug_renderer_info')
    return {
      url: location.href,
      timeOriginMs: performance.timeOrigin,
      userAgent: navigator.userAgent,
      renderer: debug ? gl!.getParameter(debug.UNMASKED_RENDERER_WEBGL) as string : null,
      viewport: [innerWidth, innerHeight],
      windowSize: [outerWidth, outerHeight],
      screen: [screen.width, screen.height],
      dpr: devicePixelRatio,
      visibility: document.visibilityState,
      focused: document.hasFocus(),
      drawingBuffer: gl ? [gl.drawingBufferWidth, gl.drawingBufferHeight] : null,
      assets: performance.getEntriesByType('resource').map(entry => new URL(entry.name).pathname)
        .filter(path => /\.(js|css)$/.test(path)).sort(),
    }
  })
}

export async function beginSample(page: Page) {
  await page.evaluate(duration => {
    const canvas = document.querySelector('canvas')!
    const sample: Sample = { timestampsMs: [], buffers: [], foreground: [] }
    const stopForeground = window.startPerfForeground()
    window.perfFrames = new Promise(resolve => {
      let request: number
      let buffer: Sample['buffers'][number] | undefined
      function finish() {
        clearTimeout(deadline)
        cancelAnimationFrame(request)
        sample.foreground = stopForeground()
        resolve(sample)
      }
      function tick(timestamp: number) {
        sample.timestampsMs.push(timestamp)
        if (!buffer || buffer.width !== canvas.width || buffer.height !== canvas.height) {
          buffer = { atMs: timestamp, width: canvas.width, height: canvas.height }
          sample.buffers.push(buffer)
        }
        if (timestamp - sample.timestampsMs[0] >= duration) finish()
        else request = requestAnimationFrame(tick)
      }
      const deadline = window.setTimeout(finish, duration + 15_000)
      request = requestAnimationFrame(tick)
    })
  }, sampleMs)
}

export function readSample(page: Page) {
  return page.evaluate(() => window.perfFrames)
}

export async function displayProfile(page: Page, cdp: CDPSession, exercise: () => Promise<void>) {
  const streams = new Map<string, DisplayStream>()
  cdp.on('Tracing.dataCollected', ({ value }) => {
    for (const { name, pid, tid, ts } of value) {
      if (name !== 'Display::FrameDisplayed' && name !== 'DroppedFrame') continue
      if (typeof ts !== 'number') continue
      const key = `${name}/${pid}/${tid}`
      let stream = streams.get(key)
      if (!stream) {
        stream = { name, pid: Number(pid), tid: Number(tid), timestampsUs: [] }
        streams.set(key, stream)
      }
      stream.timestampsUs.push(ts)
    }
  })
  const stopForeground = await page.evaluateHandle(() => window.startPerfForeground())
  try {
    await cdp.send('Tracing.start', {
      categories: 'cc,viz,devtools.timeline,disabled-by-default-devtools.timeline.frame',
      transferMode: 'ReportEvents',
    })
    const done = new Promise<boolean>(resolve => {
      cdp.once('Tracing.tracingComplete', event => resolve(event.dataLossOccurred))
    })
    try {
      await Promise.all([sleep(profileMs), exercise()])
    } finally {
      await cdp.send('Tracing.end')
    }
    const dataLoss = await done
    const collected = Array.from(streams.values())
    return {
      targetDurationMs: profileMs,
      foreground: await stopForeground.evaluate(stop => stop()),
      dataLoss,
      streams: collected,
      ...displayMetrics(collected),
    }
  } finally {
    await stopForeground.dispose()
  }
}
