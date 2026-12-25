// The landing queue's rules: who is alive, whose turn it is, and what a conflict resolution may contain. Approved jobs
// land one at a time, in approval order. Pure: no disk, no git and no process, so every rule is tested directly;
// src/landingrun.ts gathers the facts and writes the files.
import { isProtectedPath } from './autonomy'
import type { FactoryPaths } from './layout'
import { isTestFile } from './risk'
import { matchGlob } from './scenarios'
import { isObject } from './settings'

export const LANDING_VERBS = ['join', 'take', 'inspect', 'diff', 'leave'] as const
export type LandingVerb = (typeof LANDING_VERBS)[number]

// Where the queue lives. It follows the factory folder and has no override of its own, like `intakesDir`.
export function landingDir(paths: FactoryPaths): string {
  return paths.dir === '.' ? '.landing' : `${paths.dir}/.landing`
}

// ---- records of job.json ----

export interface Approval {
  by: 'human' | 'approver'
  at: string
  head: string
}

export const RESOLUTION_STEPS = ['resolve', 'review', 'kept'] as const
export interface Resolution {
  number: number
  from: string
  base: string
  step: (typeof RESOLUTION_STEPS)[number]
  head?: string
}

const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
export const isSha = (v: unknown): v is string => typeof v === 'string' && SHA.test(v)

const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/
export const isUtcTime = (v: unknown): v is string => typeof v === 'string' && UTC.test(v) && Number.isFinite(Date.parse(v))

export function parseApproval(raw: unknown): Approval | undefined {
  if (!isObject(raw)) return undefined
  const { by, at, head } = raw
  if ((by !== 'human' && by !== 'approver') || !isUtcTime(at) || !isSha(head)) return undefined
  return { by, at, head }
}

export function parseResolution(raw: unknown): Resolution | undefined {
  if (!isObject(raw)) return undefined
  const { number, from, base, step, head } = raw
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1) return undefined
  if (!isSha(from) || !isSha(base) || !(RESOLUTION_STEPS as readonly unknown[]).includes(step)) return undefined
  if (head !== undefined && !isSha(head)) return undefined
  if (step !== 'resolve' && head === undefined) return undefined
  return { number, from, base, step: step as Resolution['step'], ...(head !== undefined ? { head } : {}) }
}

// ---- the owner of a queue entry ----

export interface Proc {
  pid: number
  ppid: number
  // The program (a path or a name) and the whole command line, as `ps` prints them.
  comm: string
  args: string
}

const HARNESS = /^(?:claude|opencode)(?:\.(?:exe|[cm]?js))?$/i
const RUNTIME = /^(?:node|nodejs|bun)(?:\.exe)?$/i
// Where the packages keep an entry file that is not named after the harness.
const HARNESS_SCRIPT = /[\\/](?:@anthropic-ai[\\/]claude-code|opencode-ai)[\\/]/
// The native installer runs a file named after its version.
const HARNESS_VERSION = /[\\/]claude[\\/]versions[\\/][^\\/\s]+$/
const VALUE_FLAGS = ['-r', '--require', '--import', '--loader', '--experimental-loader', '--env-file', '--cwd']

const baseName = (path: string): string => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)

// A session is the program itself, or the script a JavaScript runtime runs. The other arguments never count, so a
// shell or an editor that only mentions the name is not one.
export function isSessionProcess(proc: Pick<Proc, 'comm' | 'args'>): boolean {
  const comm = proc.comm.trim()
  if (HARNESS.test(baseName(comm)) || HARNESS_VERSION.test(comm)) return true
  if (!RUNTIME.test(baseName(comm))) return false
  const words = proc.args.trim().split(/\s+/).slice(1)
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!
    if (VALUE_FLAGS.includes(word)) i++
    else if (word.startsWith('-')) {
      // `-e` and `-p` run text, so what follows is no script.
      if (/^(?:-[ep]|--eval|--print)/.test(word)) return false
    } else if (word === 'run' && /^bun/i.test(baseName(comm))) continue
    else return HARNESS.test(baseName(word)) || HARNESS_SCRIPT.test(word)
  }
  return false
}

const MAX_ANCESTORS = 64

// The nearest ancestor that is a session, starting at `pid` itself.
export function findSession(pid: number, lookup: (pid: number) => Proc | undefined): number | undefined {
  let at = pid
  for (let i = 0; i < MAX_ANCESTORS && at > 1; i++) {
    const proc = lookup(at)
    if (!proc) return undefined
    if (isSessionProcess(proc)) return at
    at = proc.ppid
  }
  return undefined
}

export interface Owner {
  pid: number
  host: string
}

export const sameOwner = (a: Owner, b: Owner): boolean => a.pid === b.pid && a.host === b.host

export interface ProcState {
  exists: boolean
  // When the process started, in milliseconds. Undefined when it could not be read.
  startedAt?: number
}

export const REUSE_SLACK_MS = 60_000

// The highest pid `process.kill` takes (a signed 32-bit integer).
export const MAX_PID = 2_147_483_647
export const isPid = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 && v <= MAX_PID

