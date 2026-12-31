import { expect, test, type Page } from '@playwright/test'

declare global {
  interface Window {
    soundProbe: {
      read: () => { contexts: AudioContextState[]; peak: number }
    }
  }
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const soundOn = (page: Page) => button(page, 'Включить звук')
const soundOff = (page: Page) => button(page, 'Выключить звук')
const volume = (page: Page) => page.getByRole('slider', { name: 'Громкость' })
const timer = (page: Page) => page.getByRole('timer')
const audioAsset = /\/assets\/([a-z]+)-[^/]+\.mp3$/
const audible = 0.0001

async function observeAudio(page: Page, denyResume = false) {
  await page.addInitScript(denyResume => {
    const contexts: AudioContext[] = []
    const taps: AnalyserNode[] = []
    // Prepare a truly suspended context before the app receives its first gesture.
    const suspended = denyResume ? new AudioContext() : undefined
    void suspended?.suspend()
    let mayResume = !denyResume
    if (denyResume) {
      document.addEventListener('click', event => {
        if (event.target instanceof Element && event.target.closest('button[aria-label="Звук недоступен. Повторить"]')) {
          mayResume = true
        }
      }, true)
    }
    window.AudioContext = new Proxy(AudioContext, {
      construct(Target, args: ConstructorParameters<typeof AudioContext>) {
        const context = (!contexts.length && suspended) || new Target(...args)
        if (denyResume) {
          const resume = context.resume.bind(context)
          context.resume = () => mayResume ? resume()
            : Promise.reject(new DOMException('QA: resume denied', 'NotAllowedError'))
        }
        contexts.push(context)
        return context
      },
    })
    const connect = AudioNode.prototype.connect
    AudioNode.prototype.connect = new Proxy(connect, {
      apply(target, source: AudioNode, args) {
        const result = Reflect.apply(target, source, args)
        if (args[0] === source.context.destination) {
          // Tap the native signal in parallel with the destination, after the limiter.
          const tap = source.context.createAnalyser()
          Reflect.apply(connect, source, [tap])
          taps.push(tap)
        }
        return result
      },
    })
    window.soundProbe = {
      read: () => ({
        contexts: contexts.map(context => context.state),
        peak: Math.max(0, ...taps.map(tap => {
          const samples = new Float32Array(tap.fftSize)
          tap.getFloatTimeDomainData(samples)
          return samples.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0)
        })),
      }),
    }
  }, denyResume)
}

const readAudio = (page: Page) => page.evaluate(() => window.soundProbe.read())

async function openCrossing(page: Page) {
  await page.goto('./?scene=eyra&stock=80')
  await expect(button(page, 'Пуск')).toBeEnabled({ timeout: 10_000 })
  await expect(timer(page)).toHaveText('12:00')
}

test('Пуск и кнопка дают аудиосигнал, выключение сохраняется после перезагрузки', async ({ page }) => {
  await observeAudio(page)
  await openCrossing(page)
  await soundOn(page).hover()
  await expect(volume(page)).toHaveValue('0')
  expect(await readAudio(page)).toEqual({ contexts: [], peak: 0 })

  await button(page, 'Пуск').click()
  await expect(soundOff(page)).toBeVisible()
  await expect.poll(async () => (await readAudio(page)).peak).toBeGreaterThan(audible)
  await soundOff(page).click()
  await expect(soundOn(page)).toBeVisible()
  await expect.poll(async () => (await readAudio(page)).contexts).toEqual(['suspended'])

  await page.reload()
  await expect(button(page, 'Пуск')).toBeEnabled({ timeout: 10_000 })
  await button(page, 'Пуск').click()
  await expect(timer(page)).not.toHaveText('12:00')
  await expect(soundOn(page)).toBeVisible()
  expect(await readAudio(page)).toEqual({ contexts: [], peak: 0 })

  await button(page, 'Пауза').click()
  await soundOn(page).click()
  await expect(soundOff(page)).toBeVisible()
  await expect.poll(async () => (await readAudio(page)).peak).toBeGreaterThan(audible)
  await expect(button(page, 'Пуск')).toBeEnabled()
})

