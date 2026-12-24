// The committed sandbox script, run with node against a fake `docker` (factory job 041-container-isolation).
import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PROXY_IMAGE } from '../src/isolation'

const repo = join(import.meta.dir, '..')
const COPIES = ['../core/claude', '../core/opencode'].map(d => join(repo, d, 'skills/factory/scripts/sandbox.cjs'))
const node = Bun.which('node')!
const JOB = '007-demo'

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'sandbox-test-')))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

// Records each call as one line, and runs the job's command on the host. FAIL_* pick what goes wrong.
const FAKE = `#!/bin/sh
{ for a in "$@"; do printf '%s\\037' "$a"; done; printf '\\n'; } >> "$FAKE_LOG"
last=; for a in "$@"; do last="$a"; done
case "$1 $2" in
  'version '*) [ -z "$FAIL_DAEMON" ] || { echo 'Cannot connect to the Docker daemon' >&2; exit 1; }; echo 27.0.0;;
  'image inspect') case "$last" in node:*) [ -z "$FAIL_PROXY_IMAGE" ];; *) [ -z "$FAIL_IMAGE" ];; esac || exit 1;;
  'pull '*) [ -z "$FAIL_PULL" ] || exit 1;;
  'network ls') printf '%s' "$LEFT_NETWORKS";;
  'ps '*) printf '%s' "$LEFT_CONTAINERS";;
  'network connect') [ -z "$FAIL_CONNECT" ] || { echo 'no such network' >&2; exit 1; };;
  'inspect '*) if [ -n "$FAIL_PROXY" ]; then echo false; else echo true; fi;;
  'logs '*) if [ -n "$FAIL_PROXY" ]; then echo 'listen EADDRINUSE' >&2; else echo 'proxy listening'; printf '%s' "$BLOCKED"; fi;;
  'run '*) exec sh -c "$last";;
esac
`

let root: string
let log: string
let env: Record<string, string>
let count = 0

function settings(data: unknown) {
  writeFileSync(join(root, 'factory/settings.json'), typeof data === 'string' ? data : JSON.stringify(data))
}

beforeEach(() => {
  const dir = join(tmp, String(count++))
  root = join(dir, 'repo')
  log = join(dir, 'calls')
  const bin = join(dir, 'bin')
  mkdirSync(join(root, 'factory'), { recursive: true })
  mkdirSync(join(root, '.worktrees', JOB), { recursive: true })
  mkdirSync(bin)
  writeFileSync(join(root, '.worktrees', JOB, '.git'), 'gitdir: x\n')
  writeFileSync(join(bin, 'docker'), FAKE)
  chmodSync(join(bin, 'docker'), 0o755)
  settings({ isolation: 'container', container: { image: 'dev', allow: ['registry.npmjs.org'] } })
  env = { PATH: `${bin}:/usr/bin:/bin`, HOME: '/home/host', FAKE_LOG: log, MARKER: 'marker-secret' }
})

function start(args: string[], script = COPIES[0]) {
  const child = spawn(node, [script, ...args], { env, cwd: tmp, stdio: ['ignore', 'pipe', 'pipe'] })
  const result = { out: '', err: '' }
  child.stdout.on('data', d => (result.out += d))
  child.stderr.on('data', d => (result.err += d))
  const ended = new Promise<{ code: number | null; out: string; err: string }>(done =>
    child.on('close', code => done({ code, ...result })),
  )
  return { child, result, ended }
}
const exec = (...args: string[]) => start(args).ended
const run = (command: string, job = JOB) => exec('run', '--root', root, '--job', job, '--', command)
const calls = () =>
  existsSync(log)
    ? readFileSync(log, 'utf8').trim().split('\n').map(l => l.split('\u001f').slice(0, -1))
    : []
const started = () => calls().filter(c => c[0] === 'run')

// Everything that was created is named in a later removal.
function expectRemoved() {
  const c = calls()
  const named = (args: string[]) => args[args.indexOf('--name') + 1]
  const removed = (kind: string, name: string) => c.some(a => a.join(' ').startsWith(kind) && a.at(-1) === name)
  for (const a of c) {
    if (a[0] === 'run' || a[0] === 'create') expect(removed('rm --force', named(a))).toBe(true)
    if (a[0] === 'network' && a[1] === 'create') expect(removed('network rm', a.at(-1)!)).toBe(true)
  }
}

