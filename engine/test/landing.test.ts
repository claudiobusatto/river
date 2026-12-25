// The landing queue (factory job 008-landing-queue): the pure rules, the files and git facts behind them, and approved
// jobs that really land in temporary repos. The end-to-end cases run the built factory.cjs, and the test plays the
// orchestrator, the builder and the reviewer: it follows only what `landing` and `next` answer.
import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  REUSE_SLACK_MS,
  byApproval,
  findSession,
  guardedPathsOf,
  isAlive,
  isSessionProcess,
  landingBase,
  parseApproval,
  parseEntry,
  parseResolution,
  resolutionShape,
  scenarioFindings,
  testFindings,
  turnEnded,
  viewQueue,
  type Entry,
  type Proc,
  type QueueFacts,
} from '../src/landing'
import { procState } from '../src/landingrun'
import { defaultPaths } from '../src/layout'

const CLI = join(import.meta.dir, '../../core/claude/skills/factory/scripts/factory.cjs')
const LONG = 120_000
const HOST = hostname()
// Built at runtime so this test file itself never contains a literal skip call the test guard would flag.
const SKIP = ['test', 'skip'].join('.') + '('
const skipped = (name: string, callback = true): string => `${SKIP}'${name}'${callback ? ', () => {}' : ''})`

// ---- processes and folders, all gone at the end ----

const folders: string[] = []
const sessions: ChildProcess[] = []

function newSession(): number {
  const child = spawn('sleep', ['600'], { stdio: 'ignore' })
  sessions.push(child)
  return child.pid!
}

async function endSession(pid: number): Promise<void> {
  const child = sessions.find((s) => s.pid === pid)!
  if (child.exitCode !== null || child.signalCode !== null) return
  const ended = new Promise((done) => child.once('exit', done))
  child.kill('SIGKILL')
  await ended
}

afterEach(async () => {
  for (const s of sessions) await endSession(s.pid!)
  for (const dir of folders) rmSync(dir, { recursive: true, force: true })
})
afterAll(() => {
  expect(sessions.length).toBeGreaterThan(0)
  expect(sessions.filter((s) => s.exitCode === null && s.signalCode === null)).toEqual([])
  expect(folders.filter((dir) => existsSync(dir))).toEqual([])
})

function env(pid?: number): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) if (!/^(?:FACTORY_|GIT_)/.test(key)) out[key] = value
  return {
    ...out,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'T',
    GIT_AUTHOR_EMAIL: 't@example.invalid',
    GIT_COMMITTER_NAME: 'T',
    GIT_COMMITTER_EMAIL: 't@example.invalid',
    ...(pid === undefined ? {} : { FACTORY_SESSION_PID: String(pid) }),
  }
}

interface Ran {
  code: number | null
  out: string
  err: string
}

function exec(cmd: string, args: string[], cwd: string, pid?: number, input?: string): Ran {
  const r = spawnSync(cmd, args, { cwd, env: env(pid), encoding: 'utf8', ...(input === undefined ? {} : { input }) })
  return { code: r.status, out: r.stdout, err: r.stderr }
}

function execLater(args: string[], cwd: string, pid: number): Promise<Ran> {
  const child = spawn('node', [CLI, ...args], { cwd, env: env(pid) })
  let out = ''
  let err = ''
  child.stdout.on('data', (d) => (out += d))
  child.stderr.on('data', (d) => (err += d))
  return new Promise((done) => child.on('close', (code) => done({ code, out, err })))
}

type Json = Record<string, any>

class Repo {
  readonly root: string
  constructor(files: Record<string, string>, settings: Json = {}) {
    const top = realpathSync(mkdtempSync(join(tmpdir(), 'landing-')))
    folders.push(top)
    this.root = join(top, 'repo')
    mkdirSync(this.root)
    this.git(['init', '-q', '-b', 'main'])
    this.write(this.root, { '.gitignore': '.worktrees/\nfactory/jobs/\n', 'factory/settings.json': JSON.stringify(settings), ...files })
    this.commit(this.root, 'start')
  }

  write(dir: string, files: Record<string, string | null>): void {
    for (const [path, text] of Object.entries(files)) {
      if (text === null) rmSync(join(dir, path))
      else {
        mkdirSync(dirname(join(dir, path)), { recursive: true })
        writeFileSync(join(dir, path), text)
      }
    }
  }

  tryGit(args: string[], cwd = this.root): Ran {
    return exec('git', args, cwd)
  }
  git(args: string[], cwd = this.root): string {
    const r = this.tryGit(args, cwd)
    if (r.code !== 0) throw new Error(`git ${args.join(' ')}: ${r.err}${r.out}`)
    return r.out.trim()
  }
  commit(dir: string, message: string): string {
    this.git(['add', '-A'], dir)
    this.git(['commit', '-q', '--allow-empty', '-m', message], dir)
    return this.head(dir)
  }
  head(dir = this.root): string {
    return this.git(['rev-parse', 'HEAD'], dir)
  }
  tree(id: string): string {
    return join(this.root, '.worktrees', id)
  }
  file(path: string, dir = this.root): string {
    return readFileSync(join(dir, path), 'utf8')
  }

  // A job that was built on `from` and approved.
  job(id: string, files: Record<string, string | null>, at: string, by: 'human' | 'approver' = 'approver'): string {
    this.git(['worktree', 'add', '-q', this.tree(id), '-b', `factory/${id}`, 'main'])
    this.write(this.tree(id), files)
    const head = this.commit(this.tree(id), `feat: ${id}`)
    mkdirSync(join(this.root, 'factory/jobs', id), { recursive: true })
    this.set(id, { id, stage: 'approve', round: 2, reworksLeft: 1, checkFixes: 1, approval: { by, at, head } })
    const saved = this.cli(['save-plan', id, this.root])
    if (saved.code !== 0) throw new Error(saved.err)
    return head
  }
  jobFile(id: string): string {
    return join(this.root, 'factory/jobs', id, 'job.json')
  }
  get(id: string): Json {
    return JSON.parse(readFileSync(this.jobFile(id), 'utf8'))
  }
  // An undefined value removes the key.
  set(id: string, change: Json): void {
    const old = existsSync(this.jobFile(id)) ? this.get(id) : {}
    writeFileSync(this.jobFile(id), JSON.stringify({ ...old, ...change }))
  }

  cli(args: string[], pid?: number, input?: string): Ran {
    return exec('node', [CLI, ...args], this.root, pid, input)
  }
  landing(pid: number, verb: string, id: string, ...more: string[]): Json {
    const r = this.cli(['landing', verb, id, this.root, ...more], pid)
    if (r.code !== 0) throw new Error(r.err)
    return JSON.parse(r.out)
  }
  refused(pid: number | undefined, verb: string, id: string, ...more: string[]): string {
    const r = this.cli(['landing', verb, id, this.root, ...more], pid)
    expect([verb, r.code, r.out]).toEqual([verb, 1, ''])
    return r.err
  }
  next(id: string, facts: Json): Json {
    const { round, reworksLeft, checkFixes } = this.get(id)
    const r = this.cli(['next', id, this.root], undefined, JSON.stringify({ round, reworksLeft, checkFixes, ...facts }))
    if (r.code !== 0) throw new Error(r.err)
    return JSON.parse(r.out)
  }
}

const T1 = '2026-12-01T10:00:01Z'
const T2 = '2026-12-01T10:00:02Z'
const T3 = '2026-12-01T10:00:03Z'

// ---- the pure rules ----

const entry = (id: string, approvedAt: string, pid = 100, host = HOST): Entry => ({ id, approvedAt, pid, host, written: '2026-12-01T12:00:00Z' })

function queue(entries: Entry[], more: Partial<QueueFacts> = {}, dead: number[] = []): QueueFacts {
  return { entries, alive: (o) => !dead.includes(o.pid), job: () => ({ stage: 'approve', worktree: true }), ...more }
}