async function isolateTrack(page: Page, name: string) {
  // Keep the selected sample real and suppress unrelated layers in this browser context.
  await page.route(audioAsset, route => audioAsset.exec(route.request().url())?.[1] === name
    ? route.continue()
    : route.abort('failed'))
}

test('Костёр Ару звучит вблизи и затихает на орбите', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await observeAudio(page)
  await isolateTrack(page, 'fire')
  await openCrossing(page)
  await soundOn(page).click()
  await expect.poll(async () => (await readAudio(page)).contexts).toEqual(['running'])
  expect((await readAudio(page)).peak).toBe(0)

  const aru = page.getByRole('group', { name: 'Племена' }).getByRole('button', { name: 'Ару', exact: true })
  await aru.click()
  await expect(aru).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(async () => (await readAudio(page)).peak).toBeGreaterThan(audible)
  await button(page, 'Приблизить').click()
  await expect.poll(async () => (await readAudio(page)).peak).toBeGreaterThan(audible)
  await button(page, 'На орбиту').click()
  await expect.poll(async () => (await readAudio(page)).peak).toBeLessThan(audible)
  expect((await readAudio(page)).contexts).toEqual(['running'])
})

test('Открытие перешейка воспроизводит звук события', async ({ page }) => {
  await observeAudio(page)
  await isolateTrack(page, 'light')
  await openCrossing(page)
  await button(page, '4×').click()
  await button(page, 'Пуск').click()
  await expect.poll(async () => (await readAudio(page)).peak, {
    timeout: 10_000, intervals: [100],
  }).toBeGreaterThan(audible)
  await expect(page.getByText('Открылся перешеек', { exact: true }).first()).toBeVisible()
})

test('Ошибка создания AudioContext оставляет игру доступной', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => {
    window.AudioContext = new Proxy(AudioContext, {
      construct() { throw new DOMException('QA: AudioContext unavailable', 'NotSupportedError') },
    })
  })
  await openCrossing(page)
  await button(page, 'Пуск').click()
  const retry = button(page, 'Звук недоступен. Повторить')
  await expect(retry).toBeEnabled()
  await retry.click()
  await expect(retry).toBeEnabled()
  await expect(timer(page)).not.toHaveText('12:00')
  await button(page, 'Пауза').click()
  await expect(button(page, 'Пуск')).toBeEnabled()
  expect(errors).toEqual([])
})

test('После отказа resume звук восстанавливается по явному повтору', async ({ page }) => {
  await observeAudio(page, true)
  await openCrossing(page)
  await button(page, 'Пуск').click()
  await expect.poll(async () => (await readAudio(page)).contexts).toContain('suspended')
  expect((await readAudio(page)).peak).toBe(0)
  const retry = button(page, 'Звук недоступен. Повторить')
  await expect(retry).toBeEnabled({ timeout: 2_000 })
  await expect(timer(page)).not.toHaveText('12:00')
  await button(page, 'Пауза').click()
  await expect(retry).toBeEnabled()
  await retry.click()
  await expect(soundOff(page)).toBeVisible()
  await expect.poll(async () => (await readAudio(page)).peak).toBeGreaterThan(audible)
})

test('Сбой загрузки аудио не останавливает симуляцию', async ({ page }) => {
  const blocked: string[] = []
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route(audioAsset, async route => {
    blocked.push(route.request().url())
    await route.abort('failed')
  })
  await observeAudio(page)
  await openCrossing(page)
  await button(page, 'Пуск').click()
  await expect.poll(() => blocked.length).toBeGreaterThan(0)
  await expect(timer(page)).not.toHaveText('12:00')
  await button(page, 'Пауза').click()
  await expect(button(page, 'Пуск')).toBeEnabled()
  await soundOff(page).click()
  await expect.poll(async () => (await readAudio(page)).contexts).toEqual(['suspended'])
  expect((await readAudio(page)).peak).toBe(0)
  expect(errors).toEqual([])
})