describe('AC6: run', () => {
  test('passes on stdout, stderr and exit code 0, and removes what it made', async () => {
    const r = await run("echo out; echo err >&2; printf '%s' 'a  b'")
    expect(r).toEqual({ code: 0, out: 'out\na  b', err: 'err\n' })
    const c = calls()
    const verbs = c.map(a => a.slice(0, 2).join(' '))
    const at = (v: string) => verbs.findIndex(x => x.startsWith(v))
    expect(at('network create')).toBeLessThan(at('create'))
    expect(at('create')).toBeLessThan(at('network connect'))
    expect(at('network connect')).toBeLessThan(at('start'))
    expect(at('start')).toBeLessThan(at('run'))
    expect(c.find(a => a[0] === 'create')!.slice(-3)).toEqual(['/sandbox.cjs', 'proxy', 'registry.npmjs.org'])
    const job = started()[0]
    expect(job).toContain(`type=bind,source=${root}/.worktrees/${JOB},target=${root}/.worktrees/${JOB}`)
    expect(job).toContain(`${process.getuid!()}:${process.getgid!()}`)
    const text = JSON.stringify(c)
    expect(text).not.toContain('marker-secret')
    expect(text).not.toContain('/home/host')
    expectRemoved()
  })

  test('passes on exit code 3 and the blocked hosts', async () => {
    env.BLOCKED = 'blocked evil.test:443 (not in container.allow)\nblocked evil.test:443 (not in container.allow)\n'
    const r = await run('exit 3')
    expect(r.code).toBe(3)
    expect(r.err).toBe('factory sandbox: blocked evil.test:443 (not in container.allow)\n')
    expectRemoved()
  })

  test('an empty allow starts no proxy', async () => {
    settings({ isolation: 'container', container: { image: 'dev' } })
    expect((await run('true')).code).toBe(0)
    expect(calls().some(a => a[0] === 'network' || a[0] === 'create')).toBe(false)
    expect(started()[0].join(' ')).toContain('--network none')
    expectRemoved()
  })

  test.each([
    ['FAIL_PROXY', 'the proxy did not start: listen EADDRINUSE'],
    ['FAIL_CONNECT', 'could not connect the proxy: no such network'],
  ])('with %s nothing runs and all is removed', async (name, message) => {
    env[name] = '1'
    const r = await run('echo no')
    expect(r).toEqual({ code: 125, out: '', err: `factory sandbox: ${message}\n` })
    expect(started()).toEqual([])
    expect(calls().some(a => a[0] === 'network' && a[1] === 'create')).toBe(true)
    expectRemoved()
  })

  test.each([
    ['SIGTERM', 143],
    ['SIGINT', 130],
  ] as const)('%s stops the command and removes all', async (signal, code) => {
    const { child, result, ended } = start(['run', '--root', root, '--job', JOB, '--', 'echo up; exec sleep 30'])
    while (!result.out.includes('up')) await Bun.sleep(20)
    child.kill(signal)
    expect((await ended).code).toBe(code)
    expectRemoved()
  })
})

describe('AC7: check', () => {
  const check = () => exec('check', '--root', root)

  test('exits 0 and is silent when all is well', async () => {
    expect(await check()).toEqual({ code: 0, out: '', err: '' })
    env.FAIL_PROXY_IMAGE = '1'
    expect((await check()).code).toBe(0)
    expect(calls().at(-1)).toEqual(['pull', '--quiet', PROXY_IMAGE])
  })

  test.each([
    ['FAIL_DAEMON', 'Docker is not running. Start Docker'],
    ['FAIL_IMAGE', 'Image dev not found. Build it (docker build -t dev .) or pull it (docker pull dev)'],
    ['FAIL_PULL', `Proxy image ${PROXY_IMAGE} could not be pulled. Run docker pull ${PROXY_IMAGE}`],
  ])('%s', async (name, line) => {
    env[name] = '1'
    if (name === 'FAIL_PULL') env.FAIL_PROXY_IMAGE = '1'
    expect(await check()).toEqual({ code: 125, out: '', err: `${line}\n` })
  })

  test('no docker on PATH', async () => {
    env.PATH = join(root, 'factory')
    expect(await check()).toEqual({
      code: 125,
      out: '',
      err: 'Docker not found on PATH. Install Docker (https://docs.docker.com/get-docker/) and start it\n',
    })
  })

  test('bad settings, in one line also when a key has a line break', async () => {
    settings({ isolation: 'container', container: { image: 'dev', 'a\nb': 1 } })
    expect((await check()).err).toBe('factory/settings.json: container.a b is not a known key (image, allow)\n')
    settings('{"isolation": "container"')
    expect(await check()).toEqual({ code: 125, out: '', err: 'factory/settings.json: not valid JSON\n' })
    expect(calls()).toEqual([])
  })
})

