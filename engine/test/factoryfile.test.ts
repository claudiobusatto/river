// Factory job 040-factory-yaml-format: factory/factory.yaml and factory/workers/<name>/worker.md as one resolved factory
// plus a list of problems.
import { afterAll, describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { MAX_GLOBS, MAX_GLOB_LENGTH } from '../src/autonomy'
import {
  BUDGET_KEYS,
  CONTAINER_KEYS,
  DEFAULT_GATE_ASK,
  DEFAULTS_KEYS,
  FACTORY_KEYS,
  GATE_KEYS,
  MAX_STAGE_REWORKS,
  PREVIEW_KEYS,
  PROMPT_FILE_KEYS,
  STAGE_KEYS,
  WORKER_KEYS,
  editorProblems,
  factoryDetails,
  formatProblem,
  loadFactory,
  parseFactory,
  type FactoryProblem,
  type ResolvedFactory,
} from '../src/factoryfile'
import { planFromFactory } from '../src/stageplan'
import { IMAGE, MAX_ALLOW, isAllowEntry } from '../src/isolation'
import { MAX_PARALLEL, parseRepoSettings } from '../src/settings'

const root = join(import.meta.dir, '..')
const read = (path: string) => readFileSync(join(root, path), 'utf8')

const FULL = `version: 1
name: storefront

defaults:
  harness: claude
  model: opus

checks: [npm ci, npm test]
merge: pr
baseBranch: main
autonomy: 3
alwaysEscalate: ["migrations/**"]
maxParallel: 2
backgroundWaitMin: 120
preview: { command: npm run dev, setup: npm ci, port: 3000, path: / }
budget: { perJobUsd: 10, perDayUsd: 50 }
isolation: container
container: { image: storefront-dev, allow: [registry.npmjs.org, "*.example.com"] }
`

const REVIEWER = `---
description: Reviews the code.
model: sonnet
command: codex exec "$(cat {promptFile})"
timeoutMin: 20
---
You review the code of one job.
`

const FULL_FACTORY: ResolvedFactory = {
  version: 1,
  name: 'storefront',
  harness: 'claude',
  model: 'opus',
  checks: ['npm ci', 'npm test'],
  merge: 'pr',
  baseBranch: 'main',
  autonomy: 3,
  alwaysEscalate: ['migrations/**'],
  maxParallel: 2,
  reviewers: ['security-reviewer', 'ux-reviewer', 'ui-reviewer', 'code-reviewer'],
  backgroundWaitMin: 120,
  preview: { command: 'npm run dev', setup: 'npm ci', port: 3000, path: '/' },
  budget: { perJobUsd: 10, perDayUsd: 50 },
  isolation: 'container',
  container: { image: 'storefront-dev', allow: ['registry.npmjs.org', '*.example.com'] },
  workers: {
    'code-reviewer': {
      description: 'Reviews the code.',
      kind: 'reviewer',
      model: 'sonnet',
      command: 'codex exec "$(cat {promptFile})"',
      timeoutMin: 20,
      prompt: 'You review the code of one job.',
    },
  },
}

const MINIMAL = 'version: 1\nname: x\n'

const parse = (factoryText: string, workers: Record<string, string | undefined> = {}) =>
  parseFactory({ factoryText, workers: Object.entries(workers).map(([name, text]) => ({ name, text })) })
const at = (problems: FactoryProblem[]) => problems.map((p) => `${p.line} ${p.path}`)

// The problems of a factory.yaml, as `<line> <path>`. Any problem means no factory.
function refused(text: string): string[] {
  const r = parse(text)
  expect(r.problems.length).toBeGreaterThan(0)
  expect(r.factory).toBeUndefined()
  for (const p of r.problems) expect(p.file).toBe('factory/factory.yaml')
  return at(r.problems)
}

// The same for one worker.md beside a valid factory.yaml.
function refusedWorker(name: string, text: string | undefined): FactoryProblem[] {
  const r = parse(MINIMAL, { [name]: text })
  expect(r.problems.length).toBeGreaterThan(0)
  expect(r.factory).toBeUndefined()
  return r.problems
}

describe('valid files', () => {
  test('AC1: the full example and a worker resolve with no problems', () => {
    expect(parse(FULL, { 'code-reviewer': REVIEWER })).toEqual({ factory: FULL_FACTORY, problems: [] })
  })

  test('AC2: version and name alone get only the defaults', () => {
    const r = parse(MINIMAL)
    expect(r.problems).toEqual([])
    expect(JSON.parse(JSON.stringify(r.factory))).toStrictEqual({
      version: 1,
      name: 'x',
      harness: 'claude',
      merge: 'local',
      baseBranch: 'main',
      autonomy: 3,
      alwaysEscalate: [],
      maxParallel: 1,
      reviewers: ['security-reviewer', 'ux-reviewer', 'ui-reviewer', 'code-reviewer'],
      backgroundWaitMin: 120,
      workers: {},
    })
  })

  test('AC3: the same content as JSON resolves to the same factory', () => {
    const { workers: _, harness, model, ...rest } = FULL_FACTORY
    const json = JSON.stringify({ ...rest, defaults: { harness, model } }, null, 2)
    expect(parse(json)).toEqual(parse(FULL))
    expect(parse(json).factory).toBeDefined()
  })

  test('a BOM and CRLF are accepted', () => {
    expect(parse(`﻿${FULL.replaceAll('\n', '\r\n')}`)).toEqual(parse(FULL))
  })

  test('AC10: a worker without model gets defaults.model, its own model wins', () => {
    const factory = parse(FULL, { builder: 'Build it.', approver: '---\nmodel: haiku\n---\n' }).factory
    expect(factory?.workers).toEqual({
      builder: { kind: 'builder', model: 'opus', prompt: 'Build it.' },
      approver: { kind: 'approver', model: 'haiku' },
    })
    expect(parse(MINIMAL, { builder: 'Build it.' }).factory?.workers).toEqual({ builder: { kind: 'builder', prompt: 'Build it.' } })
  })
})

describe('AC4: unknown keys', () => {
  test('at the top level and in each mapping, with line and path', () => {
    expect(refused(`${MINIMAL}mrege: pr\n`)).toEqual(['3 mrege'])
    expect(refused(`${MINIMAL}defaults:\n  harness: claude\n  modle: opus\n`)).toEqual(['5 defaults.modle'])
    expect(refused(`${MINIMAL}preview:\n  port: 1\n  url: /\n`)).toEqual(['5 preview.url'])
    expect(refused(`${MINIMAL}budget:\n  perJob: 1\n`)).toEqual(['4 budget.perJob'])
    expect(refused(`${MINIMAL}container:\n  image: a\n  mounts: x\n`)).toEqual(['5 container.mounts'])
  })

  test('in the worker frontmatter', () => {
    const [p, ...rest] = refusedWorker('builder', '---\nmodel: opus\ntools: all\n---\n')
    expect(rest).toEqual([])
    expect(p).toMatchObject({ file: 'factory/workers/builder/worker.md', line: 3, path: 'tools' })
  })

  test('keys of settings.json and of later versions say where to go', () => {
    const message = (key: string) => {
      const r = parse(`${MINIMAL}${key}: {}\n`)
      expect(r.factory).toBeUndefined()
      expect(at(r.problems)).toEqual([`3 ${key}`])
      return r.problems[0].message
    }
    expect(message('harness')).toContain('goes under defaults')
    expect(message('models')).toContain('goes in factory/workers/<name>/worker.md')
    expect(message('agents')).toContain('goes in factory/workers/<name>/worker.md')
  })

  test('names of object members are unknown keys too', () => {
    expect(refused(`${MINIMAL}constructor: 1\n__proto__: {}\n`)).toEqual(['3 constructor', '4 __proto__'])
  })

  test('a key with control characters is escaped', () => {
    const { problems } = parse(`${MINIMAL}"a\\e[31m\\u202E b": 1\n`)
    expect(problems).toHaveLength(1)
    expect(problems[0].path).toBe('"a\\u001b[31m\\u202e b"')
    expect(formatProblem(problems[0])).toMatch(/^[\x20-\x7e]+$/)
  })
})

describe('AC5: duplicate keys', () => {
  test('at the line of the second one', () => {
    expect(refused(`${MINIMAL}name: y\n`)).toEqual(['3 name'])
    expect(refused(`${MINIMAL}preview:\n  port: 1\n  path: /\n  port: 2\n`)).toEqual(['6 preview.port'])
    expect(refused(`${MINIMAL}container:\n  image: a\n  image: b\n`)).toEqual(['5 container.image'])
    expect(refused(`${MINIMAL}isolation: worktree\nisolation: container\n`)).toEqual(['4 isolation'])
    expect(refused('{\n"version": 1,\n"name": "x",\n"name": "y"\n}')).toEqual(['4 name'])
    expect(at(refusedWorker('builder', '---\nmodel: opus\nmodel: haiku\n---\n'))).toEqual(['3 model'])
  })
})

// A bad value for every key, with the path it is reported at.
const MARK = 'zqxMARKERzqx'
const BAD: [string, string][] = [
  [`name: ["${MARK}"]`, 'name'],
  ['name: "  "', 'name'],
  [`defaults: ${MARK}`, 'defaults'],
  [`defaults: { harness: ${MARK} }`, 'defaults.harness'],
  [`defaults: { model: ${MARK} }`, 'defaults.model'],
  [`checks: ${MARK}`, 'checks'],
  ['checks: []', 'checks'],
  [`checks: [npm ci, { a: ${MARK} }]`, 'checks[1]'],
  [`merge: ${MARK}`, 'merge'],
  [`baseBranch: ["${MARK}"]`, 'baseBranch'],
  [`autonomy: ${MARK}`, 'autonomy'],
  ['autonomy: 6', 'autonomy'],
  [`alwaysEscalate: ${MARK}`, 'alwaysEscalate'],
  [`alwaysEscalate: ["a/**", "/${MARK}"]`, 'alwaysEscalate[1]'],
  [`maxParallel: ${MARK}`, 'maxParallel'],
  ['maxParallel: 5', 'maxParallel'],
  [`backgroundWaitMin: ${MARK}`, 'backgroundWaitMin'],
  ['backgroundWaitMin: -1', 'backgroundWaitMin'],
  ['backgroundWaitMin: 1.5', 'backgroundWaitMin'],
  [`preview: ${MARK}`, 'preview'],
  [`preview: { command: ["${MARK}"] }`, 'preview.command'],
  [`preview: { setup: ["${MARK}"] }`, 'preview.setup'],
  [`preview: { port: ${MARK} }`, 'preview.port'],
  [`preview: { path: ["${MARK}"] }`, 'preview.path'],
  [`budget: ${MARK}`, 'budget'],
  [`budget: { perJobUsd: ${MARK} }`, 'budget.perJobUsd'],
  ['budget: { perDayUsd: 0 }', 'budget.perDayUsd'],
  [`isolation: ${MARK}`, 'isolation'],
  ['isolation:', 'isolation'],
  [`container: ${MARK}`, 'container'],
  [`container: { image: "${MARK} x" }`, 'container.image'],
  [`container: { allow: [${MARK}.example.com] }`, 'container.image'],
  [`container: { image: a, allow: ${MARK} }`, 'container.allow'],
  [`container: { image: a, allow: [a.example.com, ${MARK}] }`, 'container.allow[1]'],
]
const BAD_WORKER: [string, string][] = [
  [`description: ["${MARK}"]`, 'description'],
  [`model: ${MARK}`, 'model'],
  [`command: ["${MARK}"]`, 'command'],
  [`command: run {${MARK}}`, 'command'],
  [`{ command: run, timeoutMin: ${MARK} }`, 'timeoutMin'],
]
const BROKEN = [
  `a: [${MARK}`,
  `${MARK}: ${MARK}: ${MARK}`,
  `a: "${MARK}`,
  `a: 1\n ${MARK}`,
  `%${MARK}\n---\na: 1`,
  `- ${MARK}`,
  MARK,
  `a: *${MARK}`,
  `a: &${MARK} 1`,
  `a: !${MARK} 1`,
  `a: !!${MARK} 1`,
  `a: @${MARK}`,
  `a: 1\n---\nb: ${MARK}`,
  `? [${MARK}]\n: 1`,
]

describe('AC6: bad values', () => {
  for (const [line, path] of BAD) {
    test(line, () => {
      const key = path.replace(/[.[].*$/, '')
      const text = key === 'name' ? `version: 1\n\n${line}\n` : `${MINIMAL}${line}\n`
      expect(refused(text)).toEqual([`3 ${path}`])
    })
  }
  for (const [line, path] of BAD_WORKER) {
    test(`worker ${line}`, () => {
      expect(at(refusedWorker('builder', `---\n\n${line}\n---\n`))).toEqual([`3 ${path}`])
    })
  }

  test('a list item is reported on its own line', () => {
    expect(refused(`${MINIMAL}checks:\n  - npm ci\n  - ""\n`)).toEqual(['5 checks[1]'])
  })

  test('no problem holds a value from the file', () => {
    const results = [
      ...BAD.map(([line]) => parse(`${MINIMAL}${line}\n`)),
      ...BAD_WORKER.map(([line]) => parse(MINIMAL, { builder: `---\n${line}\n---\n` })),
      ...BROKEN.flatMap((text) => [
        parse(text),
        parse(MINIMAL, { builder: `---\n${text}\n---\n` }),
      ]),
    ]
    for (const r of results) {
      expect(r.problems.length).toBeGreaterThan(0)
      expect(r.factory).toBeUndefined()
      expect(JSON.stringify(r)).not.toContain(MARK)
    }
  })
})

// The rules are the ones of factory/settings.json (src/isolation.ts, test/isolation.test.ts).
describe('isolation and container', () => {
  test('resolve only when they are set', () => {
    const factory = (lines: string) => {
      const r = parse(`${MINIMAL}${lines}`)
      expect(r.problems).toEqual([])
      return r.factory
    }
    expect(factory('isolation: worktree\n')).toMatchObject({ isolation: 'worktree' })
    expect(factory('isolation: worktree\n')).not.toHaveProperty('container')
    const both = factory('isolation: container\ncontainer:\n  image: a\n  allow: [Registry.npmjs.org]\n')
    expect(both).toMatchObject({ isolation: 'container', container: { image: 'a', allow: ['registry.npmjs.org'] } })
    expect(factory('container: { image: a }\n')).toMatchObject({ container: { image: 'a', allow: [] } })
  })

  test('a missing image is a problem, on the line of container when there is one', () => {
    expect(refused(`${MINIMAL}isolation: container\n`)).toEqual(['1 container.image'])
    expect(refused(`${MINIMAL}isolation: container\ncontainer:\n  allow: []\n`)).toEqual(['4 container.image'])
  })

  test('an unknown key is reported once and escaped, and does not hide the other problems', () => {
    const { problems } = parse(`${MINIMAL}container:\n  "a\\e[31m b": ${MARK}\n  image: "-"\n`)
    expect(at(problems)).toEqual(['4 container."a\\u001b[31m b"', '5 container.image'])
    expect(problems[0].message).toBe('is not a known key (known: image, allow)')
  })

  test('settings.json and factory.yaml give the same messages', () => {
    for (const data of [
      { isolation: 'x' },
      { isolation: 'container' },
      { container: 1 },
      { container: { image: '', allow: ['x', 'a.example.com', 1] } },
      { container: { image: 'a', allow: Array(MAX_ALLOW + 1).fill('a.example.com') } },
    ]) {
      const found = parse(JSON.stringify({ version: 1, name: 'x', ...data })).problems
      const { settings, problems } = parseRepoSettings(JSON.stringify(data))
      expect(settings.container).toBeUndefined()
      expect(problems.length).toBeGreaterThan(0)
      expect(found.map((p) => `${p.path} ${p.message}`)).toEqual(problems)
    }
  })
})

describe('AC7: version and name', () => {
  test('missing or not 1', () => {
    expect(refused('# a comment\nname: x\n')).toEqual(['1 version'])
    expect(refused('name: x\nversion: 2\n')).toEqual(['2 version'])
    expect(refused('name: x\nversion: "1"\n')).toEqual(['2 version'])
    expect(refused('\nversion: 1\n')).toEqual(['1 name'])
  })

  test('every problem is reported, in order of file and line', () => {
    const r = parse('budget: { perJobUsd: -1 }\nmerge: x\nextra: 1\nmerge: pr\n', {
      'ux-reviewer': '---\nmodel: x\nfoo: 1\n---\n',
      Bad: 'x',
    })
    expect(r.problems.map((p) => `${p.file} ${p.line} ${p.path}`)).toEqual([
      'factory/factory.yaml 1 version',
      'factory/factory.yaml 1 name',
      'factory/factory.yaml 1 budget.perJobUsd',
      'factory/factory.yaml 2 merge',
      'factory/factory.yaml 3 extra',
      'factory/factory.yaml 4 merge',
      'factory/workers/Bad 1 ',
      'factory/workers/ux-reviewer/worker.md 2 model',
      'factory/workers/ux-reviewer/worker.md 3 foo',
    ])
  })

  test('the formatter', () => {
    const [p] = parse(`${MINIMAL}merge: x\n`).problems
    expect(formatProblem(p)).toBe('factory/factory.yaml:3: merge must be "local" or "pr"')
    expect(formatProblem({ file: 'f', line: 1, path: '', message: 'is empty' })).toBe('f:1: is empty')
  })
})

describe('AC8: text that is not one plain mapping', () => {
  test('empty, a list, a scalar, broken YAML and two documents', () => {
    expect(refused('')).toEqual(['1 '])
    expect(refused('# only a comment\n')).toEqual(['1 '])
    expect(refused('- a\n- b\n')).toEqual(['1 '])
    expect(refused('hello\n')).toEqual(['1 '])
    expect(refused(`${MINIMAL}checks: [a\n`).length).toBeGreaterThan(0)
    expect(refused(`${MINIMAL}---\n${MINIMAL}`)).toEqual(['3 '])
  })

  test('an anchor, an alias and a tag', () => {
    const r = parse('version: 1\nname: &n x\nbaseBranch: *n\nmerge: !!str pr\npreview: !mine { port: 1 }\n')
    expect(r.factory).toBeUndefined()
    const found = r.problems.map((p) => `${p.line} ${p.path} ${/(anchor|alias|tag),/.exec(p.message)?.[1]}`)
    expect(found).toContain('2 name anchor')
    expect(found).toContain('3 baseBranch alias')
    expect(found).toContain('4 merge tag')
    expect(found).toContain('5 preview tag')
  })

  test('an alias bomb is refused without being expanded', () => {
    const levels = Array.from({ length: 30 }, (_, i) => `k${i + 1}: &k${i + 1} [${Array(9).fill(`*k${i}`).join(', ')}]`)
    const started = performance.now()
    expect(refused(`k0: &k0 x\n${levels.join('\n')}\n`).length).toBeGreaterThan(30)
    expect(performance.now() - started).toBeLessThan(2000)
  })

  test('very deep nesting never throws', () => {
    const blocks = Array.from({ length: 300 }, (_, i) => `${' '.repeat(i)}a:`).join('\n')
    for (const text of [
      `${MINIMAL}a: ${'['.repeat(60)}${']'.repeat(60)}\n`,
      `${MINIMAL}a: ${'['.repeat(20_000)}${']'.repeat(20_000)}\n`,
      `${MINIMAL}a: ${'{a: '.repeat(5000)}\n`,
      '['.repeat(20_000),
      '- '.repeat(5000),
      blocks,
    ]) {
      refused(text)
      refusedWorker('builder', `---\n${text}\n---\n`)
    }
  })
})

describe('AC9: workers', () => {
  const WORKER = 'factory/workers/builder/worker.md'

  test('a bad folder name and a folder without worker.md', () => {
    for (const name of ['Builder', '-x', 'a_b', 'a b', '__proto__'])
      expect(refusedWorker(name, 'x')).toMatchObject([{ file: `factory/workers/${name}`, line: 1, path: '' }])
    expect(refusedWorker('builder', undefined)).toMatchObject([{ file: WORKER, line: 1, path: '' }])
  })

  test('frontmatter that is not closed or not a mapping', () => {
    expect(refusedWorker('builder', '---\nmodel: opus\n')).toMatchObject([{ file: WORKER, line: 1, path: '' }])
    expect(refusedWorker('builder', '---\n- a\n---\n')).toMatchObject([{ file: WORKER, line: 2, path: '' }])
  })

  test('command and timeoutMin', () => {
    expect(at(refusedWorker('approver', '---\ncommand: run\n---\n'))).toEqual(['2 command'])
    // A new worker is judged by its kind: an approver never runs a command, a reviewer may.
    expect(at(refusedWorker('custom', '---\nkind: approver\ncommand: run\n---\nDecide.'))).toEqual(['3 command'])
    expect(parse(MINIMAL, { custom: '---\nkind: reviewer\ncommand: run\n---\nReview.' }).problems).toEqual([])
    expect(at(refusedWorker('builder', '---\ncommand: run {jobTitle}\n---\n'))).toEqual(['2 command'])
    expect(at(refusedWorker('builder', '---\nmodel: opus\ntimeoutMin: 5\n---\n'))).toEqual(['3 timeoutMin'])
    expect(at(refusedWorker('builder', '---\ncommand: run\ntimeoutMin: 121\n---\n'))).toEqual(['3 timeoutMin'])
    expect(parse(MINIMAL, { builder: '---\ncommand: run\n---\n' }).factory?.workers).toEqual({
      builder: { kind: 'builder', command: 'run', timeoutMin: 30 },
    })
  })

  test('what may be left out, and CRLF', () => {
    const worker = (text: string) => {
      const r = parse(MINIMAL, { builder: text })
      expect(r.problems).toEqual([])
      return r.factory?.workers.builder
    }
    const kind = 'builder'
    expect(worker('Build it.\n---\nNot frontmatter.\n')).toEqual({ kind, prompt: 'Build it.\n---\nNot frontmatter.' })
    expect(worker('---\nmodel: opus\n---')).toEqual({ kind, model: 'opus' })
    expect(worker('---\n---\nBuild.')).toEqual({ kind, prompt: 'Build.' })
    expect(worker('')).toEqual({ kind })
    expect(worker('﻿---\r\nmodel: opus\r\ndescription: Builds.\r\n---\r\nBuild.\r\n')).toEqual({
      kind,
      description: 'Builds.',
      model: 'opus',
      prompt: 'Build.',
    })
    expect(at(refusedWorker('builder', '---\r\nmodel: opus\r\nfoo: 1\r\n---\r\n'))).toEqual(['3 foo'])
  })

  test('a syntax error counts its line from the top of the file', () => {
    expect(at(refusedWorker('builder', '---\nmodel: opus\ndescription: "a" b\n---\n'))).toEqual(['3 '])
  })
})

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

// A temporary repo with these files.
function repo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'factory-file-'))
  dirs.push(dir)
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), text)
  }
  return dir
}

