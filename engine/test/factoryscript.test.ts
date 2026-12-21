// Factory job 040-factory-yaml-format: the committed script of the skill, run with node as a user's repo runs it, and
// the build that keeps it and its OpenCode copy in step with the source.
import { afterAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createHash } from 'node:crypto'
import { deflateSync } from 'node:zlib'
import { loadFactory } from '../src/factoryfile'
import { readRepoSettings } from '../src/reposettings'
import { builtinStages } from '../src/stageplan'
import { parseChecks } from '../src/settings'
import { fnv1a32, scorerVersion } from '../src/scorers'

const root = join(import.meta.dir, '..')
const read = (path: string) => readFileSync(join(root, path), 'utf8')

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

// The Factory tab starts runs with FACTORY_DIR/FACTORY_PATHS and merge variables in the environment. These temporary
// repos decide their own layout and merge mode, so a spawned bundled script must not inherit them.
function isolatedEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(env)) if (key.startsWith('FACTORY_')) delete env[key]
  return { ...env, ...extra }
}

// A temporary repo with no node_modules and "type": "module", holding the script where the skill puts it.
function repo(factoryText: string, worker?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'factory-script-'))
  dirs.push(dir)
  mkdirSync(join(dir, 'skill'))
  copyFileSync(join(root, '../core/claude/skills/factory/scripts/factory.cjs'), join(dir, 'skill/factory.cjs'))
  writeFileSync(join(dir, 'package.json'), '{ "type": "module" }')
  mkdirSync(join(dir, 'factory/workers/builder'), { recursive: true })
  writeFileSync(join(dir, 'factory/factory.yaml'), factoryText)
  writeFileSync(join(dir, 'factory/workers/builder/worker.md'), worker ?? 'Build it.\n')
  return dir
}

function run(dir: string, ...args: string[]) {
  const r = spawnSync('node', [join(dir, 'skill/factory.cjs'), ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: isolatedEnv(),
  })
  return { status: r.status, stdout: r.stdout, stderr: r.stderr }
}

const VALID = 'version: 1\nname: storefront\ndefaults: { model: opus }\nchecks: [npm ci]\n'
// What the default worker of repo() gives: a prompt for the builder, which a run uses now, so nothing to say.
const NOTE = ''
const UNKNOWN = 'version: 1\nname: storefront\nmrege: secretvalue\n'

describe('AC15: the committed script', () => {
  test('validate', () => {
    expect(run(repo(VALID), 'validate')).toEqual({ status: 0, stdout: 'factory/factory.yaml is valid\n', stderr: NOTE })
    const quiet = run(repo(VALID, '---\nmodel: opus\n---\n'), 'validate')
    expect(quiet).toEqual({ status: 0, stdout: 'factory/factory.yaml is valid\n', stderr: '' })
    const bad = run(repo(UNKNOWN, '---\nmodel: x\n---\n'), 'validate')
    expect(bad.status).toBe(1)
    expect(bad.stdout).toBe('')
    const lines = bad.stderr.trimEnd().split('\n')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toStartWith('factory/factory.yaml:3: mrege ')
    expect(lines[1]).toStartWith('factory/workers/builder/worker.md:2: model ')
    expect(bad.stderr).not.toContain('secretvalue')
  })

  test('plan prints the factory of loadFactory, or nothing on stdout', () => {
    const dir = repo(VALID)
    const r = run(dir, 'plan')
    const { factory } = loadFactory(dir)
    expect(factory).toBeDefined()
    // The built-in stages of a job are printed beside the settings, as `stages`.
    const stages = builtinStages(factory!.reviewers)
    expect(r).toEqual({ status: 0, stdout: `${JSON.stringify({ ...factory, stages }, null, 2)}\n`, stderr: NOTE })
    const bad = run(repo(UNKNOWN), 'plan')
    expect(bad.status).toBe(1)
    expect(bad.stdout).toBe('')
    expect(bad.stderr).toContain('factory/factory.yaml:3: mrege ')
  })

  test('a large plan reaches a pipe whole', () => {
    const r = run(repo(VALID, 'x'.repeat(400_000)), 'plan')
    expect(JSON.parse(r.stdout).workers.builder.prompt).toHaveLength(400_000)
  })

  test('the repo root as an argument', () => {
    expect(run(repo(UNKNOWN), 'validate', repo(VALID)).status).toBe(0)
  })

  test('a missing or unknown command, or extra arguments, print the usage', () => {
    for (const args of [[], ['check'], ['validate', '.', 'x']]) {
      const r = run(repo(VALID), ...args)
      expect(r.status).toBe(1)
      expect(r.stdout).toBe('')
      expect(r.stderr).toStartWith('Usage: ')
    }
  })

  test('055: the scenarios command reads changed paths from stdin, prints JSON and is named in the usage', () => {
    const dir = repo(VALID)
    mkdirSync(join(dir, 'factory/scenarios'), { recursive: true })
    writeFileSync(join(dir, 'factory/scenarios/a.md'), '---\ntitle: T\n---\n1. x\nExpected: y\n')
    const r = spawnSync('node', [join(dir, 'skill/factory.cjs'), 'scenarios'], {
      cwd: dir,
      encoding: 'utf8',
      env: isolatedEnv(),
      input: 'src/a.ts\n',
    })
    expect(r.status).toBe(0)
    expect(JSON.parse(r.stdout)).toEqual({
      selected: [{ slug: 'a', title: 'T', when: [], path: 'factory/scenarios/a.md' }],
      problems: [],
    })
    const bad = run(dir, 'scenarios', '.', 'extra')
    expect(bad.status).toBe(1)
    expect(bad.stderr).toStartWith('Usage: ')
    expect(bad.stderr).toContain('scenarios [root]')
  })
})

describe('043: the prompt command and the plan of workers', () => {
  test('AC8: prompt prints the body and the contract, from the committed script', () => {
    const r = run(repo(VALID, 'Build it my way.\n'), 'prompt', 'builder')
    expect(r.status).toBe(0)
    expect(r.stderr).toBe('')
    expect(r.stdout).toStartWith('Build it my way.\n\n## Factory contract\n')
    expect(r.stdout).toContain('`Assisted-by: builder (<model>)`')
    const withRoot = run(repo(UNKNOWN), 'prompt', 'builder', repo(VALID, 'Build.'))
    expect(withRoot.status).toBe(0)
  })

  test('AC8: exit 1 and an empty stdout for an invalid factory, an unknown worker and a worker without a body', () => {
    const cases: [string, string[]][] = [
      ['an invalid factory', [repo(UNKNOWN, 'Build.'), 'builder']] as [string, string[]],
      ['an unknown worker', [repo(VALID, 'Build.'), 'nobody']] as [string, string[]],
      ['a worker without a body', [repo(VALID, '---\nmodel: opus\n---\n'), 'builder']] as [string, string[]],
      ['an inherited property', [repo(VALID, 'Build.'), 'constructor']] as [string, string[]],
    ]
    for (const [what, [dir, name]] of cases) {
      const r = run(dir, 'prompt', name)
      expect([what, r.status, r.stdout]).toEqual([what, 1, ''])
      expect(r.stderr).not.toBe('')
    }
    // No worker name is a usage error, also with nothing on stdout.
    const usage = run(repo(VALID), 'prompt')
    expect([usage.status, usage.stdout]).toEqual([1, ''])
  })

  test('plan always prints `reviewers`, and the kind of each worker', () => {
    const dir = repo(`${VALID}reviewers: [code-reviewer, a11y]\n`)
    mkdirSync(join(dir, 'factory/workers/a11y'), { recursive: true })
    writeFileSync(join(dir, 'factory/workers/a11y/worker.md'), '---\nkind: reviewer\n---\nCheck it.\n')
    const plan = JSON.parse(run(dir, 'plan').stdout)
    expect(plan.reviewers).toEqual(['code-reviewer', 'a11y'])
    expect(plan.workers.a11y.kind).toBe('reviewer')
    expect(plan.workers.builder.kind).toBe('builder')
    expect(JSON.parse(run(repo(VALID), 'plan').stdout).reviewers).toEqual([
      'security-reviewer',
      'ux-reviewer',
      'ui-reviewer',
      'code-reviewer',
    ])
    expect(run(dir, 'prompt', 'a11y').stdout).toContain('review-a11y.md')
  })
})

describe('042: notices and migrate', () => {
  const SETTINGS = {
    harness: 'opencode',
    baseBranch: 'dev',
    merge: 'pr',
    maxParallel: 3,
    backgroundWaitMin: 60,
    checks: ['npm ci', 'npm test -- --grep "a: b" # all'],
    preview: { command: 'npm run dev', setup: 'cp -R "$FACTORY_ROOT/data" . && npm ci', port: 3001, path: '/x?y=1' },
    models: { planner: 'opus', builder: 'haiku', approver: 'claude-opus-5' },
    agents: {
      builder: { command: 'codex exec "$(cat {promptFile})"', timeoutMin: 45 },
      'ux-reviewer': { command: "gemini -p '{promptFile}'" },
    },
    budget: { perJobUsd: 1.5, perDayUsd: 40 },
    autonomy: 4,
    alwaysEscalate: ['src/auth/**', '*.lock', '{a,b}/'],
    isolation: 'container',
    container: { image: 'dev:1', allow: ['registry.npmjs.org', '*.example.com'] },
  }
  const JSON_FILE = 'factory/settings.json'

  // A repo of the given files, with the script beside it.
  function bare(files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), 'factory-migrate-'))
    dirs.push(dir)
    mkdirSync(join(dir, 'skill'))
    copyFileSync(join(root, '../core/claude/skills/factory/scripts/factory.cjs'), join(dir, 'skill/factory.cjs'))
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, file)), { recursive: true })
      writeFileSync(join(dir, file), text)
    }
    return dir
  }
  const tree = (dir: string) =>
    (readdirSync(dir, { recursive: true }) as string[]).sort().map((f) => {
      try {
        return [f, readFileSync(join(dir, f), 'utf8')]
      } catch {
        return [f]
      }
    })

  test('a notice about settings.json is on stderr, never on stdout', () => {
    const dir = bare({ 'factory/factory.yaml': VALID, [JSON_FILE]: '{}' })
    const r = run(dir, 'plan')
    expect(r.status).toBe(0)
    expect(r.stderr).toStartWith('note: factory/settings.json:1: is ignored')
    expect(JSON.parse(r.stdout).name).toBe('storefront')
  })

  test('AC12: every key migrates to the same settings', () => {
    const text = JSON.stringify(SETTINGS, null, 4)
    const dir = bare({ [JSON_FILE]: text })
    const before = readRepoSettings(dir)
    expect(before.problems).toEqual([])
    expect(Object.keys(before.settings).sort()).toEqual(Object.keys(SETTINGS).filter((k) => k !== 'checks').sort())
    const r = run(dir, 'migrate')
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
    expect(r.stdout).toBe(
      'Wrote factory/workers/planner/worker.md\nWrote factory/workers/builder/worker.md\n' +
        'Wrote factory/workers/ux-reviewer/worker.md\nWrote factory/workers/approver/worker.md\n' +
        'Wrote factory/factory.yaml\nfactory/settings.json is now ignored: review the new files, then you can delete it.\n',
    )
    const after = readRepoSettings(dir)
    expect(after.file).toBe('factory/factory.yaml')
    expect(after.settings).toEqual(before.settings)
    expect(loadFactory(dir).factory!.checks).toEqual(parseChecks(SETTINGS.checks).checks!)
    expect(readFileSync(join(dir, JSON_FILE), 'utf8')).toBe(text)
    expect(after.notices).toHaveLength(1)
    const yaml = readFileSync(join(dir, 'factory/factory.yaml'), 'utf8')
    expect(yaml).toStartWith('version: 1\nname: factory-migrate-')
    expect(yaml.match(/^\w+(?=:)/gm)).toEqual([
      'version',
      'name',
      'defaults',
      'checks',
      'merge',
      'baseBranch',
      'autonomy',
      'alwaysEscalate',
      'maxParallel',
      'backgroundWaitMin',
      'preview',
      'budget',
      'isolation',
      'container',
    ])
    expect(readFileSync(join(dir, 'factory/workers/approver/worker.md'), 'utf8')).toBe('---\nmodel: claude-opus-5\n---\n')
    // Nobody set a time limit for this one, so none is written.
    expect(readFileSync(join(dir, 'factory/workers/ux-reviewer/worker.md'), 'utf8')).not.toContain('timeoutMin')
    expect(run(dir, 'migrate').stderr).toBe('factory/factory.yaml: already exists, and is never overwritten\n')
  })

  test('AC13: keys that settings.json ignores are named in a note', () => {
    const r = run(
      bare({
        [JSON_FILE]: JSON.stringify({
          $schema: 'secretvalue',
          preview: { command: 'x', foo: 'secretvalue' },
          agents: { builder: { command: 'x', note: 'secretvalue' } },
        }),
      }),
      'migrate',
    )
    expect(r.status).toBe(0)
    expect(r.stderr).toBe(
      'note: $schema was not copied\nnote: preview.foo was not copied\nnote: agents.builder.note was not copied\n',
    )
  })

  const OK = JSON.stringify({ autonomy: 2 })
  test.each([
    ['factory.yaml exists', { [JSON_FILE]: OK, 'factory/factory.yaml': 'x' }, 'factory/factory.yaml: already exists'],
    ['a worker folder exists', { [JSON_FILE]: OK, 'factory/workers/a/x': '' }, 'factory/workers: already has'],
    ['no settings.json', { 'factory/x': '' }, 'factory/settings.json: does not exist'],
    ['not JSON', { [JSON_FILE]: '{ secretvalue' }, 'factory/settings.json: is not valid JSON\n'],
    ['not an object', { [JSON_FILE]: '[]' }, 'factory/settings.json: the top level'],
    ['a bad value', { [JSON_FILE]: '{ "isolation": "secretvalue" }' }, 'factory/settings.json: isolation must be'],
    ['an unknown role', { [JSON_FILE]: '{ "models": { "poet": "opus" } }' }, 'factory/settings.json: models.poet '],
    ['bad checks', { [JSON_FILE]: '{ "checks": [] }' }, 'factory/settings.json: checks must be'],
  ] as [string, Record<string, string>, string][])('AC13: refused when %s', (_, files, message) => {
    const dir = bare(files)
    const before = tree(dir)
    const r = run(dir, 'migrate')
    expect(r.status).toBe(1)
    expect(r.stdout).toBe('')
    expect(r.stderr).toStartWith(message)
    expect(r.stderr).not.toContain('secretvalue')
    expect(tree(dir)).toEqual(before)
  })

  test('AC13: refused for links, also a broken one', () => {
    const real = bare({ [JSON_FILE]: OK, 'workers/x': '' })
    const factory = bare({})
    symlinkSync(join(real, 'factory'), join(factory, 'factory'))
    expect(run(factory, 'migrate').stderr).toStartWith('factory: is a symbolic link')
    const workers = bare({ [JSON_FILE]: OK })
    symlinkSync(join(real, 'workers'), join(workers, 'factory/workers'))
    expect(run(workers, 'migrate').stderr).toStartWith('factory/workers: is a symbolic link')
    const yaml = bare({ [JSON_FILE]: OK })
    symlinkSync(join(yaml, 'nowhere'), join(yaml, 'factory/factory.yaml'))
    const r = run(yaml, 'migrate')
    expect([r.status, r.stderr]).toEqual([1, 'factory/factory.yaml: already exists, and is never overwritten\n'])
    expect(existsSync(join(yaml, 'nowhere'))).toBe(false)
    expect(readdirSync(join(real, 'factory'))).toEqual(['settings.json'])
  })

  test.skipIf(process.getuid?.() === 0)('a failed write leaves nothing behind', () => {
    const dir = bare({ [JSON_FILE]: JSON.stringify({ models: { builder: 'opus' } }), 'factory/workers/.keep': '' })
    chmodSync(join(dir, 'factory'), 0o555)
    const r = run(dir, 'migrate')
    chmodSync(join(dir, 'factory'), 0o755)
    expect([r.status, r.stdout]).toEqual([1, ''])
    expect(r.stderr).toBe('factory/factory.yaml could not be written (EACCES). Nothing was saved.\n')
    expect(readdirSync(join(dir, 'factory/workers'))).toEqual(['.keep'])
  })
})