describe('042 AC14: factory.yaml is the settings file when it exists', () => {
  const yaml = (text: string) => writeFileSync(join(root, 'factory/factory.yaml'), `version: 1\nname: a\n${text}`)

  test('the container comes from it, and not from a different settings.json', async () => {
    yaml('isolation: container\ncontainer: { image: from-yaml }\n')
    expect(await run('echo out')).toEqual({ code: 0, out: 'out\n', err: '' })
    const job = started()[0]
    expect(job).toContain('from-yaml')
    expect(job).not.toContain('dev')
    // settings.json allows a host; this file allows none, so there is no proxy.
    expect(calls().some(a => a[0] === 'network' || a[0] === 'create')).toBe(false)
  })

  test('an invalid one exits 125 with its first problem, also beside a valid settings.json', async () => {
    yaml('isolation: container\ncontainer: { image: dev }\nmrege: secretvalue\n')
    const line = 'factory/factory.yaml:5: mrege is not a known key'
    const checked = await exec('check', '--root', root)
    expect(checked).toMatchObject({ code: 125, out: '' })
    expect(checked.err).toStartWith(line)
    const ran = await run('echo no')
    expect(ran).toMatchObject({ code: 125, out: '' })
    expect(ran.err).toStartWith(`factory sandbox: ${line}`)
    expect(checked.err + ran.err).not.toContain('secretvalue')
    expect(calls()).toEqual([])
  })

  test('one without isolation never falls back to the container of settings.json', async () => {
    yaml('')
    const err = 'factory/factory.yaml: isolation is not "container"\n'
    expect(await exec('check', '--root', root)).toEqual({ code: 125, out: '', err })
    rmSync(join(root, 'factory/factory.yaml'))
    symlinkSync(join(root, 'nowhere'), join(root, 'factory/factory.yaml'))
    expect((await exec('check', '--root', root)).err).toStartWith('factory/factory.yaml:1: is a symbolic link')
  })

  test('the script carries the licence of yaml', () => {
    expect(readFileSync(COPIES[0], 'utf8').slice(0, 2000)).toContain('Permission to use, copy, modify')
  })
})

describe('AC8: run fails closed', () => {
  const refused = async (r: Promise<{ code: number | null; out: string; err: string }>) => {
    const { code, out, err } = await r
    expect(code).toBe(125)
    expect(out).toBe('')
    expect(err).toMatch(/^factory sandbox: .+\n$/)
    expect(started()).toEqual([])
  }
  const container = { image: 'dev' }

  test.each([
    ['missing', { container }],
    ['worktree', { isolation: 'worktree', container }],
    ['misspelled', { isolation: 'contaner', container }],
    ['broken JSON', '{"isolation": "container",'],
  ])('isolation %s', async (_, data) => {
    settings(data)
    await refused(run('echo no'))
  })

  test.each(['../../etc', '007', '007-demo/..', '007-Demo', '-x'])('the job id %p', async job => {
    await refused(run('echo no', job))
  })

  test('a missing or symlinked worktree, and one without a .git file', async () => {
    await refused(run('echo no', '008-none'))
    mkdirSync(join(root, '.worktrees/010-nogit'))
    await refused(run('echo no', '010-nogit'))
    symlinkSync(join(root, '.worktrees', JOB), join(root, '.worktrees/009-link'))
    await refused(run('echo no', '009-link'))
  })

  test('no command, or more than one', async () => {
    await refused(exec('run', '--root', root, '--job', JOB, '--'))
    await refused(exec('run', '--root', root, '--job', JOB, '--', 'npm', 'test'))
    await refused(exec('run', '--root', root, '--job', JOB, 'npm test'))
  })
})