describe('AC-1: the order of the queue', () => {
  test('approval time, then id, and fractions of a second count', () => {
    const list = [entry('003-c', T2), entry('002-b', T2), entry('009-z', T1), entry('001-a', '2026-12-01T10:00:02.5Z')]
    expect(list.sort(byApproval).map((e) => e.id)).toEqual(['009-z', '002-b', '003-c', '001-a'])
  })

  test('only the first may take a free turn, and everybody waits for a held one', () => {
    const [a, b, c] = [entry('001-a', T1, 1), entry('002-b', T2, 2), entry('003-c', T3, 3)]
    expect(viewQueue(a, queue([a, b, c]))).toMatchObject({ mine: false, next: true, ahead: [], holder: null })
    expect(viewQueue(c, queue([a, b, c]))).toMatchObject({ next: false, ahead: ['001-a', '002-b'], holder: null })
    // The holder keeps the turn also when an earlier approval joins later.
    const held = queue([a, b, c], { turn: { n: 1, released: false, ...b } })
    expect(viewQueue(a, held)).toEqual({ mine: false, next: false, ahead: ['002-b'], holder: { id: '002-b', pid: 2, host: HOST } })
    expect(viewQueue(b, held)).toMatchObject({ mine: true })
    expect(viewQueue(c, held).ahead).toEqual(['002-b', '001-a'])
  })

  test('parallel processes: one winner for each turn number', async () => {
    const repo = new Repo({ a: 'a\n' })
    const dir = join(repo.root, 'factory/.landing')
    mkdirSync(dir)
    const start = Date.now() + 1500
    const code = `
      import { claimTurn } from ${JSON.stringify(join(import.meta.dir, '../src/landingrun.ts'))}
      const place = { root: ${JSON.stringify(repo.root)}, shown: 'factory/.landing', dir: ${JSON.stringify(dir)}, paths: {} }
      const me = { id: '001-a', approvedAt: ${JSON.stringify(T1)}, pid: Number(process.argv.at(-1)), host: 'h', written: ${JSON.stringify(T1)} }
      const won = []
      for (let n = 1; n <= 60; n++) {
        while (Date.now() < ${start} + n * 10);
        if (claimTurn(place, n, me)) won.push(n)
      }
      console.log(JSON.stringify(won))`
    const runs = Array.from({ length: 6 }, (_, i) => {
      const child = Bun.spawn(['bun', '-e', code, String(i + 1)], { stdout: 'pipe', stderr: 'inherit' })
      return new Response(child.stdout).text()
    })
    const won = (await Promise.all(runs)).flatMap((text) => JSON.parse(text) as number[])
    expect(won.length).toBeGreaterThan(0)
    expect(new Set(won).size).toBe(won.length)
    // Nothing half-written stays, and the newest turn is the only one.
    expect(readdirSync(dir).filter((n) => n.startsWith('.tmp'))).toEqual([])
    expect(readdirSync(dir)).toContain('.turn-60')
  }, LONG)

  test('parallel sessions that all find a dead turn: never two at once, and in order', async () => {
    const repo = new Repo({ a: 'a\n' })
    const dead = newSession()
    repo.job('001-dead', { d: 'd\n' }, T1)
    repo.landing(dead, 'join', '001-dead')
    expect(repo.landing(dead, 'take', '001-dead')).toEqual({ turn: true })
    const ids = ['005-a', '004-b', '003-c', '002-d']
    const pids = ids.map(() => newSession())
    ids.forEach((id, i) => {
      repo.job(id, { [id]: 'x\n' }, `2026-12-01T10:00:1${i}Z`)
      repo.landing(pids[i]!, 'join', id)
    })
    let holding = 0
    const order: string[] = []
    const run = async (id: string, pid: number) => {
      // Two processes of the same session ask at the same time, too.
      const args = ['landing', 'take', id, repo.root, '--wait', '60']
      const answers = await Promise.all([execLater(args, repo.root, pid), execLater(args, repo.root, pid)])
      for (const a of answers) expect([id, a.err, JSON.parse(a.out)]).toEqual([id, '', { turn: true }])
      expect(++holding).toBe(1)
      order.push(id)
      await Bun.sleep(100)
      holding--
      const left = await execLater(['landing', 'leave', id, repo.root], repo.root, pid)
      expect(left.code).toBe(0)
    }
    const all = ids.map((id, i) => run(id, pids[i]!))
    await endSession(dead)
    await Promise.all(all)
    expect(order).toEqual(ids)
  }, LONG)
})