describe('047: numbered acceptance tracing', () => {
  const ID = '001-example'
  const criterion = '## Acceptance criteria\nAC-1: It works — Prove: `bun test smoke.test.ts` passes\n'

  function traceRepo(spec?: string, build?: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'factory-trace-'))
    dirs.push(dir)
    mkdirSync(join(dir, 'skill'))
    copyFileSync(join(root, '../core/claude/skills/factory/scripts/factory.cjs'), join(dir, 'skill/factory.cjs'))
    if (spec !== undefined) {
      mkdirSync(join(dir, 'factory/jobs', ID), { recursive: true })
      writeFileSync(join(dir, 'factory/jobs', ID, 'spec.md'), spec)
    }
    if (build !== undefined) writeFileSync(join(dir, 'factory/jobs', ID, 'build.md'), build)
    return dir
  }

  const trace = (dir: string, ...args: string[]) => run(dir, 'trace', ...args)
  const snapshot = (dir: string) =>
    (readdirSync(dir, { recursive: true }) as string[]).sort().map(file => {
      try {
        return [file, readFileSync(join(dir, file), 'utf8')]
      } catch {
        return [file]
      }
    })

  test('complete evidence uses the default root, needs no factory.yaml and writes nothing', () => {
    const spec = `${criterion}AC-2: It is observable — Prove: A person sees the result\n`
    const build = [
      '## Acceptance evidence',
      'AC-1: Files: src/a.ts, test/a.test.ts — Evidence: `bun test smoke.test.ts`: 1 pass',
      'AC-2: Files: media/a.ts — Evidence: Observed the result in the job tab',
    ].join('\n')
    const dir = traceRepo(spec, build)
    const before = snapshot(dir)
    expect(existsSync(join(dir, 'factory/factory.yaml'))).toBe(false)
    expect(trace(dir, ID)).toEqual({ status: 0, stdout: 'All 2 acceptance criteria have evidence.\n', stderr: '' })
    expect(snapshot(dir)).toEqual(before)
  })

  test('an explicit root is read instead of the current directory', () => {
    const caller = traceRepo()
    const target = traceRepo(criterion, '## Acceptance evidence\nAC-1: Files: src/a.ts — Evidence: passed\n')
    expect(trace(caller, ID, target)).toEqual({
      status: 0,
      stdout: 'All 1 acceptance criteria have evidence.\n',
      stderr: '',
    })
  })

  test('legacy input succeeds even without a build report', () => {
    for (const spec of [
      '## Acceptance criteria\n- A legacy outcome\nAC1: Another legacy outcome\n',
      '# No acceptance section\n',
      '## Acceptance criteria\n',
    ]) {
      expect(trace(traceRepo(spec), ID)).toEqual({
        status: 0,
        stdout: 'No numbered acceptance criteria.\n',
        stderr: '',
      })
    }
  })

  test('a missing build leaves every criterion unproven on stdout', () => {
    expect(trace(traceRepo(criterion), ID)).toEqual({
      status: 1,
      stdout: 'spec.md:2: AC-1: no complete evidence row\n',
      stderr: '',
    })
  })

  test.each([
    {
      name: 'unknown evidence id',
      spec: criterion,
      build: '## Acceptance evidence\nAC-1: Files: a.ts — Evidence: passed\nAC-2: Files: b.ts — Evidence: passed\n',
      output: 'build.md:3: AC-2: evidence for unknown criterion\n',
    },
    {
      name: 'duplicate criterion id',
      spec: `${criterion}AC-1: Again — Prove: another proof\n`,
      build: '## Acceptance evidence\nAC-1: Files: a.ts — Evidence: passed\n',
      output: 'spec.md:3: AC-1: duplicate criterion id\n',
    },
    {
      name: 'duplicate evidence id',
      spec: criterion,
      build: '## Acceptance evidence\nAC-1: Files: a.ts — Evidence: passed\nAC-1: Files: b.ts — Evidence: passed\n',
      output: 'build.md:3: AC-1: duplicate evidence id\n',
    },
    {
      name: 'malformed criterion',
      spec: '## Acceptance criteria\nAC-1: no proof mapping\n',
      output: 'spec.md:2: AC-1: malformed criterion syntax\n',
    },
    {
      name: 'malformed evidence',
      spec: criterion,
      build: '## Acceptance evidence\nAC-1: Files: a.ts\n',
      output: 'spec.md:2: AC-1: no complete evidence row\nbuild.md:2: AC-1: malformed evidence syntax\n',
    },
    {
      name: 'empty required fields',
      spec: '## Acceptance criteria\nAC-1: outcome — Prove: \n',
      output: 'spec.md:2: AC-1: empty proof\n',
    },
  ])('$name exits 1 with deterministic problem lines', ({ spec, build, output }) => {
    const r = trace(traceRepo(spec, build), ID)
    expect(r.status).toBe(1)
    expect(r.stderr).toBe('')
    expect(r.stdout).toBe(output)
  })

  test.each(['../secret', 'a/b', 'a\\b', '.', '..'])('rejects the unsafe job id %s', id => {
    const r = trace(traceRepo(criterion), id)
    expect(r.status).toBe(1)
    expect(r.stdout).toBe('')
    expect(r.stderr).toBe(`Bad job id: ${id}\n`)
  })

  test('bad trace usage and a missing or unreadable spec are useful stderr errors', () => {
    const dir = traceRepo(criterion)
    for (const args of [[], [ID, '.', 'extra']]) {
      const r = trace(dir, ...args)
      expect(r.status).toBe(1)
      expect(r.stdout).toBe('')
      expect(r.stderr).toStartWith('Usage: ')
    }
    expect(trace(dir, '404-missing')).toEqual({
      status: 1,
      stdout: '',
      stderr: 'factory/jobs/404-missing/spec.md: could not be read (ENOENT)\n',
    })
    const unreadable = traceRepo()
    mkdirSync(join(unreadable, 'factory/jobs', ID, 'spec.md'), { recursive: true })
    const r = trace(unreadable, ID)
    expect(r.status).toBe(1)
    expect(r.stdout).toBe('')
    expect(r.stderr).toMatch(/^factory\/jobs\/001-example\/spec\.md: could not be read \(/)
  })
})

describe('AC16: the committed files are up to date', () => {
  test('node build.mjs --check', () => {
    const r = spawnSync('node', ['build.mjs', '--check'], { cwd: root, encoding: 'utf8' })
    expect(r.stdout + r.stderr).toBe('')
    expect(r.status).toBe(0)
  }, 30_000)

  test('both copies are identical, and the script says where it comes from', () => {
    for (const file of ['scripts/factory.cjs', 'factory.schema.json'])
      expect(read(`../core/opencode/skills/factory/${file}`) === read(`../core/claude/skills/factory/${file}`)).toBe(true)
    const script = read('../core/claude/skills/factory/scripts/factory.cjs')
    const head = script.slice(0, 2000)
    expect(head).toStartWith('// Generated from engine/scripts/factory-cli.ts')
    expect(head).toContain('Permission to use, copy, modify')
    const source = read('scripts/factory-cli.ts')
    expect(source).toContain('process.exitCode = 1')
    expect(source).not.toContain('process.exit(')
  })
})

