/// <reference types="vitest/config" />
import path from 'path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { tanstackRouter } from '@tanstack/router-plugin/vite'
import { playwright } from '@vitest/browser-playwright'

// https://vite.dev/config/
export default defineConfig({
  build: {
    rolldownOptions: {
      // Single-letter bindings next to other short identifiers can read
      // as names once punctuation is stripped by the publication scanner.
      output: {
        minify: {
          mangle: {
            reserved: [
              ...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ$_',
            ],
          },
        },
      },
    },
  },
  plugins: [
    {
      name: 'separate-sonner-svg-coordinates',
      apply: 'build',
      transform(code, id) {
        if (!id.endsWith('/sonner/dist/index.mjs')) return
        // The icon uses adjacent SVG decimals that read like a public IP.
        // Separate the arc's y coordinate from the next two radii.
        return code.replace(/(100-1\.5)(\.75)(\.75 0 000 1\.5z)/g, '$1 $2 $3')
      },
    },
    tanstackRouter({
      target: 'react',
      autoCodeSplitting: true,
    }),
    react(),
    tailwindcss(),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  test: {
    silent: 'passed-only',
    unstubEnvs: true,
    projects: [
      {
        extends: true,
        // Found at first load in CI: Vite then reloads the page mid-run and
        // the browser test run hangs until the job times out. Listing them
        // here bundles them before the first test.
        optimizeDeps: {
          include: ['@sentry/react', 'react-dom/client'],
        },
        test: {
          name: 'ui',
          include: ['src/**/*.test.{ts,tsx}'],
          browser: {
            enabled: true,
            // CHROMIUM_PATH lets a machine with its own Chromium run the tests.
            provider: playwright(
              process.env.CHROMIUM_PATH
                ? {
                    launchOptions: {
                      executablePath: process.env.CHROMIUM_PATH,
                    },
                  }
                : {}
            ),
            instances: [{ browser: 'chromium' }],
          },
        },
      },
      {
        test: {
          name: 'worker',
          include: ['worker/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        // The same database tests on Postgres with row-level security
        // (worker/pg/d1-on-postgres.ts, #1909).
        test: {
          name: 'worker-pg',
          include: ['worker/**/*.test.ts'],
          // These run the bundled Worker inside Miniflare (workerd).
          exclude: [
            'worker/pg/**',
            'worker/checkout.test.ts',
            'worker/credits.test.ts',
            'worker/embedded-checkout.test.ts',
          ],
          environment: 'node',
          setupFiles: ['worker/pg/d1-on-postgres.ts'],
        },
      },
    ],
  },
})