describe('AC11: loadFactory', () => {
  const files = { 'factory/factory.yaml': FULL, 'factory/workers/code-reviewer/worker.md': REVIEWER }

  test('reads a valid factory, and ignores plain files and dot folders in workers', () => {
    const dir = repo({ ...files, 'factory/workers/README.md': 'x', 'factory/workers/.cache/x': 'x' })
    expect(loadFactory(dir)).toEqual({ factory: FULL_FACTORY, problems: [] })
  })

  test('no factory.yaml, and no folder at all', () => {
    for (const dir of [repo({}), join(repo({}), 'nowhere')]) {
      const r = loadFactory(dir)
      expect(r.factory).toBeUndefined()
      expect(r.problems).toMatchObject([{ file: 'factory/factory.yaml', line: 1, path: '' }])
      expect(r.problems[0].message).toContain('does not exist')
    }
  })

  test('a folder without worker.md', () => {
    const dir = repo({ 'factory/factory.yaml': MINIMAL, 'factory/workers/builder/notes.md': 'x' })
    expect(loadFactory(dir).problems).toMatchObject([{ file: 'factory/workers/builder/worker.md', line: 1 }])
  })

  test('a folder in place of a file, and a file that cannot be read', () => {
    const folder = repo({ 'factory/factory.yaml/x': 'x' })
    expect(loadFactory(folder).problems).toMatchObject([{ file: 'factory/factory.yaml', message: 'is not a file' }])
    const dir = repo(files)
    chmodSync(join(dir, 'factory/factory.yaml'), 0)
    const r = loadFactory(dir)
    // Root reads every file, whatever its mode.
    if (process.getuid?.() !== 0) {
      expect(r.problems).toMatchObject([{ file: 'factory/factory.yaml', message: 'could not be read (EACCES)' }])
    }
  })

  test('symlinks are not followed', () => {
    const secret = `name: ${MARK}\nversion: 1\n`
    const outside = repo({ 'f.yaml': secret, 'workers/builder/worker.md': MARK })
    const links: [string, string, Record<string, string>][] = [
      ['factory/factory.yaml', 'f.yaml', { 'factory/x': '' }],
      ['factory/workers', 'workers', { 'factory/factory.yaml': MINIMAL }],
      [
        'factory/workers/builder',
        'workers/builder',
        { 'factory/factory.yaml': MINIMAL, 'factory/workers/README.md': '' },
      ],
      [
        'factory/workers/builder/worker.md',
        'workers/builder/worker.md',
        { 'factory/factory.yaml': MINIMAL, 'factory/workers/builder/x': '' },
      ],
    ]
    for (const [link, target, rest] of links) {
      const dir = repo(rest)
      symlinkSync(join(outside, target), join(dir, link))
      const r = loadFactory(dir)
      expect(r.factory).toBeUndefined()
      expect(r.problems).toMatchObject([{ file: link, line: 1, path: '' }])
      expect(r.problems[0].message).toContain('symbolic link')
      expect(JSON.stringify(r)).not.toContain(MARK)
    }
  })
})

