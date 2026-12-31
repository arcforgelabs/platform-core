// Error reports from the page to Sentry, through the console Worker
// (worker/errors.ts). The page never talks to Sentry: every report goes to
// /api/errors on our own address, so the security policy stays "self" only.
// The Worker removes anything that can name a person and holds the real
// Sentry address; without it, the Worker drops the report.
import * as Sentry from '@sentry/react'
import { demo } from './api'

// Must match PLACEHOLDER_DSN in worker/errors.ts.
const PLACEHOLDER_DSN = 'https://console@console.invalid/1'

// Default integrations kept: the ones that catch errors and add the page
// path. Console capture, sessions and the rest stay off.
const KEEP = new Set([
  'EventFilters',
  'FunctionToString',
  'BrowserApiErrors',
  'GlobalHandlers',
  'LinkedErrors',
  'Dedupe',
  'HttpContext',
])

const errorReportOptions: Sentry.BrowserOptions = {
  dsn: PLACEHOLDER_DSN,
  tunnel: '/api/errors',
  environment: 'production',
  // Errors only: no tracing, no replay, no sessions, no user data.
  sendClientReports: false,
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: false,
    httpBodies: [],
    urlQueryParams: false,
  },
  integrations: (defaults) =>
    defaults
      .filter((i) => KEEP.has(i.name))
      .concat(
        // Page moves only: the steps before the error.
        Sentry.breadcrumbsIntegration({
          dom: false,
          fetch: false,
          xhr: false,
          sentry: false,
          history: true,
        })
      ),
  beforeSend(event) {
    delete event.user
    if (event.request)
      event.request = { url: event.request.url?.split(/[?#]/)[0] }
    return event
  },
}

export function startErrorReports() {
  if (demo || import.meta.env.DEV) return
  Sentry.init(errorReportOptions)
}

// React 19 root hooks: errors React caught or could not recover from.
export const reactErrorHooks = {
  onUncaughtError: Sentry.reactErrorHandler(),
  onCaughtError: Sentry.reactErrorHandler(),
}
