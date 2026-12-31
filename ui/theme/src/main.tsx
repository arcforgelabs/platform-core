import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { KcPage } from './kc.gen'
import './login/styles.css'

// Follow the device setting: dark unless the device asks for light. The
// attributes are the OpenClaw theme engine's, for the Knot family.
const light = window.matchMedia('(prefers-color-scheme: light)').matches
const root = document.documentElement
root.dataset.theme = light ? 'openknot-light' : 'openknot'
root.dataset.themeMode = light ? 'light' : 'dark'
root.style.colorScheme = light ? 'light' : 'dark'

// `pnpm dev` shows a page with mock data, for example /?page=login.ftl.
// Add &sso=google,microsoft to show identity provider buttons, and
// &user=jordan@example.com to show the account chip of a later step.
// The mock code is only in the dev build.
if (import.meta.env.DEV && !window.kcContext) {
  const { getKcContextMock } = await import('./login/KcPageStory')
  const query = new URLSearchParams(location.search)
  const page = query.get('page') ?? 'login.ftl'
  const sso = query.get('sso')?.split(',').filter(Boolean) ?? []
  const user = query.get('user')
  const names: Record<string, string> = {
    google: 'Google',
    microsoft: 'Microsoft',
    github: 'GitHub',
  }
  window.kcContext = getKcContextMock({
    pageId: page as never,
    overrides: {
      ...(user && {
        auth: { attemptedUsername: user, showUsername: true },
      }),
      social: {
        displayInfo: true,
        providers: sso.map((id) => ({
          alias: id,
          providerId: id,
          displayName: names[id] ?? id,
          loginUrl: '#',
        })),
      },
    } as never,
  })
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {window.kcContext ? (
      <KcPage kcContext={window.kcContext} />
    ) : (
      <p>No Keycloak context.</p>
    )}
  </StrictMode>
)