// Alive unless it is certain that the session is gone. There is no time limit, so a long resolution keeps its turn.
export function isAlive(owner: Owner & { written: string }, host: string, state: (pid: number) => ProcState): boolean {
  if (owner.host !== host) return true
  const s = state(owner.pid)
  if (!s.exists) return false
  if (s.startedAt === undefined || !Number.isFinite(s.startedAt)) return true
  // A process that started after the entry was written only has the same number.
  return s.startedAt <= Date.parse(owner.written) + REUSE_SLACK_MS
}

// ---- entries and turns ----

export interface Entry extends Owner {
  id: string
  // `approval.at`: the place in the queue.
  approvedAt: string
  written: string
}

// The turn marker with the highest number is the current one. A released one stays, so numbers never go back and a
// slow process can never remove or replace a turn that was taken after it looked.
export type Turn = { n: number; released: true } | ({ n: number; released: false } & Entry)

export function parseEntry(raw: unknown, isJobId: (id: string) => boolean): Entry | undefined {
  if (!isObject(raw)) return undefined
  const { id, approvedAt, pid, host, written } = raw
  if (typeof id !== 'string' || !isJobId(id) || !isUtcTime(approvedAt) || !isUtcTime(written)) return undefined
  if (!isPid(pid)) return undefined
  if (typeof host !== 'string' || host === '' || host.length > 300) return undefined
  return { id, approvedAt, pid, host, written }
}

export const sameClaim = (a: Entry, b: Entry): boolean => a.id === b.id && a.approvedAt === b.approvedAt && sameOwner(a, b)

