import { expect, test, type Page } from '@playwright/test'
import { startNewWorld } from './newWorld'

test.use({ viewport: { width: 960, height: 540 } })

declare global {
  interface Window {
    onWorldShare(data: ShareData): Promise<void>
    onWorldCopy(text: string): Promise<void>
    orbitDraws: number
    orbitClipboard: {
      requestedUrl?: string
      rejectWrite?: () => void
    }
  }
}

async function observeDraws(page: Page) {
  await page.addInitScript(() => {
    window.orbitDraws = 0
    const prototype = WebGL2RenderingContext.prototype
    prototype.drawElements = new Proxy(prototype.drawElements, {
      apply(draw, context: WebGL2RenderingContext, args) {
        const result = Reflect.apply(draw, context, args)
        if (
          args[1] > 0 &&
          context.canvas instanceof HTMLCanvasElement &&
          context.canvas.isConnected &&
          !context.isContextLost()
        ) {
          window.orbitDraws += 1
        }
        return result
      },
    })
  })
}

function drawCount(page: Page) {
  return page.evaluate(() => window.orbitDraws)
}

async function expectRendered(page: Page, afterDraws = 0) {
  await expect(page.locator('canvas')).toBeVisible({ timeout: 12_000 })
  await expect.poll(() => drawCount(page), { timeout: 12_000 }).toBeGreaterThan(afterDraws)
  const list = page.getByRole('group', { name: 'Племена', exact: true })
  await expect(list).toBeVisible()
  const count = await list.getByRole('button').count()
  expect(count).toBeGreaterThanOrEqual(5)
  expect(count).toBeLessThanOrEqual(15)
  await expect(page.locator('button[aria-label^="Стоянка "]')).toHaveCount(count)
}

function collectBrowserErrors(page: Page) {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text())
  })
  return errors
}