// Factory job 048-job-stage-plan: the plan a job keeps (save-plan, job-plan, prompt --job) and `next`, run with node on
// temporary repos like the commands above.
describe('048: the plan of a job', () => {
  const ID = '001-first'
  const BARE = 'version: 1\nname: storefront\n'
  const REVIEWED = `${VALID}reviewers: [security-reviewer, a11y]\n`

  function runWith(dir: string, input: string | undefined, ...args: string[]) {
    const r = spawnSync('node', [join(dir, 'skill/factory.cjs'), ...args], {
      cwd: dir,
      encoding: 'utf8',
      env: isolatedEnv(),
      input,
    })
    return { status: r.status, stdout: r.stdout, stderr: r.stderr }
  }
  const job = (dir: string, id = ID) => mkdirSync(join(dir, 'factory/jobs', id), { recursive: true })
  const planPath = (dir: string, id = ID) => join(dir, 'factory/jobs', id, 'plan.json')
  const savedPlan = (dir: string) => JSON.parse(readFileSync(planPath(dir), 'utf8'))
  // A repo with factory.yaml, an a11y reviewer, and a job folder.
  function reviewedRepo() {
    const dir = repo(REVIEWED, 'Build it.\n')
    mkdirSync(join(dir, 'factory/workers/a11y'), { recursive: true })
    writeFileSync(join(dir, 'factory/workers/a11y/worker.md'), '---\nkind: reviewer\nmodel: sonnet\n---\nCheck a11y.\n')
    job(dir)
    return dir
  }
  // Every file under the job folders, with its text, for "nothing was written".
  function snapshot(dir: string): Record<string, string> {
    const out: Record<string, string> = {}
    const walk = (at: string) => {
      for (const entry of readdirSync(at, { withFileTypes: true })) {
        const path = join(at, entry.name)
        if (entry.isDirectory()) walk(path)
        else out[path.slice(dir.length)] = readFileSync(path, 'utf8')
      }
    }
    walk(join(dir, 'factory'))
    return out
  }
  const FACTS = JSON.stringify({ stage: 'review', round: 1, reworksLeft: 2, checkFixes: 0, reviews: { security: 'PASS', a11y: 'PASS' } })

  test('AC-1: plan prints the built-in stages of a factory with only version and name', () => {
    const r = run(repo(BARE), 'plan')
    expect(r.status).toBe(0)
    const printed = JSON.parse(r.stdout)
    expect(printed.stages).toEqual(builtinStages(['security-reviewer', 'ux-reviewer', 'ui-reviewer', 'code-reviewer']))
    expect(printed.stages.review.maxReworks).toBe(2)
    expect(printed.stages.build.checks).toBe(true)
  })

  test('AC-3: save-plan writes the whole file from factory.yaml', () => {
    const dir = reviewedRepo()
    const r = run(dir, 'save-plan', ID)
    expect(r).toEqual({ status: 0, stdout: `Wrote factory/jobs/${ID}/plan.json\n`, stderr: '' })
    const text = readFileSync(planPath(dir), 'utf8')
    expect(text.endsWith('\n')).toBe(true)
    expect(JSON.parse(text)).toEqual({
      version: 1,
      stages: builtinStages(['security-reviewer', 'a11y']),
      workers: {
        triager: { kind: 'triager', model: 'opus' },
        'spec-writer': { kind: 'spec-writer', model: 'opus' },
        builder: { kind: 'builder', model: 'opus', prompt: 'Build it.' },
        estimator: { kind: 'estimator', model: 'opus' },
        verifier: { kind: 'verifier', model: 'opus' },
        approver: { kind: 'approver', model: 'opus' },
        retro: { kind: 'retro', model: 'opus' },
        scorer: { kind: 'scorer', model: 'opus' },
        'security-reviewer': { kind: 'reviewer', model: 'opus' },
        a11y: { kind: 'reviewer', model: 'sonnet', prompt: 'Check a11y.' },
      },
    })
    // Nothing of the settings goes in.
    expect(Object.keys(JSON.parse(text))).toEqual(['version', 'stages', 'workers'])
    expect(text).not.toContain('npm ci')
  })

  test('AC-3: save-plan writes it from the models and agents of settings.json, and skips a bad entry', () => {
    const dir = mkdtempSync(join(tmpdir(), 'factory-script-'))
    dirs.push(dir)
    mkdirSync(join(dir, 'skill'))
    copyFileSync(join(root, '../core/claude/skills/factory/scripts/factory.cjs'), join(dir, 'skill/factory.cjs'))
    writeFileSync(join(dir, 'package.json'), '{ "type": "module" }')
    mkdirSync(join(dir, 'factory'))
    writeFileSync(
      join(dir, 'factory/settings.json'),
      JSON.stringify({
        checks: ['secret-check'],
        autonomy: 5,
        models: { builder: 'haiku', approver: 'opus', 'not-a-role': 'opus' },
        agents: { 'code-reviewer': { command: 'gemini < {promptFile}', timeoutMin: 12 }, approver: { command: 'x' } },
      }),
    )
    job(dir)
    const r = run(dir, 'save-plan', ID)
    expect(r.status).toBe(0)
    // A bad entry is skipped, as the extension and the skill do today, and the problem is a note.
    expect(r.stderr).toContain('note: factory/settings.json: models.not-a-role')
    const text = readFileSync(planPath(dir), 'utf8')
    expect(JSON.parse(text)).toEqual({
      version: 1,
      stages: builtinStages(['security-reviewer', 'ux-reviewer', 'ui-reviewer', 'code-reviewer']),
      workers: {
        triager: { kind: 'triager' },
        'spec-writer': { kind: 'spec-writer' },
        builder: { kind: 'builder', model: 'haiku' },
        estimator: { kind: 'estimator' },
        verifier: { kind: 'verifier' },
        approver: { kind: 'approver', model: 'opus' },
        retro: { kind: 'retro' },
        scorer: { kind: 'scorer' },
        'security-reviewer': { kind: 'reviewer' },
        'ux-reviewer': { kind: 'reviewer' },
        'ui-reviewer': { kind: 'reviewer' },
        'code-reviewer': { kind: 'reviewer', command: 'gemini < {promptFile}', timeoutMin: 12 },
      },
    })
    expect(text).not.toContain('secret-check')
    expect(text).not.toContain('autonomy')
  })

  test('AC-3: save-plan with neither file writes the built-in defaults', () => {
    const dir = repo(BARE)
    rmSync(join(dir, 'factory/factory.yaml'))
    rmSync(join(dir, 'factory/workers'), { recursive: true })
    job(dir)
    expect(run(dir, 'save-plan', ID).status).toBe(0)
    const saved = savedPlan(dir)
    expect(Object.keys(saved)).toEqual(['version', 'stages', 'workers'])
    expect(saved.workers.builder).toEqual({ kind: 'builder' })
    expect(Object.keys(saved.workers)).toHaveLength(12)
    expect(saved.workers.verifier).toEqual({ kind: 'verifier' })
    expect(saved.workers.scorer).toEqual({ kind: 'scorer' })
  })

  test('AC-4: save-plan never overwrites a plan: the file stays as it was, exit 1', () => {
    const dir = reviewedRepo()
    writeFileSync(planPath(dir), '{"version":1,\n"mine": true}  ')
    const before = readFileSync(planPath(dir))
    const r = run(dir, 'save-plan', ID)
    expect(r.status).toBe(1)
    expect(r.stdout).toBe('')
    expect(r.stderr).toContain('plan.json already exists and is never overwritten')
    expect(readFileSync(planPath(dir)).equals(before)).toBe(true)
    // A plan that is a link is left alone as well, and its target is not written.
    const linked = reviewedRepo()
    writeFileSync(join(linked, 'target.json'), 'target')
    symlinkSync(join(linked, 'target.json'), planPath(linked))
    expect(run(linked, 'save-plan', ID).status).toBe(1)
    expect(readFileSync(join(linked, 'target.json'), 'utf8')).toBe('target')
  })

  test('AC-4: save-plan writes nothing for an invalid factory, an unsafe id or a missing job folder', () => {
    const invalid = repo(UNKNOWN)
    job(invalid)
    const before = snapshot(invalid)
    const r = run(invalid, 'save-plan', ID)
    expect([r.status, r.stdout]).toEqual([1, ''])
    expect(r.stderr).toContain('factory/factory.yaml:3: mrege ')
    expect(snapshot(invalid)).toEqual(before)

    const dir = reviewedRepo()
    for (const id of ['..', '.', '../escape', 'a/b', 'a\\b', '', '-x/../..', 'x\nid']) {
      const bad = run(dir, 'save-plan', id)
      expect([id, bad.status, bad.stdout]).toEqual([id, 1, ''])
    }
    expect(existsSync(join(dir, 'factory/escape'))).toBe(false)
    const missing = run(dir, 'save-plan', '002-nothing')
    expect([missing.status, missing.stdout]).toEqual([1, ''])
    expect(missing.stderr).toContain('factory/jobs/002-nothing does not exist')
    expect(existsSync(join(dir, 'factory/jobs/002-nothing'))).toBe(false)
    // A job folder that is a link is not followed.
    mkdirSync(join(dir, 'elsewhere'))
    symlinkSync(join(dir, 'elsewhere'), join(dir, 'factory/jobs/003-link'))
    expect(run(dir, 'save-plan', '003-link').status).toBe(1)
    expect(readdirSync(join(dir, 'elsewhere'))).toEqual([])
  })

  test('AC-5, AC-7: next prints one line of JSON, and nothing else', () => {
    const dir = reviewedRepo()
    run(dir, 'save-plan', ID)
    const before = snapshot(dir)
    const ok = runWith(dir, FACTS, 'next', ID)
    expect(ok).toEqual({
      status: 0,
      stdout: '{"next":"approve","reason":"reviews-passed","round":1,"reworksLeft":2,"checkFixes":0}\n',
      stderr: '',
    })
    expect(snapshot(dir)).toEqual(before)
    const fresh = runWith(dir, '{"stage":"new"}', 'next', ID)
    expect(JSON.parse(fresh.stdout)).toEqual({ next: 'triage', reason: 'start', round: 0, reworksLeft: 2, checkFixes: 0 })
    const refused = runWith(dir, '{"stage":"command:approve","round":1,"reworksLeft":2,"checkFixes":0,"stoppedAtSpec":false,"hasBuild":false}', 'next', ID)
    expect(refused.status).toBe(0)
    expect(JSON.parse(refused.stdout).next).toBeNull()
  })

  test('AC-7: next exits 1 with an empty stdout and a message naming the fact', () => {
    const dir = reviewedRepo()
    run(dir, 'save-plan', ID)
    const base = { round: 1, reworksLeft: 2, checkFixes: 0 }
    const cases: [string, string, string][] = [
      ['bad JSON', '{"stage":', 'not valid JSON'],
      ['no input', '', 'not valid JSON'],
      ['a missing fact', JSON.stringify({ stage: 'spec', ...base, confidence: 'high' }), 'fact autonomy'],
      ['an unknown fact', JSON.stringify({ stage: 'new', secret: 1 }), 'fact secret is not known'],
      ['a wrongly typed fact', JSON.stringify({ stage: 'spec', ...base, confidence: 'high', autonomy: '3' }), 'fact autonomy'],
      ['an empty check list', JSON.stringify({ stage: 'build', ...base, checks: [] }), 'fact checks'],
      ['a reviewer without a verdict', JSON.stringify({ stage: 'review', ...base, reviews: { security: 'PASS' } }), 'fact reviews.a11y is missing'],
      ['a pending review', JSON.stringify({ stage: 'review', ...base, reviews: { security: 'PASS', a11y: 'pending' } }), 'fact reviews.a11y'],
    ]
    for (const [what, input, message] of cases) {
      const r = runWith(dir, input, 'next', ID)
      expect([what, r.status, r.stdout]).toEqual([what, 1, ''])
      expect([what, r.stderr]).toEqual([what, expect.stringContaining(message)])
    }
  })

  test('AC-8: editing factory.yaml and the worker files changes nothing for a job with a plan', () => {
    const dir = reviewedRepo()
    run(dir, 'save-plan', ID)
    const outputs = () => [
      runWith(dir, FACTS, 'next', ID),
      run(dir, 'job-plan', ID),
      run(dir, 'prompt', 'builder', '.', '--job', ID),
      run(dir, 'prompt', 'a11y', '.', '--job', ID),
    ]
    const before = outputs()
    for (const r of before) expect(r.status).toBe(0)
    expect(before[2].stdout).toContain('Build it.')
    expect(before[3].stdout).toContain('Check a11y.')

    writeFileSync(
      join(dir, 'factory/factory.yaml'),
      'version: 1\nname: storefront\ndefaults: { model: haiku }\nreviewers: [code-reviewer]\n',
    )
    writeFileSync(join(dir, 'factory/workers/builder/worker.md'), 'A new builder prompt.\n')
    writeFileSync(join(dir, 'factory/workers/a11y/worker.md'), '---\nkind: reviewer\nmodel: opus\n---\nNew a11y.\n')
    expect(outputs()).toEqual(before)

    // A job without a plan.json does see the new reviewers and the new prompt.
    job(dir, '002-second')
    const other = run(dir, 'job-plan', '002-second')
    expect(JSON.parse(other.stdout).stages.review.workers).toEqual(['code-reviewer'])
    expect(JSON.parse(other.stdout).workers.builder.prompt).toBe('A new builder prompt.')
    expect(run(dir, 'prompt', 'builder', '.', '--job', '002-second').stdout).toContain('A new builder prompt.')
    const next = runWith(dir, FACTS, 'next', '002-second')
    expect(next.status).toBe(1)
    expect(next.stderr).toContain('fact reviews.code is missing')
  })

  test('AC-9: a job without plan.json uses the built-in stages, and nothing is written for it', () => {
    const dir = repo(VALID, 'Build.\n')
    job(dir)
    writeFileSync(join(dir, 'factory/jobs', ID, 'job.json'), '{}')
    const before = snapshot(dir)
    const plan = run(dir, 'job-plan', ID)
    expect(plan.status).toBe(0)
    const printed = JSON.parse(plan.stdout)
    expect(printed.stages).toEqual(builtinStages(['security-reviewer', 'ux-reviewer', 'ui-reviewer', 'code-reviewer']))
    expect(printed.workers.builder).toEqual({ kind: 'builder', model: 'opus', prompt: 'Build.' })
    const next = runWith(dir, '{"stage":"new"}', 'next', ID)
    expect(JSON.parse(next.stdout).next).toBe('triage')
    expect(run(dir, 'prompt', 'builder', '.', '--job', ID).stdout).toStartWith('Build.\n\n## Factory contract')
    expect(snapshot(dir)).toEqual(before)
    expect(existsSync(planPath(dir))).toBe(false)
  })

  test('AC-10: a plan.json that is not usable stops next, job-plan and prompt --job, with no fallback', () => {
    const edit = (change: (p: any) => void) => (dir: string) => {
      const p = savedPlan(dir)
      change(p)
      writeFileSync(planPath(dir), JSON.stringify(p))
    }
    const cases: [string, (dir: string) => void][] = [
      ['bad JSON', dir => writeFileSync(planPath(dir), '{"version": 1,')],
      ['a symlink', dir => {
        const text = readFileSync(planPath(dir), 'utf8')
        rmSync(planPath(dir))
        writeFileSync(join(dir, 'real.json'), text)
        symlinkSync(join(dir, 'real.json'), planPath(dir))
      }],
      ['a folder', dir => {
        rmSync(planPath(dir))
        mkdirSync(planPath(dir))
      }],
      ['another version', edit(p => (p.version = 2))],
      ['an empty reviewer list', edit(p => (p.stages.review.workers = []))],
      ['an invalid worker', edit(p => (p.workers.builder.kind = 'approver'))],
      ['a missing worker', edit(p => delete p.workers.approver)],
      ['a changed next target', edit(p => (p.stages.approve.next.approve = 'build'))],
    ]
    for (const [what, damage] of cases) {
      const dir = reviewedRepo()
      run(dir, 'save-plan', ID)
      damage(dir)
      for (const args of [['next', ID], ['job-plan', ID], ['prompt', 'builder', '.', '--job', ID]]) {
        const r = runWith(dir, FACTS, ...args)
        expect([what, args[0], r.status, r.stdout]).toEqual([what, args[0], 1, ''])
        expect([what, args[0], r.stderr]).toEqual([what, args[0], expect.stringContaining('plan.json')])
      }
    }
  })

  test('AC-11: next reads only the plan, so an invalid factory.yaml does not stop a job that has one', () => {
    const dir = reviewedRepo()
    run(dir, 'save-plan', ID)
    writeFileSync(join(dir, 'factory/factory.yaml'), UNKNOWN)
    const r = runWith(dir, FACTS, 'next', ID)
    expect(r.status).toBe(0)
    expect(JSON.parse(r.stdout).reason).toBe('reviews-passed')
    // A job without a plan has nothing else to read, so it stops with the problem of the file.
    job(dir, '002-second')
    const other = runWith(dir, FACTS, 'next', '002-second')
    expect([other.status, other.stdout]).toEqual([1, ''])
    expect(other.stderr).toContain('factory/factory.yaml:3: mrege ')
  })

  test('job commands without an id print the usage', () => {
    for (const command of ['save-plan', 'job-plan', 'next']) {
      const r = run(repo(VALID), command)
      expect([r.status, r.stdout]).toEqual([1, ''])
      expect(r.stderr).toStartWith('Usage: ')
    }
  })
})

