import { StrictMode } from 'react'
import ReactDOM from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, createRouter } from '@tanstack/react-router'
// Styles
import { toast } from 'sonner'
import { demo, signOutUrl } from '@/lib/api'
import { reactErrorHooks, startErrorReports } from '@/lib/error-reports'
import { createQueryClient, startUseTicker } from '@/lib/session'
import { DirectionProvider } from './context/direction-provider'
import { ThemeProvider } from './context/theme-provider'
// Generated Routes
import { routeTree } from './routeTree.gen'
import './styles/index.css'

startErrorReports()

const queryClient = createQueryClient({
  storage: sessionStorage,
  reload: () => {
    toast.error('Your session ended. Signing you in again.')
    window.location.reload()
  },
  showSignedOut: () => router.navigate({ to: '/401' }),
  signOutIdle,
})

// After 1 hour with no use: show the person they are signed out at once,
// then end every sign-in (worker/sign-out.ts). That opens the Arc Forge
// sign-in page.
let signingOut = false
function signOutIdle() {
  if (signingOut) return
  signingOut = true
  toast('You were signed out after 1 hour with no use.')
  void router.navigate({ to: '/401' })
  setTimeout(() => window.location.assign(signOutUrl), 2000)
}

if (!demo) startUseTicker(signOutIdle)

// Create a new router instance
const router = createRouter({
  routeTree,
  context: { queryClient },
  defaultPreload: 'intent',
  defaultPreloadStaleTime: 0,
})

// Register the router instance for type safety
declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}

// Render the app
const rootElement = document.getElementById('root')!
if (!rootElement.innerHTML) {
  const root = ReactDOM.createRoot(rootElement, reactErrorHooks)
  root.render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <DirectionProvider>
            <RouterProvider router={router} />
          </DirectionProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </StrictMode>
  )
}
