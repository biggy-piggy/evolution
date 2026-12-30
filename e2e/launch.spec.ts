import { expect, test, type Page } from '@playwright/test'

test.use({ viewport: { width: 960, height: 540 } })

type WebGLMode = 'available' | 'unavailable' | 'fail-once'

interface GraphicsProbe {
  attempts: number
  draws: number
  context?: WebGL2RenderingContext
  contextLost: boolean
  capturePixels: boolean
  pixels?: string
  previousPixels?: string
}

declare global {
  interface Window {
    launchGraphicsProbe: GraphicsProbe
  }
}

function collectBrowserErrors(page: Page) {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text())
  })
  return errors
}

async function observeGraphics(page: Page, mode: WebGLMode = 'available', capturePixels = false) {
  await page.addInitScript(({ mode, capturePixels }) => {
    const probe: GraphicsProbe = { attempts: 0, draws: 0, contextLost: false, capturePixels }
    window.launchGraphicsProbe = probe

    if (mode !== 'available') {
      HTMLCanvasElement.prototype.getContext = new Proxy(HTMLCanvasElement.prototype.getContext, {
        apply(getContext, canvas, args) {
          if (args[0] === 'webgl2') {
            probe.attempts += 1
            if (mode === 'unavailable' || probe.attempts === 1) return null
          }
          return Reflect.apply(getContext, canvas, args)
        },
      })
    }

    const prototype = WebGL2RenderingContext.prototype
    for (const name of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced'] as const) {
      Reflect.set(prototype, name, new Proxy(prototype[name], {
        apply(draw, context: WebGL2RenderingContext, args) {
          const result = Reflect.apply(draw, context, args)
          const count = name.startsWith('drawElements') ? args[1] : args[2]
          if (
            count > 0 &&
            context.canvas instanceof HTMLCanvasElement &&
            context.canvas.isConnected &&
            !context.isContextLost()
          ) {
            probe.context = context
            probe.draws += 1
          }
          return result
        },
      }))
    }

    if (!capturePixels) return
    window.requestAnimationFrame = new Proxy(window.requestAnimationFrame, {
      apply(requestFrame, receiver, [render]) {
        return Reflect.apply(requestFrame, receiver, [(time: number) => {
          const previousDraws = probe.draws
          render(time)
          const context = probe.context
          if (
            !probe.capturePixels || probe.draws === previousDraws || !context ||
            context.getParameter(context.READ_FRAMEBUFFER_BINDING) !== null
          ) return

          // Sample the completed draw inside the same animation frame, before presentation.
          const { drawingBufferWidth: width, drawingBufferHeight: height } = context
          const row = new Uint8Array(width * 4)
          context.readPixels(0, Math.floor(height / 2), width, 1, context.RGBA, context.UNSIGNED_BYTE, row)
          if (!row.some((channel, index) => channel !== row[index % 4])) return

          const pixels = row.join(',')
          if (pixels === probe.previousPixels) return
          probe.pixels = pixels
          probe.capturePixels = false
        }])
      },
    })
  }, { mode, capturePixels })
}

function drawCount(page: Page) {
  return page.evaluate(() => window.launchGraphicsProbe.draws)
}

async function expectRendered(page: Page, afterDraws = 0, timeout = 12_000) {
  await expect(page.locator('canvas')).toBeVisible({ timeout })
  await expect.poll(() => drawCount(page), { timeout }).toBeGreaterThan(afterDraws)
  await expect(page.getByRole('alert')).toHaveCount(0)
}

function getRetry(page: Page) {
  return page.getByRole('button', { name: 'Повторить', exact: true })
}

async function expectPaintedPixels(page: Page, timeout: number) {
  await expect.poll(() => page.evaluate(() => Boolean(window.launchGraphicsProbe.pixels)), {
    message: 'В кадре должны быть неоднородные пиксели сцены',
    timeout,
  }).toBe(true)
}

test('A1: сцена рисуется, а «Новый мир» меняет изображение', async ({ page }) => {
  test.setTimeout(process.env.CI ? 120_000 : 45_000)
  const sceneTimeout = process.env.CI ? 40_000 : 12_000
  const errors = collectBrowserErrors(page)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await observeGraphics(page, 'available', true)
  await page.goto('./')

  await expectRendered(page, 0, sceneTimeout)
  await expectPaintedPixels(page, sceneTimeout)
  const initialSeed = new URL(page.url()).searchParams.get('seed')

  await page.getByRole('button', { name: 'Новый мир', exact: true }).click()
  await expect(page).toHaveURL(url => {
    const seed = url.searchParams.get('seed')
    return Boolean(seed && seed !== initialSeed)
  }, { timeout: sceneTimeout })
  await expect(page.getByRole('button', { name: 'Пуск', exact: true })).toBeEnabled({ timeout: sceneTimeout })
  await expect(page.getByRole('timer', { name: 'Время мира', exact: true })).toHaveText('00:00')

  // The old canvas can keep drawing while the next session is loading.
  const { draws, previousPixels } = await page.evaluate(() => {
    const probe = window.launchGraphicsProbe
    probe.previousPixels = probe.pixels
    probe.pixels = undefined
    probe.capturePixels = true
    return { draws: probe.draws, previousPixels: probe.previousPixels }
  })
  await expectRendered(page, draws, sceneTimeout)
  await expectPaintedPixels(page, sceneTimeout)
  expect(await page.evaluate(() => window.launchGraphicsProbe.pixels)).not.toBe(previousPixels)
  expect(errors).toEqual([])
})

