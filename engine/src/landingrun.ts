// The landing queue on disk and in git: `factory.cjs landing <verb> <job id>`. Files, `git` and `ps` only; the rules
// are in src/landing.ts. Processes run with argument arrays. Anything that cannot be read or run is an error, never a
// pass, and nothing here follows a symlink.
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { hostname } from 'node:os'
import { join, resolve } from 'node:path'
import {
  LANDING_VERBS,
  findSession,
  guardedPathsOf,
  isAlive,
  isBranchName,
  isGuardedTestFile,
  isPid,
  landingBase,
  landingDir,
  parseApproval,
  parseEntry,
  parseResolution,
  resolutionShape,
  sameClaim,
  sameOwner,
  scenarioFindings,
  testFindings,
  viewQueue,
  type Approval,
  type CommitInfo,
  type Entry,
  type FileVersions,
  type JobState,
  type LandingVerb,
  type Owner,
  type Proc,
  type ProcState,
  type QueueFacts,
  type QueueView,
  type Resolution,
  type Shape,
  type Turn,
} from './landing'
import { layoutAt } from './layoutfile'
import type { FactoryPaths } from './layout'
import { isSafeJobId } from './planfile'
import { alwaysEscalateAt, readRepoSettings } from './reposettings'
import { isObject } from './settings'

export interface LandingOutput {
  ok: boolean
  stdout: string
  error?: string
}

class LandingError extends Error {}
const fail = (message: string): never => {
  throw new LandingError(message)
}
const codeOf = (e: unknown): string => (e as { code?: string }).code ?? 'unknown error'

export const GIT_NEEDED = [2, 38] as const
export const GIT_NEEDED_TEXT = 'the landing queue needs git 2.38 or newer'
const MAX_OUTPUT = 512 * 1024 * 1024
const POLL_MS = 1000
const MAX_WAIT_S = 3600

// ---- processes ----

function ps(pid: number, columns: string): string | undefined {
  const r = spawnSync('ps', ['-ww', '-o', columns, '-p', String(pid)], {
    encoding: 'utf8',
    // UTC, so a start time is never read in another time zone than it was printed in.
    env: { ...process.env, LC_ALL: 'C', LANG: 'C', TZ: 'UTC' },
    maxBuffer: 16 * 1024 * 1024,
    timeout: 10_000,
  })
  return r.status === 0 && typeof r.stdout === 'string' ? r.stdout.trim() : undefined
}

export function lookupProc(pid: number): Proc | undefined {
  const row = /^(\d+)\s+(.+)$/.exec(ps(pid, 'ppid=,comm=') ?? '')
  if (!row) return undefined
  return { pid, ppid: Number(row[1]), comm: row[2]!, args: ps(pid, 'args=') ?? '' }
}

function pidExists(pid: number): boolean {
  if (!isPid(pid)) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    // A process owned by another user answers EPERM; no process at all answers ESRCH.
    return codeOf(e) === 'EPERM'
  }
}

export function procState(pid: number): ProcState {
  if (!pidExists(pid)) return { exists: false }
  const row = /^(\S+)\s+(.+)$/.exec(ps(pid, 'stat=,lstart=') ?? '')
  if (!row) return { exists: true }
  // A zombie has ended: only its parent has not collected it.
  if (row[1]!.startsWith('Z')) return { exists: false }
  const startedAt = Date.parse(`${row[2]} UTC`)
  return { exists: true, ...(Number.isFinite(startedAt) ? { startedAt } : {}) }
}

const NO_OWNER =
  'the session process was not found: set FACTORY_SESSION_PID to the pid of the running claude or opencode process, then run it again'

function sessionOwner(env: Record<string, string | undefined>): Owner {
  const raw = env.FACTORY_SESSION_PID?.trim()
  const fromEnv = raw && /^\d{1,10}$/.test(raw) ? Number(raw) : undefined
  if (fromEnv !== undefined && fromEnv > 1 && isPid(fromEnv) && procState(fromEnv).exists) return { pid: fromEnv, host: hostname() }
  const pid = findSession(process.ppid, lookupProc)
  return pid === undefined ? fail(NO_OWNER) : { pid, host: hostname() }
}

