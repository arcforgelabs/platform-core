import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: '.',
  testMatch: 'embedded-checkout.browser.ts',
  workers: 1,
  timeout: 60000,
  forbidOnly: !!process.env.CI,
  outputDir: 'results/embedded-checkout',
  use: {
    headless: true,
    ignoreHTTPSErrors: true,
    launchOptions: { executablePath: process.env.CHROMIUM_PATH },
  },
})
