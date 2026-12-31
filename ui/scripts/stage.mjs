import { createServer } from 'vite'
import { dirname } from 'node:path'

// Use the built-in sample data even if this checkout has local settings.
const server = await createServer({
  root: dirname(import.meta.dirname),
  envDir: false,
  define: { 'import.meta.env.VITE_DEMO': JSON.stringify('1') },
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
})

await server.listen()
console.log('Open http://127.0.0.1:5173/agents to try the sample console.')
console.log('Press Ctrl+C to stop.')
