import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { checkStages } from '../lib/doctor.mjs'
import { candidates } from '../lib/promote.mjs'
import { publicUrl } from '../lib/source.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const BIN = join(ROOT, 'bin/river.mjs')
const ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('FACTORY_') && !k.startsWith('GIT_'))),
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com',
}

let tmp
const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { env: ENV, encoding: 'utf8' }).trim()
const cli = (...args) => {
  const r = spawnSync('node', [BIN, ...args], { env: ENV, encoding: 'utf8' })
  return { code: r.status, out: r.stdout + r.stderr }
}
const read = (...p) => readFileSync(join(...p), 'utf8')
const write = (path, text) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

// A river source with tag v0.1.0, made from this checkout's files.
function makeCore() {
  const core = join(tmp, `core-${Math.random().toString(36).slice(2, 8)}`)
  mkdirSync(core)
  for (const p of ['core', 'templates', 'FOUNDATIONS.md', 'package.json']) cpSync(join(ROOT, p), join(core, p), { recursive: true })
  git(core, 'init', '-q', '-b', 'main')
  git(core, 'add', '-A')
  git(core, 'commit', '-q', '-m', 'v0.1.0')
  git(core, 'tag', 'v0.1.0')
  return core
}

function makeRepo() {
  const repo = mkdtempSync(join(tmp, 'repo-'))
  git(repo, 'init', '-q', '-b', 'main')
  return repo
}

before(() => {
  tmp = mkdtempSync(join(tmpdir(), 'river-test-'))
})
after(() => rmSync(tmp, { recursive: true, force: true }))