test('A3: на Эйре доступны пять племён, выбор Ару и возврат на орбиту', async ({ page }) => {
  const errors = collectBrowserErrors(page)
  await observeDraws(page)
  await page.goto('./?seed=eyra')

  const eyra = page.getByRole('heading', { name: 'Эйра', exact: true })
  const tribes = page.getByRole('group', { name: 'Племена', exact: true })
  const aru = page.getByRole('heading', { name: 'Ару', exact: true })
  await expectRendered(page)
  await expect(eyra).toBeVisible()
  await expect(tribes.getByRole('button')).toHaveCount(5)
  for (const name of ['Ару', 'Нэя', 'Торо', 'Кай', 'Сив']) {
    const tribe = tribes.getByRole('button', { name, exact: true })
    await expect(tribe).toBeVisible()
    await expect(tribe).toBeEnabled()
  }

  await expect(aru).toBeHidden()
  await tribes.getByRole('button', { name: 'Ару', exact: true }).click()
  await expect(aru).toBeVisible()

  const drawsBeforeOrbit = await drawCount(page)
  await page.getByRole('button', { name: 'На орбиту', exact: true }).click()
  await expect(aru).toBeHidden()
  await expectRendered(page, drawsBeforeOrbit)
  await expect(tribes).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('A3: новые миры меняют seed, ссылки открываются в новом контексте', async ({ page, browser }) => {
  test.setTimeout(90_000)
  const errors = collectBrowserErrors(page)
  await page.setViewportSize({ width: 800, height: 450 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await observeDraws(page)
  await page.goto('./?seed=eyra')
  await expectRendered(page)
  const eyra = page.getByRole('heading', { name: 'Эйра', exact: true })
  const worldName = page.getByRole('heading', { level: 1 })
  await expect(eyra).toBeVisible()
  const eyraLink = page.url()
  const back = page.getByRole('button', { name: 'Вернуть прошлый мир', exact: true })
  await expect(page.getByRole('button', { name: 'Вернуть Эйру' })).toHaveCount(0)
  await expect(back).toHaveCount(0)
  const newWorld = page.getByRole('button', { name: 'Новый мир', exact: true })

  const drawsOnEyra = await drawCount(page)
  await startNewWorld(page)
  await expect(page).toHaveURL(url => {
    const seed = url.searchParams.get('seed')
    return Boolean(seed && seed !== 'eyra')
  })
  await expect(worldName).not.toHaveText('Эйра')
  await expect(newWorld).toBeEnabled()
  await expectRendered(page, drawsOnEyra)
  const randomWorldLink = page.url()
  const randomSeed = new URL(randomWorldLink).searchParams.get('seed')
  await expect(worldName).toHaveText(/\S/)
  const randomName = await worldName.innerText()

  const drawsOnFirstWorld = await drawCount(page)
  await startNewWorld(page)
  await expect(page).toHaveURL(url => {
    const seed = url.searchParams.get('seed')
    return Boolean(seed && seed !== 'eyra' && seed !== randomSeed)
  })
  await expect(worldName).not.toHaveText('Эйра')
  await expect(newWorld).toBeEnabled()
  await expectRendered(page, drawsOnFirstWorld)
  await expect(page.getByRole('alert')).toHaveCount(0)

  const drawsOnSecondWorld = await drawCount(page)
  const secondWorldLink = page.url()
  await back.click()
  await expect(page).toHaveURL(randomWorldLink)
  await expect(worldName).toHaveText(randomName)
  await expectRendered(page, drawsOnSecondWorld)
  await back.click()
  await expect(page).toHaveURL(secondWorldLink)
  expect(errors).toEqual([])
  const viewport = page.viewportSize()
  await page.close()

  const replay = await browser.newPage({ reducedMotion: 'reduce', viewport })
  const replayErrors = collectBrowserErrors(replay)
  try {
    await observeDraws(replay)
    await replay.goto(randomWorldLink)
    await expect(replay).toHaveURL(url => url.searchParams.get('seed') === randomSeed)
    await expect(replay.getByRole('heading', { level: 1 })).toHaveText(randomName)
    await expectRendered(replay)
    await expect(replay.getByRole('button', { name: 'Вернуть прошлый мир' })).toHaveCount(0)
    await expect(replay.getByRole('alert')).toHaveCount(0)

    await replay.goto(eyraLink)
    await expect(replay).toHaveURL(url => url.searchParams.get('seed') === 'eyra')
    await expect(replay.getByRole('heading', { name: 'Эйра', exact: true })).toBeVisible()
    await expectRendered(replay)
    await expect(replay.getByRole('group', { name: 'Племена', exact: true }).getByRole('button'))
      .toHaveCount(5)
    await expect(replay.getByRole('alert')).toHaveCount(0)
    expect(replayErrors).toEqual([])
  } finally {
    await replay.close()
  }
})

test('A3: на 390 × 844 проекция выбранной стоянки после полёта вне карточки', async ({ page }) => {
  test.setTimeout(60_000)
  const viewport = { width: 390, height: 844 }
  const errors = collectBrowserErrors(page)
  await page.setViewportSize(viewport)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await observeDraws(page)
  await page.goto('./?seed=eyra')
  await expectRendered(page)

  const marker = page.locator('button[aria-label="Стоянка Ару"]')
  const card = page.locator('section').filter({
    has: page.getByRole('heading', { name: 'Ару', exact: true }),
  })
  // The marker can be hidden near the camp. Its CSS coordinates still contain the projection.
  const projection = () => marker.evaluate(button => {
    const style = getComputedStyle(button)
    const x = Number.parseFloat(style.getPropertyValue('--marker-x'))
    const y = Number.parseFloat(style.getPropertyValue('--marker-y'))
    const overlay = button.parentElement?.getBoundingClientRect()
    if (!overlay || !Number.isFinite(x) || !Number.isFinite(y)) return null
    return { x: overlay.left + x, y: overlay.top + y }
  })
  const before = await projection()
  await page.getByRole('group', { name: 'Племена', exact: true })
    .getByRole('button', { name: 'Ару', exact: true }).click()
  await expect(card).toBeVisible()
  await expect(marker).toHaveAttribute('aria-pressed', 'true')

  let previous: { x: number; y: number } | undefined
  let stableSamples = 0
  await expect.poll(async () => {
    const [pin, panel] = await Promise.all([projection(), card.boundingBox()])
    if (!pin || !panel) {
      stableSamples = 0
      previous = undefined
      return { pin, panel, settled: false }
    }

    const moved = !before || Math.hypot(pin.x - before.x, pin.y - before.y) >= 1
    const stationary = previous && Math.hypot(pin.x - previous.x, pin.y - previous.y) < 0.5
    stableSamples = moved && stationary ? stableSamples + 1 : 0
    previous = pin
    const insideViewport = pin.x >= 0 && pin.y >= 0 && pin.x < viewport.width && pin.y < viewport.height
    const outsideCard = pin.x < panel.x || pin.x >= panel.x + panel.width ||
      pin.y < panel.y || pin.y >= panel.y + panel.height
    return { pin, panel, settled: stableSamples >= 2, insideViewport, outsideCard }
  }, { timeout: 15_000 }).toMatchObject({
    settled: true,
    insideViewport: true,
    outsideCard: true,
  })

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 568, height: 320 })
  await page.goto('./?seed=eyra')
  await expectRendered(page)
  await expect(page.getByRole('timer', { name: 'Время мира', exact: true })).toHaveText('00:00')

  const siv = page.getByRole('group', { name: 'Племена', exact: true })
    .getByRole('button', { name: 'Сив', exact: true })
  const rail = page.getByRole('region', { name: 'Мир и события', exact: true })
  const sivCard = rail.getByRole('region', { name: 'Сив', exact: true })
  const heading = sivCard.getByRole('heading', { name: 'Сив', exact: true })
  const orbit = sivCard.getByRole('button', { name: 'На орбиту', exact: true })

  for (const height of [320, 300]) {
    await test.step(`Карточка Сив читается и прокручивается при 568 × ${height}`, async () => {
      await page.setViewportSize({ width: 568, height })
      await rail.evaluate(panel => { panel.scrollTop = 0 })
      await expect(siv).toBeInViewport({ ratio: 1 })
      await siv.click()
      await expect(siv).toHaveAttribute('aria-pressed', 'true')
      await expect(heading).toBeInViewport({ ratio: 1 })

      await orbit.scrollIntoViewIfNeeded()
      await expect(orbit).toBeInViewport({ ratio: 1 })
      await orbit.click()
      await expect(siv).toHaveAttribute('aria-pressed', 'false')
      await expect(sivCard).toBeHidden()
    })
  }

  expect(errors).toEqual([])
})

test('A3: поворот скрывает метку Торо, сброс возвращает выбор Ару по метке', async ({ page }) => {
  test.setTimeout(60_000)
  await page.setViewportSize({ width: 1440, height: 810 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const errors = collectBrowserErrors(page)
  await observeDraws(page)
  await page.goto('./?seed=eyra')
  await expectRendered(page)

  const toro = page.locator('button[aria-label="Стоянка Торо"]')
  await expect(toro).toBeVisible()
  await page.locator('canvas').focus()
  for (let step = 0; step < 9; step++) {
    await page.keyboard.press('ArrowRight')
  }
  await expect(toro).toHaveJSProperty('hidden', true)
  await expect(page.locator('button[aria-label^="Стоянка "]')).toHaveCount(5)

  await page.getByRole('button', { name: 'Вернуть исходный ракурс', exact: true }).click()
  await expect(toro).toBeVisible()
  await page.getByRole('button', { name: 'Стоянка Ару', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Ару', exact: true })).toBeVisible()
  await expect(page.getByRole('group', { name: 'Племена', exact: true })
    .getByRole('button', { name: 'Ару', exact: true })).toHaveAttribute('aria-pressed', 'true')
  expect(errors).toEqual([])
})

for (const [seed, width, height] of [['29', 844, 390], ['0', 667, 375]] as const) {
  test(`Стоянки мира ${seed} доступны на видимом полушарии при ${width} × ${height}`, async ({ page }) => {
    test.setTimeout(45_000)
    await page.setViewportSize({ width, height })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const errors = collectBrowserErrors(page)
    await observeDraws(page)
    await page.goto('./?seed=' + seed)
    await expectRendered(page)
    const roster = await page.getByRole('group', { name: 'Племена' }).getByRole('button').allTextContents()
    const markers = page.getByRole('button', { name: /^Стоянка / })
    await expect.poll(() => markers.count()).toBeGreaterThanOrEqual(2)
    for (const marker of await markers.all()) {
      expect(roster).toContain((await marker.getAttribute('aria-label'))!.slice('Стоянка '.length))
      await expect(marker).toBeInViewport({ ratio: 1 })
      await marker.click({ trial: true })
    }
    expect(errors).toEqual([])
  })
}

test('A3: запоздалый отказ копирования старой ссылки сохраняет новый URL', async ({ page }) => {
  test.setTimeout(45_000)
  await page.setViewportSize({ width: 800, height: 450 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const errors = collectBrowserErrors(page)
  await observeDraws(page)
  await page.addInitScript(() => {
    const clipboard: Window['orbitClipboard'] = {}
    window.orbitClipboard = clipboard
    Object.defineProperty(navigator, 'share', { value: undefined })
    Object.defineProperty(navigator.clipboard, 'writeText', {
      configurable: true,
      value: (url: string) => {
        clipboard.requestedUrl = url
        return new Promise<void>((_, reject) => {
          clipboard.rejectWrite = () => reject(new DOMException('Clipboard denied', 'NotAllowedError'))
        })
      },
    })
  })
  await page.goto('./?seed=eyra')
  await expectRendered(page)

  const eyraUrl = page.url()
  await page.getByRole('button', { name: 'Поделиться', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.orbitClipboard.requestedUrl)).toBe(eyraUrl)

  const drawsOnEyra = await drawCount(page)
  const newWorld = page.getByRole('button', { name: 'Новый мир', exact: true })
  await startNewWorld(page)
  await expect(page).toHaveURL(url => {
    const seed = url.searchParams.get('seed')
    return Boolean(seed && seed !== 'eyra')
  })
  await expect(newWorld).toBeEnabled()
  await expectRendered(page, drawsOnEyra)
  const newUrl = page.url()

  const urlAfterReject = await page.evaluate(async () => {
    const { rejectWrite } = window.orbitClipboard
    if (!rejectWrite) throw new Error('Вызов writeText не перехвачен')
    rejectWrite()
    // Let the pending clipboard handler observe the rejection before reading the URL.
    await Promise.resolve()
    return window.location.href
  })
  expect(urlAfterReject).toBe(newUrl)
  await expect(page).toHaveURL(newUrl)
  expect(errors).toEqual([])
})

test('Народы · чистая ссылка создаёт новый мир, адрес с seed повторяет его', async ({ page }) => {
  const panel = page.getByRole('group', { name: 'Племена', exact: true })
  await page.goto('./')
  await expect(panel).toBeVisible()
  const url = new URL(page.url())
  const seed = url.searchParams.get('seed')
  expect(seed).toBeTruthy()
  expect(seed).not.toBe('eyra')
  const roster = await panel.getByRole('button').allTextContents()
  expect(roster.length).toBeGreaterThanOrEqual(5)
  expect(roster.length).toBeLessThanOrEqual(15)
  await page.reload()
  await expect(page).toHaveURL(url.href)
  await expect(panel.getByRole('button')).toHaveText(roster)
  await page.goto('./')
  await expect(panel).toBeVisible()
  expect(new URL(page.url()).searchParams.get('seed')).not.toBe(seed)
  await page.goBack()
  await expect(panel.getByRole('button')).toHaveText(roster)
})

test('Народы · доступны все 15 стоянок из списка, включая обратную сторону планеты', async ({ page }) => {
  test.setTimeout(60_000)
  const errors = collectBrowserErrors(page)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('./?seed=19')
  const panel = page.getByRole('group', { name: 'Племена', exact: true })
  const buttons = panel.getByRole('button')
  await expect(buttons).toHaveCount(15)
  const names = await buttons.allTextContents()
  const markers = page.getByRole('button', { name: /^Стоянка / })
  await expect.poll(() => markers.count()).toBeGreaterThanOrEqual(2)
  expect(await markers.count()).toBeLessThan(15)
  // The third start is on the far hemisphere. Its card must still be reachable.
  await expect(page.getByRole('button', { name: 'Стоянка ' + names[2], exact: true })).toBeHidden()
  for (const [i, name] of names.entries()) {
    await buttons.nth(i).click()
    await expect(buttons.nth(i)).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
  }
  for (const [width, height] of [[1440, 810], [1280, 720], [390, 844], [844, 390], [568, 300], [1024, 600]]) {
    await page.setViewportSize({ width, height })
    const last = buttons.last()
    await last.click({ timeout: 3500 })
    await expect(last).toBeInViewport({ ratio: 0.98 })
    await expect(page.getByRole('heading', { name: names[14], exact: true })).toBeVisible()
    await buttons.first().click({ timeout: 3500 })
    await expect(buttons.first()).toBeInViewport({ ratio: 0.98 })
    await expect(page.getByRole('heading', { name: names[0], exact: true })).toBeVisible()
  }
  expect(errors).toEqual([])
})

test('Новый мир · отмена и Escape сохраняют партию, выбор племени и фокус', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('./?seed=eyra')
  const url = page.url()
  const trigger = page.getByRole('button', { name: 'Новый мир', exact: true })
  const tribe = page.getByRole('button', { name: 'Ару', exact: true })
  await tribe.click()
  for (const escape of [false, true]) {
    await trigger.click()
    const dialog = page.getByRole('dialog', { name: 'Создать новый мир?' })
    const cancel = dialog.getByRole('button', { name: 'Отмена' })
    await expect(cancel).toBeFocused()
    if (escape) await page.keyboard.press('Escape')
    else await cancel.click()
    await expect(dialog).toBeHidden()
    await expect(trigger).toBeFocused()
    await expect(page).toHaveURL(url)
    await expect(tribe).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('button', { name: 'Пуск', exact: true })).toBeEnabled()
  }
})

test('Поделиться · передаёт ссылку на мир, отмена не копирует её, без меню работает буфер', async ({ page }) => {
  const shared: ShareData[] = []
  const copied: string[] = []
  await page.exposeFunction('onWorldShare', (data: ShareData) => shared.push(data))
  await page.exposeFunction('onWorldCopy', (url: string) => copied.push(url))
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: async (data: ShareData) => {
      await window.onWorldShare(data)
      throw new DOMException('Cancel', 'AbortError')
    } })
    Object.defineProperty(navigator.clipboard, 'writeText', { value: window.onWorldCopy })
  })
  await page.goto('./?seed=19')
  const share = page.getByRole('button', { name: 'Поделиться', exact: true })
  await share.click({ timeout: 5000 })
  await expect.poll(() => shared).toMatchObject([{ url: page.url() }])
  await page.evaluate(() => { Object.defineProperty(navigator, 'share', { value: undefined }) })
  await share.click()
  await expect(page.getByRole('status').filter({ hasText: 'Ссылка скопирована' })).toBeVisible()
  expect(copied).toEqual([page.url()])
})

test('Прошлый мир · новая вкладка помнит последний мир, повтор и «Переправа» его не заменяют', async ({ page, context }) => {
  const back = page.getByRole('button', { name: 'Вернуть прошлый мир', exact: true })
  const ready = page.getByRole('button', { name: 'Пуск', exact: true })
  const earlier = await context.newPage()
  await earlier.goto('./?seed=atlas')
  await expect(earlier.getByRole('button', { name: 'Пуск', exact: true })).toBeEnabled()
  await earlier.close()
  await page.goto('./?scene=eyra&stock=10')
  await expect(ready).toBeEnabled()
  await expect(back).toHaveCount(0)
  await page.goto('./')
  await expect(ready).toBeEnabled()
  const current = page.url()
  await page.getByRole('button', { name: 'Сначала', exact: true }).click()
  await expect(ready).toBeEnabled()
  await page.reload()
  await expect(ready).toBeEnabled()
  await back.click({ timeout: 5000 })
  await expect(page).toHaveURL(/[?&]seed=atlas$/)
  await expect(ready).toBeEnabled()
  await page.goBack()
  await expect(page).toHaveURL(current)
  await expect(ready).toBeEnabled()
  await back.click()
  await expect(page).toHaveURL(/[?&]seed=atlas$/)
})