describe('AC-2: who is alive', () => {
  const owner = { pid: 5, host: HOST, written: '2026-12-01T12:00:00Z' }
  const written = Date.parse(owner.written)

  test('an old session is alive, a gone or reused pid is not, and doubt means alive', () => {
    const at = (startedAt?: number) => isAlive(owner, HOST, () => ({ exists: true, ...(startedAt === undefined ? {} : { startedAt }) }))
    expect(at(0)).toBe(true)
    expect(at(written + REUSE_SLACK_MS)).toBe(true)
    expect(at(written + REUSE_SLACK_MS + 1)).toBe(false)
    expect(at()).toBe(true)
    expect(at(NaN)).toBe(true)
    expect(isAlive(owner, HOST, () => ({ exists: false }))).toBe(false)
    expect(isAlive({ ...owner, host: 'elsewhere' }, HOST, () => ({ exists: false }))).toBe(true)
  })

  test('the state of a real process', async () => {
    const before = Date.now()
    const pid = newSession()
    const s = procState(pid)
    expect(s.exists).toBe(true)
    expect(Math.abs(s.startedAt! - before)).toBeLessThan(5000)
    await endSession(pid)
    expect(procState(pid)).toEqual({ exists: false })
  })

  test('a pid above the system range is not a process and not a valid owner or entry', () => {
    expect(procState(3_000_000_000)).toEqual({ exists: false })
    expect(procState(9_999_999_999)).toEqual({ exists: false })
    const raw = { id: '001-a', approvedAt: T1, pid: 3_000_000_000, host: HOST, written: T1 }
    expect(parseEntry(raw, () => true)).toBeUndefined()
    expect(parseEntry({ ...raw, pid: 2_147_483_648 }, () => true)).toBeUndefined()
    expect(parseEntry({ ...raw, pid: 2_147_483_647 }, () => true)).toBeDefined()
  })

  test('an out-of-range FACTORY_SESSION_PID never becomes a live owner that blocks the queue', () => {
    const repo = new Repo({ a: 'a\n' })
    const pid = newSession()
    repo.job('001-a', { x: '1\n' }, T1)
    repo.job('002-b', { y: '1\n' }, T2)
    const withRaw = (raw: string, args: string[]) =>
      spawnSync(process.execPath, [CLI, ...args], {
        cwd: repo.root,
        env: { ...env(), FACTORY_SESSION_PID: raw },
        encoding: 'utf8',
      })
    const bogus = withRaw('3000000000', ['landing', 'join', '001-a', repo.root])
    if (bogus.status === 0) {
      const entry = JSON.parse(repo.file('factory/.landing/001-a.json'))
      expect(entry.pid).not.toBe(3_000_000_000)
      expect(entry.pid).toBeLessThanOrEqual(2_147_483_647)
      expect(withRaw(String(entry.pid), ['landing', 'leave', '001-a', repo.root]).status).toBe(0)
    } else {
      expect(bogus.status).toBe(1)
      expect(bogus.stderr).toContain('FACTORY_SESSION_PID')
      expect(existsSync(join(repo.root, 'factory/.landing/001-a.json'))).toBe(false)
    }
    repo.landing(pid, 'join', '002-b')
    expect(repo.landing(pid, 'take', '002-b')).toEqual({ turn: true })
  }, LONG)

  test('a turn passes on from a dead session or a reused pid, never from an old live one', async () => {
    const repo = new Repo({ a: 'a\n' })
    const [one, two] = [newSession(), newSession()]
    repo.job('001-a', { x: '1\n' }, T1)
    repo.job('002-b', { y: '1\n' }, T2)
    repo.landing(one, 'join', '001-a')
    repo.landing(one, 'take', '001-a')
    repo.landing(two, 'join', '002-b')
    const waits = { turn: false, ahead: ['001-a'], holder: { id: '001-a', pid: one, host: HOST } }
    expect(repo.landing(two, 'take', '002-b')).toEqual(waits)
    // The files look a day old. Nothing expires.
    const dir = join(repo.root, 'factory/.landing')
    exec('touch', ['-t', '202001010000', join(dir, '.turn-1'), join(dir, '001-a.json'), dir], repo.root)
    expect(repo.landing(two, 'take', '002-b')).toEqual(waits)
    // An owner on another host cannot be checked, so it holds.
    const marker = JSON.parse(readFileSync(join(dir, '.turn-1'), 'utf8'))
    const rewrite = (change: Json) => {
      writeFileSync(join(dir, '.turn-1'), JSON.stringify({ ...marker, ...change }))
      writeFileSync(join(dir, '001-a.json'), JSON.stringify({ ...marker, ...change }))
    }
    rewrite({ host: 'elsewhere' })
    expect(repo.landing(two, 'take', '002-b')).toMatchObject({ turn: false, holder: { host: 'elsewhere' } })
    expect(repo.refused(two, 'join', '001-a')).toContain('another live session')
    // The process with that pid started long after the entry was written: the pid was used again.
    rewrite({ written: '2020-01-01T00:00:00Z' })
    expect(repo.landing(two, 'take', '002-b')).toEqual({ turn: true })

    // The dead job comes back: it waits for the held turn, before a job that was approved later.
    const [back, three] = [newSession(), newSession()]
    repo.job('003-c', { z: '1\n' }, T3)
    repo.landing(three, 'join', '003-c')
    expect(repo.landing(back, 'join', '001-a')).toEqual({ joined: true, ahead: ['002-b'] })
    expect(repo.landing(back, 'take', '001-a')).toMatchObject({ turn: false, ahead: ['002-b'] })
    await endSession(two)
    expect(repo.landing(three, 'take', '003-c')).toMatchObject({ turn: false, ahead: ['001-a'], holder: null })
    expect(repo.landing(back, 'take', '001-a')).toEqual({ turn: true })
  }, LONG)

  test('a resume takes over from another host only when it says so', () => {
    const repo = new Repo({ a: 'a\n' })
    const pid = newSession()
    repo.job('001-a', { x: '1\n' }, T1)
    repo.landing(pid, 'join', '001-a')
    repo.landing(pid, 'take', '001-a')
    const dir = join(repo.root, 'factory/.landing')
    for (const name of ['.turn-1', '001-a.json'])
      writeFileSync(join(dir, name), JSON.stringify({ ...JSON.parse(readFileSync(join(dir, name), 'utf8')), host: 'elsewhere' }))
    expect(repo.refused(pid, 'join', '001-a')).toContain('/factory resume 001-a')
    repo.landing(pid, 'join', '001-a', '--resume')
    expect(repo.landing(pid, 'take', '001-a')).toEqual({ turn: true })
    // Never from a live session on this host.
    expect(repo.refused(newSession(), 'join', '001-a', '--resume')).toContain(`pid ${pid}`)
  }, LONG)

  const procs = (...rows: Proc[]) => (pid: number) => rows.find((r) => r.pid === pid)
  const shell: Proc = { pid: 30, ppid: 20, comm: '/bin/zsh', args: "/bin/zsh -c node factory.cjs landing join 1 # claude '/x/claude'" }

  test('the owner is the session, never a shell that only names it', () => {
    const node: Proc = { pid: 40, ppid: 30, comm: 'node', args: 'node factory.cjs landing join 001-claude' }
    const top: Proc = { pid: 10, ppid: 1, comm: 'zsh', args: '-zsh' }
    const find = (session: Omit<Proc, 'pid' | 'ppid'>) => findSession(40, procs(node, shell, { pid: 20, ppid: 10, ...session }, top))
    expect(find({ comm: '/Users/x/.local/bin/claude', args: 'claude -p hi' })).toBe(20)
    expect(find({ comm: 'opencode', args: 'opencode run' })).toBe(20)
    expect(find({ comm: '/usr/bin/node', args: 'node --no-warnings /x/bin/claude -p hi' })).toBe(20)
    expect(find({ comm: 'node', args: 'node /x/node_modules/@anthropic-ai/claude-code/cli.js' })).toBe(20)
    expect(find({ comm: 'bun', args: 'bun run /x/opencode.js' })).toBe(20)
    expect(find({ comm: '/x/claude/versions/2.1.0', args: 'claude' })).toBe(20)
    expect(find({ comm: 'node', args: 'node server.js claude' })).toBeUndefined()
    expect(find({ comm: 'node', args: 'node -e claude' })).toBeUndefined()
    expect(find({ comm: 'vim', args: 'vim claude' })).toBeUndefined()
    expect(find({ comm: 'claude-helper', args: 'claude-helper' })).toBeUndefined()
    expect(isSessionProcess(shell)).toBe(false)
  })

  test('no owner: the error names FACTORY_SESSION_PID', async () => {
    const repo = new Repo({ a: 'a\n' })
    repo.job('001-a', { x: '1\n' }, T1)
    // The test may itself run below a session, so the command starts below init instead.
    const [out, err] = [join(repo.root, 'out'), join(repo.root, 'err')]
    exec('sh', ['-c', '(sleep 1; node "$1" landing join 001-a "$2" >"$3" 2>"$4"; echo done >>"$3") </dev/null >/dev/null 2>&1 &', 'sh', CLI, repo.root, out, err], repo.root)
    for (let i = 0; i < 200 && !(existsSync(out) && readFileSync(out, 'utf8').includes('done')); i++) await Bun.sleep(50)
    expect(readFileSync(out, 'utf8')).toBe('done\n')
    expect(readFileSync(err, 'utf8')).toContain('FACTORY_SESSION_PID')
  }, LONG)
})