describe('init', () => {
  test('installs both harnesses, the boilerplate, the layout setting and the lock', () => {
    const core = makeCore()
    const repo = makeRepo()
    const r = cli('init', repo, '--source', core)
    assert.equal(r.code, 0, r.out)
    assert.equal(read(repo, '.claude/agents/builder.md'), read(core, 'core/claude/agents/builder.md'))
    assert.equal(read(repo, '.opencode/agents/builder.md'), read(core, 'core/opencode/agents/builder.md'))
    assert.ok(existsSync(join(repo, '.claude/skills/factory/scripts/factory.cjs')))
    assert.ok(existsSync(join(repo, '.opencode/commands/factory.md')))
    assert.match(read(repo, '.river/factory/constitution.md'), new RegExp(`facts and rules of ${repo.split('/').pop()}`))
    assert.ok(existsSync(join(repo, '.river/factory/learnings.md')))
    assert.deepEqual(JSON.parse(read(repo, '.vscode/settings.json')), { 'factory.factoryDir': '.river/factory' })
    const lock = JSON.parse(read(repo, '.river/lock.json'))
    assert.equal(lock.version, 'v0.1.0')
    assert.equal(lock.commit, git(core, 'rev-parse', 'HEAD'))
    assert.ok(lock.files['.claude/agents/retro.md'])
    assert.ok(!Object.keys(lock.files).some(f => f.startsWith('.river/')), 'repo-owned files are not managed')
  })

  test('--harness claude installs only Claude Code files', () => {
    const repo = makeRepo()
    assert.equal(cli('init', repo, '--source', makeCore(), '--harness', 'claude').code, 0)
    assert.ok(!existsSync(join(repo, '.opencode')))
  })

  test('refuses a repo that already has a lock', () => {
    const core = makeCore()
    const repo = makeRepo()
    cli('init', repo, '--source', core)
    const r = cli('init', repo, '--source', core)
    assert.equal(r.code, 1)
    assert.match(r.out, /already has/)
  })

  test('stops on an existing differing copy, and --adopt backs it up', () => {
    const core = makeCore()
    const repo = makeRepo()
    write(join(repo, '.claude/agents/builder.md'), 'my old builder\n')
    const r = cli('init', repo, '--source', core)
    assert.equal(r.code, 1)
    assert.match(r.out, /unmanaged file is in the way/)
    assert.equal(read(repo, '.claude/agents/builder.md'), 'my old builder\n')
    assert.ok(!existsSync(join(repo, '.river/lock.json')))

    assert.equal(cli('init', repo, '--source', core, '--adopt').code, 0)
    assert.equal(read(repo, '.river/overrides/.adopted/.claude/agents/builder.md'), 'my old builder\n')
    assert.equal(read(repo, '.claude/agents/builder.md'), read(core, 'core/claude/agents/builder.md'))
  })

  test('refuses to write through a symlinked folder', () => {
    const repo = makeRepo()
    mkdirSync(join(repo, '.river/agents'), { recursive: true })
    mkdirSync(join(repo, '.claude'))
    symlinkSync('../.river/agents', join(repo, '.claude/agents'))
    const r = cli('init', repo, '--source', makeCore(), '--adopt')
    assert.equal(r.code, 1)
    assert.match(r.out, /\.claude\/agents is a symlink/)
  })

  test('adds the factory lines to .gitignore once, keeping what is there', () => {
    const core = makeCore()
    const repo = makeRepo()
    write(join(repo, '.gitignore'), 'node_modules\n.worktrees/')
    assert.equal(cli('init', repo, '--source', core).code, 0)
    assert.equal(
      read(repo, '.gitignore'),
      'node_modules\n.worktrees/\n\n# Factory: job worktrees, session lock, external agent logs, local settings (river)\n' +
        '.river/factory/.lock\n.river/factory/jobs/*/logs/\n.river/local.json\n',
    )
    const fresh = makeRepo()
    assert.equal(cli('init', fresh, '--source', core).code, 0)
    assert.match(read(fresh, '.gitignore'), /^# Factory: .*\n\.worktrees\/\n\.river\/factory\/\.lock\n\.river\/factory\/jobs\/\*\/logs\/\n\.river\/local\.json\n$/)
  })

  test('keeps an existing constitution and other vscode settings', () => {
    const repo = makeRepo()
    write(join(repo, '.river/factory/constitution.md'), 'mine\n')
    write(join(repo, '.vscode/settings.json'), '{ "editor.tabSize": 2 }')
    assert.equal(cli('init', repo, '--source', makeCore()).code, 0)
    assert.equal(read(repo, '.river/factory/constitution.md'), 'mine\n')
    assert.deepEqual(JSON.parse(read(repo, '.vscode/settings.json')), { 'editor.tabSize': 2, 'factory.factoryDir': '.river/factory' })
  })
})

describe('overrides', () => {
  test('extend, prepend, replace, per-harness and new agents', () => {
    const core = makeCore()
    const repo = makeRepo()
    write(join(repo, '.river/overrides/agents/builder.md'), '---\nmodel: sonnet\n---\nRun `make lint` before you finish.\n')
    write(join(repo, '.river/overrides/agents/spec-writer.md'), '---\nmode: prepend\n---\nThis repo is a todo app.\n')
    write(join(repo, '.river/overrides/claude/agents/verifier.md'), '---\nmode: replace\ndescription: my verifier\n---\nOnly this.\n')
    write(join(repo, '.river/overrides/agents/perf-reviewer.md'), '---\nname: perf-reviewer\ndescription: perf\n---\nCheck perf.\n')
    const r = cli('init', repo, '--source', core)
    assert.equal(r.code, 0, r.out)

    const builder = read(repo, '.claude/agents/builder.md')
    assert.match(builder, /^---\nname: builder\n/)
    assert.match(builder, /\nmodel: sonnet\n/)
    assert.doesNotMatch(builder, /model: opus/)
    assert.ok(builder.endsWith('## Project additions\n\nRun `make lint` before you finish.\n'))
    assert.ok(builder.includes(read(core, 'core/claude/agents/builder.md').split('---\n').slice(2).join('---\n').trim()))
    assert.match(read(repo, '.opencode/agents/builder.md'), /mode: subagent\nmodel: sonnet\npermissions:\n {2}- action: subagent/)

    const spec = read(repo, '.claude/agents/spec-writer.md')
    assert.ok(spec.indexOf('## Project context') < spec.indexOf('This repo is a todo app.'))
    assert.ok(spec.indexOf('This repo is a todo app.') < spec.indexOf('You '))

    const verifier = read(repo, '.claude/agents/verifier.md')
    assert.match(verifier, /description: my verifier/)
    assert.match(verifier, /---\nOnly this.\n$/)
    assert.notEqual(read(repo, '.opencode/agents/verifier.md'), verifier, 'a claude/ override leaves opencode alone')

    assert.match(read(repo, '.claude/agents/perf-reviewer.md'), /Check perf/)
    assert.match(read(repo, '.opencode/agents/perf-reviewer.md'), /Check perf/)
  })

  test('the skill is locked', () => {
    const repo = makeRepo()
    write(join(repo, '.river/overrides/skills/factory/SKILL.md'), 'mine')
    const r = cli('init', repo, '--source', makeCore())
    assert.equal(r.code, 1)
    assert.match(r.out, /only agents\/<name>\.md can be overridden/)
  })

  test('a new agent needs a name and description', () => {
    const repo = makeRepo()
    write(join(repo, '.river/overrides/agents/x.md'), '---\nmode: extend\n---\nhi\n')
    const r = cli('init', repo, '--source', makeCore())
    assert.equal(r.code, 1)
    assert.match(r.out, /needs "name"/)
  })
})

describe('sync and update', () => {
  test('sync applies a new override; a hand edit blocks until adopted', () => {
    const core = makeCore()
    const repo = makeRepo()
    cli('init', repo, '--source', core)
    write(join(repo, '.river/overrides/agents/builder.md'), 'Use pnpm.\n')
    assert.equal(cli('sync', repo).code, 0)
    assert.match(read(repo, '.claude/agents/builder.md'), /## Project additions\n\nUse pnpm.\n$/)

    write(join(repo, '.claude/agents/approver.md'), 'hand edit\n')
    const doc = cli('doctor', repo)
    assert.match(doc.out, /approver\.md: edited by hand/)
    const r = cli('sync', repo)
    assert.equal(r.code, 1)
    assert.match(r.out, /edited by hand since the last sync/)
    assert.equal(cli('sync', repo, '--adopt').code, 0)
    assert.equal(read(repo, '.river/overrides/.adopted/.claude/agents/approver.md'), 'hand edit\n')
  })

  test('update moves to the latest tag, keeps overrides and removes dropped files', () => {
    const core = makeCore()
    const repo = makeRepo()
    cli('init', repo, '--source', core)
    write(join(repo, '.river/overrides/agents/builder.md'), 'Use pnpm.\n')
    cli('sync', repo)

    const builder = join(core, 'core/claude/agents/builder.md')
    writeFileSync(builder, read(builder) + '\nNew global practice.\n')
    rmSync(join(core, 'core/claude/agents/scorer.md'))
    git(core, 'commit', '-qam', 'v0.2.0')
    git(core, 'tag', 'v0.2.0')

    assert.match(cli('status', repo).out, /latest {4}v0\.2\.0 {2}<- river update/)
    const r = cli('update', repo)
    assert.equal(r.code, 0, r.out)
    const text = read(repo, '.claude/agents/builder.md')
    assert.ok(text.includes('New global practice.') && text.endsWith('Use pnpm.\n'))
    assert.ok(!existsSync(join(repo, '.claude/agents/scorer.md')))
    assert.equal(JSON.parse(read(repo, '.river/lock.json')).version, 'v0.2.0')

    assert.equal(cli('update', repo, '--ref', 'v0.1.0').code, 0)
    assert.ok(existsSync(join(repo, '.claude/agents/scorer.md')))
  })

  test('--source repoints a moved checkout and sync records it', () => {
    const core = makeCore()
    const repo = makeRepo()
    cli('init', repo, '--source', core)
    write(join(repo, '.river/local.json'), JSON.stringify({ source: '/gone/river' }))
    assert.match(cli('sync', repo).out, /is not a river checkout/)
    const r = cli('sync', repo, '--source', core)
    assert.equal(r.code, 0, r.out)
    assert.equal(JSON.parse(read(repo, '.river/local.json')).source, core)
    assert.equal(cli('doctor', repo).code, 0)
  })

  test('the lock never records a local path or credentials; .river/local.json does, and git ignores it', () => {
    const core = makeCore()
    git(core, 'remote', 'add', 'origin', 'git@github.com:someone/river.git')
    const repo = makeRepo()
    assert.equal(cli('init', repo, '--source', core).code, 0)
    const url = 'https://github.com/someone/river.git'
    assert.equal(JSON.parse(read(repo, '.river/lock.json')).source, url)
    assert.deepEqual(JSON.parse(read(repo, '.river/local.json')), { source: core })
    git(repo, 'add', '-A')
    assert.ok(!git(repo, 'ls-files').includes('local.json'))
    assert.throws(() => git(repo, 'grep', '--cached', '-F', core), 'no committed file holds the path')

    // A lock written by an older river: the path moves out on the next sync.
    const lock = JSON.parse(read(repo, '.river/lock.json'))
    write(join(repo, '.river/lock.json'), JSON.stringify({ ...lock, source: core }))
    rmSync(join(repo, '.river/local.json'))
    assert.equal(cli('sync', repo).code, 0)
    assert.equal(JSON.parse(read(repo, '.river/lock.json')).source, url)
    assert.deepEqual(JSON.parse(read(repo, '.river/local.json')), { source: core })

    assert.equal(publicUrl('https://user:token@example.com/river.git'), 'https://example.com/river.git')
    assert.equal(publicUrl('file:///home/me/river'), undefined)
  })

  test('--dry-run writes nothing', () => {
    const repo = makeRepo()
    const r = cli('init', repo, '--source', makeCore(), '--dry-run')
    assert.equal(r.code, 0)
    assert.match(r.out, /would add \.claude\/agents\/builder\.md/)
    assert.ok(!existsSync(join(repo, '.claude')))
  })
})

describe('foundations', () => {
  const stage = (worker, next) => ({ worker, next })
  const review = next => ({ workers: ['code-reviewer'], next })

  test('the built-in plan holds', () => {
    const plan = {
      stages: {
        triage: stage('triager', 'spec'),
        spec: stage('spec-writer', 'build'),
        build: stage('builder', 'review'),
        review: review({ changes: 'build', pass: 'approve' }),
        approve: stage('approver', { approve: 'land', escalate: 'human' }),
      },
    }
    assert.deepEqual(checkStages(plan), [])
  })

  test('F1, F2, F3', () => {
    const noSpec = { start: 'build', stages: { build: stage('builder', 'review'), review: review({ pass: 'land', changes: 'build' }) } }
    assert.deepEqual(checkStages(noSpec), [
      'F1: stage "build" builds before any spec stage',
      'F3: a job can land with no approver decision after its last build',
    ])
    const skipReview = {
      start: 'spec',
      stages: { spec: stage('spec-writer', 'build'), build: stage('builder', 'approve'), approve: stage('approver', { approve: 'land', escalate: 'human' }) },
    }
    assert.deepEqual(checkStages(skipReview), ['F2: a job can land with no review after its last build'])
  })

  test('custom worker kinds count', () => {
    const plan = {
      start: 'design',
      workers: { designer: { kind: 'spec-writer' }, impl: { kind: 'builder' }, judge: { kind: 'approver' } },
      stages: {
        design: stage('designer', 'impl'),
        impl: stage('impl', 'review'),
        review: review({ pass: 'judge', changes: 'impl' }),
        judge: stage('judge', { approve: 'land', escalate: 'human' }),
      },
    }
    assert.deepEqual(checkStages(plan), [])
  })

  test('doctor runs the installed engine on factory.yaml', () => {
    const repo = makeRepo()
    cli('init', repo, '--source', makeCore())
    write(
      join(repo, '.river/factory/factory.yaml'),
      'version: 1\nname: t\nstages:\n  build:\n    worker: builder\n    next: review\n  review:\n    workers: [code-reviewer]\n    next: { pass: land, changes: build }\n',
    )
    const r = cli('doctor', repo)
    assert.equal(r.code, 1, r.out)
    assert.match(r.out, /error: F1/)
    write(join(repo, '.river/factory/factory.yaml'), 'version: 1\nname: t\n')
    const ok = cli('doctor', repo)
    assert.equal(ok.code, 0, ok.out)
    assert.match(ok.out, /ok: lock, overrides and foundations hold/)
  })
})

describe('promote', () => {
  test('only factory: lessons are candidates, once each', () => {
    const repo = makeRepo()
    write(
      join(repo, '.river/factory/learnings.md'),
      '# Learnings\n\n- 001-a [test-gap] repo thing\n- 002-b [other] factory: approve when only minor findings remain\n',
    )
    const c = candidates(repo)
    assert.equal(c.length, 1)
    assert.equal(c[0].lesson, 'approve when only minor findings remain')
    assert.deepEqual(candidates(repo, [c[0].hash]), [])
  })

  test('writes a proposal on a branch of river and records it', () => {
    const core = makeCore()
    const repo = makeRepo()
    cli('init', repo, '--source', core)
    write(join(repo, '.river/factory/learnings.md'), '- 002-b [other] factory: approve when only minor findings remain\n')
    const r = cli('promote', repo)
    assert.equal(r.code, 0, r.out)
    assert.equal(git(core, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main', 'returns to the base branch')
    const branch = git(core, 'branch', '--list', 'proposal/*').replace(/^[*\s]+/, '')
    assert.match(branch, /^proposal\/\d{4}-\d{2}-\d{2}-[0-9a-f]{6}$/)
    const files = git(core, 'show', '--name-only', '--format=', branch)
    assert.match(files, /^proposals\/\d{4}-\d{2}-\d{2}-[0-9a-f]{6}\.md$/)
    const proposal = git(core, 'show', `${branch}:${files}`)
    assert.match(proposal, /- \[ \] \*\*other\*\*: approve when only minor/)
    const name = repo.split('/').pop()
    assert.ok(!proposal.includes(name) && !proposal.includes('002-b'), 'names neither the repo nor the job')
    assert.ok(!git(core, 'log', '-1', '--format=%B', branch).includes(name))
    assert.match(cli('promote', repo).out, /nothing to promote/)
  })
  test('--pr without a terminal shows the text, then writes and pushes nothing', () => {
    const core = makeCore()
    const remote = mkdtempSync(join(tmp, 'remote-'))
    git(remote, 'init', '-q', '--bare')
    git(core, 'remote', 'add', 'origin', remote)
    const repo = makeRepo()
    cli('init', repo, '--source', core)
    write(join(repo, '.river/factory/learnings.md'), '- 002-b [other] factory: approve when only minor findings remain\n')
    const lock = read(repo, '.river/lock.json')
    const r = cli('promote', repo, '--pr')
    assert.equal(r.code, 1, r.out)
    assert.match(r.out, /approve when only minor findings remain/)
    assert.match(r.out, /needs a person to confirm/)
    assert.equal(git(core, 'branch', '--list', 'proposal/*'), '')
    assert.equal(git(remote, 'branch', '--list'), '')
    assert.equal(read(repo, '.river/lock.json'), lock)
  })
})

describe('workflow template', () => {
  test('its embedded node scripts parse, in both harnesses', () => {
    for (const h of ['claude', 'opencode']) {
      const text = read(ROOT, `core/${h}/skills/factory/templates/factory.yml`)
      const scripts = [...text.matchAll(/node <<'NODE'\n([\s\S]*?)\n\s*NODE(?:\n|$)/g)].map(m => m[1])
      assert.equal(scripts.length, 4)
      for (const s of scripts) {
        const r = spawnSync('node', ['--check', '-'], { input: s, encoding: 'utf8' })
        assert.equal(r.status, 0, r.stderr)
      }
    }
  })
})