// Factory job 052-custom-stages: custom stages, prompt files and gates through the committed script.
describe('052: custom stages from the script', () => {
  const ID = '001-custom'
  const CUSTOM = `version: 1
name: storefront
stages:
  build:
    worker: builder
    checks: true
    prompt: { file: stages/build.md }
    next: review
  review:
    workers: [security-reviewer, a11y]
    maxReworks: 2
    gate:
      when: the change is risky
      ask: Approve the change before landing?
    next:
      changes: build
      pass: land
`
  const BROKEN = `version: 1
name: storefront
stages:
  build:
    worker: builder
    next: nowhere
`

  function customRepo(): string {
    const dir = repo(CUSTOM, 'Build it.\n')
    mkdirSync(join(dir, 'factory/stages'), { recursive: true })
    writeFileSync(join(dir, 'factory/stages/build.md'), 'Build this stage carefully.\n')
    mkdirSync(join(dir, 'factory/workers/a11y'), { recursive: true })
    writeFileSync(join(dir, 'factory/workers/a11y/worker.md'), '---\nkind: reviewer\n---\nCheck a11y.\n')
    mkdirSync(join(dir, 'factory/jobs', ID), { recursive: true })
    return dir
  }
  const runWith = (dir: string, input: string | undefined, ...args: string[]) => {
    const r = spawnSync('node', [join(dir, 'skill/factory.cjs'), ...args], {
      cwd: dir,
      encoding: 'utf8',
      env: isolatedEnv(),
      input,
    })
    return { status: r.status, stdout: r.stdout, stderr: r.stderr }
  }

  test('AC-18: validate and plan accept a custom factory and print its resolved stages', () => {
    const dir = customRepo()
    expect(run(dir, 'validate')).toEqual({ status: 0, stdout: 'factory/factory.yaml is valid\n', stderr: '' })
    const r = run(dir, 'plan')
    expect(r.status).toBe(0)
    expect(r.stderr).toBe('')
    const printed = JSON.parse(r.stdout)
    expect(printed.start).toBe('build')
    expect(printed.reviewers).toBeUndefined()
    expect(printed.stages).toEqual({
      build: {
        worker: 'builder',
        checks: true,
        prompt: 'Build this stage carefully.',
        next: 'review',
      },
      review: {
        workers: ['security-reviewer', 'a11y'],
        gate: { when: 'the change is risky', ask: 'Approve the change before landing?' },
        maxReworks: 2,
        next: { changes: 'build', pass: 'land' },
      },
    })
    const bad = run(repo(BROKEN), 'validate')
    expect(bad.status).toBe(1)
    expect(bad.stdout).toBe('')
    expect(bad.stderr).toContain('factory/factory.yaml:6: stages.build.next ')
    expect(bad.stderr).not.toContain('nowhere')
  })

  test('AC-9 and AC-10: save-plan writes the resolved prompt text, and edits never change job-plan or next', () => {
    const dir = customRepo()
    const saved = run(dir, 'save-plan', ID)
    expect(saved).toEqual({ status: 0, stdout: `Wrote factory/jobs/${ID}/plan.json\n`, stderr: '' })
    const text = readFileSync(join(dir, 'factory/jobs', ID, 'plan.json'), 'utf8')
    const plan = JSON.parse(text)
    expect(plan.start).toBe('build')
    expect(plan.stages.build.prompt).toBe('Build this stage carefully.')
    expect(plan.workers).toEqual({
      builder: { kind: 'builder', prompt: 'Build it.' },
      'security-reviewer': { kind: 'reviewer' },
      a11y: { kind: 'reviewer', prompt: 'Check a11y.' },
    })
    const jobPlan = run(dir, 'job-plan', ID)
    expect(jobPlan.status).toBe(0)
    expect(JSON.parse(jobPlan.stdout)).toEqual(plan)
    const facts = JSON.stringify({
      stage: 'review',
      round: 1,
      checkFixes: 0,
      reworkCounts: { review: 0 },
      gateStop: false,
      reviews: { security: 'PASS', a11y: 'CHANGES' },
    })
    const nextBefore = runWith(dir, facts, 'next', ID)
    expect(JSON.parse(nextBefore.stdout)).toEqual({
      next: 'build',
      reason: 'changes',
      round: 1,
      checkFixes: 0,
      reworkCounts: { review: 1 },
    })

    writeFileSync(
      join(dir, 'factory/factory.yaml'),
      'version: 1\nname: storefront\nstages:\n  only:\n    worker: builder\n    next: human\n',
    )
    writeFileSync(join(dir, 'factory/stages/build.md'), 'Changed later.\n')
    expect(run(dir, 'job-plan', ID).stdout).toBe(jobPlan.stdout)
    expect(runWith(dir, facts, 'next', ID).stdout).toBe(nextBefore.stdout)
  })

  test('AC-13 and AC-14: next starts a custom plan, stops at a gate and resumes with an answer', () => {
    const dir = customRepo()
    run(dir, 'save-plan', ID)
    expect(JSON.parse(runWith(dir, '{"stage":"new"}', 'next', ID).stdout)).toEqual({
      next: 'build',
      reason: 'start',
      round: 0,
      checkFixes: 0,
      reworkCounts: { review: 0 },
    })
    const base = {
      stage: 'review',
      round: 1,
      checkFixes: 0,
      reworkCounts: { review: 0 },
      reviews: { security: 'PASS', a11y: 'PASS' },
    }
    expect(JSON.parse(runWith(dir, JSON.stringify({ ...base, gateStop: true }), 'next', ID).stdout)).toEqual({
      next: 'human',
      reason: 'gate',
      round: 1,
      checkFixes: 0,
      reworkCounts: { review: 0 },
      gate: { stage: 'review', ask: 'Approve the change before landing?' },
    })
    expect(
      JSON.parse(runWith(dir, JSON.stringify({ ...base, gateAnswer: 'rework' }), 'next', ID).stdout),
    ).toEqual({
      next: 'review',
      reason: 'gate-rework',
      round: 1,
      checkFixes: 0,
      reworkCounts: { review: 0 },
    })
  })

  test('053: an older built-in plan.json without workers.verifier keeps working; a new save-plan includes it', () => {
    const id = '001-first'
    const dir = repo(VALID, 'Build it.\n')
    mkdirSync(join(dir, 'factory/jobs', id), { recursive: true })
    expect(run(dir, 'save-plan', id).status).toBe(0)
    const planPath = join(dir, 'factory/jobs', id, 'plan.json')
    const saved = JSON.parse(readFileSync(planPath, 'utf8'))
    expect(saved.workers.verifier).toEqual({ kind: 'verifier', model: 'opus' })
    delete saved.workers.verifier
    writeFileSync(planPath, JSON.stringify(saved))
    expect(run(dir, 'job-plan', id).status).toBe(0)
    const facts = JSON.stringify({
      stage: 'review',
      round: 1,
      reworksLeft: 2,
      checkFixes: 0,
      reviews: { security: 'PASS', ux: 'PASS', ui: 'PASS', code: 'PASS' },
    })
    const next = spawnSync('node', [join(dir, 'skill/factory.cjs'), 'next', id], {
      cwd: dir,
      encoding: 'utf8',
      env: isolatedEnv(),
      input: facts,
    })
    expect(next.status).toBe(0)
    expect(run(dir, 'prompt', 'builder', '.', '--job', id).status).toBe(0)
  })
})

describe('054 AC-2: station through the script', () => {
  test('plan prints station and save-plan keeps it in plan.json', () => {
    const dir = repo(`version: 1
name: storefront
stages:
  build:
    worker: builder
    station: review
    checks: true
    next: review
  review:
    workers: [code-reviewer]
    maxReworks: 2
    next:
      changes: build
      pass: land
`)
    mkdirSync(join(dir, 'factory/jobs', '001-station'), { recursive: true })
    const planned = run(dir, 'plan')
    expect(planned.status).toBe(0)
    expect(JSON.parse(planned.stdout).stages.build.station).toBe('review')
    const saved = run(dir, 'save-plan', '001-station')
    expect(saved.status).toBe(0)
    const plan = JSON.parse(readFileSync(join(dir, 'factory/jobs/001-station/plan.json'), 'utf8'))
    expect(plan.stages.build.station).toBe('review')
    const jobPlan = run(dir, 'job-plan', '001-station')
    expect(JSON.parse(jobPlan.stdout).stages.build.station).toBe('review')

    const bad = repo(`version: 1
name: storefront
stages:
  build:
    worker: builder
    station: hiddenvalue
    next: land
`)
    const refused = run(bad, 'validate')
    expect(refused.status).toBe(1)
    expect(refused.stderr).toContain('factory/factory.yaml:6: stages.build.station')
    expect(refused.stderr).not.toContain('hiddenvalue')
  })
})

describe('058: the bundled risk command', () => {
  const runRisk = (dir: string, input: string, ...args: string[]) => {
    const r = spawnSync('node', [join(dir, 'skill/factory.cjs'), 'risk', ...args], {
      cwd: dir,
      encoding: 'utf8',
      env: isolatedEnv(),
      input,
    })
    return { status: r.status, stdout: r.stdout, stderr: r.stderr }
  }
  const jobDir = (dir: string, id: string) => join(dir, 'factory/jobs', id)
  const writeJob = (dir: string, id: string, job: Record<string, unknown>) => {
    mkdirSync(jobDir(dir, id), { recursive: true })
    writeFileSync(join(jobDir(dir, id), 'job.json'), JSON.stringify({ id, ...job }))
  }

  test('normal numstat stdin from a known job prints one low {level, reasons} JSON object', () => {
    const dir = repo(VALID)
    const id = '001-low'
    writeJob(dir, id, {
      round: 1,
      history: [],
      reviews: { code: 'PASS' },
      checks: [{ command: 'npm test', exitCode: 0 }],
      checkFixes: 0,
      verify: 'PASS',
    })
    mkdirSync(join(jobDir(dir, id), 'round-1'), { recursive: true })
    writeFileSync(join(jobDir(dir, id), 'round-1/review-code.md'), 'VERDICT: PASS\nLooks good.\n')
    const r = runRisk(dir, '10\t2\tsrc/a.ts\n', id)
    expect(r.status).toBe(0)
    expect(r.stderr).toBe('')
    expect(JSON.parse(r.stdout)).toEqual({ level: 'low', reasons: [] })
    expect(r.stdout.trim().split('\n')).toHaveLength(1)
  })

  test('binary numstat counts 0 lines but still flags the path; empty or malformed stdin is unknown, never low', () => {
    const dir = repo(VALID)
    const id = '001-binary'
    writeJob(dir, id, {
      round: 1,
      history: [],
      reviews: { code: 'PASS' },
      checks: [{ command: 'npm test', exitCode: 0 }],
      checkFixes: 0,
      verify: 'PASS',
    })
    mkdirSync(join(jobDir(dir, id), 'round-1'), { recursive: true })
    writeFileSync(join(jobDir(dir, id), 'round-1/review-code.md'), 'VERDICT: PASS\nLooks good.\n')
    const binary = runRisk(dir, '-\t-\tsrc/auth/auth.ts\n', id)
    expect(binary.status).toBe(0)
    const parsed = JSON.parse(binary.stdout)
    expect(parsed.level).toBe('high')
    expect(parsed.reasons[0]).toBe('sensitive path (auth): src/auth/auth.ts')
    for (const input of ['', 'not numstat\n']) {
      const r = runRisk(dir, input, id)
      expect(r.status).toBe(0)
      const out = JSON.parse(r.stdout)
      expect(out.level).toBe('medium')
      expect(out.reasons).toContain('unknown: changed files')
      expect(out.reasons).toContain('unknown: change size')
      expect(out.reasons).toContain('unknown: tests')
    }
  })

  test('reads alwaysEscalate from the repo root settings and treats unreadable settings as unknown', () => {
    const dir = repo(VALID)
    rmSync(join(dir, 'factory/factory.yaml'))
    writeFileSync(join(dir, 'factory/settings.json'), JSON.stringify({ alwaysEscalate: ['secret/**'] }))
    const id = '001-esc'
    writeJob(dir, id, {
      round: 1,
      history: [],
      reviews: { code: 'PASS' },
      checks: [{ command: 'npm test', exitCode: 0 }],
      checkFixes: 0,
      verify: 'PASS',
    })
    mkdirSync(join(jobDir(dir, id), 'round-1'), { recursive: true })
    writeFileSync(join(jobDir(dir, id), 'round-1/review-code.md'), 'VERDICT: PASS\nLooks good.\n')
    const r = runRisk(dir, '1\t0\tsecret/key.txt\n', id)
    expect(JSON.parse(r.stdout).level).toBe('high')
    expect(JSON.parse(r.stdout).reasons[0]).toBe('matches alwaysEscalate: secret/key.txt')
    writeFileSync(join(dir, 'factory/settings.json'), '{not json')
    const bad = runRisk(dir, '1\t0\tsrc/a.ts\n', id)
    expect(JSON.parse(bad.stdout).level).toBe('medium')
    expect(JSON.parse(bad.stdout).reasons).toContain('unknown: alwaysEscalate')
  })

  test('counts findings, verifier and scenario failures from the job rounds', () => {
    const dir = repo(VALID)
    const id = '001-high'
    writeJob(dir, id, {
      round: 2,
      history: [{ round: 1, reviews: { code: 'PASS' }, verify: 'FAIL' }],
      verify: 'FAIL',
      reviews: { code: 'PASS' },
      checks: [{ command: 'npm test', exitCode: 0 }],
      checkFixes: 0,
      satisfaction: { passed: 0, total: 2 },
    })
    const round1 = join(jobDir(dir, id), 'round-1')
    const round2 = join(jobDir(dir, id), 'round-2')
    mkdirSync(round1, { recursive: true })
    mkdirSync(round2, { recursive: true })
    writeFileSync(
      join(round1, 'review-code.md'),
      'VERDICT: PASS\nOne blocker.\n\n```findings\n- id: CODE-1\n  severity: blocker\n  file: src/a.ts\n  line: 1\n  claim: bad\n  evidence: saw it\n  suggested_proof: test\n```\n',
    )
    writeFileSync(join(round2, 'review-code.md'), 'VERDICT: PASS\nNo findings block.\n')
    writeFileSync(join(round1, 'scenarios.md'), 'SATISFACTION: 0/2\nfirst: FAIL — broken\nsecond: FAIL — also\n')
    const r = runRisk(dir, '5\t0\tsrc/a.ts\n', id)
    expect(r.status).toBe(0)
    const out = JSON.parse(r.stdout)
    expect(out.level).toBe('high')
    expect(out.reasons).toContain('1 open blocker finding')
    expect(out.reasons).toContain('2 verifier failures')
    expect(out.reasons).toContain('2 scenario failures')
  })

  test('bad usage, bad id and a missing job folder exit 1; both bundles carry the command', () => {
    const dir = repo(VALID)
    const noId = runRisk(dir, '', )
    expect(noId.status).toBe(1)
    expect(noId.stdout).toBe('')
    expect(noId.stderr).toStartWith('Usage: ')
    const badId = runRisk(dir, '', '../evil')
    expect(badId.status).toBe(1)
    expect(badId.stderr).toContain('Bad job id')
    const missing = runRisk(dir, '', '999-missing')
    expect(missing.status).toBe(1)
    expect(missing.stderr).toContain('could not be read')
    for (const file of ['../core/claude/skills/factory/scripts/factory.cjs', '../core/opencode/skills/factory/scripts/factory.cjs']) {
      const text = read(file)
      expect(text).toContain('findings <job id> [root]')
      expect(text).toContain('risk <job id> [root]')
      expect(text).toContain('riskFromSnapshot')
    }
  })
})