describe('AC-3: when a turn ends', () => {
  test('the stages, the worktree, and an unreadable job.json', () => {
    const a = entry('001-a', T1)
    const ended = (stage: string | undefined, worktree = true) =>
      turnEnded({ n: 1, released: false, ...a }, queue([a], { job: () => ({ ...(stage === undefined ? {} : { stage }), worktree }) }))
    expect(ended('needs-human')).toBe(true)
    expect(ended('pr-open')).toBe(true)
    expect(ended('merged', false)).toBe(true)
    expect(ended('merged', true)).toBe(false)
    expect(ended('approve')).toBe(false)
    expect(ended('approve', false)).toBe(false)
    expect(ended(undefined, false)).toBe(false)
    // A turn is held for a job in the queue: without its entry there is nothing it holds.
    expect(turnEnded({ n: 1, released: false, ...a }, queue([entry('002-b', T2)], {}))).toBe(true)
  })

  test('on disk, and only the holder can remove it', () => {
    const repo = new Repo({ a: 'a\n' })
    const [one, two] = [newSession(), newSession()]
    repo.job('001-a', { x: '1\n' }, T1)
    repo.job('002-b', { y: '1\n' }, T2)
    repo.landing(one, 'join', '001-a')
    repo.landing(one, 'take', '001-a')
    repo.landing(two, 'join', '002-b')
    const free = () => repo.landing(two, 'take', '002-b').turn
    const full = repo.file('factory/jobs/001-a/job.json')

    for (const text of ['{"stage":"needs-hu', '', '[]']) {
      writeFileSync(repo.jobFile('001-a'), text)
      expect(free()).toBe(false)
    }
    rmSync(repo.jobFile('001-a'))
    expect(free()).toBe(false)
    writeFileSync(repo.jobFile('001-a'), full)

    // Another session, and a job that does not hold it, remove nothing.
    expect(repo.refused(two, 'leave', '001-a')).toContain('only that session can leave')
    repo.landing(two, 'leave', '002-b')
    repo.landing(two, 'join', '002-b')
    expect(free()).toBe(false)

    repo.set('001-a', { stage: 'merged' })
    expect(free()).toBe(false)
    repo.git(['worktree', 'remove', repo.tree('001-a')])
    expect(free()).toBe(true)
    // It was taken over: a late leave of the first job does not touch it.
    repo.landing(one, 'leave', '001-a')
    repo.landing(one, 'leave', '001-a')
    expect(repo.landing(two, 'take', '002-b')).toEqual({ turn: true })
    repo.landing(two, 'leave', '002-b')
    repo.landing(two, 'leave', '002-b')
    expect(repo.refused(two, 'take', '002-b')).toContain('landing join 002-b')

    for (const stage of ['needs-human', 'pr-open']) {
      repo.set('002-b', { stage: 'approve' })
      repo.landing(two, 'join', '002-b')
      expect(free()).toBe(true)
      repo.job(`003-${stage}`, { [stage]: '1\n' }, T3)
      repo.landing(one, 'join', `003-${stage}`)
      expect(repo.landing(one, 'take', `003-${stage}`).turn).toBe(false)
      repo.set('002-b', { stage })
      expect(repo.landing(one, 'take', `003-${stage}`).turn).toBe(true)
      repo.landing(one, 'leave', `003-${stage}`)
    }
  }, LONG)

  test('a resume takeover, then leave, ends the old turn; a turn with no entry is ended too', () => {
    const repo = new Repo({ a: 'a\n' })
    const [one, two] = [newSession(), newSession()]
    repo.job('001-a', { x: '1\n' }, T1)
    repo.job('002-b', { y: '1\n' }, T2)
    repo.job('003-c', { z: '1\n' }, T3)
    repo.landing(one, 'join', '001-a')
    repo.landing(one, 'take', '001-a')
    const dir = join(repo.root, 'factory/.landing')
    for (const name of ['.turn-1', '001-a.json'])
      writeFileSync(join(dir, name), JSON.stringify({ ...JSON.parse(readFileSync(join(dir, name), 'utf8')), host: 'elsewhere' }))
    repo.landing(two, 'join', '001-a', '--resume')
    // Leaving without taking removes the entry and must also release the turn the takeover ended.
    expect(repo.landing(two, 'leave', '001-a')).toEqual({ left: true })
    expect(JSON.parse(repo.file('factory/.landing/.turn-2')).released).toBe(true)
    repo.landing(two, 'join', '002-b')
    expect(repo.landing(two, 'take', '002-b')).toEqual({ turn: true })

    // A crash between removing the entry and releasing the marker leaves the old turn behind.
    rmSync(join(dir, '002-b.json'))
    repo.landing(two, 'join', '003-c')
    expect(repo.landing(two, 'take', '003-c')).toEqual({ turn: true })
  }, LONG)

  test('join needs stage approve and a valid approval; ids, options and links are checked', () => {
    const repo = new Repo({ a: 'a\n' })
    const pid = newSession()
    repo.job('001-a', { x: '1\n' }, T1)
    const { approval } = repo.get('001-a')
    for (const bad of [undefined, null, {}, { ...approval, head: 'HEAD' }, { ...approval, by: 'builder' }, { ...approval, at: 'today' }]) {
      repo.set('001-a', { approval: bad })
      expect(repo.refused(pid, 'join', '001-a')).toContain('no valid approval')
    }
    repo.set('001-a', { approval, stage: 'review' })
    expect(repo.refused(pid, 'join', '001-a')).toContain('not at stage approve')
    repo.set('001-a', { stage: 'approve' })
    expect(repo.refused(pid, 'join', '../001-a')).toContain('Bad job id')
    expect(repo.refused(pid, 'take', '001-a', '--wait', '1;ls')).toContain('--wait')
    expect(repo.refused(pid, 'steal', '001-a')).toContain('usage')

    const outside = join(dirname(repo.root), 'outside')
    mkdirSync(outside)
    symlinkSync(outside, join(repo.root, 'factory/.landing'))
    for (const verb of ['join', 'leave', 'inspect']) expect(repo.refused(pid, verb, '001-a')).toContain('not a plain folder')
    expect(readdirSync(outside)).toEqual([])
    rmSync(join(repo.root, 'factory/.landing'))

    repo.landing(pid, 'join', '001-a')
    expect(repo.file('factory/.landing/.gitignore')).toBe('*\n')
    expect(repo.git(['status', '--porcelain'])).toBe('')
    // An entry that is a link is not followed either.
    const target = join(outside, 'x')
    writeFileSync(target, 'keep')
    rmSync(join(repo.root, 'factory/.landing/001-a.json'))
    symlinkSync(target, join(repo.root, 'factory/.landing/001-a.json'))
    expect(repo.refused(pid, 'take', '001-a')).toContain('not a plain file')
    expect(readFileSync(target, 'utf8')).toBe('keep')
    expect(lstatSync(join(repo.root, 'factory/.landing')).isDirectory()).toBe(true)
  }, LONG)
})

describe('the records and small rules', () => {
  const [a, b] = ['a'.repeat(40), 'b'.repeat(40)]
  test('approval and resolution', () => {
    expect(parseApproval({ by: 'human', at: T1, head: a })).toEqual({ by: 'human', at: T1, head: a })
    expect(parseResolution({ number: 1, from: a, base: b, step: 'resolve' })).toBeDefined()
    // Later steps need the commit whose checks passed.
    for (const step of ['review', 'kept']) {
      expect(parseResolution({ number: 1, from: a, base: b, step })).toBeUndefined()
      expect(parseResolution({ number: 1, from: a, base: b, step, head: a })).toBeDefined()
    }
    for (const bad of [{ number: 0 }, { from: '--all' }, { base: 'main' }, { step: 'land' }, { head: 1 }])
      expect(parseResolution({ number: 1, from: a, base: b, step: 'resolve', ...bad })).toBeUndefined()
  })

  test('the shape of a resolution', () => {
    const c = (sha: string, ...parents: string[]) => ({ sha, parents })
    expect(resolutionShape('F', 'F', 'B', [])).toEqual({ ok: true, fixes: [] })
    expect(resolutionShape('x2', 'F', 'B', [c('x2', 'x1'), c('x1', 'M'), c('M', 'F', 'B')])).toEqual({ ok: true, merge: 'M', fixes: ['x1', 'x2'] })
    for (const [head, commits] of [
      ['M', [c('M', 'B', 'F')]],
      ['M', [c('M', 'F', 'other')]],
      ['M', [c('M', 'F', 'B', 'other')]],
      ['M', [c('M', 'e', 'B'), c('e', 'F')]],
      ['x', [c('x', 'F')]],
      ['m2', [c('m2', 'M', 'o'), c('o', 'F'), c('M', 'F', 'B')]],
      // Reset to the base branch: nothing of the job is left.
      ['B', []],
    ] as const)
      expect(resolutionShape(head, 'F', 'B', commits as never).ok).toBe(false)
  })

  test('the branch a job lands on', () => {
    expect(landingBase({}, {}, false)).toBe('main')
    expect(landingBase({ baseBranch: 'dev' }, {}, false)).toBe('main')
    expect(landingBase({ baseBranch: 'dev' }, {}, true)).toBe('dev')
    expect(landingBase({ merge: 'pr', baseBranch: 'dev' }, {}, false)).toBe('dev')
    expect(landingBase({ merge: 'pr' }, { FACTORY_MERGE: 'local' }, false)).toBe('main')
    expect(landingBase({}, { FACTORY_MERGE: 'pr', FACTORY_BASE_BRANCH: 'rel' }, false)).toBe('rel')
  })

  test('guarded paths: protected or alwaysEscalate, and not in the approved diff', () => {
    const paths = defaultPaths()
    const touched = ['src/a.ts', '.github/workflows/ci.yml', 'factory/constitution.md', 'db/1.sql', 'db/2.sql']
    expect(guardedPathsOf(touched, new Set(['db/1.sql']), ['db/**'], paths)).toEqual(['.github/workflows/ci.yml', 'factory/constitution.md', 'db/2.sql'])
  })

  test('scenario findings: inside the scenario folder, minus what a side changed', () => {
    const changed = {
      fromFork: new Set(['factory/scenarios/approved.md']),
      baseFork: new Set(['factory/scenarios/base.md']),
      toBase: ['factory/scenarios/a.md', 'factory/scenarios/approved.md', 'other/a.md', 'factory/scenarios/nested/b.md'],
      toFrom: ['factory/scenarios/a.md', 'factory/scenarios/base.md', 'factory/scenarios', 'factory/scenarios2/x.md'],
    }
    expect(scenarioFindings('factory/scenarios', changed)).toEqual([
      'factory/scenarios',
      'factory/scenarios/a.md',
      'factory/scenarios/nested/b.md',
    ])
  })

  test('test findings: what is lost from either side, less what a side did itself', () => {
    const f = (...names: string[]) => names.map((n) => `test('${n}', () => {})`).join('\n')
    const find = (fork: string | undefined, from: string | undefined, base: string | undefined, head: string | undefined) =>
      testFindings('a.test.ts', { ...(fork === undefined ? {} : { fork }), ...(from === undefined ? {} : { from }), ...(base === undefined ? {} : { base }), ...(head === undefined ? {} : { head }) })
    expect(find(f('a'), f('a', 'b'), f('a', 'c'), f('a', 'b', 'c'))).toEqual([])
    expect(find(f('a'), f('a', 'b'), f('a', 'c'), f('a', 'b'))).toEqual(['a.test.ts: 1 test case removed'])
    expect(find(f('a'), f('a', 'b'), f('a', 'c'), f('a', 'c'))).toEqual(['a.test.ts: 1 test case removed'])
    // Removed by the approved diff, or on the base branch.
    expect(find(f('a', 'b'), f('a'), f('a', 'b', 'c'), f('a', 'c'))).toEqual([])
    expect(find(f('a', 'b'), f('a', 'b', 'c'), f('a'), f('a', 'c'))).toEqual([])
    // Both sides added the same one.
    expect(find(f('a'), f('a', 'b'), f('a', 'b'), f('a', 'b'))).toEqual([])
    expect(find(f('a'), f('a', 'b'), f('a'), `${f('a')}\n${skipped('b')}`)).toHaveLength(1)
    expect(find(f('a'), `${f('a')}\n${skipped('b', false)}`, f('a', 'c'), `${f('a', 'c')}\n${skipped('b', false)}`)).toEqual([])
    expect(find(f('a'), f('a', 'b'), f('a', 'c'), undefined)).toEqual(['a.test.ts: test file deleted'])
    expect(find(undefined, f('a'), undefined, undefined)).toEqual(['a.test.ts: test file deleted'])
    expect(find(f('a'), undefined, f('a', 'c'), undefined)).toEqual([])
  })
})

