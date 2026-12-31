// Preload only in the editor's local OpenClaw CLI subprocess.
import { readFileSync } from 'node:fs'
const args = JSON.parse(readFileSync(0, 'utf8'))
if (!Array.isArray(args) || !args.every(value => typeof value === 'string') ||
    args[0] !== 'config' || !['get','set'].includes(args[1])) throw Error('Invalid CLI input')
process.argv.push(...args)