// Factory job 059-objective-ui-evidence: the bundled ui-report and ui-checks commands, run with node on temporary
// repos and fake Playwright/axe-core modules (no real browser, no network).
describe('059: the bundled ui-report command', () => {
  const jobPath = (dir: string, id: string, rest = '') => join(dir, 'factory/jobs', id, rest)
  function writeRound(
    dir: string,
    id: string,
    round: number,
    opts: {
      shots?: string[]
      report?: string | object
      review?: string
      spec?: string
      jobDir?: string
    },
  ) {
    const base = opts.jobDir ?? jobPath(dir, id)
    mkdirSync(join(base, `round-${round}`, 'shots'), { recursive: true })
    for (const shot of opts.shots ?? []) writeFileSync(join(base, `round-${round}`, 'shots', shot), '')
    if (opts.report !== undefined) {
      writeFileSync(
        join(base, `round-${round}`, 'shots', 'report.json'),
        typeof opts.report === 'string' ? opts.report : JSON.stringify(opts.report),
      )
    }
    if (opts.review !== undefined) writeFileSync(join(base, `round-${round}`, 'review-ui.md'), opts.review)
    if (opts.spec !== undefined) writeFileSync(join(base, 'spec.md'), opts.spec)
  }
  const runUiReport = (dir: string, ...args: string[]) => run(dir, 'ui-report', ...args)
  const scan = (consoleErrors: string[] = [], a11y: { rule: string; impact: string; selector: string }[] = []) => ({
    consoleErrors,
    a11y,
  })
  const validReport = {
    version: 1,
    screens: [
      {
        slug: 'home',
        url: '/',
        before: scan(['old'], [{ rule: 'color-contrast', impact: 'serious', selector: 'h1' }]),
        after: scan(['old'], [{ rule: 'color-contrast', impact: 'serious', selector: 'h1' }]),
        diffPercent: 4,
      },
    ],
  }

  test('valid report prints the documented JSON for pass and changes', () => {
    const dir = repo(VALID)
    const id = '001-pass'
    writeRound(dir, id, 1, {
      shots: ['home.before.png', 'home.after.png'],
      report: validReport,
      review: 'VERDICT: PASS\nok\n\n## UI checks\ntaken\n- home: console errors 1, serious or critical a11y 1, visual diff 4%\n',
    })
    const pass = runUiReport(dir, id)
    expect(pass.status).toBe(0)
    expect(pass.stderr).toBe('')
    expect(pass.stdout.trim().split('\n')).toHaveLength(1)
    expect(JSON.parse(pass.stdout)).toEqual({
      round: 1,
      outcome: 'pass',
      problems: [],
      changes: [],
      screens: [
        { slug: 'home', consoleErrors: 1, seriousA11y: 1, newConsoleErrors: 0, newSeriousA11y: 0, diffPercent: 4 },
      ],
    })

    const changesDir = repo(VALID)
    const cid = '002-changes'
    writeRound(changesDir, cid, 2, {
      shots: ['home.before.png', 'home.after.png'],
      report: {
        version: 1,
        screens: [
          {
            slug: 'home',
            url: '/',
            before: scan(['old'], []),
            after: scan(['old', 'new1', 'new2'], [{ rule: 'label', impact: 'critical', selector: 'input#q' }]),
            diffPercent: 12.5,
          },
        ],
      },
      review: 'VERDICT: PASS\nok\n\n## UI checks\ntaken\n',
    })
    const changed = runUiReport(changesDir, cid)
    expect(changed.status).toBe(0)
    expect(JSON.parse(changed.stdout)).toEqual({
      round: 2,
      outcome: 'changes',
      problems: [],
      changes: ['home: 2 new console errors', 'home: 1 new serious or critical a11y violation'],
      screens: [
        { slug: 'home', consoleErrors: 3, seriousA11y: 1, newConsoleErrors: 2, newSeriousA11y: 1, diffPercent: 12.5 },
      ],
    })

    // The spec's Allowed UI exceptions waive both.
    writeRound(changesDir, cid, 2, {
      shots: ['home.before.png', 'home.after.png'],
      report: {
        version: 1,
        screens: [
          {
            slug: 'home',
            before: scan(['old'], []),
            after: scan(['old', 'new1', 'new2'], [{ rule: 'label', impact: 'critical', selector: 'input#q' }]),
            diffPercent: 12.5,
          },
        ],
      },
      review: 'VERDICT: PASS\nok\n\n## UI checks\ntaken\n',
      spec: '## Allowed UI exceptions\n- home: console error "new1" is expected\n- home: console error "new2" is expected\n- home: a11y label on input#q is waived\n',
    })
    expect(JSON.parse(runUiReport(changesDir, cid).stdout).outcome).toBe('pass')
  })

  test('missing, bad and partial reports are not_taken; legacy jobs without a UI checks section skip', () => {
    const dir = repo(VALID)
    // Missing report with a UI checks section that says not taken: its reason wins.
    const missing = '003-missing'
    writeRound(dir, missing, 1, {
      shots: ['home.after.png'],
      review: 'VERDICT: PASS\nok\n\n## Screenshots\ntaken\n\n## UI checks\nnot taken: playwright is missing\n',
    })
    expect(JSON.parse(runUiReport(dir, missing).stdout)).toEqual({
      round: 1,
      outcome: 'not_taken',
      notTaken: 'playwright is missing',
      problems: ['report.json is missing'],
      changes: [],
      screens: [],
    })

    // Missing report on an older job with no UI checks section: legacy skip.
    const legacy = '004-legacy'
    writeRound(dir, legacy, 1, { shots: ['home.after.png'], review: 'VERDICT: PASS\nok\n\n## Screenshots\ntaken\n' })
    const leg = JSON.parse(runUiReport(dir, legacy).stdout)
    expect(leg.outcome).toBe('skip')
    expect(leg.notTaken).toBeUndefined()

    // Bad JSON with a UI checks section that says taken: the parser reason is used.
    const bad = '005-bad'
    writeRound(dir, bad, 1, {
      shots: ['home.after.png'],
      report: '{nope',
      review: 'VERDICT: PASS\nok\n\n## UI checks\ntaken\n',
    })
    const badOut = JSON.parse(runUiReport(dir, bad).stdout)
    expect(badOut.outcome).toBe('not_taken')
    expect(badOut.notTaken).toBe('report.json is not valid JSON')
    expect(badOut.problems).toEqual(['report.json is not valid JSON'])

    // Partial report: a shot slug is missing from the report; valid screens still parse.
    const partial = '006-partial'
    writeRound(dir, partial, 1, {
      shots: ['home.after.png', 'checkout.after.png'],
      report: {
        version: 1,
        screens: [{ slug: 'home', after: scan(['x'], []) }],
      },
      review: 'VERDICT: PASS\nok\n\n## UI checks\ntaken\n',
    })
    const part = JSON.parse(runUiReport(dir, partial).stdout)
    expect(part.outcome).toBe('not_taken')
    expect(part.notTaken).toBe('no report entry for checkout')
    expect(part.problems).toEqual(['no report entry for checkout'])
    expect(part.screens.map((s: { slug: string }) => s.slug)).toEqual(['home'])

    // A valid report but the review says not taken: that reason wins.
    const reviewNot = '007-review-not'
    writeRound(dir, reviewNot, 1, {
      shots: ['home.after.png'],
      report: { version: 1, screens: [{ slug: 'home', after: scan([], []) }] },
      review: 'VERDICT: PASS\nok\n\n## UI checks\nnot taken: browser crashed\n',
    })
    const rn = JSON.parse(runUiReport(dir, reviewNot).stdout)
    expect(rn.outcome).toBe('not_taken')
    expect(rn.notTaken).toBe('browser crashed')

    // No shots is skip.
    const noShots = '008-noshots'
    writeRound(dir, noShots, 1, { report: validReport, review: 'VERDICT: PASS\nok\n\n## UI checks\ntaken\n' })
    expect(JSON.parse(runUiReport(dir, noShots).stdout).outcome).toBe('skip')
  })

  test('reads the newest relevant round and the configured layout', () => {
    const dir = repo(VALID)
    const id = '009-rounds'
    writeRound(dir, id, 1, {
      shots: ['home.after.png'],
      report: { version: 1, screens: [{ slug: 'home', after: scan([], []) }] },
      review: 'VERDICT: PASS\nok\n\n## UI checks\ntaken\n',
    })
    writeRound(dir, id, 2, {
      shots: ['home.after.png'],
      report: { version: 1, screens: [{ slug: 'home', after: scan(['new'], []) }] },
      review: 'VERDICT: PASS\nok\n\n## UI checks\ntaken\n',
    })
    mkdirSync(join(jobPath(dir, id), 'round-3'), { recursive: true })
    expect(JSON.parse(runUiReport(dir, id).stdout).round).toBe(2)

    // Configured layout: factory.factoryDir moves the job folders.
    const moved = repo(VALID)
    mkdirSync(join(moved, '.vscode'), { recursive: true })
    writeFileSync(join(moved, '.vscode/settings.json'), JSON.stringify({ 'factory.factoryDir': 'tools/factory' }))
    const movedId = '010-moved'
    const movedBase = join(moved, 'tools/factory/jobs', movedId)
    writeRound(moved, movedId, 1, {
      jobDir: movedBase,
      shots: ['home.after.png'],
      report: { version: 1, screens: [{ slug: 'home', after: scan([], []) }] },
      review: 'VERDICT: PASS\nok\n\n## UI checks\ntaken\n',
    })
    const out = runUiReport(moved, movedId)
    expect(out.status).toBe(0)
    expect(JSON.parse(out.stdout).outcome).toBe('pass')
  })

  test('bad usage, bad id and a missing job folder exit 1; both bundles carry the command', () => {
    const dir = repo(VALID)
    const noId = runUiReport(dir)
    expect(noId.status).toBe(1)
    expect(noId.stdout).toBe('')
    expect(noId.stderr).toStartWith('Usage: ')
    const badId = runUiReport(dir, '../evil')
    expect(badId.status).toBe(1)
    expect(badId.stderr).toContain('Bad job id')
    const missing = runUiReport(dir, '999-missing')
    expect(missing.status).toBe(1)
    expect(missing.stderr).toContain('could not be read')
    for (const file of ['../core/claude/skills/factory/scripts/factory.cjs', '../core/opencode/skills/factory/scripts/factory.cjs']) {
      const text = read(file)
      expect(text).toContain('ui-report <job id> [root]')
      expect(text).toContain('ui-checks <job id> <round> [root]')
      expect(text).toContain('parseUiReport')
    }
  })
})

