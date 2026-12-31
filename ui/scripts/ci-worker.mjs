import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
import { assignWeightedTestFiles } from './openclaw/weighted-test-shards.mts'

// The test inventory comes from the checkout, never from the timing snapshot.
export function affected(files, tests, inputs) {
  if (
    !inputs?.length ||
    !inputs.every((f) => files.has(f) && !f.startsWith('worker/pg/'))
  )
    return tests
  const consumers = new Map()
  const always = new Set()
  const options = {
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    resolveJsonModule: true,
  }
  const cache = ts.createModuleResolutionCache(process.cwd(), (x) => x, options)
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest)
    if (
      ast.parseDiagnostics.length ||
      ast.referencedFiles.length ||
      ast.isDeclarationFile
    )
      return tests
    // Integration tests also load modules indirectly via bundlers or the filesystem.
    if (/readFile|readdir|Miniflare|entryPoints|import\.meta\.glob/.test(text))
      always.add(file)
    let unknown = false
    function visit(n) {
      let spec
      if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n))
        spec = n.moduleSpecifier
      if (ts.isImportEqualsDeclaration(n)) unknown = true
      if (
        ts.isCallExpression(n) &&
        (n.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(n.expression) && n.expression.text === 'require'))
      ) {
        spec = n.arguments[0]
        if (!spec) unknown = true
      }
      if (ts.isImportTypeNode(n)) spec = n.argument.literal
      if (spec) {
        if (!ts.isStringLiteralLike(spec)) unknown = true
        else if (!spec.text.startsWith('node:')) {
          const dep = ts.resolveModuleName(
            spec.text,
            resolve(file),
            options,
            ts.sys,
            cache
          ).resolvedModule
          if (!dep) unknown = true
          else if (!dep.isExternalLibraryImport) {
            const target = relative(process.cwd(), dep.resolvedFileName)
            if (!files.has(target) && !target.endsWith('.json')) {
              if (!target.startsWith('..') && target.endsWith('.ts'))
                files.add(target)
              else unknown = true
            }
            if (!consumers.has(target)) consumers.set(target, new Set())
            consumers.get(target).add(file)
          }
        }
      }
      ts.forEachChild(n, visit)
    }
    visit(ast)
    if (unknown) return tests
  }
  const selected = new Set()
  for (const input of [...inputs, ...always]) {
    const seen = new Set([input])
    for (const file of seen) {
      for (const consumer of consumers.get(file) ?? []) seen.add(consumer)
    }
    if (inputs.includes(input) && seen.has('worker/pg/d1-on-postgres.ts'))
      return tests
    const owners = tests.filter((f) => seen.has(f))
    if (!owners.length && inputs.includes(input)) return tests
    for (const test of owners) selected.add(test)
  }
  return selected.size < 3 ? tests : tests.filter((f) => selected.has(f))
}

export function plan(inputs) {
  const files = new Set(
    readdirSync('worker', { recursive: true })
      .filter((f) => f.endsWith('.ts'))
      .map((f) => 'worker/' + f)
  )
  const tests = [...files].filter((f) => f.endsWith('.test.ts')).sort()
  if (
    tests.length < 3 ||
    tests.some((f) => !/^worker\/[a-zA-Z0-9_./-]+$/.test(f))
  )
    throw Error('Unexpected worker inventory')
  let ms = {}
  try {
    ms = JSON.parse(readFileSync('scripts/worker-times.json', 'utf8')).ms ?? {}
  } catch {
    /* equal weights */
  }
  const chosen = affected(files, tests, inputs)
  const shards = [1, 2, 3].map((i) => ({
    checkName: 'worker-' + i,
    includePatterns: [],
    weight: 0,
  }))
  assignWeightedTestFiles(shards, chosen, (file) =>
    Number.isSafeInteger(ms[file]) && ms[file] > 0 ? ms[file] : 1000
  )
  return shards
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const shard = plan(JSON.parse(process.env.WORKER_INPUTS || '[]')).find(
    (s) => s.checkName === process.env.PART
  )
  if (!shard?.includePatterns.length) throw Error('Missing worker shard')
  console.log(
    shard.checkName,
    shard.includePatterns.length,
    'files, historical aggregate ms',
    shard.weight
  )
  execFileSync('pnpm', ['test:worker', ...shard.includePatterns], {
    stdio: 'inherit',
  })
}
