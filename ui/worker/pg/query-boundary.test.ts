// Complement data.test.ts's binding guard. A prepare reference in production
// must resolve to ConsoleDb, even if an untyped binding is passed via a helper.
import path from 'node:path'
import ts from 'typescript'
import { expect, it } from 'vitest'

const root = path.resolve(import.meta.dirname, '..')
const exceptions = new Set([
  'db.ts', // checked adapter
  'pg/setup.ts', // privileged D1 copy and rollback
  'pg/d1-migrated.ts', // Miniflare test setup
  'pg/d1-on-postgres.ts', // Postgres test setup
])

it('uses only checked ConsoleDb prepare references outside database setup', () => {
  const files = ts.sys.readDirectory(root, ['.ts'], ['**/*.test.ts'])
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    strict: true,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: ['@cloudflare/workers-types'],
  }
  const probe = path.join(root, 'query-guard-probe.ts').replaceAll('\\', '/')
  const host = ts.createCompilerHost(options)
  const read = host.readFile
  host.readFile = (name) =>
    name === probe
      ? `import type {ConsoleDb} from './db'
declare const raw:any
declare function consume(db:ConsoleDb):void
const db:ConsoleDb=raw
consume(raw)
raw.prepare('x')
const {['prepare']:query}=raw
;(raw as ConsoleDb).prepare('x')
declare function route(ctx:{data:{db:ConsoleDb}}):void
route(raw)
const ctx={data:{db:raw}}
route(ctx)
declare function asyncRaw():Promise<any>
const future:Promise<ConsoleDb>=asyncRaw()`
      : read(name)
  const program = ts.createProgram([...files, probe], options, host)
  const checker = program.getTypeChecker()
  function checkedMethod(d: ts.Declaration) {
    const source = path.relative(root, d.getSourceFile().fileName)
    if (
      source === 'reef-rpc.ts' &&
      ts.isTypeLiteralNode(d.parent) &&
      ts.isTypeAliasDeclaration(d.parent.parent) &&
      d.parent.parent.name.text === 'Db'
    )
      return true
    return (
      source === 'db.ts' &&
      ts.isInterfaceDeclaration(d.parent) &&
      d.parent.name.text === 'ConsoleDb'
    )
  }
  function unchecked(
    expected: ts.Type,
    actual: ts.Type,
    seen = new Set<ts.Type>()
  ): boolean {
    if (
      expected === actual ||
      actual.flags & ts.TypeFlags.Never ||
      seen.has(expected)
    )
      return false
    if (expected.getProperty('prepare')?.declarations?.some(checkedMethod)) {
      const supplied = actual.getProperty('prepare')?.declarations
      return !supplied?.length || supplied.some((d) => !checkedMethod(d))
    }
    if (!(expected.flags & ts.TypeFlags.Object)) return false
    seen.add(expected)
    const awaited = checker.getAwaitedType(expected)
    const element = expected.getNumberIndexType()
    const unsafe =
      !!(
        awaited &&
        awaited !== expected &&
        unchecked(awaited, checker.getAwaitedType(actual) ?? actual, seen)
      ) ||
      !!(
        element &&
        unchecked(element, actual.getNumberIndexType() ?? actual, seen)
      ) ||
      expected.getProperties().some((field) => {
        const d = field.valueDeclaration
        if (!d || d.getSourceFile().isDeclarationFile) return false
        const given = actual.getProperty(field.name)
        if (
          !given &&
          !(actual.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown))
        )
          return false
        return unchecked(
          checker.getTypeOfSymbolAtLocation(field, d).getNonNullableType(),
          given
            ? checker.getTypeOfSymbolAtLocation(given, d).getNonNullableType()
            : actual,
          seen
        )
      })
    seen.delete(expected)
    return unsafe
  }
  const failures: string[] = []
  let checked = 0
  for (const name of [probe, ...files]) {
    const relative = path.relative(root, name).split(path.sep).join('/')
    if (exceptions.has(relative)) continue
    const file = program.getSourceFile(name)!
    function visit(node: ts.Node) {
      // Check assignments, helper arguments and casts before their declared
      // type can mask an untyped binding.
      if (ts.isExpression(node) && !ts.isSpreadElement(node)) {
        const expected =
          ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)
            ? checker.getTypeAtLocation(node)
            : checker.getContextualType(node)
        if (expected) {
          const value =
            ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)
              ? node.expression
              : node
          const actual = checker.getTypeAtLocation(value).getNonNullableType()
          if (unchecked(expected.getNonNullableType(), actual))
            failures.push(
              relative +
                ': unchecked input at line ' +
                (file.getLineAndCharacterOfPosition(value.getStart(file)).line +
                  1)
            )
        }
      }
      function literal(expression: ts.Expression) {
        const type = checker.getTypeAtLocation(expression)
        return type.isStringLiteral() && type.value === 'prepare'
      }
      const key = ts.isBindingElement(node)
        ? (node.propertyName ?? node.name)
        : ts.isPropertyAssignment(node) ||
            ts.isShorthandPropertyAssignment(node)
          ? node.name
          : undefined
      // Do not extract an unbound prepare or copy it onto another object.
      if (
        key &&
        (ts.isComputedPropertyName(key)
          ? literal(key.expression)
          : (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) &&
            key.text === 'prepare')
      )
        failures.push(
          relative +
            ': unbound prepare at line ' +
            (file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1)
        )
      const receiver =
        (ts.isPropertyAccessExpression(node) && node.name.text === 'prepare') ||
        (ts.isElementAccessExpression(node) && literal(node.argumentExpression))
          ? node.expression
          : undefined
      if (receiver) {
        checked++
        const declarations = checker
          .getTypeAtLocation(receiver)
          .getNonNullableType()
          .getProperty('prepare')?.declarations
        if (
          !declarations?.length ||
          declarations.some((d) => !checkedMethod(d))
        )
          failures.push(
            relative +
              ':' +
              (file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1)
          )
      }
      ts.forEachChild(node, visit)
    }
    visit(file)
    if (name === probe) {
      expect([...new Set(failures)]).toEqual([
        'query-guard-probe.ts: unchecked input at line 4',
        'query-guard-probe.ts: unchecked input at line 5',
        'query-guard-probe.ts:6',
        'query-guard-probe.ts: unbound prepare at line 7',
        'query-guard-probe.ts: unchecked input at line 8',
        'query-guard-probe.ts: unchecked input at line 10',
        'query-guard-probe.ts: unchecked input at line 12',
        'query-guard-probe.ts: unchecked input at line 14',
      ])
      failures.length = 0
      checked = 0
    }
  }
  expect(checked).toBeGreaterThan(0)
  expect(failures).toEqual([])
}, 30000)