describe('059: the bundled ui-checks command', () => {
  const FAKE_PLAYWRIGHT = `const fs = require('fs')
const path = require('path')
const config = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fake-config.json'), 'utf8'))
const chromium = {
  async launch(options) {
    if (config.launch === 'fail') throw new Error('browser binary not found')
    if (config.launch === 'bundled-missing' && (!options || !options.channel)) throw new Error('bundled browser missing')
    if (config.launch === 'bundled-missing' && options.channel !== 'chrome') throw new Error('no channel ' + options.channel)
    return {
      async newPage(opts) {
        const handlers = {}
        let current = {}
        return {
          on(event, cb) { handlers[event] = cb },
          async goto(url) {
            if (!url.startsWith('http://localhost:')) throw new Error('refused non-local URL')
            const pathname = new URL(url).pathname
            if (config.failPath && pathname === config.failPath) throw new Error('net::ERR_FAILED')
            current = (config.pages && config.pages[pathname]) || {}
            if (handlers.console) {
              for (const text of current.console || []) handlers.console({ type: () => 'error', text: () => text })
              handlers.console({ type: () => 'log', text: () => 'ignored log' })
            }
            for (const message of current.pageErrors || []) handlers.pageerror && handlers.pageerror(new Error(message))
          },
          async evaluate(arg) {
            if (typeof arg === 'string') return undefined
            return (current.violations || []).map((v) => ({ id: v.id, impact: v.impact || null, nodes: v.nodes || [] }))
          },
          async close() {},
        }
      },
      async close() {},
    }
  },
}
module.exports = { chromium }
`
  const FAKE_AXE = `module.exports = { source: 'window.axe = { run: async () => ({ violations: [] }) }' }\n`

  function installModules(dir: string, config: Record<string, unknown>, opts: { playwright?: boolean; axe?: boolean } = {}) {
    mkdirSync(join(dir, 'node_modules'), { recursive: true })
    writeFileSync(join(dir, 'node_modules/fake-config.json'), JSON.stringify(config))
    if (opts.playwright !== false) {
      mkdirSync(join(dir, 'node_modules/playwright'), { recursive: true })
      writeFileSync(join(dir, 'node_modules/playwright/package.json'), JSON.stringify({ name: 'playwright', version: '1.0.0', main: 'index.js' }))
      writeFileSync(join(dir, 'node_modules/playwright/index.js'), FAKE_PLAYWRIGHT)
    }
    if (opts.axe !== false) {
      mkdirSync(join(dir, 'node_modules/axe-core'), { recursive: true })
      writeFileSync(join(dir, 'node_modules/axe-core/package.json'), JSON.stringify({ name: 'axe-core', version: '1.0.0', main: 'index.js' }))
      writeFileSync(join(dir, 'node_modules/axe-core/index.js'), FAKE_AXE)
    }
  }

  function setConfig(dir: string, config: Record<string, unknown>) {
    writeFileSync(join(dir, 'node_modules/fake-config.json'), JSON.stringify(config))
  }

  function makePng(width: number, height: number, pixel: (x: number, y: number) => [number, number, number, number]): Buffer {
    const raw = Buffer.alloc(height * (1 + width * 4))
    let o = 0
    for (let y = 0; y < height; y++) {
      raw[o++] = 0
      for (let x = 0; x < width; x++) {
        const [r, g, b, a] = pixel(x, y)
        raw[o++] = r
        raw[o++] = g
        raw[o++] = b
        raw[o++] = a
      }
    }
    const chunk = (type: string, data: Buffer) => {
      const len = Buffer.alloc(4)
      len.writeUInt32BE(data.length)
      return Buffer.concat([len, Buffer.from(type, 'ascii'), data, Buffer.alloc(4)])
    }
    const ihdr = Buffer.alloc(13)
    ihdr.writeUInt32BE(width, 0)
    ihdr.writeUInt32BE(height, 4)
    ihdr[8] = 8
    ihdr[9] = 6
    return Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk('IHDR', ihdr),
      chunk('IDAT', deflateSync(raw)),
      chunk('IEND', Buffer.alloc(0)),
    ])
  }

  const ID = '001-ui'
  function uiJob(): string {
    const dir = repo(VALID)
    mkdirSync(join(dir, 'factory/jobs', ID, 'round-1', 'shots'), { recursive: true })
    return dir
  }
  const runChecks = (dir: string, args: string[], input: string) => {
    const r = spawnSync('node', [join(dir, 'skill/factory.cjs'), 'ui-checks', ...args], {
      cwd: dir,
      encoding: 'utf8',
      env: isolatedEnv(),
      input,
    })
    return { status: r.status, stdout: r.stdout, stderr: r.stderr }
  }
  const statePath = (dir: string, round: number) => {
    const jobDir = join(realpathSync(dir), 'factory/jobs', ID)
    const key = createHash('sha256').update(jobDir).digest('hex').slice(0, 16)
    return join(tmpdir(), `factory-ui-checks-${key}-${round}.json`)
  }

  test('before and after scans collect console errors, axe violations and the pixel diff, then write report.json', () => {
    const dir = uiJob()
    installModules(dir, {
      pages: {
        '/': {
          console: ['TypeError: old', 'TypeError: old'],
          pageErrors: ['uncaught old'],
          violations: [{ id: 'color-contrast', impact: 'serious', nodes: [{ impact: null, target: ['h1'] }] }],
        },
        '/old': { console: [], pageErrors: [], violations: [] },
      },
    })
    const shots = join(dir, 'factory/jobs', ID, 'round-1', 'shots')
    // 2x2 images, one of four pixels different: 25%.
    writeFileSync(join(shots, 'home.before.png'), makePng(2, 2, () => [0, 0, 0, 255]))
    writeFileSync(
      join(shots, 'home.after.png'),
      makePng(2, 2, (x, y) => (x === 0 && y === 0 ? [255, 255, 255, 255] : [0, 0, 0, 255])),
    )
    writeFileSync(join(shots, 'new.after.png'), makePng(1, 1, () => [1, 2, 3, 255]))
    writeFileSync(join(shots, 'old.before.png'), makePng(1, 1, () => [4, 5, 6, 255]))
    const before = runChecks(
      dir,
      [ID, '1'],
      JSON.stringify({
        side: 'before',
        port: 4321,
        screens: [
          { slug: 'home', path: '/' },
          { slug: 'old', path: '/old' },
        ],
      }),
    )
    expect(before).toEqual({ status: 0, stdout: '', stderr: '' })
    expect(existsSync(join(shots, 'report.json'))).toBe(false)
    expect(existsSync(statePath(dir, 1))).toBe(true)

    setConfig(dir, {
      pages: {
        '/': {
          console: ['TypeError: new'],
          violations: [
            { id: 'label', impact: 'critical', nodes: [{ impact: 'serious', target: ['input#q'] }] },
            { id: 'image-alt', impact: 'minor', nodes: [{ impact: 'minor', target: ['img'] }] },
          ],
        },
        '/new': { console: [], pageErrors: [], violations: [] },
      },
    })
    const after = runChecks(
      dir,
      [ID, '1'],
      JSON.stringify({
        side: 'after',
        port: 4321,
        screens: [
          { slug: 'home', path: '/' },
          { slug: 'new', path: '/new' },
        ],
      }),
    )
    expect(after).toEqual({ status: 0, stdout: '', stderr: '' })
    expect(existsSync(statePath(dir, 1))).toBe(false)
    const text = readFileSync(join(shots, 'report.json'), 'utf8')
    expect(text.endsWith('\n')).toBe(true)
    const expected = {
      version: 1,
      screens: [
        {
          slug: 'home',
          url: '/',
          before: {
            consoleErrors: ['TypeError: old', 'uncaught old'],
            a11y: [{ rule: 'color-contrast', impact: 'serious', selector: 'h1' }],
          },
          after: {
            consoleErrors: ['TypeError: new'],
            a11y: [
              { rule: 'image-alt', impact: 'minor', selector: 'img' },
              { rule: 'label', impact: 'serious', selector: 'input#q' },
            ],
          },
          diffPercent: 25,
        },
        { slug: 'new', url: '/new', after: { consoleErrors: [], a11y: [] } },
        {
          slug: 'old',
          url: '/old',
          before: {
            consoleErrors: ['TypeError: old', 'uncaught old'],
            a11y: [{ rule: 'color-contrast', impact: 'serious', selector: 'h1' }],
          },
        },
      ],
    }
    // The old screen was scanned before only; its own before scan is what the fake gave for its path.
    expected.screens[2]!.before = { consoleErrors: [], a11y: [] }
    expect(text).toBe(`${JSON.stringify(expected, null, 2)}\n`)
    // The very same report passes the parser and gate when asked for a pass.
    const reportOut = run(dir, 'ui-report', ID)
    expect(JSON.parse(reportOut.stdout).outcome).toBe('changes')
  })

  test('falls back to an installed browser channel when the bundled one is missing', () => {
    const dir = uiJob()
    installModules(dir, { launch: 'bundled-missing', pages: { '/': { console: [], pageErrors: [], violations: [] } } })
    const r = runChecks(dir, [ID, '1'], JSON.stringify({ side: 'before', port: 3000, screens: [{ slug: 'home', path: '/' }] }))
    expect(r).toEqual({ status: 0, stdout: '', stderr: '' })
    rmSync(statePath(dir, 1), { force: true })
  })

  test('missing modules, browser launch failure and page failure exit 1 with clear stderr and no report', () => {
    const noPlaywright = uiJob()
    const stdin = JSON.stringify({ side: 'after', port: 3000, screens: [{ slug: 'home', path: '/' }] })
    const missingPw = runChecks(noPlaywright, [ID, '1'], stdin)
    expect(missingPw.status).toBe(1)
    expect(missingPw.stdout).toBe('')
    expect(missingPw.stderr).toMatch(/^ui-checks: .*playwright/)
    expect(existsSync(join(noPlaywright, 'factory/jobs', ID, 'round-1', 'shots', 'report.json'))).toBe(false)

    const noAxe = uiJob()
    installModules(noAxe, { pages: {} }, { axe: false })
    const missingAxe = runChecks(noAxe, [ID, '1'], stdin)
    expect(missingAxe.status).toBe(1)
    expect(missingAxe.stderr).toMatch(/^ui-checks: .*axe-core/)
    expect(existsSync(join(noAxe, 'factory/jobs', ID, 'round-1', 'shots', 'report.json'))).toBe(false)

    const noLaunch = uiJob()
    installModules(noLaunch, { launch: 'fail', pages: {} })
    const failed = runChecks(noLaunch, [ID, '1'], stdin)
    expect(failed.status).toBe(1)
    expect(failed.stderr).toMatch(/^ui-checks: browser could not start/)
    expect(existsSync(join(noLaunch, 'factory/jobs', ID, 'round-1', 'shots', 'report.json'))).toBe(false)

    const badPage = uiJob()
    installModules(badPage, { failPath: '/bad', pages: {} })
    const pageFail = runChecks(
      badPage,
      [ID, '1'],
      JSON.stringify({ side: 'after', port: 3000, screens: [{ slug: 'home', path: '/bad' }] }),
    )
    expect(pageFail.status).toBe(1)
    expect(pageFail.stderr).toMatch(/^ui-checks: page home could not load/)
    expect(existsSync(join(badPage, 'factory/jobs', ID, 'round-1', 'shots', 'report.json'))).toBe(false)
  })

  test('invalid stdin JSON and bad shapes exit 1 with one stderr line and no report', () => {
    const dir = uiJob()
    installModules(dir, { pages: {} })
    const badInputs = [
      '',
      '{not json',
      '[]',
      '{"side":"sideways","port":1,"screens":[]}',
      '{"side":"after","port":0,"screens":[]}',
      '{"side":"after","port":65536,"screens":[]}',
      '{"side":"after","port":1.5,"screens":[]}',
      '{"side":"after","port":1,"screens":[],"extra":true}',
      '{"side":"after","port":1,"screens":{}}',
      '{"side":"after","port":1,"screens":[{"slug":"Bad","path":"/"}]}',
      '{"side":"after","port":1,"screens":[{"slug":"home","path":"x"}]}',
      '{"side":"after","port":1,"screens":[{"slug":"home","path":"/a b\\nc"}]}',
      '{"side":"after","port":1,"screens":[{"slug":"home","path":"/","extra":1}]}',
      '{"side":"after","port":1,"screens":[{"slug":"home","path":"/"},{"slug":"home","path":"/"}]}',
    ]
    for (const input of badInputs) {
      const r = runChecks(dir, [ID, '1'], input)
      expect([input, r.status, r.stdout]).toEqual([input, 1, ''])
      expect(r.stderr).toStartWith('ui-checks: ')
      expect(r.stderr.trimEnd().split('\n')).toHaveLength(1)
    }
    expect(existsSync(join(dir, 'factory/jobs', ID, 'round-1', 'shots', 'report.json'))).toBe(false)
  })

  test('bad arguments, unsafe id, missing job folder and bad round exit 1', () => {
    const dir = uiJob()
    const usage = runChecks(dir, [], '')
    expect(usage.status).toBe(1)
    expect(usage.stderr).toStartWith('Usage: ')
    const badId = runChecks(dir, ['../evil', '1'], '')
    expect(badId.status).toBe(1)
    expect(badId.stderr).toContain('Bad job id')
    const badRound = runChecks(dir, [ID, 'x'], '')
    expect(badRound.status).toBe(1)
    expect(badRound.stderr).toContain('Bad round')
    const missing = runChecks(dir, ['999-missing', '1'], '')
    expect(missing.status).toBe(1)
    expect(missing.stderr).toContain('could not be read')
    const extra = runChecks(dir, [ID, '1', '.', 'extra'], '')
    expect(extra.status).toBe(1)
    expect(extra.stderr).toStartWith('Usage: ')
  })

  test('undecodable images or different dimensions fail clearly and write no report', () => {
    const dir = uiJob()
    installModules(dir, { pages: { '/': { console: [], pageErrors: [], violations: [] } } })
    const shots = join(dir, 'factory/jobs', ID, 'round-1', 'shots')
    writeFileSync(join(shots, 'home.before.png'), makePng(2, 2, () => [0, 0, 0, 255]))
    writeFileSync(join(shots, 'home.after.png'), makePng(3, 2, () => [0, 0, 0, 255]))
    expect(
      runChecks(
        dir,
        [ID, '1'],
        JSON.stringify({ side: 'before', port: 3000, screens: [{ slug: 'home', path: '/' }] }),
      ).status,
    ).toBe(0)
    const mismatch = runChecks(
      dir,
      [ID, '1'],
      JSON.stringify({ side: 'after', port: 3000, screens: [{ slug: 'home', path: '/' }] }),
    )
    expect(mismatch.status).toBe(1)
    expect(mismatch.stderr).toMatch(/^ui-checks: screenshots for home could not be compared: .*dimensions/)
    expect(existsSync(join(shots, 'report.json'))).toBe(false)

    writeFileSync(join(shots, 'home.after.png'), 'not a png')
    const corrupt = runChecks(
      dir,
      [ID, '1'],
      JSON.stringify({ side: 'after', port: 3000, screens: [{ slug: 'home', path: '/' }] }),
    )
    expect(corrupt.status).toBe(1)
    expect(corrupt.stderr).toMatch(/^ui-checks: screenshots for home could not be compared: not a PNG file/)
    expect(existsSync(join(shots, 'report.json'))).toBe(false)
  })

  test('honors the configured layout for report.json', () => {
    const dir = repo(VALID)
    mkdirSync(join(dir, '.vscode'), { recursive: true })
    writeFileSync(join(dir, '.vscode/settings.json'), JSON.stringify({ 'factory.factoryDir': 'tools/factory' }))
    mkdirSync(join(dir, 'tools/factory/jobs', ID, 'round-2', 'shots'), { recursive: true })
    installModules(dir, { pages: { '/': { console: [], pageErrors: [], violations: [] } } })
    expect(
      runChecks(
        dir,
        [ID, '2'],
        JSON.stringify({ side: 'before', port: 3000, screens: [{ slug: 'home', path: '/' }] }),
      ).status,
    ).toBe(0)
    expect(
      runChecks(
        dir,
        [ID, '2'],
        JSON.stringify({ side: 'after', port: 3000, screens: [{ slug: 'home', path: '/' }] }),
      ).status,
    ).toBe(0)
    const report = join(dir, 'tools/factory/jobs', ID, 'round-2', 'shots', 'report.json')
    expect(existsSync(report)).toBe(true)
    expect(JSON.parse(readFileSync(report, 'utf8')).screens[0].slug).toBe('home')
  })
})

