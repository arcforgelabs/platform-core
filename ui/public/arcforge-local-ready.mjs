import { execFile } from 'node:child_process'
import { createPrivateKey, sign } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)

function privateFile(path) {
  if (!isAbsolute(path)) throw new Error('Use an absolute credential path.')
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.mode & 0o077)
    throw new Error('The credential must be a private file owned by this user.')
  return readFileSync(path, 'utf8')
}

async function report() {
  const [account, id, credentials] = process.argv.slice(2)
  if (
    !/^c[0-9a-hjkmnp-tv-z]{5}$/.test(account ?? '') ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id ?? '') ||
    !credentials
  ) throw new Error('Usage: node arcforge-local-ready.mjs ACCOUNT ENROLLMENT /path/to/report-token.json')

  const { report_id, report_secret, enrollment } = JSON.parse(privateFile(credentials))
  if (typeof report_id !== 'string' || typeof report_secret !== 'string' || !report_id || !report_secret)
    throw new Error('The report token file needs report_id and report_secret.')
  if (enrollment !== undefined && enrollment !== id) throw new Error('Report credentials belong to another enrollment.')
  const key = createPrivateKey(privateFile(join(homedir(), '.arcforge-local', 'connector.pem')))
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('The existing pairing key must be Ed25519.')

  // Use the service user's stock OpenClaw CLI and local credentials. The
  // explicit port fixes the RPC target to loopback, even in a remote profile.
  try {
    await exec('openclaw', ['gateway', 'health', '--port', '18789', '--timeout', '5000'], {
      timeout: 7500,
      maxBuffer: 64 * 1024,
    })
  } catch {
    throw new Error('The authenticated Gateway health check failed.')
  }
  const at = Date.now()
  const signature = sign(null, Buffer.from(JSON.stringify([
    'arcforge-local-ready-v1', account, id, at,
  ])), key).toString('base64url')
  const response = await fetch('https://platform.arcforge.au/api/self-hosted/report' + (enrollment ? '/' + id : ''), {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
    headers: {
      'content-type': 'application/json',
      'CF-Access-Client-Id': report_id,
      'CF-Access-Client-Secret': report_secret,
    },
    body: JSON.stringify({ at, signature }),
  })
  // While paused or disconnected the console ignores reports. Nothing local
  // changes and the next scheduled check can safely try again.
  if (response.status !== 204 && response.status !== 404)
    throw new Error(`Platform refused the readiness report (HTTP ${response.status}).`)
}

report().catch((error) => {
  // Never print an exec error or response body that may contain a credential.
  console.error(error instanceof Error && !error.cause ? error.message : 'The readiness report failed.')
  process.exitCode = 1
})
