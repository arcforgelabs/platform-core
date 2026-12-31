#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const [account, pairing, name, build] = /* setup arguments */ process.argv.slice(2)
if (!/^[a-zA-Z0-9_-]+$/.test(account ?? '') ||
    !/^[0-9a-f-]{36}$/.test(pairing ?? '') ||
    !/^[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,63}$/.test(name ?? '')) {
  console.error('Usage: node pair.mjs ACCOUNT PAIRING "Gateway name"')
  process.exit(2)
}

if (build && (process.platform !== 'linux' ||
    (build !== 'linux' && build !== 'docker') ||
    (build === 'docker') !== existsSync('/.dockerenv'))) {
  console.error('Run setup in the selected Linux or Docker environment.')
  process.exit(1)
}

try {
  execFileSync('openclaw', ['gateway', 'status', '--require-rpc'], {
    timeout: 30_000,
    stdio: 'ignore',
  })
} catch {
  console.error('Authenticated Gateway RPC check failed. Run on the Linux Gateway as its service user.')
  process.exit(1)
}

const dir = join(homedir(), '.arcforge-local')
const keyPath = join(dir, 'connector.pem')
mkdirSync(dir, { mode: 0o700, recursive: true })
const directory = lstatSync(dir)
if (!directory.isDirectory() || directory.isSymbolicLink()) {
  console.error('The connector-key directory must be a real directory.')
  process.exit(1)
}
chmodSync(dir, 0o700)
try {
  const { privateKey } = generateKeyPairSync('ed25519')
  writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), {
    mode: 0o600,
    flag: 'wx',
  })
} catch (error) {
  if (error.code !== 'EEXIST') throw error
}
const keyFile = lstatSync(keyPath)
if (!keyFile.isFile() || keyFile.isSymbolicLink() || (keyFile.mode & 0o077) !== 0) {
  console.error('The connector key must be a regular file readable only by this user.')
  process.exit(1)
}
const privateKey = createPrivateKey(readFileSync(keyPath))
const publicKey = createPublicKey(privateKey).export({ format: 'jwk' })
const challenge = Buffer.from(JSON.stringify(['arcforge-local-v1', account, pairing, name]))
const proof = JSON.stringify({
  version: 1,
  name,
  key: publicKey.x,
  signature: sign(null, challenge, privateKey).toString('base64url'),
})

if (build) {
  const file = 'arcforge-' + pairing + '.json'
  writeFileSync(file, proof, { mode: 0o600, flag: 'wx' })
  console.log('Select ' + file + ' in Create agent to finish connecting.')
} else {
  console.log(proof)
}