// Factory job 060-job-retrospectives: the bundled retro-due and learn commands, run with node on temporary repos.
describe('060: the bundled retro-due and learn commands', () => {
  const ID = '001-retro'
  const SECOND = '002-second'
  const RETRO = `RETRO: merged
CATEGORY: test-gap

## Outcome
The checks missed a scenario.

## Lessons
- Add a scenario test.
- Run the new check before review.

## Actions
- check: add the scenario
`
  const jobDir = (dir: string, id: string) => join(dir, 'factory/jobs', id)
  function retroRepo(): string {
    const dir = repo(VALID)
    for (const id of [ID, SECOND]) {
      mkdirSync(jobDir(dir, id), { recursive: true })
      writeFileSync(join(jobDir(dir, id), 'job.json'), JSON.stringify({ id, stage: 'merged' }))
    }
    return dir
  }
  function tree(dir: string): Record<string, string> {
    const out: Record<string, string> = {}
    const walk = (at: string) => {
      for (const entry of readdirSync(at, { withFileTypes: true })) {
        const path = join(at, entry.name)
        if (entry.isDirectory()) walk(path)
        else out[path.slice(dir.length)] = readFileSync(path, 'utf8')
      }
    }
    walk(dir)
    return out
  }
  const learningLines = (dir: string, file = 'factory/learnings.md') =>
    readFileSync(join(dir, file), 'utf8').split('\n').filter((l) => l.startsWith('- '))

  test('usage and both identical bundles carry both commands', () => {
    const claude = read('../core/claude/skills/factory/scripts/factory.cjs')
    const opencode = read('../core/opencode/skills/factory/scripts/factory.cjs')
    expect(opencode).toBe(claude)
    for (const s of ['retro-due <job id> <stage> [root]', 'learn <job id> [root]']) expect(claude).toContain(s)
    expect(read('scripts/factory-cli.ts')).toContain('retro-due <job id>')
    expect(read('scripts/factory-cli.ts')).toContain('learn <job id>')
  })

  test('retro-due prints {due} from retroDue and is read-only', () => {
    const dir = retroRepo()
    const before = tree(dir)
    expect(run(dir, 'retro-due', ID, 'merged')).toEqual({ status: 0, stdout: '{"due":true}\n', stderr: '' })
    expect(run(dir, 'retro-due', ID, 'needs-human')).toEqual({ status: 0, stdout: '{"due":true}\n', stderr: '' })
    expect(run(dir, 'retro-due', ID, 'spec')).toEqual({ status: 0, stdout: '{"due":false}\n', stderr: '' })
    expect(run(dir, 'retro-due', ID, 'review')).toEqual({ status: 0, stdout: '{"due":false}\n', stderr: '' })
    expect(tree(dir)).toEqual(before)

    writeFileSync(
      join(jobDir(dir, ID), 'job.json'),
      JSON.stringify({ id: ID, stage: 'needs-human', retro: { stages: ['needs-human'], category: 'other', at: 'x' } }),
    )
    expect(run(dir, 'retro-due', ID, 'needs-human').stdout).toBe('{"due":false}\n')
    expect(run(dir, 'retro-due', ID, 'merged').stdout).toBe('{"due":true}\n')
    writeFileSync(
      join(jobDir(dir, ID), 'job.json'),
      JSON.stringify({ id: ID, stage: 'merged', retro: { stages: ['needs-human', 'merged'], at: 'x' } }),
    )
    expect(run(dir, 'retro-due', ID, 'needs-human').stdout).toBe('{"due":false}\n')
    expect(run(dir, 'retro-due', ID, 'merged').stdout).toBe('{"due":false}\n')
    expect(existsSync(join(dir, 'factory/learnings.md'))).toBe(false)
  })

  test('learn merges a valid retro.md into the learnings file, dedupes across runs and writes only that file', () => {
    const dir = retroRepo()
    writeFileSync(join(jobDir(dir, ID), 'retro.md'), RETRO)
    const before = tree(dir)
    const first = run(dir, 'learn', ID)
    expect(first).toEqual({
      status: 0,
      stdout: `${JSON.stringify({ ok: true, stage: 'merged', category: 'test-gap', lessons: 2, added: 2, total: 2, problems: [] })}\n`,
      stderr: '',
    })
    const after = tree(dir)
    expect(Object.keys(after).sort()).toEqual([...Object.keys(before), '/factory/learnings.md'].sort())
    for (const key of Object.keys(before)) expect(after[key]).toBe(before[key])
    const text = readFileSync(join(dir, 'factory/learnings.md'), 'utf8')
    expect(text).toStartWith('# Learnings\n\n')
    expect(text).toContain('Evidence from past jobs\' retrospectives, not rules.')
    expect(learningLines(dir)).toEqual([
      '- 001-retro [test-gap] Add a scenario test.',
      '- 001-retro [test-gap] Run the new check before review.',
    ])

    // Same normalized lesson plus a new one from a second job: only the new one is added.
    writeFileSync(
      join(jobDir(dir, SECOND), 'retro.md'),
      RETRO.replace('- Add a scenario test.', '- add A scenario test').replace('- Run the new check before review.', '- Check the lock first.'),
    )
    const second = run(dir, 'learn', SECOND)
    expect(JSON.parse(second.stdout)).toEqual({
      ok: true,
      stage: 'merged',
      category: 'test-gap',
      lessons: 2,
      added: 1,
      total: 3,
      problems: [],
    })
    expect(learningLines(dir)).toEqual([
      '- 001-retro [test-gap] Add a scenario test.',
      '- 001-retro [test-gap] Run the new check before review.',
      '- 002-second [test-gap] Check the lock first.',
    ])
    expect(JSON.parse(run(dir, 'learn', ID).stdout)).toMatchObject({ ok: true, added: 0, total: 3 })
  })

  test('learn caps the file at 40 lines, dropping the oldest', () => {
    const dir = retroRepo()
    const old = Array.from({ length: 40 }, (_, i) => `- ${String(i).padStart(3, '0')}-old [tooling] Old lesson ${i}`).join('\n')
    writeFileSync(join(dir, 'factory/learnings.md'), `# tampered\n${old}\n`)
    writeFileSync(join(jobDir(dir, ID), 'retro.md'), RETRO)
    const r = run(dir, 'learn', ID)
    expect(JSON.parse(r.stdout)).toMatchObject({ ok: true, added: 2, total: 40 })
    const lines = learningLines(dir)
    expect(lines).toHaveLength(40)
    expect(lines[0]).toBe('- 002-old [tooling] Old lesson 2')
    expect(lines[38]).toBe('- 001-retro [test-gap] Add a scenario test.')
    expect(lines[39]).toBe('- 001-retro [test-gap] Run the new check before review.')
    expect(readFileSync(join(dir, 'factory/learnings.md'), 'utf8').startsWith('# Learnings\n\n')).toBe(true)
  })

  test('learn writes nothing and exits 0 with ok:false for a missing or malformed retro', () => {
    const dir = retroRepo()
    const before = tree(dir)
    const missing = run(dir, 'learn', ID)
    expect(missing.status).toBe(0)
    const missingJson = JSON.parse(missing.stdout)
    expect(missingJson).toMatchObject({ ok: false, added: 0, total: 0 })
    expect(Array.isArray(missingJson.problems)).toBe(true)
    expect(missingJson.problems.length).toBeGreaterThan(0)
    expect(tree(dir)).toEqual(before)
    expect(existsSync(join(dir, 'factory/learnings.md'))).toBe(false)

    for (const bad of ['', 'RETRO: approved\nCATEGORY: tooling\n\n## Outcome\nx\n', 'RETRO: merged\nCATEGORY: tooling\n\n## Lessons\n- x\n']) {
      writeFileSync(join(jobDir(dir, ID), 'retro.md'), bad)
      const snapshot = tree(dir)
      const r = run(dir, 'learn', ID)
      expect(r.status).toBe(0)
      const out = JSON.parse(r.stdout)
      expect(out.ok).toBe(false)
      expect(out.problems.length).toBeGreaterThan(0)
      expect(tree(dir)).toEqual(snapshot)
      expect(existsSync(join(dir, 'factory/learnings.md'))).toBe(false)
    }
  })

  test('learn uses the configured learnings path', () => {
    const dir = retroRepo()
    mkdirSync(join(dir, '.vscode'), { recursive: true })
    writeFileSync(join(dir, '.vscode/settings.json'), JSON.stringify({ 'factory.paths': { learnings: 'docs/learnings.md' } }))
    mkdirSync(join(dir, 'docs'), { recursive: true })
    writeFileSync(join(jobDir(dir, ID), 'retro.md'), RETRO)
    expect(run(dir, 'learn', ID).status).toBe(0)
    expect(existsSync(join(dir, 'docs/learnings.md'))).toBe(true)
    expect(existsSync(join(dir, 'factory/learnings.md'))).toBe(false)
    expect(learningLines(dir, 'docs/learnings.md')).toHaveLength(2)
  })

  test('bad usage, an unsafe id and a missing job folder print to stderr and exit 1', () => {
    const dir = retroRepo()
    for (const args of [
      ['retro-due'],
      ['retro-due', ID],
      ['retro-due', ID, 'merged', '.', 'extra'],
      ['learn'],
      ['learn', ID, '.', 'extra'],
    ]) {
      const r = run(dir, ...args)
      expect([args, r.status, r.stdout]).toEqual([args, 1, ''])
      expect(r.stderr).toStartWith('Usage: ')
    }
    for (const id of ['..', '.', '../escape', 'a/b', 'a\\b', '-x', '']) {
      for (const args of [['retro-due', id, 'merged'], ['learn', id]]) {
        const r = run(dir, ...args)
        expect([id, args[0], r.status, r.stdout]).toEqual([id, args[0], 1, ''])
        expect(r.stderr).toContain('Bad job id:')
      }
    }
    expect(existsSync(join(dir, 'factory/escape'))).toBe(false)
    for (const args of [['retro-due', '999-missing', 'merged'], ['learn', '999-missing']]) {
      const r = run(dir, ...args)
      expect([args, r.status, r.stdout]).toEqual([args, 1, ''])
      expect(r.stderr).toContain('factory/jobs/999-missing: could not be read (ENOENT)')
    }
  })
})