// ---- the facts from git ----

// A job whose branch conflicts with main in `app.txt`, with the turn and a resolution that has started.
function conflicted(extra: { start?: Record<string, string>; job?: Record<string, string | null>; main?: Record<string, string | null>; settings?: Json } = {}) {
  const repo = new Repo({ 'app.txt': 'one\ntwo\nthree\n', ...extra.start }, extra.settings)
  const pid = newSession()
  const id = '001-a'
  const from = repo.job(id, { 'app.txt': 'one\nJOB\nthree\n', ...extra.job }, T1)
  repo.write(repo.root, { 'app.txt': 'one\nMAIN\nthree\n', ...extra.main })
  const base = repo.commit(repo.root, 'main moves')
  repo.landing(pid, 'join', id)
  repo.landing(pid, 'take', id)
  repo.set(id, { resolution: { number: 1, from, base, step: 'resolve' } })
  const tree = repo.tree(id)
  return {
    repo,
    pid,
    id,
    from,
    base,
    tree,
    merge: () => expect(repo.tryGit(['merge', '--no-edit', base], tree).code).toBe(1),
    resolve(files: Record<string, string | null> = {}) {
      repo.write(tree, { 'app.txt': 'one\nJOB+MAIN\nthree\n', ...files })
      return repo.commit(tree, 'merge')
    },
    inspect: () => repo.landing(pid, 'inspect', id),
  }
}

const DONE = { turn: true, approval: 'approver', changed: false, resolved: true, resolution: 'done', testsChanges: false, guardedPaths: false, tests: [], paths: [], reasons: [] }

describe('AC-6: what counts as the approved code', () => {
  test('the approved commit and a clean base merge of it, and nothing else', () => {
    const repo = new Repo({ 'a.txt': '1\n2\n3\n4\n5\n6\n7\n' })
    const pid = newSession()
    const id = '001-a'
    const tree = (repo.job(id, { 'a.txt': 'JOB\n2\n3\n4\n5\n6\n7\n' }, T1, 'human'), repo.tree(id))
    const approved = repo.head(tree)
    const inspect = () => repo.landing(pid, 'inspect', id)
    expect(inspect()).toEqual({ turn: false, approval: 'human', resolved: false, changed: false, reasons: [] })
    repo.landing(pid, 'join', id)
    repo.landing(pid, 'take', id)
    expect(inspect()).toMatchObject({ turn: true, changed: false })

    // Merged cleanly, also when main moves again after it.
    repo.write(repo.root, { 'a.txt': '1\n2\n3\n4\n5\n6\nMAIN\n', 'new file ü.txt': 'x\n' })
    repo.commit(repo.root, 'main moves')
    repo.git(['merge', '-q', '--no-edit', 'main'], tree)
    expect(inspect()).toMatchObject({ changed: false })
    repo.write(repo.root, { other: 'x\n' })
    repo.commit(repo.root, 'main moves again')
    expect(inspect()).toMatchObject({ changed: false })
    const clean = repo.head(tree)

    const back = (to: string) => repo.git(['reset', '-q', '--hard', to], tree)
    const isChanged = (name: string) => {
      const facts = inspect()
      expect([name, facts.changed, facts.reasons.length]).toEqual([name, true, 1])
      back(clean)
    }
    repo.write(tree, { 'new file ü.txt': 'edited\n' })
    repo.git(['commit', '-qa', '--amend', '--no-edit'], tree)
    isChanged('an edited clean merge')
    repo.write(tree, { b: 'x\n' })
    repo.commit(tree, 'one more')
    isChanged('one more commit')
    back(approved)
    repo.git(['commit', '-q', '--amend', '-m', 'the same code, other history'], tree)
    isChanged('an amended commit')
    repo.git(['branch', 'side', 'main'])
    repo.git(['worktree', 'add', '-q', repo.tree('side'), 'side'])
    repo.write(repo.tree('side'), { s: 'x\n' })
    repo.commit(repo.tree('side'), 'side')
    repo.git(['merge', '-q', '--no-edit', 'side'], tree)
    isChanged('a merge of another branch')
    // Its code is not in the tree, but its history would land.
    repo.git(['merge', '-q', '--no-edit', '-s', 'ours', 'side'], tree)
    isChanged('a hidden merge of another branch')
    expect(inspect()).toMatchObject({ changed: false })

    repo.set(id, { approval: undefined })
    expect(inspect()).toMatchObject({ approval: 'none' })
  }, LONG)

  test('the recorded resolution with its fixes, and no other shape', () => {
    const c = conflicted()
    const { repo, tree, id } = c
    c.merge()
    const merged = c.resolve()
    expect(c.inspect()).toEqual(DONE)
    repo.write(tree, { 'fix.txt': 'x\n' })
    const fixed = repo.commit(tree, 'fix')
    expect(c.inspect()).toEqual(DONE)

    // At review the checked commit is the only one.
    const record = repo.get(id).resolution
    repo.set(id, { resolution: { ...record, step: 'review', head: merged } })
    expect(c.inspect()).toMatchObject({ changed: true })
    repo.set(id, { resolution: { ...record, step: 'review', head: fixed } })
    expect(c.inspect()).toEqual(DONE)
    repo.set(id, { resolution: { ...record, step: 'kept', head: fixed } })
    expect(c.inspect()).toMatchObject({ changed: false, resolved: true })
    // Once kept, it is the approved code: a clean merge is fine and a commit is not.
    repo.write(repo.root, { other: 'x\n' })
    repo.commit(repo.root, 'main moves')
    repo.git(['merge', '-q', '--no-edit', 'main'], tree)
    expect(c.inspect()).toMatchObject({ changed: false })
    repo.commit(tree, 'empty')
    repo.write(tree, { late: 'x\n' })
    repo.commit(tree, 'late')
    expect(c.inspect()).toMatchObject({ changed: true })

    repo.set(id, { resolution: record })
    const back = (to: string) => repo.git(['reset', '-q', '--hard', to], tree)
    back(c.from)
    repo.write(tree, { early: 'x\n' })
    repo.commit(tree, 'a commit before the merge')
    c.merge()
    c.resolve()
    expect(c.inspect()).toMatchObject({ changed: true })
    // The newer main instead of the recorded commit.
    back(c.from)
    expect(repo.tryGit(['merge', '--no-edit', 'main'], tree).code).toBe(1)
    c.resolve()
    expect(c.inspect()).toMatchObject({ changed: true })
    // A record that names a commit that is not of the base branch.
    back(c.from)
    repo.set(id, { resolution: { ...record, base: c.from } })
    expect(c.inspect()).toMatchObject({ changed: true })
    // A record that is not valid is an error, never "no resolution".
    repo.set(id, { resolution: { ...record, base: 'main' } })
    expect(repo.refused(c.pid, 'inspect', id)).toContain('resolution is not valid')
  }, LONG)
})