// ---- files ----

const statOf = (path: string) => lstatSync(path, { throwIfNoEntry: false })

// The text of a plain file, undefined when there is none.
function readPlain(file: string, shown: string): string | undefined {
  let fd: number
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  } catch (e) {
    if (codeOf(e) === 'ENOENT') return undefined
    return fail(`${shown} is not a plain file or could not be read (${codeOf(e)})`)
  }
  try {
    if (!fstatSync(fd).isFile()) return fail(`${shown} is not a plain file`)
    return readFileSync(fd, 'utf8')
  } finally {
    closeSync(fd)
  }
}

interface Place {
  root: string
  paths: FactoryPaths
  // `.landing`: repo-relative and absolute.
  shown: string
  dir: string
}

// Every folder down to `.landing` must be a real one. False when `.landing` does not exist and is not made.
function openQueue(p: Place, create: boolean): boolean {
  let at = p.root
  const parts = p.shown.split('/')
  for (const [i, part] of parts.entries()) {
    at = join(at, part)
    const last = i === parts.length - 1
    let s = statOf(at)
    if (!s && last && create) {
      try {
        mkdirSync(at)
      } catch (e) {
        if (codeOf(e) !== 'EEXIST') return fail(`${p.shown} could not be created (${codeOf(e)})`)
      }
      s = statOf(at)
    }
    if (!s) return create ? fail(`${parts.slice(0, i + 1).join('/')} does not exist`) : false
    if (s.isSymbolicLink() || !s.isDirectory())
      return fail(`${parts.slice(0, i + 1).join('/')} is not a plain folder: replace it with a real folder`)
  }
  if (create && !statOf(join(p.dir, '.gitignore'))) writeWhole(p, '.gitignore', '*\n', 'keep')
  return true
}

// Puts a file in place with all of its content at once. `keep` never replaces one: false when the name is taken.
function writeWhole(p: Place, name: string, text: string, mode: 'keep' | 'replace'): boolean {
  const temp = join(p.dir, `.tmp-${process.pid}-${randomBytes(8).toString('hex')}`)
  try {
    const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o644)
    try {
      writeFileSync(fd, text)
    } finally {
      closeSync(fd)
    }
    if (mode === 'replace') renameSync(temp, join(p.dir, name))
    else linkSync(temp, join(p.dir, name))
    return true
  } catch (e) {
    if (mode === 'keep' && codeOf(e) === 'EEXIST') return false
    return fail(`${p.shown}/${name} could not be written (${codeOf(e)})`)
  } finally {
    try {
      unlinkSync(temp)
    } catch {
      // Renamed, or never made.
    }
  }
}

