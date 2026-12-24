// Factory job 042-run-from-factory-yaml: what the Models form and the Autopilot popover write into factory.yaml and the
// worker files.
import { afterAll, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { factoryDetails, parseFactory, readFactorySources, type FactorySources } from '../src/factoryfile'
import {
  saveFiles,
  writeFactoryAutopilot,
  writeFactoryForm,
  writeFactoryRoleModel,
  writeFactorySettings,
  type FactoryWrite,
  type WorkerChange,
} from '../src/factorywriter'

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})
function repo(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'factory-writer-'))
  dirs.push(dir)
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), text)
  }
  return dir
}

const sources = (factoryText: string, workers: Record<string, string> = {}): FactorySources => ({
  factoryText,
  workers: Object.entries(workers).map(([name, text]) => ({ name, text })),
  problems: [],
})
const files = (r: FactoryWrite) => {
  if ('error' in r) throw new Error(r.error)
  return Object.fromEntries(r.files.map((f) => [f.file, f.text]))
}
const YAML = 'factory/factory.yaml'
const worker = (role: string) => `factory/workers/${role}/worker.md`

// The new factory.yaml after a save of the form with only the autonomy section changed.
function saved(text: string, autonomy: number, alwaysEscalate: string[]): string {
  const out = files(writeFactoryForm(sources(text), { models: {}, autonomy, alwaysEscalate }))
  expect(Object.keys(out)).toEqual([YAML])
  return out[YAML]
}

const COMMENTED = `# The factory of this repo.
version: 1   # the format
name: 'store front'

checks:
  - npm ci
  - "npm test"  # fast ones first

# Ask before merging.
autonomy: 2 # raised later
alwaysEscalate:   # people only
  # the login
  - src/auth/**   # ask Ana
  - 'migrations/'
  # generated
  - "*.lock" # noisy

merge: pr
# the end
`