describe('AC-7: the guards on a resolution', () => {
  test('unfinished: not merged, in progress, or uncommitted', () => {
    const c = conflicted()
    const reasons = () => {
      const facts = c.inspect()
      expect([facts.changed, facts.resolution]).toEqual([false, 'unfinished'])
      return facts.reasons.join('; ')
    }
    expect(reasons()).toContain('is not merged')
    c.merge()
    expect(reasons()).toContain('a merge is still in progress')
    c.resolve()
    c.repo.write(c.tree, { 'app.txt': 'late\n' })
    expect(reasons()).toContain('uncommitted changes: app.txt')
  }, LONG)

  const t = (...names: string[]) => names.map((n) => `test('${n}', () => {})\n`).join('')

  test('a test lost from either side, or skipped by a later fix', () => {
    const sides = { start: { 'a.test.ts': t('a') }, job: { 'a.test.ts': t('a', 'job') }, main: { 'a.test.ts': t('a', 'main') } }
    for (const [kept, count] of [[t('a', 'job'), 1], [t('a', 'main'), 1], [t('a', 'job', 'main'), 0]] as const) {
      const c = conflicted(sides)
      c.merge()
      c.resolve({ 'a.test.ts': kept })
      expect(c.inspect()).toMatchObject({ testsChanges: count > 0 })
      expect(c.inspect().tests).toHaveLength(count)
      if (count > 0) continue
      c.repo.write(c.tree, { 'a.test.ts': t('a', 'job', 'main').replace('test(', SKIP) })
      c.repo.commit(c.tree, 'fix')
      expect(c.inspect().tests).toEqual([`a.test.ts: ${skipped('a')}`])
    }
  }, LONG)

  test('nothing for what the approved diff or the base did themselves', () => {
    const c = conflicted({
      start: { 'job.test.ts': t('x', 'y'), 'main.test.ts': t('x', 'y'), 'db/a.sql': '1\n', 'db/b.sql': '1\n', 'both.test.ts': t('p', 'q') },
      job: { 'job.test.ts': null, 'db/a.sql': 'job\n', 'both.test.ts': t('p', 'j') },
      main: { 'main.test.ts': null, 'db/b.sql': 'main\n', 'db/a.sql': 'main\n', '.github/workflows/ci.yml': 'x\n', 'both.test.ts': t('q', 'm') },
      settings: { alwaysEscalate: ['db/**'] },
    })
    c.merge()
    c.resolve({ 'db/a.sql': 'job+main\n', 'both.test.ts': t('j', 'm') })
    expect(c.inspect()).toEqual(DONE)
  }, LONG)

  test('a scenario file changed only by the resolution is reported, not one a side changed', () => {
    const sc = 'factory/scenarios/checkout.md'
    const only = (setup: Parameters<typeof conflicted>[0], resolved: Record<string, string | null>) => {
      const c = conflicted(setup)
      c.merge()
      c.resolve(resolved)
      return c.inspect()
    }
    expect(only({ start: { [sc]: 'one\n' } }, { [sc]: 'two\n' })).toMatchObject({
      testsChanges: true,
      tests: [`scenarios: ${sc} changed`],
    })
    expect(only({}, { 'factory/scenarios/new.md': 'new\n' })).toMatchObject({
      testsChanges: true,
      tests: ['scenarios: factory/scenarios/new.md changed'],
    })
    expect(only({ start: { [sc]: 'one\n' } }, { [sc]: null })).toMatchObject({
      testsChanges: true,
      tests: [`scenarios: ${sc} changed`],
    })
    // The approved diff changed it: not the resolution's doing.
    expect(only({ start: { [sc]: 'one\n' }, job: { [sc]: 'approved\n' } }, {})).toMatchObject({ testsChanges: false, tests: [] })
    // The base branch changed it cleanly: also not the resolution's doing.
    expect(only({ start: { [sc]: 'one\n' }, main: { [sc]: 'main\n' } }, {})).toMatchObject({ testsChanges: false, tests: [] })
  }, LONG)

  test('a guarded path that only the resolution touched, with unusual names', () => {
    const c = conflicted({ start: { 'db/ä b.sql': '1\n' }, settings: { alwaysEscalate: ['db/**'] } })
    c.merge()
    c.resolve({ 'db/ä b.sql': '2\n' })
    expect(c.inspect()).toMatchObject({ guardedPaths: true, paths: ['db/ä b.sql'] })
    c.repo.write(c.tree, { '.github/workflows/ci.yml': 'x\n' })
    c.repo.commit(c.tree, 'fix')
    expect(c.inspect().paths).toEqual(['.github/workflows/ci.yml', 'db/ä b.sql'])
    // The settings of the branch say nothing.
    c.repo.write(c.tree, { 'factory/settings.json': '{}' })
    c.repo.commit(c.tree, 'fix')
    expect(c.inspect().paths).toContain('db/ä b.sql')
    // Settings that cannot be read are an error, not "no guards".
    c.repo.write(c.repo.root, { 'factory/settings.json': '{' })
    expect(c.repo.refused(c.pid, 'inspect', c.id)).not.toBe('')
  }, LONG)

  test('a delete/modify conflict of a test file', () => {
    const c = conflicted({ start: { 'my tests/ü.test.ts': t('a') }, job: { 'my tests/ü.test.ts': t('a', 'b') }, main: { 'my tests/ü.test.ts': null } })
    c.merge()
    c.repo.git(['rm', '-q', '--', 'my tests/ü.test.ts'], c.tree)
    c.resolve()
    // The base branch deleted the file itself, so that is not the resolution's doing: the reviewer reads it in the diff.
    expect(c.inspect().testsChanges).toBe(false)
    const d = conflicted({ start: { 'x.test.ts': t('a') }, job: { 'x.test.ts': t('a', 'b') }, main: { 'x.test.ts': t('a', 'c') } })
    d.merge()
    d.resolve({ 'x.test.ts': null })
    expect(d.inspect()).toMatchObject({ testsChanges: true, tests: ['x.test.ts: test file deleted'] })
  }, LONG)

  test('a git that fails or is too old is an error', () => {
    const c = conflicted()
    const bin = join(dirname(c.repo.root), 'bin')
    mkdirSync(bin)
    const run = (script: string) => {
      writeFileSync(join(bin, 'git'), `#!/bin/sh\n${script}\n`, { mode: 0o755 })
      const r = spawnSync(process.execPath, [CLI, 'landing', 'inspect', c.id, c.repo.root], { env: { ...env(c.pid), PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8' })
      expect([r.status, r.stdout]).toEqual([1, ''])
      return r.stderr
    }
    expect(run('echo git version 2.37.9')).toContain('needs git 2.38 or newer')
    expect(run('echo git version 2.37.9')).not.toContain('Next:')
    expect(run('echo git version 2.37.9')).not.toStartWith('landing: ')
    expect(run('exit 129')).toContain('needs git 2.38 or newer')
  }, LONG)

  test('a failed landing command prints a bare line, so the stop note has one prefix and one Next', () => {
    const repo = new Repo({ a: 'a\n' })
    const pid = newSession()
    repo.job('001-a', { x: '1\n' }, T1)
    const err = repo.refused(pid, 'take', '001-a')
    expect(err).not.toStartWith('landing: ')
    expect(err).not.toContain('Next:')
    const note = `landing take: ${err.split('\n')[0]}. Next: fix it, then /factory approve 001-a`
    expect(note.match(/landing take: /g)).toHaveLength(1)
    expect(note.match(/Next:/g)).toHaveLength(1)
  }, LONG)
})

describe('AC-8: the diff of a resolution', () => {
  test('the conflict edits and the fixes, and nothing that merged cleanly', () => {
    const c = conflicted({ main: { 'clean ü.txt': 'FROM-MAIN\n' }, job: { 'job.txt': 'FROM-JOB\n' } })
    expect(c.repo.refused(c.pid, 'diff', c.id)).toContain('not committed yet')
    c.merge()
    const merge = c.resolve({ 'extra.txt': 'SNEAKED-IN\n' })
    c.repo.write(c.tree, { 'fix file.txt': 'LATER-FIX\n' })
    const fix = c.repo.commit(c.tree, 'fix')
    const diff = c.repo.cli(['landing', 'diff', c.id, c.repo.root], c.pid).out
    for (const s of [`# merge ${merge}`, `# fix ${fix}`, '+JOB+MAIN', '+SNEAKED-IN', '+LATER-FIX']) expect(diff).toContain(s)
    for (const s of ['FROM-MAIN', 'FROM-JOB', 'clean']) expect(diff).not.toContain(s)
    expect(diff.indexOf('# merge')).toBeLessThan(diff.indexOf('# fix'))
  }, LONG)
})

// ---- landing for real ----

type Stop = 'resolve' | 'review' | 'kept'
interface Play {
  mode?: 'local' | 'pr'
  // What the builder writes into the merge. No answer leaves the merge in progress.
  build?: (conflicts: string[], tree: string) => Record<string, string | null> | undefined
  review?: 'PASS' | 'CHANGES'
  // The session dies in this step.
  dieAt?: Stop
  // Something else happens while the resolution is under review.
  meanwhile?: () => void
}

const union = (repo: Repo) => (conflicts: string[], tree: string) =>
  Object.fromEntries(
    conflicts.map((path) => [
      path,
      repo
        .file(path, tree)
        .split('\n')
        .filter((line) => !/^(?:<{7}|={7}|>{7})/.test(line))
        .join('\n'),
    ]),
  )

// The `## Landing queue` section of the skill, from the moment the job has its turn. It returns the reasons of `next`.
function land(repo: Repo, id: string, pid: number, play: Play = {}): string[] {
  const reasons: string[] = []
  const tree = repo.tree(id)
  const ask = (stage: string, facts: Json) => {
    const { approval, changed, resolved, resolution, testsChanges, guardedPaths } = facts
    const step = stage === 'land:merge' ? { resolved } : { resolution, testsChanges, guardedPaths }
    const before = repo.get(id)
    const answer = repo.next(id, { stage, approval, changed, autonomy: 3, ...step, ...facts.extra })
    reasons.push(answer.reason)
    // A landing never starts a round.
    expect([answer.round, answer.reworksLeft]).toEqual([before.round, before.reworksLeft])
    repo.set(id, { checkFixes: answer.checkFixes })
    return answer
  }
  const inspect = () => repo.landing(pid, 'inspect', id)
  const stop = () => {
    repo.tryGit(['merge', '--abort'], tree)
    repo.set(id, { stage: 'needs-human', approval: undefined, resolution: undefined })
    repo.landing(pid, 'leave', id)
    return reasons
  }

  for (let i = 0; i < 6; i++) {
    const step = repo.get(id).resolution?.step as Stop | undefined
    if (step === undefined || step === 'kept') {
      if (step === undefined) repo.tryGit(['merge', '--abort'], tree)
      if (step === 'kept' && play.dieAt === 'kept') return reasons
      const facts = inspect()
      expect(facts.turn).toBe(true)
      if (facts.approval === 'none' || facts.changed) return ask('land:merge', facts), stop()
      const from = repo.head(tree)
      const clean = repo.tryGit(['merge', '--no-edit', 'main'], tree).code === 0
      const answer = ask('land:merge', { ...facts, extra: { merge: clean ? 'clean' : 'conflict' } })
      if (answer.next === 'land') {
        if (play.mode === 'pr') {
          repo.git(['push', '-q', 'origin', `factory/${id}`], tree)
          repo.landing(pid, 'leave', id)
          repo.set(id, { stage: 'pr-open' })
        } else {
          repo.git(['merge', '-q', '--no-ff', '-m', `land ${id}`, `factory/${id}`])
          repo.set(id, { stage: 'merged' })
          repo.git(['worktree', 'remove', tree])
          repo.git(['branch', '-q', '-d', `factory/${id}`])
          repo.landing(pid, 'leave', id)
        }
        return reasons
      }
      const conflicts = repo.git(['diff', '--name-only', '-z', '--diff-filter=U'], tree).split('\0').filter(Boolean)
      repo.set(id, { conflicts })
      repo.git(['merge', '--abort'], tree)
      if (answer.next !== 'land:resolve') return stop()
      repo.set(id, { resolution: { number: 1, from, base: repo.head(), step: 'resolve' } })
    } else if (step === 'resolve') {
      const { resolution, conflicts } = repo.get(id)
      if (!repo.tryGit(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], tree).out && repo.head(tree) === resolution.from) repo.tryGit(['merge', '--no-edit', resolution.base], tree)
      if (play.dieAt === 'resolve') return reasons
      const files = (play.build ?? union(repo))(conflicts, tree)
      if (files) {
        repo.write(tree, files)
        repo.commit(tree, 'merge')
      }
      const facts = inspect()
      const extra = facts.resolution === 'done' ? { checks: [0] } : {}
      const answer = ask('land:resolve', { ...facts, extra })
      if (answer.next !== 'land:review') return stop()
      expect(answer.reviewer).toBe('code-reviewer')
      repo.set(id, { resolution: { ...resolution, step: 'review', head: repo.head(tree) } })
    } else {
      if (play.dieAt === 'review') return reasons
      expect(repo.cli(['landing', 'diff', id, repo.root], pid).out).toContain('# merge ')
      play.meanwhile?.()
      const answer = ask('land:review', { ...inspect(), extra: { resolutionReview: play.review ?? 'PASS' } })
      if (answer.next !== 'land') return stop()
      repo.set(id, { resolution: { ...repo.get(id).resolution, step: 'kept' }, conflicts: undefined })
    }
  }
  throw new Error('no end')
}

function pair(files: [Record<string, string | null>, Record<string, string | null>], start: Record<string, string> = {}) {
  const repo = new Repo({ 'app.txt': 'one\ntwo\nthree\n', ...start })
  const pids = [newSession(), newSession()] as const
  repo.job('001-a', files[0], T2)
  repo.job('002-b', files[1], T1)
  return { repo, one: pids[0], two: pids[1] }
}
const BOTH: [Record<string, string>, Record<string, string>] = [{ 'app.txt': 'one\nA\nthree\n' }, { 'app.txt': 'one\nB\nthree\n' }]
const RESOLVED = ['resolve-conflict', 'resolution-checked', 'approval-kept', 'merge-clean']

describe('AC-9: two approved jobs that conflict with each other', () => {
  test('both land in local mode, one approval and at most one resolution each', () => {
    const { repo, one, two } = pair(BOTH)
    const approvals = ['001-a', '002-b'].map((id) => repo.get(id).approval)
    repo.landing(one, 'join', '001-a')
    repo.landing(two, 'join', '002-b')
    // The second id was approved first.
    expect(repo.landing(one, 'take', '001-a', '--wait', '1')).toEqual({ turn: false, ahead: ['002-b'], holder: null })
    expect(repo.landing(two, 'take', '002-b')).toEqual({ turn: true })
    expect(repo.landing(one, 'take', '001-a')).toEqual({ turn: false, ahead: ['002-b'], holder: { id: '002-b', pid: two, host: HOST } })
    expect(repo.landing(one, 'inspect', '001-a')).toMatchObject({ turn: false })
    expect(land(repo, '002-b', two)).toEqual(['merge-clean'])
    expect(repo.landing(one, 'take', '001-a')).toEqual({ turn: true })
    expect(land(repo, '001-a', one)).toEqual(RESOLVED)
    expect(repo.file('app.txt')).toBe('one\nA\nB\nthree\n')
    expect(['001-a', '002-b'].map((id) => [repo.get(id).stage, repo.get(id).round, repo.get(id).reworksLeft])).toEqual([['merged', 2, 1], ['merged', 2, 1]])
    expect(['001-a', '002-b'].map((id) => repo.get(id).approval)).toEqual(approvals)
    expect(repo.get('002-b').resolution).toBeUndefined()
    expect(repo.get('001-a').resolution).toMatchObject({ number: 1, step: 'kept' })
    expect(readdirSync(join(repo.root, '.worktrees'))).toEqual([])
    expect(readdirSync(join(repo.root, 'factory/.landing')).filter((n) => n.endsWith('.json'))).toEqual([])
  }, LONG)

  test('pr mode: the turn ends at the push, and a later conflict is resolved the same way', () => {
    const { repo, one, two } = pair(BOTH)
    const origin = join(dirname(repo.root), 'origin.git')
    repo.git(['init', '-q', '--bare', origin])
    repo.git(['remote', 'add', 'origin', origin])
    repo.write(repo.root, { 'factory/settings.json': JSON.stringify({ merge: 'pr' }) })
    repo.commit(repo.root, 'pr mode')
    repo.landing(two, 'join', '002-b')
    repo.landing(one, 'join', '001-a')
    repo.landing(two, 'take', '002-b')
    expect(land(repo, '002-b', two, { mode: 'pr' })).toEqual(['merge-clean'])
    expect(repo.landing(one, 'take', '001-a')).toEqual({ turn: true })
    // The first pull request was merged on the remote and pulled.
    repo.git(['pull', '-q', '--no-rebase', 'origin', 'factory/002-b'])
    expect(land(repo, '001-a', one, { mode: 'pr' })).toEqual(RESOLVED)
    expect(repo.git(['rev-parse', 'refs/heads/factory/001-a'], origin)).toBe(repo.head(repo.tree('001-a')))
    expect(repo.get('001-a').stage).toBe('pr-open')
  }, LONG)

  test('the base moves during the resolution: a clean second merge lands, a second conflict stops', () => {
    for (const [path, end] of [['other.txt', 'merge-clean'], ['app.txt', 'merge-conflict']] as const) {
      const { repo, one, two } = pair(BOTH)
      repo.landing(two, 'join', '002-b')
      repo.landing(two, 'take', '002-b')
      land(repo, '002-b', two)
      repo.landing(one, 'join', '001-a')
      repo.landing(one, 'take', '001-a')
      const meanwhile = () => {
        repo.write(repo.root, { [path]: 'one\nPERSON\nthree\n' })
        repo.commit(repo.root, 'a person')
      }
      expect(land(repo, '001-a', one, { meanwhile })).toEqual([...RESOLVED.slice(0, 3), end])
      expect(repo.get('001-a').stage).toBe(end === 'merge-clean' ? 'merged' : 'needs-human')
    }
  }, LONG)

  test('names with spaces and other alphabets, and a delete/modify conflict', () => {
    const { repo, one, two } = pair(
      [{ 'é ü/a b.txt': 'A\n', 'gone.txt': 'A\n' }, { 'é ü/a b.txt': 'B\n', 'gone.txt': null }],
      { 'é ü/a b.txt': 'x\n', 'gone.txt': 'x\n' },
    )
    repo.landing(two, 'join', '002-b')
    repo.landing(two, 'take', '002-b')
    land(repo, '002-b', two)
    repo.landing(one, 'join', '001-a')
    repo.landing(one, 'take', '001-a')
    expect(land(repo, '001-a', one)).toEqual(RESOLVED)
    expect([repo.file('é ü/a b.txt'), repo.file('gone.txt')]).toEqual(['A\nB\n', 'A\n'])
  }, LONG)
})

describe('AC-10: a resolution that stops, and a session that dies', () => {
  // A person moved main, so the first job conflicts; the second does not touch the same file.
  function setup() {
    const p = pair([{ 'other.txt': 'x\n' }, { 'app.txt': 'one\nB\nthree\n' }])
    p.repo.write(p.repo.root, { 'app.txt': 'one\nMAIN\nthree\n' })
    p.repo.commit(p.repo.root, 'main moves')
    p.repo.landing(p.two, 'join', '002-b')
    p.repo.landing(p.one, 'join', '001-a')
    expect(p.repo.landing(p.two, 'take', '002-b').turn).toBe(true)
    return p
  }

  test('each stop gives up the turn, and the next job lands', () => {
    const stops: [Play, string][] = [
      [{ build: () => undefined }, 'resolution-unfinished'],
      [{ build: () => ({ 'app.txt': 'x\n', '.github/workflows/ci.yml': 'x\n' }) }, 'resolution-guarded-path'],
      [{ review: 'CHANGES' }, 'resolution-rejected'],
    ]
    for (const [play, reason] of stops) {
      const { repo, one, two } = setup()
      expect(repo.landing(one, 'take', '001-a').turn).toBe(false)
      expect(land(repo, '002-b', two, play).at(-1)).toBe(reason)
      expect(repo.get('002-b')).toMatchObject({ stage: 'needs-human', round: 2 })
      expect(repo.landing(one, 'take', '001-a')).toEqual({ turn: true })
      expect(land(repo, '001-a', one)).toEqual(['merge-clean'])
      // Without its approval the stopped job cannot come back on its own.
      expect(repo.refused(two, 'join', '002-b')).toContain('not at stage approve')
    }
  }, LONG)

  test('a session that dies in each step: the next job lands, and a resume lands the first', async () => {
    for (const dieAt of ['resolve', 'review', 'kept'] as const) {
      const { repo, one, two } = setup()
      const { approval } = repo.get('002-b')
      const before = land(repo, '002-b', two, { dieAt })
      expect(repo.landing(one, 'take', '001-a').turn).toBe(false)
      await endSession(two)
      expect(repo.landing(one, 'take', '001-a')).toEqual({ turn: true })
      const back = newSession()
      expect(repo.landing(back, 'join', '002-b')).toMatchObject({ ahead: ['001-a'] })
      expect(repo.landing(back, 'take', '002-b').turn).toBe(false)
      expect(land(repo, '001-a', one)).toEqual(['merge-clean'])
      expect(repo.landing(back, 'take', '002-b')).toEqual({ turn: true })
      expect(repo.get('002-b').resolution.step).toBe(dieAt)
      expect([dieAt, [...before, ...land(repo, '002-b', back)]]).toEqual([dieAt, RESOLVED])
      expect(repo.get('002-b')).toMatchObject({ stage: 'merged', approval })
    }
  }, LONG)
})
