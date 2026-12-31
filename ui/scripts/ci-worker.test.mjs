import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import test from 'node:test'
import { plan } from './ci-worker.mjs'

const names = (shards) => shards.flatMap((s) => s.includePatterns).sort()
test('complete project membership on both engines, with no duplicates', () => {
  const shards = plan([])
  const list = (files) =>
    execFileSync(
      'pnpm',
      [
        'exec',
        'vitest',
        'list',
        '--filesOnly',
        '--project',
        'worker',
        '--project',
        'worker-pg',
        ...files,
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          NO_COLOR: '1',
          VITE_CONFIG_NATIVE_IGNORE_WARNING: 'true',
        },
      }
    )
      .trim()
      .split('\n')
  const inventory = list([])
  assert.deepEqual(
    shards.flatMap((s) => list(s.includePatterns)).sort(),
    inventory.sort()
  )
  assert.equal(new Set(names(shards)).size, names(shards).length)
  console.log(
    'project files',
    inventory.length,
    'aggregate weights',
    shards.map((s) => s.weight)
  )
})
test('changed module includes consumers and filesystem integrations', () => {
  const selected = names(plan(['worker/access.ts']))
  assert.ok(selected.includes('worker/access.test.ts'))
  assert.ok(selected.includes('worker/checkout.test.ts'))
  assert.ok(selected.length < names(plan([])).length)
  assert.deepEqual(selected, names(plan(['worker/access.ts'])))
})
test('unknown and shared setup use every test', () => {
  for (const file of [
    'worker/missing.ts',
    'worker/pg/d1-on-postgres.ts',
    'vite.config.ts',
  ])
    assert.deepEqual(plan([file]), plan([]))
})
