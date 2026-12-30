import { defineConfig } from '@playwright/test'

const externalUrl = process.env.PLAYTEST_URL
const previewUrl = 'http://127.0.0.1:4173'

export default defineConfig({
  testDir: './e2e',
  testMatch: '*.spec.ts',
  forbidOnly: Boolean(process.env.CI),
  workers: process.env.CI ? 1 : undefined,
  use: {
    baseURL: externalUrl || previewUrl,
    browserName: 'chromium',
    launchOptions: {
      args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    },
  },
  webServer: externalUrl
    ? undefined
    : {
        command: 'npm run preview -- --host 127.0.0.1 --port 4173 --strictPort',
        url: previewUrl,
      },
})