test('После временного сетевого сбоя аудиослой восстанавливается', async ({ page }) => {
  let airRequests = 0
  await page.route(audioAsset, route => {
    const isAir = audioAsset.exec(route.request().url())?.[1] === 'air'
    if (isAir && ++airRequests > 1) return route.continue()
    return route.abort('failed')
  })
  await observeAudio(page)
  await openCrossing(page)
  await soundOn(page).click()
  await expect.poll(() => airRequests).toBe(1)
  expect((await readAudio(page)).peak).toBe(0)
  await soundOff(page).click()
  await expect.poll(async () => (await readAudio(page)).contexts).toEqual(['suspended'])
  await soundOn(page).click()
  await expect.poll(async () => ({ airRequests, hasSignal: (await readAudio(page)).peak > audible }), {
    timeout: 7_000,
    message: 'Повторный запрос air даёт сигнал после включения или короткой паузы',
  }).toEqual({ airRequests: 2, hasSignal: true })
})

test('844×390: ползунок остаётся доступен при перемещении мыши с кнопки звука', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 })
  await page.goto('./')
  await expect(button(page, 'Пуск')).toBeEnabled({ timeout: 10_000 })

  const toggle = soundOn(page)
  const slider = volume(page)
  await expect(slider).toBeHidden()
  await toggle.hover()
  await expect(slider).toHaveValue('0')
  const bounds = await slider.boundingBox()
  expect(bounds).not.toBeNull()
  const { x, y, width, height } = bounds!

  await page.mouse.move(x + width * 0.7, y + height / 2, { steps: 15 })
  await page.waitForTimeout(300)
  await expect(slider).toBeVisible()
  await expect(toggle).not.toBeFocused()
  await expect(slider).not.toBeFocused()
  await page.mouse.down()
  await page.mouse.up()
  await expect(slider).not.toHaveValue('0')
})

test.describe('Звук на мобильном экране', () => {
  test.use({ hasTouch: true, isMobile: true })

  for (const viewport of [{ width: 390, height: 844 }, { width: 568, height: 300 }, { width: 844, height: 390 }]) {
    test(`${viewport.width}×${viewport.height}: кнопка и громкость доступны`, async ({ page }) => {
      await page.setViewportSize(viewport)
      await page.goto('./')
      await expect(button(page, 'Пуск')).toBeEnabled({ timeout: 10_000 })
      const bounds = await soundOn(page).boundingBox()
      expect(bounds).not.toBeNull()
      const { x, y, width, height } = bounds!
      expect(width).toBeGreaterThanOrEqual(44)
      expect(height).toBeGreaterThanOrEqual(44)
      expect(x).toBeGreaterThanOrEqual(0)
      expect(y).toBeGreaterThanOrEqual(0)
      expect(x + width).toBeLessThanOrEqual(viewport.width)
      expect(y + height).toBeLessThanOrEqual(viewport.height)
      await soundOn(page).tap()
      await expect(soundOff(page)).toBeFocused()
      await expect(volume(page)).toBeInViewport({ ratio: 1 })
      const hit = await volume(page).evaluate(slider => {
        const { x, y, width, height } = slider.getBoundingClientRect()
        const top = document.elementFromPoint(x + width / 2, y + height / 2)
        return { reachesSlider: top === slider, coveringText: top === slider ? '' : top?.textContent?.trim() }
      })
      expect.soft(hit, 'Касание по центру ползунка доходит до регулятора').toEqual({
        reachesSlider: true, coveringText: '',
      })
      await page.keyboard.press('Tab')
      await expect(volume(page)).toBeFocused()
      await page.keyboard.press('End')
      await expect(volume(page)).toHaveValue('100')
      await page.keyboard.press('Home')
      await expect(volume(page)).toHaveValue('0')
      await expect(soundOn(page)).toBeVisible()
    })
  }
})