export function byApproval(a: Pick<Entry, 'id' | 'approvedAt'>, b: Pick<Entry, 'id' | 'approvedAt'>): number {
  return Date.parse(a.approvedAt) - Date.parse(b.approvedAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

export interface JobState {
  // Undefined when job.json is missing or cannot be read: that never ends a turn.
  stage?: string
  worktree: boolean
}

export interface QueueFacts {
  entries: readonly Entry[]
  turn?: Turn
  alive: (owner: Entry) => boolean
  job: (id: string) => JobState
}

export function turnEnded(turn: Turn, facts: QueueFacts): boolean {
  if (turn.released) return true
  const entry = facts.entries.find((e) => e.id === turn.id)
  // A turn is held for a job in the queue: without its entry there is nothing it keeps the turn for.
  if (!entry) return true
  if (!facts.alive(turn)) return true
  // Only a session that may take the job over can replace its entry, so another claim there ends this turn.
  if (!sameClaim(entry, turn)) return true
  const { stage, worktree } = facts.job(turn.id)
  return stage === 'needs-human' || stage === 'pr-open' || (stage === 'merged' && !worktree)
}

export interface QueueView {
  // This job holds the turn.
  mine: boolean
  // The turn is free and this job is the first that may take it.
  next: boolean
  // Who goes before this job, the holder first.
  ahead: string[]
  holder: { id: string; pid: number; host: string } | null
}

export function viewQueue(me: Entry, facts: QueueFacts): QueueView {
  const { turn } = facts
  const held = turn && !turn.released && !turnEnded(turn, facts) ? turn : undefined
  if (held && sameClaim(held, me)) return { mine: true, next: false, ahead: [], holder: { id: held.id, pid: held.pid, host: held.host } }
  const waiting = facts.entries
    .filter((e) => e.id !== me.id && e.id !== held?.id && byApproval(e, me) < 0)
    // A dead session's entry keeps its place for a resume but never blocks. Nor does a job that is not landing any more.
    .filter((e) => facts.alive(e) && [undefined, 'approve'].includes(facts.job(e.id).stage))
    .sort(byApproval)
    .map((e) => e.id)
  const ahead = held ? [held.id, ...waiting] : waiting
  return { mine: false, next: ahead.length === 0, ahead, holder: held ? { id: held.id, pid: held.pid, host: held.host } : null }
}

// ---- the branch a job lands on ----

export function landingBase(
  settings: { merge?: unknown; baseBranch?: unknown },
  env: Record<string, string | undefined>,
  hasPullRequest: boolean,
): string {
  const mode = [env.FACTORY_MERGE, settings.merge].find((m) => m === 'local' || m === 'pr') ?? 'local'
  if (mode === 'local' && !hasPullRequest) return 'main'
  const name = [env.FACTORY_BASE_BRANCH, settings.baseBranch].find((b) => typeof b === 'string' && b.trim() !== '')
  return typeof name === 'string' ? name.trim() : 'main'
}

// Enough to build `refs/heads/<name>` from it: no revision syntax and nothing git refuses in a name.
export const isBranchName = (name: string): boolean =>
  name !== '' && !/[\0-\x20\x7f~^:?*[\\]|\.\.|@\{|\/\/|^\/|\/$/.test(name)

// ---- the shape of a resolution ----

export interface CommitInfo {
  sha: string
  parents: string[]
}

export type Shape = { ok: true; merge?: string; fixes: string[] } | { ok: false; reason: string }

// `commits` are those of HEAD that neither `from` nor `base` has. The only shape allowed is one merge of exactly these
// two, then fix commits with one parent. No new commit at all is a resolution that was not made yet.
export function resolutionShape(head: string, from: string, base: string, commits: readonly CommitInfo[]): Shape {
  if (head === from && commits.length === 0) return { ok: true, fixes: [] }
  const byId = new Map(commits.map((c) => [c.sha, c]))
  const fixes: string[] = []
  let at = byId.get(head)
  while (at && at.parents.length === 1) {
    fixes.unshift(at.sha)
    at = byId.get(at.parents[0]!)
  }
  if (!at) return { ok: false, reason: 'the branch has commits that are not the merge of the base branch' }
  if (at.parents.length !== 2 || at.parents[0] !== from || at.parents[1] !== base)
    return { ok: false, reason: 'the branch has a merge of something other than the recorded base commit' }
  if (fixes.length + 1 !== commits.length) return { ok: false, reason: 'the branch has commits outside the resolution' }
  return { ok: true, merge: at.sha, fixes }
}

// ---- guards on what the resolution did ----

export function guardedPathsOf(
  touched: readonly string[],
  approved: ReadonlySet<string>,
  globs: readonly string[],
  paths: FactoryPaths,
): string[] {
  return touched.filter((p) => !approved.has(p) && (isProtectedPath(p, paths) || globs.some((g) => matchGlob(g, p))))
}

// The files of the skill's test guard. `isTestFile` is the risk score's list, which has no `*_test.py`.
export const isGuardedTestFile = (path: string): boolean => isTestFile(path) || /(^|\/)[^/]*_test\.py$/.test(path)

const SKIPPED =
  /\.(?:skip|only)[(.]|(?<![\w$])(?:xit|xdescribe|xtest)\(|@pytest\.mark\.skip|@unittest\.skip|(?<![\w$])t\.Skip\(/
const CASE = /(?<![\w$.])(?:it|test|describe)(?:\.\w+)*\s*[(`]|(?<!\w)def test_|(?<!\w)func Test/

function countLines(text: string | undefined, pattern: RegExp): Map<string, number> {
  const out = new Map<string, number>()
  for (const raw of (text ?? '').split(/\r?\n/)) {
    if (!pattern.test(raw)) continue
    const line = raw.trim()
    out.set(line, (out.get(line) ?? 0) + 1)
  }
  return out
}
const total = (m: Map<string, number>): number => [...m.values()].reduce((a, b) => a + b, 0)

// One file at the four commits of a resolution. Undefined where the file does not exist.
export interface FileVersions {
  // Where the branch and the base branch parted.
  fork?: string
  // The approved branch.
  from?: string
  base?: string
  head?: string
}

// The test guard for one test file that the resolution touched: what is lost or skipped against either side, less what
// the approved diff or the base branch did to it on their own.
export function testFindings(path: string, v: FileVersions): string[] {
  if (v.head === undefined) {
    const lost = (side?: string, other?: string) => side !== undefined && !(v.fork !== undefined && other === undefined)
    return lost(v.base, v.from) || lost(v.from, v.base) ? [`${path}: test file deleted`] : []
  }
  const out: string[] = []
  const at = (pattern: RegExp) => ({
    fork: countLines(v.fork, pattern),
    from: countLines(v.from, pattern),
    base: countLines(v.base, pattern),
    head: countLines(v.head, pattern),
  })
  const skips = at(SKIPPED)
  for (const [line, n] of skips.head) {
    const n0 = (m: Map<string, number>) => m.get(line) ?? 0
    if (n > Math.max(0, n0(skips.from) + n0(skips.base) - n0(skips.fork))) out.push(`${path}: ${line.slice(0, 200)}`)
  }
  const cases = at(CASE)
  const [fork, from, base, head] = [total(cases.fork), total(cases.from), total(cases.base), total(cases.head)]
  // A test that both sides added counts once.
  let twice = 0
  for (const [line, n] of cases.from) {
    const before = cases.fork.get(line) ?? 0
    twice += Math.min(Math.max(0, n - before), Math.max(0, (cases.base.get(line) ?? 0) - before))
  }
  const removed = Math.max(
    from + base - fork - twice - head,
    base - head - Math.max(0, fork - from),
    from - head - Math.max(0, fork - base),
  )
  if (removed > 0) out.push(`${path}: ${removed} test ${removed === 1 ? 'case' : 'cases'} removed`)
  return out
}

// Scenario files that changed against one side when the other side did not change them.
export function scenarioFindings(
  folder: string,
  changed: { fromFork: ReadonlySet<string>; baseFork: ReadonlySet<string>; toBase: readonly string[]; toFrom: readonly string[] },
): string[] {
  const inside = (p: string) => p === folder || p.startsWith(`${folder}/`)
  const found = new Set([
    ...changed.toBase.filter((p) => inside(p) && !changed.fromFork.has(p)),
    ...changed.toFrom.filter((p) => inside(p) && !changed.baseFork.has(p)),
  ])
  return [...found].sort()
}