function removeFile(p: Place, name: string): void {
  try {
    unlinkSync(join(p.dir, name))
  } catch (e) {
    if (codeOf(e) !== 'ENOENT') fail(`${p.shown}/${name} could not be removed (${codeOf(e)})`)
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

const entryFile = (id: string): string => `${id}.json`

function readEntry(p: Place, id: string): Entry | undefined {
  const text = readPlain(join(p.dir, entryFile(id)), `${p.shown}/${entryFile(id)}`)
  const entry = text === undefined ? undefined : parseEntry(parseJson(text), isSafeJobId)
  return entry?.id === id ? entry : undefined
}

function readEntries(p: Place): Entry[] {
  const out: Entry[] = []
  for (const name of readdirSync(p.dir)) {
    if (!name.endsWith('.json') || !isSafeJobId(name.slice(0, -'.json'.length))) continue
    const entry = readEntry(p, name.slice(0, -'.json'.length))
    if (entry) out.push(entry)
  }
  return out
}

const TURN = /^\.turn-([1-9]\d{0,14})$/
const turnFile = (n: number): string => `.turn-${n}`

// The highest number, read until two listings agree: a listing may miss a file that was made while it ran.
function lastTurnNumber(p: Place): number {
  const list = () => Math.max(0, ...readdirSync(p.dir).map((name) => Number(TURN.exec(name)?.[1] ?? 0)))
  for (let last = list(); ; ) {
    const again = list()
    if (again === last) return last
    last = again
  }
}

function currentTurn(p: Place): Turn | undefined {
  for (;;) {
    const n = lastTurnNumber(p)
    if (n === 0) return undefined
    const shown = `${p.shown}/${turnFile(n)}`
    const text = readPlain(join(p.dir, turnFile(n)), shown)
    // Replaced by a newer one since the listing.
    if (text === undefined) continue
    const data = parseJson(text)
    if (isObject(data) && data.released === true) return { n, released: true }
    const entry = parseEntry(data, isSafeJobId)
    if (!entry) return fail(`${shown} is not valid: when no job is landing, delete the folder ${p.shown}, then run it again`)
    return { n, released: false, ...entry }
  }
}

// Makes turn `n`. Only one process can, and only the newest turn counts: a slow process that makes an old number again
// sees the newer one and has lost. Older files are of no use after that.
export function claimTurn(p: Place, n: number, entry: Entry | undefined): boolean {
  if (!writeWhole(p, turnFile(n), `${JSON.stringify(entry ?? { released: true })}\n`, 'keep')) return false
  if (lastTurnNumber(p) !== n) {
    removeFile(p, turnFile(n))
    return false
  }
  for (const name of readdirSync(p.dir)) if (Number(TURN.exec(name)?.[1] ?? n) < n) removeFile(p, name)
  return true
}

// ---- the job ----

interface JobRecord {
  stage?: string
  approval?: Approval
  // Set when job.json has the key, also when its value is not valid.
  hasResolution: boolean
  resolution?: Resolution
  hasPullRequest: boolean
}

function readJob(p: Place, id: string): JobRecord | undefined {
  let at = p.root
  for (const part of [...(p.paths.jobs === '.' ? [] : p.paths.jobs.split('/')), id]) {
    at = join(at, part)
    const s = statOf(at)
    if (!s || s.isSymbolicLink() || !s.isDirectory()) return undefined
  }
  const text = readPlain(join(at, 'job.json'), `${p.paths.jobs}/${id}/job.json`)
  const data = text === undefined ? undefined : parseJson(text)
  if (!isObject(data)) return undefined
  const approval = parseApproval(data.approval)
  const resolution = parseResolution(data.resolution)
  return {
    ...(typeof data.stage === 'string' ? { stage: data.stage } : {}),
    ...(approval ? { approval } : {}),
    hasResolution: data.resolution !== undefined && data.resolution !== null,
    ...(resolution ? { resolution } : {}),
    hasPullRequest: typeof data.prNumber === 'number' && data.prNumber > 0,
  }
}

function jobState(p: Place, id: string): JobState {
  let stage: string | undefined
  try {
    stage = readJob(p, id)?.stage
  } catch {
    // Not readable: it says nothing about the job.
  }
  return { ...(stage !== undefined ? { stage } : {}), worktree: statOf(join(p.root, p.paths.worktrees, id)) !== undefined }
}

function approvedJob(p: Place, id: string): Approval {
  const job = readJob(p, id) ?? fail(`${p.paths.jobs}/${id}/job.json is missing or is not valid JSON`)
  if (job.stage !== 'approve') return fail(`job ${id} is not at stage approve, so it cannot land`)
  return job.approval ?? fail(`job ${id} has no valid approval in its job.json, so it cannot land`)
}

// ---- the queue ----

function queueFacts(p: Place): QueueFacts {
  // The turn first: once it has ended, it stays ended, whatever is read after it.
  const turn = currentTurn(p)
  const host = hostname()
  const states = new Map<number, ProcState>()
  const state = (pid: number): ProcState => {
    const known = states.get(pid) ?? procState(pid)
    states.set(pid, known)
    return known
  }
  return {
    ...(turn ? { turn } : {}),
    entries: readEntries(p),
    alive: (owner) => isAlive(owner, host, state),
    job: (id) => jobState(p, id),
  }
}

function runJoin(p: Place, id: string, me: Owner, resume: boolean): object {
  const approval = approvedJob(p, id)
  openQueue(p, true)
  const facts = queueFacts(p)
  const old = facts.entries.find((e) => e.id === id)
  if (old && !sameOwner(old, me) && facts.alive(old) && !(resume && old.host !== me.host))
    return fail(
      `job ${id} is already in the landing queue of another live session (pid ${old.pid} on ${old.host}): continue that session, or close it and run /factory resume ${id}`,
    )
  const entry: Entry = { id, approvedAt: approval.at, ...me, written: new Date().toISOString() }
  writeWhole(p, entryFile(id), `${JSON.stringify(entry)}\n`, 'replace')
  // A turn from an approval that this one replaced is over.
  const { turn } = facts
  if (turn && !turn.released && turn.id === id && sameOwner(turn, me) && turn.approvedAt !== entry.approvedAt) claimTurn(p, turn.n + 1, undefined)
  return { joined: true, ahead: viewQueue(entry, queueFacts(p)).ahead }
}

function ownEntry(p: Place, id: string, me: Owner): Entry {
  const approval = approvedJob(p, id)
  const entry = openQueue(p, false) ? readEntry(p, id) : undefined
  if (!entry || !sameOwner(entry, me) || entry.approvedAt !== approval.at)
    return fail(`job ${id} is not in the landing queue for this session and approval: run landing join ${id} first`)
  return entry
}

function tryTake(p: Place, id: string, me: Owner): QueueView {
  for (;;) {
    const entry = ownEntry(p, id, me)
    const facts = queueFacts(p)
    // A wait can outlive its session: a dead one never takes the turn.
    if (!facts.alive(entry)) return fail(`the session of job ${id} has ended (pid ${entry.pid})`)
    const view = viewQueue(entry, facts)
    if (view.mine || !view.next) return view
    if (claimTurn(p, (facts.turn?.n ?? 0) + 1, { ...entry, written: new Date().toISOString() })) return { ...view, mine: true }
  }
}

const sleep = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

function runTake(p: Place, id: string, me: Owner, waitSeconds: number): object {
  const until = Date.now() + waitSeconds * 1000
  for (;;) {
    const view = tryTake(p, id, me)
    if (view.mine) return { turn: true }
    const left = until - Date.now()
    if (left <= 0) return { turn: false, ahead: view.ahead, holder: view.holder }
    sleep(Math.min(POLL_MS, left))
  }
}

function runLeave(p: Place, id: string, me: Owner): object {
  if (!openQueue(p, false)) return { left: true }
  const facts = queueFacts(p)
  const entry = facts.entries.find((e) => e.id === id)
  if (entry && !sameOwner(entry, me) && facts.alive(entry))
    return fail(`job ${id} is in the landing queue of another live session (pid ${entry.pid} on ${entry.host}): only that session can leave`)
  // The entry goes first: without it, a turn that is still there only blocks until the job's stage changes.
  removeFile(p, entryFile(id))
  const { turn } = facts
  // Also release a turn that a resume takeover already ended (the entry no longer matches it), and one whose entry
  // is already gone, so a crash between removing the entry and releasing the marker cannot revive it.
  if (turn && !turn.released && turn.id === id && (sameOwner(turn, me) || !facts.alive(turn) || !entry || !sameClaim(entry, turn)))
    claimTurn(p, turn.n + 1, undefined)
  return { left: true }
}

// ---- git ----

const GIT_CONFIG = ['core.hooksPath=/dev/null', 'core.fsmonitor=false', 'core.pager=cat', 'color.ui=false', 'diff.noprefix=false']
  .flatMap((c) => ['-c', c])
// Set by a hook or a wrapper, these would point git at another repo, another index or another diff program.
const KEPT_GIT_ENV = /^GIT_(?:CONFIG_(?:GLOBAL|SYSTEM|NOSYSTEM)|EXEC_PATH|TRACE.*|SSL.*|CEILING_DIRECTORIES)$/

function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) if (!key.startsWith('GIT_') || KEPT_GIT_ENV.test(key)) env[key] = value
  return { ...env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' }
}

class Git {
  constructor(private readonly cwd: string) {}

  // Fails on every exit code that is not in `codes`.
  run(args: string[], codes: readonly number[] = [0]): { code: number; out: Buffer } {
    const all = ['--no-pager', '--no-optional-locks', '--no-replace-objects', '--literal-pathspecs', ...GIT_CONFIG, '-C', this.cwd, ...args]
    const r = spawnSync('git', all, { env: gitEnv(), maxBuffer: MAX_OUTPUT, timeout: 300_000 })
    if (r.error || r.status === null) return fail(`git ${args[0]} could not run (${r.error ? codeOf(r.error) : String(r.signal)})`)
    if (!codes.includes(r.status)) {
      const why = r.stderr.toString('utf8').split('\n')[0]!.replace(/[\0-\x1f\x7f]/g, ' ').slice(0, 300)
      return fail(`git ${args[0]} failed (exit ${r.status}): ${why}. ${GIT_NEEDED_TEXT}`)
    }
    return { code: r.status, out: r.stdout }
  }

  text(args: string[]): string {
    return this.run(args).out.toString('utf8').trim()
  }

  // A NUL-separated list of file names. A name that is not UTF-8 could slip past a path rule, so it is an error.
  names(args: string[], codes?: readonly number[]): string[] {
    return splitNames(this.run(args, codes).out)
  }

  checkVersion(): void {
    const found = /(\d+)\.(\d+)/.exec(this.text(['version']))
    const [major, minor] = [Number(found?.[1] ?? 0), Number(found?.[2] ?? 0)]
    if (major < GIT_NEEDED[0] || (major === GIT_NEEDED[0] && minor < GIT_NEEDED[1]))
      fail(`git ${found ? found[0] : 'of an unknown version'} is too old: ${GIT_NEEDED_TEXT}`)
  }

  commit(rev: string): string | undefined {
    const r = this.run(['rev-parse', '--verify', '--quiet', '--end-of-options', `${rev}^{commit}`], [0, 1, 128])
    return r.code === 0 ? r.out.toString('utf8').trim() : undefined
  }

  isAncestor(a: string, b: string): boolean {
    return this.run(['merge-base', '--is-ancestor', a, b], [0, 1]).code === 0
  }

  mergeBase(a: string, b: string): string | undefined {
    const r = this.run(['merge-base', a, b], [0, 1])
    return r.code === 0 ? r.out.toString('utf8').trim() : undefined
  }

  // What git itself makes of merging `b` into `a`: the tree, and the paths it could not merge.
  autoMerge(a: string, b: string): { tree: string; conflicts: string[] } {
    const r = this.run(['merge-tree', '--write-tree', '--no-messages', '--name-only', '-z', a, b], [0, 1])
    const [tree, ...conflicts] = splitNames(r.out)
    if (!tree || !/^[0-9a-f]{40,64}$/.test(tree) || (r.code === 1) !== conflicts.length > 0)
      return fail(`git merge-tree gave an answer that is not understood. ${GIT_NEEDED_TEXT}`)
    return { tree, conflicts: [...new Set(conflicts)] }
  }

  changed(a: string, b: string): string[] {
    return this.names(['diff-tree', '-r', '--no-renames', '--no-ext-diff', '--no-textconv', '--name-only', '-z', a, b])
  }

  fileAt(rev: string, path: string): string | undefined {
    const row = this.run(['ls-tree', '-z', '--full-tree', rev, '--', path]).out.toString('utf8')
    const blob = /^\d+ blob ([0-9a-f]{40,64})\t/.exec(row)?.[1]
    return blob === undefined ? undefined : this.run(['cat-file', 'blob', blob]).out.toString('utf8')
  }
}

function splitNames(out: Buffer): string[] {
  const text = out.toString('utf8')
  if (!Buffer.from(text, 'utf8').equals(out)) return fail('a file name in the repo is not valid UTF-8, so its path cannot be checked')
  return text.split('\0').filter((name) => name !== '')
}

const short = (sha: string): string => sha.slice(0, 12)

// Why `head` is more than the approved commit, or undefined when it is that commit or git's own clean merge of it with
// the base commit that `head` contains.
function whyChanged(git: Git, approved: string, head: string, baseTip: string): string | undefined {
  if (head === approved) return undefined
  if (!git.commit(approved)) return `the approved commit ${short(approved)} does not exist`
  if (!git.isAncestor(approved, head)) return `the branch does not contain the approved commit ${short(approved)}`
  // Commits that came in beside the approved one, for example by a merge of another branch.
  const range = [head, `^${approved}`, `^${baseTip}`]
  if (git.text(['rev-list', '--count', ...range]) !== git.text(['rev-list', '--count', `--ancestry-path=${approved}`, ...range]))
    return 'the branch has commits of another branch'
  const base = git.mergeBase(head, baseTip)
  if (!base) return 'the branch has no commit in common with the base branch'
  const merged = git.autoMerge(approved, base)
  if (merged.conflicts.length > 0 || merged.tree !== git.text(['rev-parse', '--verify', `${head}^{tree}`]))
    return `the code differs from the approved commit ${short(approved)}`
  return undefined
}

const REMERGE = ['show', '--remerge-diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--format=']

interface Landing {
  git: Git
  head: string
  baseTip: string
  // False when the worktree is not on the job's branch, as in the middle of a rebase.
  onBranch: boolean
}

function openLanding(p: Place, id: string, job: JobRecord): Landing {
  const settings = readRepoSettings(p.root, p.paths)
  if (settings.invalid || (settings.problems.length > 0 && alwaysEscalateAt(p.root, p.paths) === undefined))
    return fail(settings.problems[0] ?? `${settings.file} has a problem`)
  const base = landingBase(settings.settings, process.env, job.hasPullRequest)
  if (!isBranchName(base)) return fail('the base branch name is not valid')
  const tree = join(p.root, p.paths.worktrees, id)
  const s = statOf(tree)
  if (!s || s.isSymbolicLink() || !s.isDirectory()) return fail(`${p.paths.worktrees}/${id} is not a worktree`)
  const git = new Git(tree)
  git.checkVersion()
  // In a plain folder git would answer for the repo around it.
  if (git.text(['rev-parse', '--show-prefix']) !== '') return fail(`${p.paths.worktrees}/${id} is not a worktree`)
  const branch = `refs/heads/factory/${id}`
  const head = git.commit('HEAD') ?? fail(`${p.paths.worktrees}/${id} has no commit`)
  const tip = git.commit(branch) ?? fail(`branch factory/${id} does not exist`)
  const baseTip = git.commit(`refs/heads/${base}`) ?? fail(`the base branch ${base} does not exist`)
  const ref = git.run(['symbolic-ref', '--quiet', 'HEAD'], [0, 1]).out.toString('utf8').trim()
  return { git, head, baseTip, onBranch: ref === branch && tip === head }
}

function shapeOf(git: Git, head: string, r: Resolution): Shape {
  const rows = git.text(['rev-list', '--parents', '--topo-order', head, `^${r.from}`, `^${r.base}`])
  const commits: CommitInfo[] = rows
    .split('\n')
    .filter((row) => row !== '')
    .map((row) => {
      const [sha, ...parents] = row.split(' ')
      return { sha: sha!, parents }
    })
  return resolutionShape(head, r.from, r.base, commits)
}

// Why the resolution is not one: anything but the recorded merge and its fixes.
function whyNotResolution(l: Landing, approval: Approval, r: Resolution): { reason: string } | { merge?: string; fixes: string[] } {
  const { git, head, baseTip } = l
  if (!git.commit(r.from) || !git.commit(r.base)) return { reason: 'a commit that the resolution names does not exist' }
  if (!git.isAncestor(r.base, baseTip)) return { reason: `${short(r.base)} is not a commit of the base branch` }
  const before = whyChanged(git, approval.head, r.from, baseTip)
  if (before) return { reason: before }
  if (r.step === 'review' && head !== r.head) return { reason: 'the branch changed after its checks passed' }
  const shape = shapeOf(git, head, r)
  return shape.ok ? shape : { reason: shape.reason }
}

function runInspect(p: Place, id: string, me: Owner): object {
  const job = readJob(p, id) ?? fail(`${p.paths.jobs}/${id}/job.json is missing or is not valid JSON`)
  const entry = openQueue(p, false) ? readEntry(p, id) : undefined
  const turn = entry !== undefined && sameOwner(entry, me) && viewQueue(entry, queueFacts(p)).mine
  const approval = job.stage === 'approve' ? job.approval : undefined
  if (!approval) return { turn, approval: 'none', changed: true, resolved: false, reasons: ['the job has no valid approval'] }
  if (job.hasResolution && !job.resolution) return fail(`${p.paths.jobs}/${id}/job.json: resolution is not valid`)
  const r = job.resolution
  const l = openLanding(p, id, job)
  const { git, head } = l
  const facts = { turn, approval: approval.by, resolved: r !== undefined }

  if (!r || r.step === 'kept') {
    if (!l.onBranch) return fail(`${p.paths.worktrees}/${id} is not on branch factory/${id}: check it out there, then run it again`)
    const why = whyChanged(git, r?.head ?? approval.head, head, l.baseTip)
    return { ...facts, changed: why !== undefined, reasons: why ? [why] : [] }
  }

  const found = whyNotResolution(l, approval, r)
  if ('reason' in found) return { ...facts, changed: true, reasons: [found.reason] }

  const reasons: string[] = []
  if (!l.onBranch) reasons.push(`the worktree is not on branch factory/${id}`)
  if (git.commit('MERGE_HEAD')) reasons.push('a merge is still in progress')
  const dirty = git.names(['status', '--porcelain=v1', '-z', '--untracked-files=no', '--no-renames']).map((row) => row.slice(3))
  if (dirty.length > 0) reasons.push(`tracked files have uncommitted changes: ${dirty.slice(0, 5).join(', ')}`)
  if (!git.isAncestor(r.base, head)) reasons.push(`the base commit ${short(r.base)} is not merged`)

  const globs = alwaysEscalateAt(p.root, p.paths) ?? fail('alwaysEscalate could not be read from the repo settings')
  const guards = found.merge ? inspectGuards(git, head, r, found.merge, found.fixes, globs, p.paths) : { tests: [], paths: [] }
  return {
    ...facts,
    changed: false,
    resolution: reasons.length > 0 ? 'unfinished' : 'done',
    testsChanges: guards.tests.length > 0,
    guardedPaths: guards.paths.length > 0,
    ...guards,
    reasons,
  }
}

function inspectGuards(git: Git, head: string, r: Resolution, merge: string, fixes: string[], globs: string[], paths: FactoryPaths) {
  const fork = git.mergeBase(r.from, r.base) ?? fail('the branch has no commit in common with the base branch')
  // A path that git could not merge is the resolution's own, also when the answer was to take one side as it is.
  const touched = new Set([...git.names([...REMERGE, '--name-only', '-z', merge]), ...git.autoMerge(r.from, r.base).conflicts])
  for (const fix of fixes) for (const path of git.changed(`${fix}^`, fix)) touched.add(path)
  const own = [...touched].sort()
  const approved = new Set(git.changed(fork, r.from))
  const tests: string[] = []
  for (const path of own.filter(isGuardedTestFile)) {
    const versions: FileVersions = {
      fork: git.fileAt(fork, path),
      from: git.fileAt(r.from, path),
      base: git.fileAt(r.base, path),
      head: git.fileAt(head, path),
    }
    tests.push(...testFindings(path, versions))
  }
  const scenarios = scenarioFindings(paths.scenarios, {
    fromFork: approved,
    baseFork: new Set(git.changed(fork, r.base)),
    toBase: git.changed(r.base, head),
    toFrom: git.changed(r.from, head),
  })
  tests.push(...scenarios.map((path) => `scenarios: ${path} changed`))
  return { tests, paths: guardedPathsOf(own, approved, globs, paths) }
}

function runDiff(p: Place, id: string): string {
  const job = readJob(p, id) ?? fail(`${p.paths.jobs}/${id}/job.json is missing or is not valid JSON`)
  const { approval, resolution: r } = job
  if (!approval || !r) return fail(`job ${id} has no conflict resolution`)
  const l = openLanding(p, id, job)
  const found = whyNotResolution(r.step === 'kept' ? { ...l, head: r.head! } : l, approval, r)
  if ('reason' in found) return fail(`the branch is not the recorded resolution: ${found.reason}`)
  if (!found.merge) return fail('the conflict resolution is not committed yet')
  const parts = [`# merge ${found.merge}\n`, l.git.run([...REMERGE, found.merge]).out.toString('utf8')]
  for (const fix of found.fixes)
    parts.push(
      `# fix ${fix}\n`,
      l.git.run(['diff-tree', '-p', '-r', '--no-renames', '--no-ext-diff', '--no-textconv', `${fix}^`, fix]).out.toString('utf8'),
    )
  return parts.join('\n')
}

// ---- the command ----

export const LANDING_USAGE =
  'usage: factory.cjs landing <join [--resume] | take [--wait <seconds>] | inspect | diff | leave> <job id> [repo root]'

interface Parsed {
  verb: LandingVerb
  id: string
  root: string
  wait: number
  resume: boolean
}

function parseArgs(argv: readonly string[]): Parsed {
  const args = [...argv]
  let wait = 0
  let resume = false
  const waitAt = args.indexOf('--wait')
  if (waitAt !== -1) {
    const value = args[waitAt + 1] ?? ''
    if (!/^\d{1,4}$/.test(value) || Number(value) > MAX_WAIT_S) return fail(`--wait needs a number of seconds from 0 to ${MAX_WAIT_S}`)
    wait = Number(value)
    args.splice(waitAt, 2)
  }
  const resumeAt = args.indexOf('--resume')
  if (resumeAt !== -1) {
    resume = true
    args.splice(resumeAt, 1)
  }
  const [verb, id, root = '.', ...rest] = args
  if (rest.length > 0 || id === undefined || !(LANDING_VERBS as readonly unknown[]).includes(verb)) return fail(LANDING_USAGE)
  if ((waitAt !== -1 && verb !== 'take') || (resume && verb !== 'join')) return fail(LANDING_USAGE)
  if (!isSafeJobId(id)) return fail('Bad job id')
  return { verb: verb as LandingVerb, id, root: resolve(root), wait, resume }
}

// Every verb gives one JSON object, but `diff`, which gives the text of a diff.
export function runLanding(argv: readonly string[], env: Record<string, string | undefined> = process.env): LandingOutput {
  try {
    const { verb, id, root, wait, resume } = parseArgs(argv)
    const layout = layoutAt(root, env)
    if (layout.problems.length > 0) return fail(layout.problems[0]!)
    const shown = landingDir(layout.paths)
    const place: Place = { root, paths: layout.paths, shown, dir: join(root, shown) }
    if (verb === 'diff') return { ok: true, stdout: runDiff(place, id) }
    const me = sessionOwner(env)
    const result =
      verb === 'join'
        ? runJoin(place, id, me, resume)
        : verb === 'take'
          ? runTake(place, id, me, wait)
          : verb === 'leave'
            ? runLeave(place, id, me)
            : runInspect(place, id, me)
    return { ok: true, stdout: `${JSON.stringify(result)}\n` }
  } catch (e) {
    if (e instanceof LandingError) return { ok: false, stdout: '', error: e.message }
    return { ok: false, stdout: '', error: `unexpected failure (${codeOf(e)}): ${e instanceof Error ? e.message : String(e)}` }
  }
}