describe('AC-9: optional --worktree', () => {
  const BASE = `${JOB}-base`
  const makeBase = (name = BASE, git = true) => {
    const dir = join(root, '.worktrees', name)
    mkdirSync(dir, { recursive: true })
    if (git) writeFileSync(join(dir, '.git'), 'gitdir: x\n')
    return dir
  }
  const runBase = (command: string, name = BASE) =>
    exec('run', '--root', root, '--job', JOB, '--worktree', name, '--', command)
  const checkBase = (name = BASE) =>
    exec('check', '--root', root, '--job', JOB, '--worktree', name)

  test('selects the named direct child folder, keeps the job label and cleans it up', async () => {
    const dir = makeBase()
    const r = await runBase(`cd '${dir}' && echo from-base`)
    expect(r).toEqual({ code: 0, out: 'from-base\n', err: '' })
    const job = started()[0]
    expect(job).toContain(`type=bind,source=${dir},target=${dir}`)
    expect(job).toContain(`type=bind,source=${dir}/.git,target=${dir}/.git,readonly`)
    expect(job).toContain('--label')
    expect(job).toContain(`factory.job=${JOB}`)
    const at = (flag: string) => job[job.indexOf(flag) + 1]
    expect(at('--workdir')).toBe(dir)
    expect(job.join(' ')).not.toContain(`source=${root}/.worktrees/${JOB},`)
    expect(job).toContain(`${process.getuid!()}:${process.getgid!()}`)
    expectRemoved()
    expect(await checkBase()).toEqual({ code: 0, out: '', err: '' })
  })

  test('without --worktree the job worktree is selected as before', async () => {
    const dir = makeBase()
    expect((await run(`cd '${root}/.worktrees/${JOB}' && echo from-job`)).out).toBe('from-job\n')
    const job = started()[0]
    expect(job.join('\n')).toContain(`source=${root}/.worktrees/${JOB},`)
    expect(job.join('\n')).not.toContain(`source=${dir},`)
    expectRemoved()
  })

  test.each(['..', '../x', 'x/y', 'a\\b', 'a..b', '/tmp/base', 'a\nb'])(
    'refuses the traversal or unsafe worktree name %p',
    async name => {
      const r = await runBase('echo no', name)
      expect(r).toEqual({ code: 125, out: '', err: 'factory sandbox: --worktree is not a worktree folder name\n' })
      expect(started()).toEqual([])
      expect(await checkBase(name)).toEqual({
        code: 125,
        out: '',
        err: '--worktree is not a worktree folder name\n',
      })
    },
  )

  test('an empty worktree name is a usage error', async () => {
    const r = await runBase('echo no', '')
    expect(r).toMatchObject({ code: 125, out: '' })
    expect(r.err).toStartWith('factory sandbox: usage: ')
    expect(started()).toEqual([])
    expect(calls()).toEqual([])
  })

  test('refuses a missing folder, one without a .git file, a symlinked folder and a symlinked .git', async () => {
    expect((await runBase('echo no', `${JOB}-missing`)).err).toBe(
      `factory sandbox: ${root}/.worktrees/${JOB}-missing is not a worktree folder\n`,
    )
    mkdirSync(join(root, '.worktrees/008-nogit-base'))
    expect((await checkBase('008-nogit-base')).err).toBe(
      `${root}/.worktrees/008-nogit-base has no .git file, so it is not a worktree\n`,
    )
    const real = makeBase('009-real-base')
    symlinkSync(real, join(root, '.worktrees/009-link-base'))
    expect((await runBase('echo no', '009-link-base')).err).toBe(
      `factory sandbox: ${root}/.worktrees/009-link-base is not a worktree folder\n`,
    )
    mkdirSync(join(root, '.worktrees/010-symlink-git-base'))
    symlinkSync(join(real, '.git'), join(root, '.worktrees/010-symlink-git-base/.git'))
    expect((await checkBase('010-symlink-git-base')).err).toBe(
      `${root}/.worktrees/010-symlink-git-base has no .git file, so it is not a worktree\n`,
    )
  })

  test('refuses nested git repos in the base worktree, and check does too', async () => {
    const dir = makeBase()
    const line = (path: string) =>
      `nested git repo, whose config could run programs on the host: ${path}. Remove it from the worktree\n`
    const r = await runBase(`cd '${dir}' && mkdir -p x/.git`)
    expect(r).toEqual({ code: 125, out: '', err: `factory sandbox: ${line('x/.git')}` })
    expectRemoved()
    expect(await checkBase()).toEqual({ code: 125, out: '', err: line('x/.git') })
  })

  test('--worktree on check needs --job, and failed names run nothing', async () => {
    makeBase()
    expect(await exec('check', '--root', root, '--worktree', BASE)).toMatchObject({ code: 125, out: '' })
    expect(calls()).toEqual([])
    expect(await runBase('echo no', '../x')).toMatchObject({ code: 125, out: '' })
    expect(calls()).toEqual([])
  })
})