test('A1: при постоянной недоступности WebGL2 повтор снова показывает причину', async ({ page }) => {
  const errors = collectBrowserErrors(page)
  await observeGraphics(page, 'unavailable')
  await page.goto('./')

  const alert = page.getByRole('alert')
  const retry = getRetry(page)
  await expect(alert).toContainText(/WebGL\s*2/i)
  await expect(page.locator('canvas')).toHaveCount(0)

  const attempts = await page.evaluate(() => window.launchGraphicsProbe.attempts)
  expect(attempts).toBeGreaterThan(0)
  await retry.click()
  await expect.poll(() => page.evaluate(() => window.launchGraphicsProbe.attempts)).toBeGreaterThan(attempts)
  await expect(alert).toBeVisible()
  await expect(alert).toContainText(/WebGL\s*2/i)
  await expect(retry).toBeEnabled()
  await expect(page.locator('canvas')).toHaveCount(0)
  expect(await drawCount(page)).toBe(0)
  expect(errors).toEqual([])
})

test('A1: «Повторить» рисует сцену после разового отказа WebGL2', async ({ page }) => {
  const errors = collectBrowserErrors(page)
  await observeGraphics(page, 'fail-once')
  await page.goto('./')

  await expect(page.getByRole('alert')).toContainText(/WebGL\s*2/i)
  await expect(page.locator('canvas')).toHaveCount(0)
  expect(await page.evaluate(() => window.launchGraphicsProbe.attempts)).toBe(1)

  const retry = getRetry(page)
  await retry.click()
  await expectRendered(page)
  await expect(retry).toBeHidden()
  expect(await page.evaluate(() => window.launchGraphicsProbe.attempts)).toBeGreaterThan(1)
  expect(errors).toEqual([])
})

test('A1: «Повторить» возвращает отрисовку после потери активного WebGL2-контекста', async ({ page }) => {
  const errors = collectBrowserErrors(page)
  await observeGraphics(page)
  await page.goto('./')
  await expectRendered(page)

  await page.evaluate(() => {
    const probe = window.launchGraphicsProbe
    const context = probe.context
    const extension = context?.getExtension('WEBGL_lose_context')
    if (!context || !extension) throw new Error('WEBGL_lose_context недоступен на отрисовывающем контексте')

    context.canvas.addEventListener('webglcontextlost', () => {
      probe.contextLost = context.isContextLost()
    }, { once: true })
    extension.loseContext()
  })
  await expect.poll(() => page.evaluate(() => window.launchGraphicsProbe.contextLost)).toBe(true)
  await expect(page.getByRole('alert')).toBeVisible()
  const retry = getRetry(page)
  await expect(retry).toBeEnabled()

  // Keep the original context lost so only the retry can recover rendering.
  const drawsBeforeRetry = await drawCount(page)
  await retry.click()
  await expectRendered(page, drawsBeforeRetry)
  await expect(retry).toBeHidden()
  expect(errors).toEqual([])
})

test('A1: «Повторить» загружает отложенный модуль сцены после разового сетевого отказа', async ({ page }) => {
  const errors = collectBrowserErrors(page)
  await observeGraphics(page)
  // Vite emits a hashed chunk for each of the two scene entry points.
  const sceneChunk = /\/(?:WorldScene|react-three-fiber\.esm)-[\w-]+\.js$/
  const abortedModules: URL[] = []
  await page.route(url => sceneChunk.test(url.pathname), async route => {
    if (abortedModules.length === 0 && route.request().resourceType() === 'script') {
      abortedModules.push(new URL(route.request().url()))
      await route.abort('failed')
      return
    }
    await route.continue()
  })

  await page.goto('./')
  const retry = getRetry(page)
  await expect.poll(() => abortedModules.length, {
    message: 'Ожидался сетевой запрос JS-чанка WorldScene или react-three-fiber.esm',
  }).toBe(1)
  const [failedModule] = abortedModules

  await expect(page.getByRole('alert')).toBeVisible()
  await expect(retry).toBeEnabled()
  expect(await drawCount(page)).toBe(0)
  const errorsBeforeRetry = errors.length
  const modulePath = failedModule.pathname
  const recoveredModuleUrls: string[] = []
  page.on('response', response => {
    if (
      response.ok() &&
      response.request().resourceType() === 'script' &&
      new URL(response.url()).pathname === modulePath
    ) {
      recoveredModuleUrls.push(response.url())
    }
  })

  await retry.click()
  await expect.poll(() => recoveredModuleUrls, {
    message: `Повторная загрузка ${modulePath}`,
  }).not.toHaveLength(0)
  await expectRendered(page)
  await expect(retry).toBeHidden()
  expect(errors.slice(errorsBeforeRetry)).toEqual([])
})