describe('AC8: the autonomy section in factory.yaml', () => {
  test('only the lines of the changed keys change, and kept globs keep their comments', () => {
    expect(saved(COMMENTED, 4, ['src/auth/**', '*.lock', 'db/**'])).toBe(
      COMMENTED.replace('autonomy: 2 #', 'autonomy: 4 #')
        .replace("  - 'migrations/'\n", '')
        .replace('# noisy\n', '# noisy\n  - "db/**"\n'),
    )
    expect(saved(COMMENTED, 1, ['src/auth/**', 'migrations/', '*.lock'])).toBe(
      COMMENTED.replace('autonomy: 2 #', 'autonomy: 1 #'),
    )
  })

  test('a new order moves the entries with the comments above and beside them', () => {
    expect(saved(COMMENTED, 2, ['*.lock', 'new/', 'src/auth/**'])).toBe(
      COMMENTED.replace(
        /  - src\/auth[\s\S]*noisy\n/,
        '  # generated\n  - "*.lock" # noisy\n  - "new/"\n  - src/auth/**   # ask Ana\n',
      ),
    )
  })

  test('with CRLF line endings and a BOM', () => {
    const windows = (s: string) => `﻿${s.replace(/\n/g, '\r\n')}`
    const want = COMMENTED.replace('autonomy: 2 #', 'autonomy: 5 #').replace('# noisy\n', '# noisy\n  - "db/**"\n')
    expect(saved(windows(COMMENTED), 5, ['src/auth/**', 'migrations/', '*.lock', 'db/**'])).toBe(windows(want))
  })

  test('an emptied list becomes [] and its key stays', () => {
    const out = saved(COMMENTED, 2, [])
    expect(out).toContain('alwaysEscalate: []   # people only\n  # the login\n  # generated\n\nmerge: pr\n# the end\n')
    expect(saved(out, 2, ['a/'])).toBe(out.replace('[]', '["a/"]'))
  })

  test('absent keys: the default adds nothing, other values go after the last key', () => {
    const text = 'version: 1\nname: a\nchecks:\n  - npm test # all\n\n# the end\n'
    expect(files(writeFactoryForm(sources(text), { models: {}, autonomy: 3, alwaysEscalate: [] }))).toEqual({})
    const out = saved(text, 4, ['a/**'])
    expect(out.startsWith('version: 1\nname: a\nchecks:\n  - npm test # all\n')).toBe(true)
    expect(out).toContain('autonomy: 4\n')
    expect(out).toContain('alwaysEscalate:\n  - "a/**"\n')
    expect(out).toEndWith('# the end\n')
    // Without a line break at the end of the file.
    expect(saved('version: 1\nname: a', 4, [])).toBe('version: 1\nname: a\nautonomy: 4\n')
    expect(saved('version: 1\nname: a\nalwaysEscalate:\n- a', 3, ['a', 'b'])).toBe(
      'version: 1\nname: a\nalwaysEscalate:\n- a\n- "b"',
    )
  })

  test('a list in brackets keeps its quotes and comments', () => {
    const text = (list: string) => `version: 1\nname: a\nalwaysEscalate: ${list} # why\nmerge: pr\n`
    expect(saved(text("[ 'a/' , b/ ]"), 3, ["a/", 'c/'])).toBe(text(`['a/', "c/"]`))
    const out = saved(text('[\n    a/, # first\n    # about b\n    b/,\n  ]'), 3, ['a/', 'b/', 'c/'])
    expect(out).toContain('a/, # first\n')
    expect(out).toContain('# about b\n  b/,\n  "c/",\n]')
    expect(out).toEndWith(' # why\nmerge: pr\n')
  })

  test('a JSON-style file keeps its key order, values and comments', () => {
    const json = '{\n  "name": "a",\n  "version": 1, # one\n  "alwaysEscalate": ["a/", "b/"],\n  "checks": ["npm test"]\n}\n'
    const out = saved(json, 4, ['b/', 'c/'])
    expect(out).toContain('# one')
    const plain = JSON.parse(out.replace(/ *# one/, ''))
    expect(Object.keys(plain)).toEqual(['name', 'version', 'alwaysEscalate', 'checks', 'autonomy'])
    expect(plain).toEqual({ name: 'a', version: 1, alwaysEscalate: ['b/', 'c/'], checks: ['npm test'], autonomy: 4 })
    const onlyJson = '{"version": 1, "name": "a"}'
    expect(JSON.parse(saved(onlyJson, 2, ['*.md']))).toEqual({ version: 1, name: 'a', autonomy: 2, alwaysEscalate: ['*.md'] })
  })
})

describe('the popover', () => {
  test('writes the picked level, the default too, and nothing when it is there already', () => {
    const text = 'version: 1\nname: a\n'
    expect(files(writeFactoryAutopilot(sources(text), 'every-stage'))).toEqual({ [YAML]: `${text}autonomy: 1\n` })
    const standard = files(writeFactoryAutopilot(sources(text), 'before-merge'))[YAML]
    expect(standard).toBe(`${text}autonomy: 3\n`)
    expect(files(writeFactoryAutopilot(sources(standard), 'before-merge'))).toEqual({})
    expect(writeFactoryAutopilot(sources(text), 'always')).toHaveProperty('error')
  })
})

describe('AC9: a role model in worker.md', () => {
  const TEXT = 'version: 1\nname: a\n'
  const set = (model: string, text?: string) => {
    const out = files(writeFactoryRoleModel(sources(TEXT, text === undefined ? {} : { builder: text }), 'builder', model))
    expect(Object.keys(out)).toEqual([worker('builder')])
    return out[worker('builder')]
  }

  test('creates, adds and changes', () => {
    expect(set('opus')).toBe('---\nmodel: opus\n---\n')
    expect(set('opus', '# Build\n\n---\nit\n')).toBe('---\nmodel: opus\n---\n# Build\n\n---\nit\n')
    expect(set('opus', '﻿Build\r\n')).toBe('﻿---\r\nmodel: opus\r\n---\r\nBuild\r\n')
    expect(set('opus', '---\n---\nBuild')).toBe('---\nmodel: opus\n---\nBuild')
    expect(set('opus', '---\n# only a comment\n---\n')).toBe('---\n# only a comment\nmodel: opus\n---\n')
    const full = '---\n# who\ndescription: Builds # it\nmodel: "haiku" # cheap\ntimeoutMin: 5\ncommand: \'codex {promptFile}\'\n---\nBody\n'
    expect(set('claude-opus-5', full)).toBe(full.replace('haiku', 'claude-opus-5'))
    const without = '---\ndescription: Builds # it\n\n# the end\n---\r\nBody  \r\n'
    const added = set('opus', without)
    expect(added).toContain('description: Builds # it\n')
    expect(added).toEndWith('---\r\nBody  \r\n')
    expect(added.replace('model: opus\n', '').replace('model: opus\r\n', '')).toBe(without)
    expect(set('opus', '---\n{ "description": "x" }\n---\nBody\n')).toBe(
      '---\n{ "description": "x", "model": "opus" }\n---\nBody\n',
    )
  })

  test('clears only the model', () => {
    const full = '---\n# who\ndescription: Builds\n# which\nmodel: opus # cheap\ncommand: x\n---\nBody\n'
    expect(set('', full)).toBe(full.replace('model: opus # cheap\n', ''))
    expect(set('', '---\nmodel: opus\n---\n')).toBe('---\n---\n')
    expect(set('', '---\n{ model: opus, description: x }\n---\nBody\n')).toBe('---\n{ description: x }\n---\nBody\n')
  })

  test('the form writes only the roles that changed, and defaults.model is never copied', () => {
    const text = 'version: 1\nname: a\ndefaults: { model: opus }\n'
    const workers = { builder: 'Build\n', triager: '---\nmodel: haiku\n---\n', approver: '---\nmodel: sonnet\n---\n' }
    const form = (models: Record<string, string>) =>
      files(writeFactoryForm(sources(text, workers), { models, autonomy: 3, alwaysEscalate: [] }))
    expect(form({ triager: 'haiku', approver: 'sonnet' })).toEqual({})
    // A worker that the message leaves out keeps its model, so a hidden row loses nothing.
    expect(form({ triager: 'fable', planner: 'opus' })).toEqual({
      [worker('planner')]: '---\nmodel: opus\n---\n',
      [worker('triager')]: '---\nmodel: fable\n---\n',
    })
    // The form sends a value for every row: an empty one removes the model.
    expect(form({ triager: 'haiku', approver: '' })).toEqual({ [worker('approver')]: '---\n---\n' })
  })
})

describe('AC10: refused saves', () => {
  const OK = 'version: 1\nname: a\n'
  test('bad values', () => {
    const form = (v: object) =>
      writeFactoryForm(sources(OK), { models: {}, autonomy: 3, alwaysEscalate: [], ...v }) as { error: string }
    expect(form({ autonomy: 9 }).error).toContain('autonomy must be')
    expect(form({ alwaysEscalate: ['ok/', '/etc'] }).error).toBe('alwaysEscalate[1] is not a valid path glob')
    expect(form({ models: { builder: 'opsu' } }).error).toStartWith('models.builder must be')
    expect(writeFactoryRoleModel(sources(OK), '../x', 'opus')).toEqual({ error: 'models: not a factory role' })
    expect(writeFactoryRoleModel(sources(OK), 'builder', 7)).toHaveProperty('error')
  })

  test('an invalid factory names its first problem and no value', () => {
    for (const r of [
      writeFactoryAutopilot(sources(`${OK}mrege: secretvalue\n`), 'when-green'),
      writeFactoryRoleModel(sources(`${OK}mrege: secretvalue\n`), 'builder', 'opus'),
    ]) {
      expect((r as { error: string }).error).toStartWith('factory/factory.yaml:3: mrege ')
      expect((r as { error: string }).error).not.toContain('secretvalue')
    }
    const bad = writeFactoryRoleModel(sources(OK, { builder: '---\nfoo: 1\n---\n' }), 'builder', 'opus')
    expect((bad as { error: string }).error).toStartWith('factory/workers/builder/worker.md:2: foo ')
  })

  test('what is written is always a valid factory', () => {
    const r = files(writeFactoryForm(sources(COMMENTED), { models: { builder: 'opus' }, autonomy: 1, alwaysEscalate: ['{a,b}/#x'] }))
    const parsed = parseFactory({
      factoryText: r[YAML],
      workers: [{ name: 'builder', text: r[worker('builder')] }],
    })
    expect(parsed.problems).toEqual([])
    expect(parsed.factory?.alwaysEscalate).toEqual(['{a,b}/#x'])
  })
})

describe('052: saves on a repo with a custom stage prompt file', () => {
  const STAGES = `version: 1
name: storefront
stages:
  build:
    worker: builder
    prompt:
      file: stages/build.md
    checks: true
    next: review
  review:
    worker: code-reviewer
    next:
      changes: build
      pass: land
`

  test('the prompt reader stays attached when the edited factory is read back', () => {
    const dir = repo({ [YAML]: STAGES, 'factory/stages/build.md': 'Build carefully.\n' })
    const loaded = readFactorySources(dir)
    expect(parseFactory(loaded).problems).toEqual([])
    expect(loaded.problems).toEqual([])
    expect(files(writeFactoryAutopilot(loaded, 'before-merge'))[YAML]).toContain('autonomy: 3\n')
    const role = files(writeFactoryRoleModel(readFactorySources(dir), 'builder', 'opus'))
    expect(Object.keys(role)).toEqual([worker('builder')])
    const form = files(
      writeFactoryForm(readFactorySources(dir), {
        models: { builder: 'opus' },
        autonomy: 4,
        alwaysEscalate: ['src/auth/**'],
      }),
    )
    expect(form[YAML]).toContain('autonomy: 4\n')
    expect(form[worker('builder')]).toBe('---\nmodel: opus\n---\n')
  })
})

describe('saveFiles', () => {
  test('creates the folders and writes every file', () => {
    const dir = repo({ [YAML]: 'old' })
    expect(saveFiles(dir, [{ file: YAML, text: 'new' }, { file: worker('builder'), text: 'x' }])).toBeUndefined()
    expect(readFileSync(join(dir, YAML), 'utf8')).toBe('new')
    expect(readFileSync(join(dir, worker('builder')), 'utf8')).toBe('x')
  })

  test.skipIf(process.getuid?.() === 0)('puts everything back when a later file fails, and names that file', () => {
    const dir = repo({ [YAML]: 'old', [worker('triager')]: 'locked' })
    chmodSync(join(dir, worker('triager')), 0o444)
    const error = saveFiles(dir, [
      { file: YAML, text: 'new' },
      { file: worker('builder'), text: 'x' },
      { file: worker('triager'), text: 'y' },
    ])
    expect(error).toBe(`${worker('triager')} could not be written (EACCES). Nothing was saved.`)
    expect(readFileSync(join(dir, YAML), 'utf8')).toBe('old')
    expect(readFileSync(join(dir, worker('triager')), 'utf8')).toBe('locked')
    expect(existsSync(join(dir, 'factory/workers/builder'))).toBe(false)
  })

  test('follows no link, and with onlyNew never replaces a file', () => {
    const outside = repo({ 'x.md': 'theirs' })
    const dir = repo({ [YAML]: 'old' })
    symlinkSync(outside, join(dir, 'factory/workers'))
    expect(saveFiles(dir, [{ file: worker('builder'), text: 'x' }])).toContain('could not be written')
    expect(existsSync(join(outside, 'builder'))).toBe(false)
    const other = repo({ 'factory/workers/builder/x': '' })
    symlinkSync(join(outside, 'x.md'), join(other, worker('builder')))
    expect(saveFiles(other, [{ file: worker('builder'), text: 'x' }])).toContain('could not be written')
    expect(readFileSync(join(outside, 'x.md'), 'utf8')).toBe('theirs')
    expect(saveFiles(dir, [{ file: YAML, text: 'new' }], true)).toContain('(EEXIST)')
    expect(readFileSync(join(dir, YAML), 'utf8')).toBe('old')
  })
})

describe('writeFactorySettings', () => {
  const BASE = '# mine\nversion: 1\nname: shop\nmaxParallel: 2 # two\n'
  const save = (text: string, value: Parameters<typeof writeFactorySettings>[1], workers: Record<string, string> = {}) =>
    writeFactorySettings(sources(text, workers), value)

  test('maxParallel is set, replaced and removed, with the rest of the file kept', () => {
    expect(files(save(BASE, { maxParallel: 3 }))).toEqual({ [YAML]: BASE.replace('maxParallel: 2', 'maxParallel: 3') })
    expect(files(save(BASE, { maxParallel: null }))).toEqual({ [YAML]: '# mine\nversion: 1\nname: shop\n' })
    expect(files(save('version: 1\nname: a\n', { maxParallel: 1 }))).toEqual({ [YAML]: 'version: 1\nname: a\nmaxParallel: 1\n' })
    expect(files(save(BASE, { maxParallel: 2 }))).toEqual({})
    for (const bad of [0, 5, 1.5]) expect(save(BASE, { maxParallel: bad })).toEqual({ error: 'maxParallel must be an integer from 1 to 4' })
  })

  test('a model and a command make a worker file, and the command survives quotes', () => {
    const command = `sh -c "codex exec - < {promptFile}" # it's: fine \\n`
    const out = files(save(BASE, { workers: { builder: { model: 'opus', command, timeoutMin: 45 } } }))
    expect(Object.keys(out)).toEqual([worker('builder')])
    const { factory } = parseFactory(sources(BASE, { builder: out[worker('builder')] }))
    expect(factory!.workers.builder).toEqual({ kind: 'builder', model: 'opus', command, timeoutMin: 45 })
  })

  test('changing or removing a command keeps the model, the comments and the prompt', () => {
    const text = '---\nmodel: opus # best\ncommand: old run\ntimeoutMin: 10\n---\nBuild it well.\n'
    const at = { builder: text }
    expect(files(save(BASE, { workers: { builder: { command: 'new run' } } }, at))[worker('builder')]).toBe(
      text.replace('old run', '"new run"'),
    )
    expect(files(save(BASE, { workers: { builder: { timeoutMin: 20 } } }, at))[worker('builder')]).toBe(text.replace('10', '20'))
    expect(files(save(BASE, { workers: { builder: { command: '' } } }, at))[worker('builder')]).toBe(
      '---\nmodel: opus # best\n---\nBuild it well.\n',
    )
  })

  test('works with a default model, a CRLF file and a file that is all prompt', () => {
    const withDefault = `${BASE}defaults:\n  model: haiku\n`
    expect(files(save(withDefault, { workers: { estimator: { command: 'x' } } }))).toEqual({
      [worker('estimator')]: '---\ncommand: "x"\n---\n',
    })
    expect(files(save(BASE, { workers: { builder: { command: 'x' } } }, { builder: 'Build.\r\n' }))).toEqual({
      [worker('builder')]: '---\r\ncommand: "x"\r\n---\r\nBuild.\r\n',
    })
  })

  test('refuses a command for the approver, an unknown worker, a bad model and a bad time limit', () => {
    const bad: Record<string, WorkerChange>[] = [
      { approver: { command: 'x' } },
      { nobody: { model: 'opus' } },
      { '../x': { model: 'opus' } },
      { builder: { model: 'gpt' } },
      { builder: { timeoutMin: 5 } },
      { builder: { command: 'x', timeoutMin: 500 } },
    ]
    for (const workers of bad) expect(save(BASE, { workers })).toHaveProperty('error')
  })
})

describe('writeFactorySettings: harness', () => {
  const set = (text: string, harness: 'claude' | 'opencode' | null) => files(writeFactorySettings(sources(text), { harness }))[YAML]
  const BASE = 'version: 1\nname: shop\n'

  test('adds, changes and removes defaults.harness, with everything else kept', () => {
    const added = `${BASE}defaults:\n  harness: claude\n`
    expect(set(BASE, 'claude')).toBe(added)
    expect(set(added, 'opencode')).toBe(added.replace('claude', 'opencode'))
    expect(set(`${added}# end\nmerge: pr\n`, null)).toBe(`${BASE}# end\nmerge: pr\n`)
  })

  test('keeps a default model and its comment', () => {
    const model = 'version: 1\nname: shop\ndefaults: # all\n    model: opus # best\nmerge: pr\n'
    const both = set(model, 'opencode')
    expect(both).toBe(model.replace('    model', '    harness: opencode\n    model'))
    expect(set(both, null)).toBe(model)
  })

  test('works with inline maps, JSON-style files and CRLF', () => {
    const inline = `${BASE}defaults: { model: opus }\nmerge: pr\n`
    const both = set(inline, 'claude')
    expect(both).toContain('defaults: { harness: claude, model: opus }\nmerge: pr\n')
    expect(set(both, null)).toBe(inline)
    const json = set('{"version": 1, "name": "shop"}', 'claude')
    expect(factoryDetails(sources(json)).settings.harness).toBe('claude')
    expect(set(json, null)).not.toContain('defaults')
    expect(set(BASE.replace(/\n/g, '\r\n'), 'claude')).toBe('version: 1\r\nname: shop\r\ndefaults:\r\n  harness: claude\r\n')
  })

  test('writes nothing when it is the same and refuses another name', () => {
    expect(writeFactorySettings(sources(BASE), { harness: null })).toEqual({ files: [] })
    expect(writeFactorySettings(sources(BASE), { harness: 'codex' as 'claude' })).toHaveProperty('error')
  })
})