describe('nested git repos', () => {
  const line = (path: string) =>
    `nested git repo, whose config could run programs on the host: ${path}. Remove it from the worktree\n`
  // The fake docker runs on the host, so the commands go to the worktree themselves.
  const inTree = (command: string) => run(`cd '${root}/.worktrees/${JOB}' && ${command}`)

  test.each([
    ['a command that ends well', 'mkdir -p x/.git', 'x/.git'],
    ['a command that fails', 'mkdir -p x/.git && exit 3', 'x/.git'],
    ['another case, deep in an ignored folder', 'echo a > .gitignore; mkdir -p a/b/.GIT', 'a/b/.GIT'],
    ['a .git file', 'mkdir x && echo "gitdir: /tmp/y" > x/.git', 'x/.git'],
    ['a .git symlink', 'mkdir x && ln -s /tmp x/.git', 'x/.git'],
  ])('%s exits 125, and the next run and check refuse to start', async (_, command, path) => {
    expect(await inTree(command)).toEqual({ code: 125, out: '', err: `factory sandbox: ${line(path)}` })
    expectRemoved()
    expect((await run('echo no')).err).toBe(`factory sandbox: ${line(path)}`)
    expect(started()).toHaveLength(1)
    expect(await exec('check', '--root', root, '--job', JOB)).toEqual({ code: 125, out: '', err: line(path) })
  })

  test('a signal does not skip the search', async () => {
    const command = `mkdir -p '${root}/.worktrees/${JOB}/x/.git'; echo up; exec sleep 30`
    const { child, result, ended } = start(['run', '--root', root, '--job', JOB, '--', command])
    while (!result.out.includes('up')) await Bun.sleep(20)
    child.kill('SIGTERM')
    expect(await ended).toMatchObject({ code: 125, err: `factory sandbox: ${line('x/.git')}` })
    expectRemoved()
  })

  test('a symlink is not followed, and a folder that cannot be read fails closed', async () => {
    mkdirSync(join(root, 'other/.git'), { recursive: true })
    expect((await inTree(`ln -s '${root}/other' link`)).code).toBe(0)
    expect((await exec('check', '--root', root, '--job', JOB)).code).toBe(0)
    if (process.getuid!() === 0) return
    const r = await inTree('mkdir shut && chmod 000 shut')
    chmodSync(join(root, '.worktrees', JOB, 'shut'), 0o755)
    expect(r.code).toBe(125)
    expect(r.err).toContain('cannot be searched for nested git repos: shut')
  })
})

describe('AC10: clean', () => {
  test('removes only what has the label of the job', async () => {
    env.LEFT_CONTAINERS = 'aaa1\nbbb2\n'
    env.LEFT_NETWORKS = 'ccc3\n'
    expect(await exec('clean', '--job', JOB)).toEqual({ code: 0, out: '', err: '' })
    const label = ['--filter', `label=factory.job=${JOB}`]
    expect(calls().slice(1)).toEqual([
      ['ps', '--all', '--quiet', ...label],
      ['rm', '--force', '--volumes', 'aaa1', 'bbb2'],
      ['network', 'ls', '--quiet', ...label],
      ['network', 'rm', 'ccc3'],
    ])
  })

  test('nothing to remove is exit 0', async () => {
    expect((await exec('clean', '--job', JOB)).code).toBe(0)
    expect(calls().some(a => a.includes('rm'))).toBe(false)
  })
})

describe('AC11: the committed copies', () => {
  test('are identical, generated and up to date', () => {
    const [a, b] = COPIES.map(p => readFileSync(p, 'utf8'))
    expect(a).toBe(b)
    expect(a).toStartWith('// Generated from engine/scripts/sandbox-cli.ts')
    const r = Bun.spawnSync([node, 'build.mjs', '--check'], { cwd: repo })
    expect(r.exitCode).toBe(0)
  })

  test('the script runs alone, from a folder without node_modules', async () => {
    const copy = join(root, 'sandbox.cjs')
    writeFileSync(copy, readFileSync(COPIES[1]))
    expect((await start(['check', '--root', root], copy).ended).code).toBe(0)
    const usage = await start(['nothing'], copy).ended
    expect(usage.code).toBe(125)
    expect(usage.err).toStartWith('factory sandbox: usage: ')
  })
})
