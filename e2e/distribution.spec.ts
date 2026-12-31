import { expect, test, type Page, type Response } from '@playwright/test'
import { startNewWorld } from './newWorld'

const readyTimeout = 35_000
const scriptType = /^(?:text|application)\/(?:x-)?(?:java|ecma)script(?:;|$)/i
const workerAsset = { name: 'Worker', file: /\/world\.worker-[\w-]+\.js$/, contentType: scriptType }
const assets = [
  workerAsset,
  { name: 'основной JS', file: /\/index-[\w-]+\.js$/, contentType: scriptType },
  { name: 'CSS', file: /\/index-[\w-]+\.css$/, contentType: /^text\/css(?:;|$)/i },
  { name: 'модуль сцены', file: /\/WorldScene-[\w-]+\.js$/, contentType: scriptType },
]

// Keep the software renderer's workload small while leaving the game and its clock intact.
test.use({ viewport: { width: 960, height: 540 } })

function distribution(baseURL: string | undefined) {
  if (!baseURL) throw new Error('В Playwright должен быть задан baseURL сборки')
  const base = new URL(baseURL)
  if (!base.pathname.endsWith('/')) throw new Error('PLAYTEST_URL должен оканчиваться на /')
  return { entry: new URL('?seed=eyra', base), assetDir: new URL('assets/', base) }
}

function observeTraffic(page: Page) {
  const failures: string[] = []
  const responses: Response[] = []
  const context = page.context()
  page.on('pageerror', error => failures.push(`pageerror: ${error.message}`))
  context.on('requestfailed', request => failures.push(`${request.failure()?.errorText} ${request.url()}`))
  context.on('response', response => {
    responses.push(response)
    if (response.status() >= 400) failures.push(`HTTP ${response.status()} ${response.url()}`)
  })
  return { failures, responses }
}

function assetProblem(asset: typeof assets[number], assetDir: URL, responses: Response[]) {
  const matching = responses.filter(response => asset.file.test(new URL(response.url()).pathname))
  const inBase = matching.every(response => response.url().startsWith(assetDir.href))
  const loaded = matching.some(response => response.ok() && asset.contentType.test(response.headers()['content-type'] ?? ''))
  if (inBase && loaded) return undefined

  const received = matching.map(response =>
    `HTTP ${response.status()} ${response.url()} (${response.headers()['content-type'] ?? 'без Content-Type'})`)
  return `${asset.name}: ожидалась загрузка из ${assetDir.href}. Ответы: ${received.join(', ') || 'нет'}`
}

test('E3 · статическая сборка загружает ресурсы внутри base и запускает новый мир', async ({ page, baseURL }) => {
  test.setTimeout(120_000)
  const { entry, assetDir } = distribution(baseURL)
  const { failures, responses } = observeTraffic(page)
  const newWorld = page.getByRole('button', { name: 'Новый мир', exact: true })
  const play = page.getByRole('button', { name: 'Пуск', exact: true })
  const timer = page.getByRole('timer', { name: 'Время мира', exact: true })
  const canvas = page.locator('canvas')

  try {
    const document = await page.goto(entry.href, { waitUntil: 'domcontentloaded', timeout: readyTimeout })
    expect(document?.ok(), `Документ сборки по адресу ${entry.href}`).toBe(true)
    await expect(canvas).toBeVisible({ timeout: readyTimeout })
    await expect(play).toBeEnabled({ timeout: readyTimeout })
    await expect(newWorld).toBeVisible()
    await startNewWorld(page)

    const next = new URL(page.url())
    expect(next.origin + next.pathname).toBe(entry.origin + entry.pathname)
    expect(next.searchParams.get('seed')).toBeTruthy()
    expect(next.searchParams.get('seed')).not.toBe(entry.searchParams.get('seed'))
    await expect(play).toBeEnabled({ timeout: readyTimeout })
    await expect(canvas).toBeVisible({ timeout: readyTimeout })
    await expect(timer).toHaveText('00:00')
    await play.click()
    await expect(timer).toHaveText(/^(?!00:00$)\d{2}:\d{2}$/, { timeout: readyTimeout })
    await expect(page.getByRole('alert')).toHaveCount(0)
    const activeWorkers = page.workers().map(worker => worker.url())
    expect(activeWorkers.some(url => url.startsWith(assetDir.href) && workerAsset.file.test(new URL(url).pathname)),
      `Ожидался активный Worker из ${assetDir.href}. Worker страницы: ${activeWorkers.join(', ') || 'нет'}`).toBe(true)
  } finally {
    expect.soft(failures, 'Ошибки страницы и загрузки ресурсов').toEqual([])
    for (const asset of assets) {
      expect.soft(assetProblem(asset, assetDir, responses), asset.name).toBeUndefined()
    }
  }
})

test('E3 · контролируемая подмена пути Worker обнаруживается проверкой поставки', async ({ page, baseURL }) => {
  test.setTimeout(60_000)
  const { entry, assetDir } = distribution(baseURL)
  const { failures, responses } = observeTraffic(page)
  const wrongWorker = new URL('/__e3_wrong_worker__/world.worker-probe.js', entry).href

  await page.context().route(wrongWorker, route => route.fulfill({ status: 404, body: 'E3 Worker path probe' }))
  await page.addInitScript(({ assetDir, workerPattern, wrongWorker }) => {
    const file = new RegExp(workerPattern)
    window.Worker = new Proxy(window.Worker, {
      construct(Worker, args, newTarget) {
        const url = new URL(args[0], location.href)
        if (url.href.startsWith(assetDir) && file.test(url.pathname)) args[0] = wrongWorker
        return Reflect.construct(Worker, args, newTarget)
      },
    })
  }, { assetDir: assetDir.href, workerPattern: workerAsset.file.source, wrongWorker })

  await page.goto(entry.href, { waitUntil: 'domcontentloaded', timeout: readyTimeout })
  const expectedFailure = `HTTP 404 ${wrongWorker}`
  await expect.poll(() => failures, { timeout: readyTimeout, message: 'Ожидался 404 именно от пробы Worker' })
    .toContain(expectedFailure)
  expect(assetProblem(workerAsset, assetDir, responses)).toContain(expectedFailure)
})