describe('AC12 and AC13: layers', () => {
  test('imports', () => {
    expect(read('src/factoryfile.ts')).not.toMatch(/from ['"]vscode['"]/)
    for (const file of ['src/settings.ts', 'src/autonomy.ts']) {
      expect(read(file)).not.toMatch(/from ['"](yaml|node:[^'"]*)['"]/)
    }
  })

  test('the rules come from settings.ts', () => {
    const src = read('src/factoryfile.ts')
    for (const name of ['parseSettingsData(', 'checkExternalAgent(', 'parseChecks(', 'isValidModel('])
      expect(src).toContain(name)
    for (const rule of [
      "'local'",
      "'pr'",
      "'opencode'",
      '65535',
      'isValidGlob',
      'promptFile',
      "'sonnet'",
      "'worktree'",
      'Docker image',
      'isAllowEntry',
    ])
      expect(src).not.toContain(rule)
  })
})

describe('AC14: the JSON Schema knows the keys and limits of the module', () => {
  const schema = JSON.parse(read('../core/claude/skills/factory/factory.schema.json'))
  const { properties } = schema

  test('keys', () => {
    const keys = (o: { properties: object }) => Object.keys(o.properties).sort()
    expect(keys(schema)).toEqual([...FACTORY_KEYS].sort())
    expect(keys(properties.defaults)).toEqual([...DEFAULTS_KEYS].sort())
    expect(keys(properties.preview)).toEqual([...PREVIEW_KEYS].sort())
    expect(keys(properties.budget)).toEqual([...BUDGET_KEYS].sort())
    expect(keys(properties.container)).toEqual([...CONTAINER_KEYS].sort())
    expect([...WORKER_KEYS].sort()).toEqual(['command', 'description', 'kind', 'model', 'timeoutMin'])
  })

  test('strict at every level, with a description on every key', () => {
    expect(schema.$schema).toContain('draft-07')
    expect([...schema.required].sort()).toEqual(['name', 'version'])
    for (const mapping of [
      schema,
      properties.defaults,
      properties.preview,
      properties.budget,
      properties.container,
    ]) {
      expect(mapping.additionalProperties).toBe(false)
      for (const key of Object.values(mapping.properties) as { description?: string }[])
        expect(key.description).toBeTruthy()
    }
  })

  test('enums and limits are what the module accepts', () => {
    expect(properties.version.const).toBe(1)
    expect(properties.merge.enum).toEqual(['local', 'pr'])
    expect(properties.defaults.properties.harness.enum).toEqual(['claude', 'opencode'])
    expect(properties.alwaysEscalate.maxItems).toBe(MAX_GLOBS)
    expect(properties.alwaysEscalate.items.maxLength).toBe(MAX_GLOB_LENGTH)
    expect(properties.maxParallel.maximum).toBe(MAX_PARALLEL)
    expect(properties.backgroundWaitMin).toMatchObject({ type: 'integer', minimum: 0 })
    expect(properties.backgroundWaitMin.description).toBeTruthy()
    const ok = (line: string) => parse(`${MINIMAL}${line}\n`).problems.length === 0
    expect(ok('backgroundWaitMin: 0')).toBe(true)
    expect(ok('backgroundWaitMin: 120')).toBe(true)
    expect(ok('backgroundWaitMin: -1')).toBe(false)
    expect(ok('backgroundWaitMin: 1.5')).toBe(false)
    for (const merge of properties.merge.enum) expect(ok(`merge: ${merge}`)).toBe(true)
    for (const h of properties.defaults.properties.harness.enum) expect(ok(`defaults: { harness: ${h} }`)).toBe(true)
    const limits: [{ type: string; minimum: number; maximum: number }, (n: number) => string][] = [
      [properties.autonomy, (n) => `autonomy: ${n}`],
      [properties.maxParallel, (n) => `maxParallel: ${n}`],
      [properties.preview.properties.port, (n) => `preview: { port: ${n} }`],
    ]
    for (const [{ type, minimum, maximum }, line] of limits) {
      expect(type).toBe('integer')
      expect([minimum - 1, minimum, maximum, maximum + 1].map((n) => ok(line(n)))).toEqual([false, true, true, false])
    }
  })
})

test('AC14: the JSON Schema has the rules of isolation and container', () => {
  const schema = JSON.parse(read('../core/claude/skills/factory/factory.schema.json'))
  const { isolation, container } = schema.properties
  expect(isolation.enum).toEqual(['worktree', 'container'])
  for (const v of isolation.enum)
    expect(parse(`${MINIMAL}isolation: ${v}\ncontainer: { image: a }\n`).problems).toEqual([])
  expect(schema.if.properties.isolation.const).toBe('container')
  expect(schema.then.required).toEqual(['container'])
  expect(container.required).toEqual(['image'])
  expect(container.properties.image.pattern).toBe(IMAGE.source.replaceAll('\\/', '/'))
  const { maxItems, items } = container.properties.allow
  expect(maxItems).toBe(MAX_ALLOW)
  // The schema does not know the reserved names and IP addresses that the module refuses too.
  const host = new RegExp(items.pattern)
  const good = ['registry.npmjs.org', '*.example.com', 'A-b.Example.COM', `${'a'.repeat(63)}.example.com`]
  for (const entry of good) expect([entry, host.test(entry), isAllowEntry(entry)]).toEqual([entry, true, true])
  const bad = ['', 'localhost', '*', 'a.*.com', '-a.com', 'a-.com', 'a..com', 'a.com:443', 'https://a.com', 'a b.com']
  for (const entry of bad)
    expect([entry, host.test(entry), isAllowEntry(entry)]).toEqual([entry, false, false])
})

describe('AC18: the Problems panel', () => {
  test('nothing without a factory.yaml, else the problems of loadFactory', () => {
    expect(editorProblems(repo({ 'factory/workers/Bad/worker.md': 'x' }))).toEqual([])
    expect(editorProblems(repo({ 'factory/factory.yaml': MINIMAL }))).toEqual([])
    const dir = repo({ 'factory/factory.yaml': `${MINIMAL}foo: 1\n`, 'factory/workers/Bad/worker.md': 'x' })
    expect(editorProblems(dir)).toHaveLength(2)
    expect(editorProblems(dir)).toEqual(loadFactory(dir).problems)
  })

  test('a factory.yaml that is a broken symlink is a problem', () => {
    const dir = repo({ 'factory/x': '' })
    symlinkSync(join(dir, 'nowhere'), join(dir, 'factory/factory.yaml'))
    expect(editorProblems(dir)).toHaveLength(1)
  })
})

// Factory job 043-worker-files: kinds, new workers, `reviewers` and the notices.
describe('043: workers and reviewers', () => {
  const A11Y = '---\nkind: reviewer\n---\nCheck the accessibility.\n'
  const notices = (workers: Record<string, string>, yaml = MINIMAL) =>
    factoryDetails({ factoryText: yaml, workers: Object.entries(workers).map(([name, text]) => ({ name, text })) })
      .notices.map((n) => `${n.file} ${n.message}`)
  const FOUR = ['security-reviewer', 'ux-reviewer', 'ui-reviewer', 'code-reviewer']

  test('AC1: an added reviewer is valid without a notice, in the order of the list', () => {
    const r = parse(`${MINIMAL}reviewers: [security-reviewer, a11y]\n`, { a11y: A11Y })
    expect(r.problems).toEqual([])
    expect(r.factory?.reviewers).toEqual(['security-reviewer', 'a11y'])
    expect(r.factory?.workers.a11y).toEqual({ kind: 'reviewer', prompt: 'Check the accessibility.' })
    expect(notices({ a11y: A11Y }, `${MINIMAL}reviewers: [security-reviewer, a11y]\n`)).toEqual([])
  })

  test('AC2: a removed reviewer is not listed, and its file gets a notice', () => {
    const yaml = `${MINIMAL}reviewers: [security-reviewer, ui-reviewer, code-reviewer]\n`
    expect(parse(yaml).factory?.reviewers).toEqual(['security-reviewer', 'ui-reviewer', 'code-reviewer'])
    const ux = { 'ux-reviewer': '---\nmodel: haiku\n---\n' }
    expect(notices(ux, yaml)).toHaveLength(1)
    expect(notices(ux, yaml)[0]).toStartWith('factory/workers/ux-reviewer/worker.md ')
    expect(notices(ux)).toEqual([])
    expect(parse(MINIMAL).factory?.reviewers).toEqual(FOUR)
    // A new reviewer that nobody lists is a notice too, and a new worker of another kind.
    expect(notices({ a11y: A11Y })).toHaveLength(1)
    expect(notices({ poet: '---\nkind: estimator\n---\nEstimate.' })[0]).toContain('kind estimator')
  })

  test('AC3: a body replaces the prompt without a notice', () => {
    expect(notices({ builder: 'Build it my way.\n' })).toEqual([])
    expect(parse(MINIMAL, { builder: 'Build it my way.\n' }).factory?.workers.builder?.prompt).toBe('Build it my way.')
  })

  test('AC4: a model-only override has a model, no prompt and no notice', () => {
    const r = parse(MINIMAL, { builder: '---\nmodel: opus\n---\n' })
    expect(r.factory?.workers.builder).toEqual({ kind: 'builder', model: 'opus' })
    expect(notices({ builder: '---\nmodel: opus\n---\n' })).toEqual([])
  })

  test('AC5: a bad `reviewers` is a problem on its entry, and never shows the name', () => {
    const problems = (value: string, workers: Record<string, string> = {}) => {
      const r = parse(`${MINIMAL}reviewers: ${value}\n`, workers)
      expect(r.factory).toBeUndefined()
      for (const p of r.problems) expect(p.message).not.toContain('secretname')
      return at(r.problems)
    }
    expect(problems('[security-reviewer, secretname]')).toEqual(['3 reviewers[1]'])
    expect(problems('[builder]')).toEqual(['3 reviewers[0]'])
    expect(problems('[code-reviewer, code-reviewer]')).toEqual(['3 reviewers[1]'])
    expect(problems('[]')).toEqual(['3 reviewers'])
    expect(problems('code-reviewer')).toEqual(['3 reviewers'])
    expect(problems('[1]')).toEqual(['3 reviewers[0]'])
    expect(problems('[secretname]', { secretname: '---\nkind: approver\n---\nDecide.' })).toEqual(['3 reviewers[0]'])
    const both = parse(`${MINIMAL}reviewers: [code-reviewer]\nstages: []\n`)
    expect(at(both.problems)).toContain('3 reviewers')
    expect(parse(`${MINIMAL}stages: []\n`).problems.map((p) => p.path)).toEqual(['stages'])
    expect(both.problems.every((p) => p.file === 'factory/factory.yaml')).toBe(true)
  })

  test('AC6: kind, body, name and command rules', () => {
    const paths = (name: string, text: string) => at(refusedWorker(name, text))
    expect(paths('a11y', 'Check it.')).toEqual(['1 kind'])
    expect(paths('a11y', '---\nkind: reviewer\n---\n')).toEqual(['1 '])
    expect(paths('a11y', '---\nkind: critic\n---\nCheck it.')).toEqual(['2 kind'])
    expect(paths('human', '---\nkind: reviewer\n---\nCheck it.')).toEqual(['1 '])
    for (const name of ['tests', 'security', 'ux', 'ui', 'code', 'checks', 'test-guard', 'autonomy-guard', 'orchestrator'])
      expect(paths(name, '---\nkind: reviewer\n---\nCheck it.')).toEqual(['1 '])
    expect(paths('builder', '---\nkind: reviewer\n---\n')).toEqual(['2 kind'])
    expect(paths('code-reviewer', '---\nkind: builder\n---\n')).toEqual(['2 kind'])
    expect(refusedWorker('x'.repeat(101), 'Check it.')[0].message).toContain('100')
    expect(parse(MINIMAL, { builder: '---\nkind: builder\n---\n', 'x-reviewer': A11Y }).problems).toEqual([])
    // `command` by kind, for built-in and new names.
    for (const kind of ['triager', 'spec-writer', 'approver', 'planner']) {
      expect(paths(`${kind}`, `---\ncommand: run\n---\n`)).toEqual(['2 command'])
      expect(paths('new', `---\nkind: ${kind}\ncommand: run\n---\nDo it.`)).toEqual(['3 command'])
    }
    for (const kind of ['builder', 'estimator', 'reviewer'])
      expect(parse(MINIMAL, { new: `---\nkind: ${kind}\ncommand: run\n---\nDo it.` }).problems).toEqual([])
  })

  test('a worker called `constructor` is like any other', () => {
    const yaml = `${MINIMAL}reviewers: [constructor, code-reviewer]\n`
    const r = parse(yaml, { constructor: A11Y })
    expect(r.problems).toEqual([])
    expect(r.factory?.reviewers).toEqual(['constructor', 'code-reviewer'])
    // Without its folder it is not a worker, whatever the prototype says.
    expect(parse(yaml).factory).toBeUndefined()
    expect(Object.keys(r.factory?.workers ?? {})).toEqual(['constructor'])
  })

  test('`kind` is a worker key, and the schema lists `reviewers`', () => {
    expect(WORKER_KEYS).toContain('kind')
    expect(FACTORY_KEYS).toContain('reviewers')
    const schema = JSON.parse(read('../core/claude/skills/factory/factory.schema.json'))
    expect(schema.properties.reviewers.type).toBe('array')
    expect(schema.properties.reviewers.minItems).toBe(1)
  })

  test('050: approvers and notify are accepted in factory.yaml with the settings.json rules', () => {
    const r = parse(`${MINIMAL}approvers: [alice, "@bob", alice]\nnotify: { slackWebhookEnv: FACTORY_SLACK_WEBHOOK }\n`)
    expect(r.problems).toEqual([])
    const details = factoryDetails({
      factoryText: `${MINIMAL}approvers: [alice, "@bob", alice]\nnotify: { slackWebhookEnv: FACTORY_SLACK_WEBHOOK, extra: 1 }\n`,
      workers: [],
    })
    expect(details.problems).toEqual([])
    expect(details.settings.approvers).toEqual(['alice', 'bob'])
    expect(details.settings.notify).toEqual({ slackWebhookEnv: 'FACTORY_SLACK_WEBHOOK' })
    expect(refused(`${MINIMAL}approvers: alice\n`)).toEqual(['3 approvers'])
    expect(refused(`${MINIMAL}notify: secret\n`)).toEqual(['3 notify'])
    expect(refused(`${MINIMAL}notify: { slackWebhookEnv: 9BAD }\n`)).toEqual(['3 notify.slackWebhookEnv'])
    const schema = JSON.parse(read('../core/claude/skills/factory/factory.schema.json'))
    expect(schema.properties.approvers.type).toBe('array')
    expect(schema.properties.approvers.description).toBeTruthy()
    expect(schema.properties.approvers.items.pattern).toBe('^@?[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$')
    expect(schema.properties.notify.type).toBe('object')
    expect(schema.properties.notify.description).toBeTruthy()
    expect(schema.properties.notify.properties.slackWebhookEnv.description).toBeTruthy()
    expect(schema.properties.notify.properties.slackWebhookEnv.pattern).toBe('^[A-Za-z_][A-Za-z0-9_]*$')
    expect(schema.properties.notify.additionalProperties).toBe(false)
    expect(FACTORY_KEYS).toContain('approvers')
    expect(FACTORY_KEYS).toContain('notify')
  })
})


// Factory job 052-custom-stages: custom stages, gates and loops in factory.yaml.
describe('052: custom stages', () => {
  const STAGES = (body: string) => `${MINIMAL}stages:\n${body
    .split('\n')
    .map((l) => (l === '' ? l : `  ${l}`))
    .join('\n')}\n`
  const problemsOf = (body: string, workers: Record<string, string | undefined> = {}) =>
    parse(STAGES(body), workers).problems
  const paths = (body: string, workers: Record<string, string | undefined> = {}) =>
    problemsOf(body, workers).map((p) => `${p.line} ${p.path}`)
  const refusedText = (body: string, workers: Record<string, string | undefined> = {}) => {
    const r = parse(STAGES(body), workers)
    expect(r.factory).toBeUndefined()
    expect(r.problems.length).toBeGreaterThan(0)
    for (const p of r.problems) expect(p.file).toBe('factory/factory.yaml')
    return r.problems
  }

  test('AC-1: resolves stages in file order with defaults filled in and every stage worker in the plan', () => {
    const yaml = `${MINIMAL}defaults: { model: opus }
stages:
  build:
    worker: builder
    checks: true
    prompt: Build it well.
    next: review
  review:
    workers: [code-reviewer, a11y]
    gate: { when: the diff changes the public API }
    next:
      changes: build
      pass: land
`
    const a11y = '---\nkind: reviewer\n---\nCheck accessibility.\n'
    const r = parse(yaml, { a11y })
    expect(r.problems).toEqual([])
    expect(Object.keys(r.factory?.stages ?? {})).toEqual(['build', 'review'])
    expect(r.factory?.stages).toEqual({
      build: { worker: 'builder', checks: true, prompt: 'Build it well.', next: 'review' },
      review: {
        workers: ['code-reviewer', 'a11y'],
        gate: { when: 'the diff changes the public API', ask: DEFAULT_GATE_ASK },
        maxReworks: 2,
        next: { changes: 'build', pass: 'land' },
      },
    })
    const plan = planFromFactory(r.factory!)
    expect(plan.start).toBe('build')
    expect(plan.stages).toEqual(r.factory!.stages!)
    expect(plan.workers.builder).toEqual({ kind: 'builder', model: 'opus' })
    expect(plan.workers['code-reviewer']).toEqual({ kind: 'reviewer', model: 'opus' })
    expect(plan.workers.a11y).toEqual({ kind: 'reviewer', model: 'opus', prompt: 'Check accessibility.' })
    expect(plan.workers).not.toHaveProperty('triager')
  })

  test('a second stage keeps its own prompt, gate ask and maxReworks, and a plain next is accepted on any kind', () => {
    const body = `a:
    worker: builder
    maxReworks: 3
    next: b`
    // maxReworks is refused on a builder stage; the rest of the shape is valid.
    expect(problemsOf(body)[0]?.path).toBe('stages.a.maxReworks')
    const ok = `a:
    worker: spec-writer
    prompt: Write a short spec.
    next: b
b:
    workers: [security-reviewer, code-reviewer]
    maxReworks: 0
    next:
      pass: land
      changes: a`
    const r = parse(STAGES(ok))
    expect(r.problems).toEqual([])
    expect(r.factory!.stages!.b.maxReworks).toBe(0)
  })

  test('AC-3: stage shape errors name the file, line and key path and never echo the value', () => {
    const cases: [string, string, string][] = [
      ['unknown stage key', `build:\n    worker: builder\n    next: land\n    secretz: 1`, 'stages.build.secretz'],
      ['no next', `build:\n    worker: builder`, 'stages.build.next'],
      ['neither worker nor workers', `build:\n    next: land`, 'stages.build'],
      ['both worker and workers', `build:\n    worker: builder\n    workers: [builder]\n    next: land`, 'stages.build.workers'],
      ['empty workers', `review:\n    workers: []\n    next: { changes: land, pass: land }`, 'stages.review.workers'],
      ['duplicate workers', `review:\n    workers: [code-reviewer, code-reviewer]\n    next: { changes: land, pass: land }`, 'stages.review.workers[1]'],
      ['workers of different kinds', `mix:\n    workers: [builder, code-reviewer]\n    next: land`, 'stages.mix.workers'],
      ['non-boolean checks', `build:\n    worker: builder\n    checks: secretz\n    next: land`, 'stages.build.checks'],
      ['maxReworks too large', `review:\n    workers: [code-reviewer]\n    maxReworks: 11\n    next: { changes: land, pass: land }`, 'stages.review.maxReworks'],
      ['maxReworks not whole', `review:\n    workers: [code-reviewer]\n    maxReworks: 1.5\n    next: { changes: land, pass: land }`, 'stages.review.maxReworks'],
      ['maxReworks on a builder', `build:\n    worker: builder\n    maxReworks: 1\n    next: land`, 'stages.build.maxReworks'],
      ['maxReworks on a reviewer with a plain next', `review:\n    workers: [code-reviewer]\n    maxReworks: 1\n    next: land`, 'stages.review.maxReworks'],
      ['unknown gate key', `build:\n    worker: builder\n    gate: { when: ok, secretz: 1 }\n    next: land`, 'stages.build.gate.secretz'],
      ['bad gate type', `build:\n    worker: builder\n    gate: true\n    next: land`, 'stages.build.gate'],
      ['empty gate when', `build:\n    worker: builder\n    gate: { when: "  " }\n    next: land`, 'stages.build.gate.when'],
      ['empty gate ask', `build:\n    worker: builder\n    gate: { ask: 4 }\n    next: land`, 'stages.build.gate.ask'],
      ['bad prompt type', `build:\n    worker: builder\n    prompt: [secretz]\n    next: land`, 'stages.build.prompt'],
      ['empty prompt', `build:\n    worker: builder\n    prompt: "  "\n    next: land`, 'stages.build.prompt'],
      ['prompt file unknown key', `build:\n    worker: builder\n    prompt: { file: stages/a.md, secretz: 1 }\n    next: land`, 'stages.build.prompt.secretz'],
      ['prompt file missing file', `build:\n    worker: builder\n    prompt: {}\n    next: land`, 'stages.build.prompt.file'],
      ['workers not a list', `build:\n    workers: builder\n    next: land`, 'stages.build.workers'],
    ]
    for (const [what, body, path] of cases) {
      const found = refusedText(body)
      expect([what, found.some((p) => p.path === path)]).toEqual([what, true])
    }
    for (const body of [
      `build:\n    worker: secretz\n    next: land`,
      `build:\n    worker: builder\n    checks: secretz\n    next: land`,
      `build:\n    worker: builder\n    prompt: [secretz]\n    next: land`,
    ])
      expect(JSON.stringify(refusedText(body))).not.toContain('secretz')
    expect(MAX_STAGE_REWORKS).toBe(10)
  })

  test('AC-4: unknown next targets and stages with reviewers are problems', () => {
    expect(paths(`build:\n    worker: builder\n    next: nope`)).toContain('6 stages.build.next')
    const map = paths(`review:\n    workers: [code-reviewer]\n    next: { changes: nope, pass: land }`)
    expect(map).toContain('6 stages.review.next.changes')
    const both = parse(`${MINIMAL}reviewers: [code-reviewer]\nstages:\n  build:\n    worker: builder\n    next: land\n`)
    expect(at(both.problems)).toContain('3 reviewers')
    expect(both.factory).toBeUndefined()
  })

  test('AC-5: an unknown or invalid stage worker is a problem on its stage key', () => {
    const [p] = refusedText(`build:\n    worker: nobody\n    next: land`)
    expect(p).toMatchObject({ line: 5, path: 'stages.build.worker' })
    const [q] = refusedText(`review:\n    workers: [nobody]\n    next: land`)
    expect(q).toMatchObject({ line: 5, path: 'stages.review.workers[0]' })
    const badKind = parse(STAGES(`build:\n    worker: a11y\n    next: land`), { a11y: 'Check it.' })
    expect(badKind.factory).toBeUndefined()
    expect(badKind.problems.some((x) => x.path === 'stages.build.worker')).toBe(true)
    const good = parse(STAGES(`build:\n    worker: a11y\n    next: land`), { a11y: '---\nkind: reviewer\n---\nCheck.\n' })
    expect(good.problems).toEqual([])
  })

  test('AC-6: verdict maps need exactly the verdicts of the stage kind', () => {
    const missing = paths(`review:\n    workers: [code-reviewer]\n    next: { pass: land }`)
    expect(missing).toContain('6 stages.review.next.changes')
    const extra = paths(`review:\n    workers: [code-reviewer]\n    next: { changes: land, pass: land, extra: land }`)
    expect(extra).toContain('6 stages.review.next.extra')
    const approverExtra = paths(`approve:\n    worker: approver\n    next: { approve: land, escalate: human, pass: land }`)
    expect(approverExtra).toContain('6 stages.approve.next.pass')
    const wrongKind = paths(`build:\n    worker: builder\n    next: { pass: land, changes: land }`)
    expect(wrongKind).toContain('6 stages.build.next')
  })

  test('AC-7: unreachable stages, loops without an end and bounded changes loops', () => {
    const unreachable = paths(
      `build:\n    worker: builder\n    next: land\nspare:\n    worker: builder\n    next: land`,
    )
    expect(unreachable).toContain('7 stages.spare')
    const cycle = refusedText(
      `a:\n    worker: builder\n    next: b\nb:\n    worker: builder\n    next: a`,
    )
    expect(cycle.some((p) => p.message.includes('for ever'))).toBe(true)
    const passCycle = refusedText(
      `build:\n    worker: builder\n    next: review\nreview:\n    workers: [code-reviewer]\n    next: { changes: build, pass: review }`,
    )
    expect(passCycle.some((p) => p.message.includes('for ever'))).toBe(true)
    const bounded = parse(
      STAGES(`build:\n    worker: builder\n    next: review\nreview:\n    workers: [code-reviewer]\n    maxReworks: 2\n    next: { changes: build, pass: land }`),
    )
    expect(bounded.problems).toEqual([])
  })

  test('AC-8: reserved and invalid stage names are problems', () => {
    for (const name of ['land', 'human', 'new', 'orchestrator', 'test-guard', 'autonomy-guard', 'checks', 'security']) {
      const [p] = refusedText(`${name}:\n    worker: builder\n    next: land`)
      expect([name, p.line, p.path, p.message.includes('keeps for something else')]).toEqual([
        name,
        4,
        `stages.${name}`,
        true,
      ])
    }
    for (const name of ['Bad', '-x', 'a_b']) {
      const [p] = refusedText(`${name}:\n    worker: builder\n    next: land`)
      expect([name, p.path, p.message.includes('not a valid stage name')]).toEqual([name, `stages.${name}`, true])
    }
  })

  test('AC-9: a prompt file resolves inside factory/ and symlinks and escapes are refused', () => {
    const yaml = `${MINIMAL}stages:\n  build:\n    worker: builder\n    prompt: { file: stages/build.md }\n    next: land\n`
    const dir = repo({
      'factory/factory.yaml': yaml,
      'factory/stages/build.md': 'Build the change carefully.\n',
    })
    const loaded = loadFactory(dir)
    expect(loaded.problems).toEqual([])
    expect(loaded.factory?.stages?.build.prompt).toBe('Build the change carefully.')
    expect(planFromFactory(loaded.factory!).stages.build.prompt).toBe('Build the change carefully.')

    const missing = loadFactory(repo({ 'factory/factory.yaml': yaml }))
    expect(missing.factory).toBeUndefined()
    expect(missing.problems).toMatchObject([{ file: 'factory/factory.yaml', path: 'stages.build.prompt.file' }])

    for (const bad of ['/etc/passwd', '../secret.md', 'stages/../../secret.md', 'C:/secret.md', 'stages\\x.md']) {
      const r = loadFactory(
        repo({
          'factory/factory.yaml': `${MINIMAL}stages:\n  build:\n    worker: builder\n    prompt: { file: ${JSON.stringify(bad)} }\n    next: land\n`,
        }),
      )
      expect(r.factory).toBeUndefined()
      expect(r.problems.some((p) => p.path === 'stages.build.prompt.file')).toBe(true)
    }

    // A symlink file and a symlink folder on the path are refused without echoing the path or target.
    const outside = repo({ 'secret.md': 'MARKERsecret' })
    const linkFile = repo({ 'factory/factory.yaml': yaml })
    mkdirSync(join(linkFile, 'factory/stages'), { recursive: true })
    symlinkSync(join(outside, 'secret.md'), join(linkFile, 'factory/stages/build.md'))
    const lf = loadFactory(linkFile)
    expect(lf.factory).toBeUndefined()
    expect(lf.problems.some((p) => p.message.includes('symbolic link'))).toBe(true)
    expect(JSON.stringify(lf)).not.toContain('MARKERsecret')

    const linkFolder = repo({ 'factory/factory.yaml': yaml })
    symlinkSync(outside, join(linkFolder, 'factory/stages'))
    const lfolder = loadFactory(linkFolder)
    expect(lfolder.factory).toBeUndefined()
    expect(lfolder.problems.some((p) => p.message.includes('symbolic link'))).toBe(true)
    expect(JSON.stringify(lfolder)).not.toContain('MARKERsecret')
  })

  test('AC-16: the stage schema lists exactly the stage and gate keys and no key disables checks or guards', () => {
    const schema = JSON.parse(read('../core/claude/skills/factory/factory.schema.json'))
    expect(Object.keys(schema.properties.stages.additionalProperties.properties).sort()).toEqual([...STAGE_KEYS].sort())
    expect(schema.properties.stages.additionalProperties.additionalProperties).toBe(false)
    const gate = schema.properties.stages.additionalProperties.properties.gate
    expect(Object.keys(gate.properties).sort()).toEqual([...GATE_KEYS].sort())
    expect(gate.additionalProperties).toBe(false)
    expect(Object.keys(schema.properties.stages.additionalProperties.properties.prompt.oneOf[1].properties).sort()).toEqual([
      ...PROMPT_FILE_KEYS,
    ])
    for (const key of Object.keys(schema.properties.stages.additionalProperties.properties))
      expect(STAGE_KEYS as readonly string[]).toContain(key)
    expect(schema.properties.stages.additionalProperties.properties.maxReworks.maximum).toBe(MAX_STAGE_REWORKS)
    expect(schema.properties.stages.additionalProperties.properties.gate.properties.ask.description).toContain('Approve this stage?')
  })
})

describe('054 AC-1 and AC-2: the station stage key', () => {
  const STAGES = (body: string) => `${MINIMAL}stages:\n${body
    .split('\n')
    .map((l) => (l === '' ? l : `  ${l}`))
    .join('\n')}\n`

  test('station is accepted, kept in the resolved factory and into the plan', () => {
    const ok = parse(
      STAGES(`build:
    worker: builder
    station: review
    next: land`),
    )
    expect(ok.problems).toEqual([])
    expect(ok.factory?.stages?.build.station).toBe('review')
    const planned = planFromFactory(ok.factory!)
    expect(planned.stages.build.station).toBe('review')
  })

  test('an invalid station or unknown stage key names the key path and line, never the value', () => {
    const bad = parse(
      STAGES(`build:
    worker: builder
    station: hiddenvalue
    next: land`),
    )
    expect(bad.factory).toBeUndefined()
    expect(bad.problems).toMatchObject([{ file: 'factory/factory.yaml', line: 6, path: 'stages.build.station' }])
    expect(bad.problems[0]!.message).toContain('spec, build, review, approve')
    expect(JSON.stringify(bad.problems)).not.toContain('hiddenvalue')
    const unknown = parse(
      STAGES(`build:
    worker: builder
    next: land
    secretz: 1`),
    )
    expect(unknown.problems[0]).toMatchObject({ path: 'stages.build.secretz' })
  })

  test('the schema lists station with its four-value enum', () => {
    expect(STAGE_KEYS).toContain('station')
    for (const file of ['../core/claude/skills/factory/factory.schema.json', '../core/opencode/skills/factory/factory.schema.json']) {
      const schema = JSON.parse(read(file))
      const stage = schema.properties.stages.additionalProperties.properties
      expect(Object.keys(stage).sort()).toEqual([...STAGE_KEYS].sort())
      expect(stage.station.enum).toEqual(['spec', 'build', 'review', 'approve'])
      expect(stage.station.description).toContain('Left out')
    }
  })
})

describe('053: the verifier worker kind', () => {
  test('a built-in verifier worker.md allows kind, model and command; reviewers rejects verifier', () => {
    const ok = parseFactory({
      factoryText: 'version: 1\nname: x\n',
      workers: [{ name: 'verifier', text: '---\nkind: verifier\nmodel: opus\ncommand: codex {promptFile}\n---\n' }],
    })
    expect(ok.problems).toEqual([])
    expect(ok.factory?.workers.verifier).toMatchObject({ kind: 'verifier', model: 'opus', command: 'codex {promptFile}' })
    const bad = parseFactory({ factoryText: 'version: 1\nname: x\nreviewers: [verifier]\n', workers: [] })
    expect(bad.factory).toBeUndefined()
    expect(bad.problems.map((p) => p.message).join('\n')).toContain('not a reviewer')
  })
})

describe('060: the retro worker kind', () => {
  test('a built-in retro worker.md allows kind, model and command; reviewers rejects retro', () => {
    const ok = factoryDetails({
      factoryText: 'version: 1\nname: x\n',
      workers: [{ name: 'retro', text: '---\nkind: retro\nmodel: haiku\ncommand: codex {promptFile}\n---\n' }],
    })
    expect(ok.problems).toEqual([])
    expect(ok.factory?.workers.retro).toMatchObject({ kind: 'retro', model: 'haiku', command: 'codex {promptFile}' })
    expect(ok.settings.models?.retro).toBe('haiku')
    expect(ok.settings.agents?.retro).toEqual({ command: 'codex {promptFile}', timeoutMin: 30 })
    const bad = parseFactory({ factoryText: 'version: 1\nname: x\nreviewers: [retro]\n', workers: [] })
    expect(bad.factory).toBeUndefined()
    expect(bad.problems.map((p) => p.message).join('\n')).toContain('not a reviewer')
  })
})


describe('061: the scorer worker kind and bad scorer files', () => {
  test('a built-in scorer worker.md allows kind, model and command; reviewers rejects scorer', () => {
    const ok = factoryDetails({
      factoryText: 'version: 1\nname: x\n',
      workers: [{ name: 'scorer', text: '---\nkind: scorer\nmodel: haiku\ncommand: codex {promptFile}\n---\n' }],
    })
    expect(ok.problems).toEqual([])
    expect(ok.factory?.workers.scorer).toMatchObject({ kind: 'scorer', model: 'haiku', command: 'codex {promptFile}' })
    expect(ok.settings.models?.scorer).toBe('haiku')
    expect(ok.settings.agents?.scorer).toEqual({ command: 'codex {promptFile}', timeoutMin: 30 })
    const bad = parseFactory({ factoryText: 'version: 1\nname: x\nreviewers: [scorer]\n', workers: [] })
    expect(bad.factory).toBeUndefined()
    expect(bad.problems.map((p) => p.message).join('\n')).toContain('not a reviewer')
  })

  test('a bad scorer folder never blocks factory validation or a run', () => {
    const root = mkdtempSync(join(tmpdir(), 'factory-bad-scorer-'))
    try {
      mkdirSync(join(root, 'factory/workers'), { recursive: true })
      mkdirSync(join(root, 'factory/scorers/bad'), { recursive: true })
      writeFileSync(join(root, 'factory/factory.yaml'), 'version: 1\nname: x\n')
      writeFileSync(join(root, 'factory/scorers/bad/scorer.md'), '---\nname: not-matching\n---\n')
      const result = loadFactory(root)
      expect(result.problems).toEqual([])
      expect(result.factory?.name).toBe('x')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