// Factory job 061-grade-stage-scorers: the bundled scorers, score-plan, record-score and score-error commands, run
// with node on temporary repos.
describe('061: the bundled scorer commands', () => {
  const ID = '061-scored'
  const SCORER = `---
name: spec-quality
targets: [spec, build, reviews, verify, task]
samplingRate: 100
passingScore: 1
labels:
  - value: weak
    score: 0
  - value: strong
    score: 1
model: haiku
---
Judge the artifacts.
`
  const VERSION = scorerVersion(SCORER)
  const jobDir = (dir: string, id = ID) => join(dir, 'factory/jobs', id)
  const writeScorer = (dir: string, text = SCORER, folder = 'spec-quality', base = 'factory/scorers') => {
    mkdirSync(join(dir, base, folder), { recursive: true })
    writeFileSync(join(dir, base, folder, 'scorer.md'), text)
  }
  const writeJob = (dir: string, stage = 'merged', id = ID) => {
    mkdirSync(jobDir(dir, id), { recursive: true })
    writeFileSync(join(jobDir(dir, id), 'job.json'), JSON.stringify({ id, title: 'A job', feature: 'Do it', stage }))
  }
  const snapshot = (dir: string): Record<string, string> => {
    const out: Record<string, string> = {}
    const walk = (at: string) => {
      for (const entry of readdirSync(at, { withFileTypes: true })) {
        const path = join(at, entry.name)
        if (entry.isDirectory()) walk(path)
        else if (entry.isFile()) out[path.slice(dir.length)] = readFileSync(path, 'utf8')
      }
    }
    walk(dir)
    return out
  }
  const written = (dir: string, file: string) => join(dir, 'factory/jobs', ID, 'scores', file)

  test('usage names all four commands, both bundles are identical, and the script runs no shell or git', () => {
    const claude = read('../core/claude/skills/factory/scripts/factory.cjs')
    const opencode = read('../core/opencode/skills/factory/scripts/factory.cjs')
    expect(opencode).toBe(claude)
    for (const s of [
      'scorers [root]',
      'score-plan <job id> [root]',
      'record-score <job id> <scorer> [root]',
      'score-error <job id> <scorer> [root]',
    ])
      expect(claude).toContain(s)
    const source = read('scripts/factory-cli.ts')
    for (const s of ['scorers [root]', 'score-plan <job id>', 'record-score <job id>', 'score-error <job id>']) expect(source).toContain(s)
    expect(source).not.toMatch(/child_process|execSync|spawnSync|execFile/)
  })

  test('scorers validates the folder, skips missing folders, reports problems with exit 1 and never follows symlinks', () => {
    const empty = repo(VALID)
    expect(run(empty, 'scorers')).toEqual({ status: 0, stdout: '{"scorers":[],"problems":[]}\n', stderr: '' })
    expect(run(empty, 'scorers', '.').status).toBe(0)

    const dir = repo(VALID)
    writeScorer(dir)
    const ok = run(dir, 'scorers')
    expect(ok).toEqual({
      status: 0,
      stdout: `${JSON.stringify({
        scorers: [
          {
            name: 'spec-quality',
            targets: ['spec', 'build', 'reviews', 'verify', 'task'],
            samplingRate: 100,
            passingScore: 1,
            labels: [
              { value: 'weak', score: 0 },
              { value: 'strong', score: 1 },
            ],
            model: 'haiku',
            path: 'factory/scorers/spec-quality/scorer.md',
            version: VERSION,
          },
        ],
        problems: [],
      })}\n`,
      stderr: '',
    })
    expect(ok.stdout).not.toContain('Judge the artifacts')

    // Hidden folders are skipped; missing scorer.md, an invalid file and a symlinked folder or file are problems.
    mkdirSync(join(dir, 'factory/scorers/.hidden'), { recursive: true })
    writeFileSync(join(dir, 'factory/scorers/.hidden/scorer.md'), 'not a scorer')
    mkdirSync(join(dir, 'factory/scorers/missing'), { recursive: true })
    writeScorer(dir, SCORER, 'bad')
    const bad = run(dir, 'scorers')
    expect(bad.status).toBe(1)
    const out = JSON.parse(bad.stdout)
    expect(out.scorers.map((s: { name: string }) => s.name)).toEqual(['spec-quality'])
    const paths = out.problems.map((p: { path: string; file: string; line: number }) => `${p.file}:${p.line}:${p.path}`)
    expect(paths).toContain('factory/scorers/missing/scorer.md:1:')
    expect(paths).toContain('factory/scorers/bad/scorer.md:2:name')
    expect(bad.stderr).toBe('')

    const linked = repo(VALID)
    writeScorer(linked)
    writeFileSync(join(linked, 'elsewhere.md'), SCORER)
    mkdirSync(join(linked, 'factory/scorers/linked'), { recursive: true })
    symlinkSync(join(linked, 'elsewhere.md'), join(linked, 'factory/scorers/linked/scorer.md'))
    symlinkSync(join(linked, 'factory/scorers/spec-quality'), join(linked, 'factory/scorers/linked-folder'))
    const r = run(linked, 'scorers')
    expect(r.status).toBe(1)
    expect(JSON.parse(r.stdout).scorers.map((s: { name: string }) => s.name)).toEqual(['spec-quality'])
    expect(r.stdout).toContain('symbolic link')

    const usage = run(empty, 'scorers', '.', 'extra')
    expect(usage.status).toBe(1)
    expect(usage.stderr).toStartWith('Usage: ')
  })

  test('score-plan is read-only, lists due scorers with sorted artifacts, and handles stages, sampling and targets', () => {
    const dir = repo(VALID)
    writeScorer(dir)
    writeJob(dir, 'merged')
    const folder = jobDir(dir)
    writeFileSync(join(folder, 'spec.md'), '# Spec')
    writeFileSync(join(folder, 'build.md'), '# Build')
    mkdirSync(join(folder, 'round-1'), { recursive: true })
    mkdirSync(join(folder, 'round-2'), { recursive: true })
    mkdirSync(join(folder, 'round-10'), { recursive: true })
    writeFileSync(join(folder, 'round-1/review-code.md'), 'VERDICT: PASS')
    writeFileSync(join(folder, 'round-1/verify.md'), 'VERDICT: PASS')
    writeFileSync(join(folder, 'round-2/review-security.md'), 'VERDICT: PASS')
    writeFileSync(join(folder, 'round-10/verify.md'), 'VERDICT: PASS')
    // Non-review files and symlinks are not artifacts.
    writeFileSync(join(folder, 'round-1/notes.md'), 'x')
    symlinkSync(join(folder, 'spec.md'), join(folder, 'round-1/verify.md.bak'))
    const before = snapshot(dir)
    const r = run(dir, 'score-plan', ID)
    expect(r.status).toBe(0)
    expect(r.stderr).toBe('')
    expect(JSON.parse(r.stdout)).toEqual({
      finished: true,
      scorers: [
        {
          name: 'spec-quality',
          version: VERSION,
          path: 'factory/scorers/spec-quality/scorer.md',
          output: `factory/jobs/${ID}/scores/spec-quality.json`,
          targets: ['spec', 'build', 'reviews', 'verify', 'task'],
          artifacts: {
            spec: [`factory/jobs/${ID}/spec.md`],
            build: [`factory/jobs/${ID}/build.md`],
            reviews: [`factory/jobs/${ID}/round-1/review-code.md`, `factory/jobs/${ID}/round-2/review-security.md`],
            verify: [`factory/jobs/${ID}/round-1/verify.md`, `factory/jobs/${ID}/round-10/verify.md`],
            task: [`factory/jobs/${ID}/job.json`],
          },
          labels: [
            { value: 'weak', score: 0 },
            { value: 'strong', score: 1 },
          ],
          passingScore: 1,
          model: 'haiku',
        },
      ],
      problems: [],
    })
    expect(snapshot(dir)).toEqual(before)

    // In-progress stages: finished false and no scorers, problems still listed.
    writeJob(dir, 'build')
    writeScorer(dir, SCORER, 'bad')
    const progress = run(dir, 'score-plan', ID)
    expect(progress.status).toBe(0)
    const parsed = JSON.parse(progress.stdout)
    expect(parsed.finished).toBe(false)
    expect(parsed.scorers).toEqual([])
    expect(parsed.problems.length).toBe(1)
    expect(parsed.problems[0].file).toBe('factory/scorers/bad/scorer.md')

    // Missing scorers folder means no scoring; missing job folder is exit 1.
    const noScorers = repo(VALID)
    writeJob(noScorers, 'merged')
    expect(run(noScorers, 'score-plan', ID)).toEqual({
      status: 0,
      stdout: '{"finished":true,"scorers":[],"problems":[]}\n',
      stderr: '',
    })
    expect(run(noScorers, 'score-plan', 'missing-job').status).toBe(1)
    expect(run(noScorers, 'score-plan', '../bad').status).toBe(1)
    const usage = run(noScorers, 'score-plan')
    expect(usage.status).toBe(1)
    expect(usage.stderr).toStartWith('Usage: ')

    // Sampling by job-id hash and matching targets.
    const sampled = repo(VALID)
    writeJob(sampled, 'merged')
    writeFileSync(join(jobDir(sampled), 'spec.md'), '# Spec')
    const bucket = fnv1a32(ID) % 100
    writeScorer(sampled, SCORER.replace('samplingRate: 100', `samplingRate: ${bucket}`), 'spec-quality')
    expect(JSON.parse(run(sampled, 'score-plan', ID).stdout).scorers).toEqual([])
    writeScorer(sampled, SCORER.replace('samplingRate: 100', `samplingRate: ${bucket + 1}`), 'spec-quality')
    expect(JSON.parse(run(sampled, 'score-plan', ID).stdout).scorers).toHaveLength(1)
    writeScorer(sampled, SCORER.replace('samplingRate: 100', 'samplingRate: 0'), 'spec-quality')
    expect(JSON.parse(run(sampled, 'score-plan', ID).stdout).scorers).toEqual([])
    writeScorer(sampled, SCORER.replace('targets: [spec, build, reviews, verify, task]', 'targets: [verify]'), 'spec-quality')
    expect(JSON.parse(run(sampled, 'score-plan', ID).stdout).scorers).toEqual([])

    // A scorer with only a task target matches because job.json is a regular file.
    writeScorer(sampled, SCORER.replace('targets: [spec, build, reviews, verify, task]', 'targets: [task]'), 'spec-quality')
    expect(JSON.parse(run(sampled, 'score-plan', ID).stdout).scorers[0].artifacts).toEqual({
      task: [`factory/jobs/${ID}/job.json`],
    })
  })

  test('score-plan and the score commands use the configured layouts', () => {
    const dir = repo(VALID)
    mkdirSync(join(dir, '.vscode'), { recursive: true })
    writeFileSync(
      join(dir, '.vscode/settings.json'),
      JSON.stringify({
        'factory.paths': { jobs: 'work/jobs', scorers: 'docs/scorers' },
      }),
    )
    writeScorer(dir, SCORER, 'spec-quality', 'docs/scorers')
    mkdirSync(join(dir, 'work/jobs', ID), { recursive: true })
    writeFileSync(join(dir, 'work/jobs', ID, 'job.json'), JSON.stringify({ id: ID, title: 'A', feature: 'B', stage: 'merged' }))
    const r = run(dir, 'score-plan', ID)
    expect(r.status).toBe(0)
    const plan = JSON.parse(r.stdout)
    expect(plan.scorers[0].path).toBe('docs/scorers/spec-quality/scorer.md')
    expect(plan.scorers[0].output).toBe(`work/jobs/${ID}/scores/spec-quality.json`)
    expect(plan.scorers[0].artifacts.task).toEqual([`work/jobs/${ID}/job.json`])

    mkdirSync(join(dir, 'work/jobs', ID, 'scores'), { recursive: true })
    writeFileSync(
      join(dir, 'work/jobs', ID, 'scores/spec-quality.json'),
      JSON.stringify({ label: 'strong', score: 1, rationale: 'Good.' }),
    )
    const rec = run(dir, 'record-score', ID, 'spec-quality')
    expect(rec.status).toBe(0)
    expect(readFileSync(join(dir, 'work/jobs', ID, 'scores/spec-quality.json'), 'utf8')).toBe(
      `${JSON.stringify({ label: 'strong', score: 1, rationale: 'Good.', version: VERSION })}\n`,
    )
  })

  test('record-score rewrites a valid result canonically and writes nothing for a missing or malformed one', () => {
    const dir = repo(VALID)
    writeScorer(dir)
    writeJob(dir, 'merged')
    // No scores folder yet: ok:false, no write, no directory created.
    const missing = run(dir, 'record-score', ID, 'spec-quality')
    expect(missing.status).toBe(0)
    expect(JSON.parse(missing.stdout)).toMatchObject({ ok: false })
    expect(JSON.parse(missing.stdout).problems.length).toBeGreaterThan(0)
    expect(existsSync(written(dir, 'spec-quality.json'))).toBe(false)
    expect(existsSync(join(jobDir(dir), 'scores'))).toBe(false)

    mkdirSync(join(jobDir(dir), 'scores'), { recursive: true })
    const malformed = JSON.stringify({ label: 'unknown-secret-label', score: 1, rationale: 'x' })
    writeFileSync(written(dir, 'spec-quality.json'), malformed)
    const bad = run(dir, 'record-score', ID, 'spec-quality')
    expect(bad.status).toBe(0)
    const badOut = JSON.parse(bad.stdout)
    expect(badOut.ok).toBe(false)
    expect(badOut.problems.length).toBeGreaterThan(0)
    expect(bad.stdout).not.toContain('unknown-secret-label')
    expect(readFileSync(written(dir, 'spec-quality.json'), 'utf8')).toBe(malformed)

    writeFileSync(
      written(dir, 'spec-quality.json'),
      JSON.stringify({
        label: ' strong ',
        score: 1,
        rationale: '  Clear evidence.\r\nSecond line. ',
        version: 'old',
        extra: 'ignored',
      }),
    )
    const jobBefore = readFileSync(join(jobDir(dir), 'job.json'), 'utf8')
    const ok = run(dir, 'record-score', ID, 'spec-quality')
    expect(ok).toEqual({
      status: 0,
      stdout: `${JSON.stringify({ ok: true, label: 'strong', score: 1, version: VERSION })}\n`,
      stderr: '',
    })
    expect(readFileSync(written(dir, 'spec-quality.json'), 'utf8')).toBe(
      `${JSON.stringify({ label: 'strong', score: 1, rationale: 'Clear evidence.\nSecond line.', version: VERSION })}\n`,
    )
    expect(readFileSync(join(jobDir(dir), 'job.json'), 'utf8')).toBe(jobBefore)
  })

  test('record-score and score-error refuse bad usage, ids, names, missing or invalid scorers and symlinks', () => {
    const dir = repo(VALID)
    writeScorer(dir)
    writeJob(dir, 'merged')
    const usage = run(dir, 'record-score', ID)
    expect(usage.status).toBe(1)
    expect(usage.stderr).toStartWith('Usage: ')
    const usage2 = run(dir, 'score-error', ID)
    expect(usage2.status).toBe(1)
    expect(usage2.stderr).toStartWith('Usage: ')
    for (const cmd of ['record-score', 'score-error']) {
      expect(run(dir, cmd, '../bad', 'spec-quality').status).toBe(1)
      expect(run(dir, cmd, ID, 'Bad_Name').status).toBe(1)
      expect(run(dir, cmd, 'missing-job', 'spec-quality').status).toBe(1)
      const noScorer = run(dir, cmd, ID, 'missing-scorer')
      expect(noScorer.status).toBe(1)
      expect(noScorer.stderr).not.toBe('')
    }
    // Invalid scorer file: print its problem, exit 1.
    writeScorer(dir, SCORER.replace('model: haiku', 'model: bogus-model'), 'bad')
    const invalid = run(dir, 'record-score', ID, 'bad')
    expect(invalid.status).toBe(1)
    expect(invalid.stderr).toContain('factory/scorers/bad/scorer.md:')
    expect(invalid.stderr).not.toContain('bogus-model')

    // Symlinked scores folder and result file are refused with exit 1.
    const folderDir = repo(VALID)
    writeScorer(folderDir)
    writeJob(folderDir, 'merged')
    mkdirSync(join(folderDir, 'outside'), { recursive: true })
    symlinkSync(join(folderDir, 'outside'), join(jobDir(folderDir), 'scores'), 'dir')
    const linkedFolder = run(folderDir, 'record-score', ID, 'spec-quality')
    expect(linkedFolder.status).toBe(1)
    expect(linkedFolder.stderr).toContain('symbolic link')
    const linkedFolderError = run(folderDir, 'score-error', ID, 'spec-quality')
    expect(linkedFolderError.status).toBe(1)
    expect(linkedFolderError.stderr).toContain('symbolic link')
    expect(readdirSync(join(folderDir, 'outside'))).toEqual([])
    // A second dir for the file symlink case.
    const fileDir = repo(VALID)
    writeScorer(fileDir)
    writeJob(fileDir, 'merged')
    mkdirSync(join(jobDir(fileDir), 'scores'), { recursive: true })
    writeFileSync(join(fileDir, 'outside.json'), '{"label":"weak","score":0,"rationale":"x"}')
    symlinkSync(join(fileDir, 'outside.json'), written(fileDir, 'spec-quality.json'))
    const linkedFile = run(fileDir, 'record-score', ID, 'spec-quality')
    expect(linkedFile.status).toBe(1)
    expect(linkedFile.stderr).toContain('symbolic link')
    expect(readFileSync(join(fileDir, 'outside.json'), 'utf8')).toBe('{"label":"weak","score":0,"rationale":"x"}')
    const linkedFileError = run(fileDir, 'score-error', ID, 'spec-quality')
    expect(linkedFileError.status).toBe(1)
    expect(readFileSync(join(fileDir, 'outside.json'), 'utf8')).toBe('{"label":"weak","score":0,"rationale":"x"}')
  })

  test('score-error records a missing result, a malformed result without echoing its text, and creates scores/', () => {
    const dir = repo(VALID)
    writeScorer(dir)
    writeJob(dir, 'needs-human')
    const missing = run(dir, 'score-error', ID, 'spec-quality')
    expect(missing).toEqual({
      status: 0,
      stdout: `${JSON.stringify({ ok: true, error: 'result file is missing', version: VERSION })}\n`,
      stderr: '',
    })
    expect(readFileSync(written(dir, 'spec-quality.json'), 'utf8')).toBe(
      `${JSON.stringify({ error: 'result file is missing', version: VERSION })}\n`,
    )
    writeFileSync(written(dir, 'spec-quality.json'), 'SECRET_RESULT_TEXT not json')
    const malformed = run(dir, 'score-error', ID, 'spec-quality')
    expect(malformed.status).toBe(0)
    expect(malformed.stdout).not.toContain('SECRET_RESULT_TEXT')
    expect(readFileSync(written(dir, 'spec-quality.json'), 'utf8')).not.toContain('SECRET_RESULT_TEXT')
    expect(JSON.parse(readFileSync(written(dir, 'spec-quality.json'), 'utf8'))).toEqual({
      error: 'result is not valid JSON',
      version: VERSION,
    })
    // A symlinked scores folder is refused and never followed.
    const linked = repo(VALID)
    writeScorer(linked)
    writeJob(linked, 'merged')
    mkdirSync(join(linked, 'outside'), { recursive: true })
    symlinkSync(join(linked, 'outside'), join(jobDir(linked), 'scores'), 'dir')
    const refused = run(linked, 'score-error', ID, 'spec-quality')
    expect(refused.status).toBe(1)
    expect(refused.stderr).toContain('symbolic link')
    expect(existsSync(join(linked, 'outside/spec-quality.json'))).toBe(false)
  })
})
