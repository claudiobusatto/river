// Types and reader for factory/board.json, the state file the /factory orchestrator writes.
import { isExternalRole, isRole } from './settings'
import { isStepCommand, type Step } from './cost'
import { isRetroCategory, isRetroStage, type RetroCategory, type RetroStage } from './retro'
import { normalizeRisk, type RiskResult } from './risk'
import { isWorkerName, jobReviewKeys, ownValue, reviewerOfKey } from './workers'

// `pr-open`: approved in `pr` merge mode, its branch pushed and a pull request opened instead of a local merge.
export type Stage = 'spec' | 'build' | 'review' | 'approve' | 'merged' | 'needs-human' | 'pr-open'
export type Verdict = 'pending' | 'PASS' | 'CHANGES'
// The verifier's state on a job: pending while it runs, then its gate outcome. UNKNOWN is distinct from PASS.
export type VerifyState = 'pending' | 'PASS' | 'FAIL' | 'UNKNOWN'
export const VERIFY_STATES = ['pending', 'PASS', 'FAIL', 'UNKNOWN'] as const
export const isVerifyState = (v: unknown): v is VerifyState =>
  typeof v === 'string' && (VERIFY_STATES as readonly string[]).includes(v)

// One CHECKS command the orchestrator's checks gate ran after a builder run. exitCode null: it did not run because an
// earlier command failed.
export interface JobCheck {
  command: string
  exitCode: number | null
}

// How many selected behavior scenarios passed in the verifier's gate, when the job had any.
export interface Satisfaction {
  passed: number
  total: number
}

// A custom stage's gate waiting for a person: the stage it stopped after and its question. Every other field the
// skill writes there (facts, for one) is dropped by normalizeGate.
export interface JobGate {
  stage?: string
  ask: string
}

export interface Job {
  id: string
  title: string
  feature: string
  branch: string
  builder?: string
  stage: Stage
  round: number
  reworksLeft: number
  reviews: Record<string, Verdict>
  history: { round: number; reviews: Record<string, Verdict>; verify?: VerifyState }[]
  decision: 'APPROVE' | 'ESCALATE' | null
  note: string
  updated: string
  approvedBy?: string
  // Times the factory records (UTC ISO): job created, approver decided, merged. Absent on older boards.
  started?: string
  builtAt?: string
  mergedAt?: string
  // The estimator's guess of the hand-coding time, in minutes.
  estimateMin?: number
  // The model each role's agent was spawned with, recorded by a skill that has the `## Models` section.
  models?: Partial<Record<string, string>>
  // The label of the external agent CLI that last ran each role (`## External agents` in the skill), e.g. `codex`.
  agents?: Partial<Record<string, string>>
  // The pull request a `pr-open` job opened. prUrl is https-only because the tab hands it to openExternal.
  prUrl?: string
  prNumber?: number
  // The repo-relative paths a stopped merge conflicted on, recorded by the skill before `merge --abort`.
  conflicts?: string[]
  // What each tab-started run on the job cost, and their sum. Written by the Factory tab, kept by the skill.
  steps?: Step[]
  costUsd?: number
  // The checks gate's last run, one entry per CHECKS command in order. Written by the skill, shown on the job tab.
  checks?: JobCheck[]
  // The builder's fix attempts for failing checks in this pass. Written by the skill; absent on old jobs.
  checkFixes?: number
  // The skill's risk score for the job, written after the last review round. Absent on old jobs and until scored.
  risk?: RiskResult
  // The gate a custom stage stopped at, while it waits for a person. Written by the skill, cleared when answered.
  gate?: JobGate
  // The verifier's state for the current round: pending while it runs, then PASS, FAIL or UNKNOWN. Absent on old jobs.
  verify?: VerifyState
  // The scenario gate's score when scenarios were selected: kept on the job afterwards. Absent on old jobs and jobs
  // without selected scenarios.
  satisfaction?: Satisfaction
  // The stages that already ran a retrospective, the category it found and when. Absent on old jobs and jobs with no
  // retrospective.
  retro?: JobRetro
}

export interface JobRetro {
  stages: RetroStage[]
  category?: RetroCategory
  at?: string
}

export interface Board {
  updated: string
  jobs: Job[]
}

export const EMPTY_BOARD: Board = { updated: '', jobs: [] }

// Parses board.json text. A half-written or missing file gives an empty board
// instead of throwing, because the orchestrator rewrites the file while we watch it.
export function parseBoard(text: string | undefined): Board {
  if (!text) return EMPTY_BOARD
  try {
    const raw = JSON.parse(text)
    if (!raw || !Array.isArray(raw.jobs)) return EMPTY_BOARD
    return {
      updated: String(raw.updated ?? ''),
      jobs: raw.jobs.map(normalizeJob),
    }
  } catch {
    return EMPTY_BOARD
  }
}

function normalizeJob(raw: any): Job {
  const satisfaction = normalizeSatisfaction(raw.satisfaction)
  const retro = normalizeRetro(raw.retro)
  const risk = normalizeRisk(raw.risk)
  const checkFixes =
    typeof raw.checkFixes === 'number' && Number.isInteger(raw.checkFixes) && raw.checkFixes >= 0
      ? raw.checkFixes
      : undefined
  return {
    id: String(raw.id ?? ''),
    title: String(raw.title ?? raw.id ?? ''),
    feature: String(raw.feature ?? ''),
    branch: String(raw.branch ?? `factory/${raw.id}`),
    builder: raw.builder,
    stage: raw.stage ?? 'spec',
    round: Number(raw.round ?? 0),
    reworksLeft: Number(raw.reworksLeft ?? 0),
    reviews: raw.reviews ?? {},
    history: normalizeHistory(raw.history),
    decision: raw.decision ?? null,
    note: String(raw.note ?? ''),
    updated: String(raw.updated ?? ''),
    approvedBy: raw.approvedBy,
    started: typeof raw.started === 'string' ? raw.started : undefined,
    builtAt: typeof raw.builtAt === 'string' ? raw.builtAt : undefined,
    mergedAt: typeof raw.mergedAt === 'string' ? raw.mergedAt : undefined,
    estimateMin:
      Number.isFinite(Number(raw.estimateMin)) && Number(raw.estimateMin) > 0 ? Number(raw.estimateMin) : undefined,
    models: normalizeModels(raw.models, recordedKeys(raw)),
    agents: normalizeAgents(raw.agents, recordedKeys(raw)),
    prUrl: httpsUrl(raw.prUrl),
    prNumber: Number.isInteger(raw.prNumber) && raw.prNumber > 0 ? raw.prNumber : undefined,
    conflicts: normalizeConflicts(raw.conflicts),
    steps: normalizeSteps(raw.steps),
    costUsd: isAmount(raw.costUsd) ? raw.costUsd : undefined,
    checks: normalizeChecks(raw.checks),
    ...(checkFixes !== undefined ? { checkFixes } : {}),
    ...(risk ? { risk } : {}),
    gate: normalizeGate(raw.gate),
    // Absent when missing or invalid, so old jobs normalize exactly as before with no new key.
    ...(isVerifyState(raw.verify) ? { verify: raw.verify } : {}),
    ...(satisfaction ? { satisfaction } : {}),
    ...(retro ? { retro } : {}),
  }
}

// Allow-listed retrospective record: a deduplicated list of valid stages, an optional valid category and a string
// time. Any invalid object is dropped whole, never thrown on.
function normalizeRetro(raw: unknown): JobRetro | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const { stages, category, at } = raw as { stages?: unknown; category?: unknown; at?: unknown }
  if (!Array.isArray(stages)) return undefined
  const list: RetroStage[] = []
  for (const stage of stages) {
    if (!isRetroStage(stage)) return undefined
    if (!list.includes(stage)) list.push(stage)
  }
  const out: JobRetro = { stages: list }
  if ('category' in raw && category !== undefined) {
    if (typeof category !== 'string' || !isRetroCategory(category)) return undefined
    out.category = category
  }
  if ('at' in raw && at !== undefined) {
    if (typeof at !== 'string') return undefined
    out.at = at
  }
  return out
}

// Only a whole-number score with a positive total and passed within it survives; anything else is dropped whole.
function normalizeSatisfaction(raw: unknown): Satisfaction | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const { passed, total } = raw as { passed?: unknown; total?: unknown }
  if (typeof passed !== 'number' || !Number.isInteger(passed)) return undefined
  if (typeof total !== 'number' || !Number.isInteger(total) || total <= 0) return undefined
  if (passed < 0 || passed > total) return undefined
  return { passed, total }
}

// A gate reaches the webview, so only its trimmed ask and a valid stage name survive; facts and any other field are
// dropped. A malformed or partial gate is dropped whole, never thrown on.
function normalizeGate(raw: unknown): JobGate | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const { stage, ask } = raw as { stage?: unknown; ask?: unknown }
  if (typeof ask !== 'string') return undefined
  const text = ask.trim()
  if (text === '') return undefined
  const gate: JobGate = { ask: text }
  if (typeof stage === 'string' && isWorkerName(stage)) gate.stage = stage
  return gate
}

// History entries keep their existing fields; a verifier outcome is allow-listed and a bad one is dropped.
function normalizeHistory(raw: unknown): Job['history'] {
  if (!Array.isArray(raw)) return []
  return raw.map((h) => {
    if (!h || typeof h !== 'object' || Array.isArray(h)) return h
    const { verify, ...rest } = h as Record<string, unknown>
    return isVerifyState(verify) ? { ...rest, verify } : rest
  }) as Job['history']
}

const isAmount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0

const TOKEN_KEYS = ['input', 'output', 'cacheRead', 'cacheWrite'] as const

// A step that does not have the shape the tab writes is dropped, never thrown on. Only the known fields are kept.
function normalizeSteps(raw: unknown): Step[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: Step[] = []
  for (const s of raw) {
    if (!s || typeof s !== 'object' || Array.isArray(s)) continue
    if (!isStepCommand(s.command) || typeof s.startedAt !== 'string' || typeof s.endedAt !== 'string') continue
    if (!isAmount(s.costUsd)) continue
    const step: Step = { command: s.command, startedAt: s.startedAt, endedAt: s.endedAt, costUsd: s.costUsd }
    if (s.tokens !== undefined) {
      const t = s.tokens
      if (!t || typeof t !== 'object' || Array.isArray(t) || !TOKEN_KEYS.every((k) => isAmount(t[k]))) continue
      step.tokens = { input: t.input, output: t.output, cacheRead: t.cacheRead, cacheWrite: t.cacheWrite }
    }
    out.push(step)
  }
  return out
}

// File names go into a `claude -p` argument and the webview, so a name with control characters (a newline could
// start a new line of the prompt) is dropped rather than cleaned, and so is one too long to be a real path.
const MAX_CONFLICT_PATH = 300

function normalizeConflicts(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  return raw.filter(
    (f): f is string =>
      typeof f === 'string' && f.trim() !== '' && f.length <= MAX_CONFLICT_PATH && !/[\u0000-\u001f\u007f-\u009f]/.test(f),
  )
}

// A command string reaches the webview, so one that is empty, too long or carries control characters is dropped,
// like a conflict path. Bad entries are dropped, never thrown on.
const MAX_CHECK_COMMAND = 300

function normalizeChecks(raw: unknown): JobCheck[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: JobCheck[] = []
  for (const c of raw) {
    if (!c || typeof c !== 'object' || Array.isArray(c)) continue
    const { command, exitCode } = c as { command?: unknown; exitCode?: unknown }
    if (typeof command !== 'string' || command.trim() === '' || command.length > MAX_CHECK_COMMAND) continue
    if (/[\u0000-\u001f\u007f-\u009f]/.test(command)) continue
    if (exitCode !== null && !Number.isInteger(exitCode)) continue
    out.push({ command, exitCode: exitCode as number | null })
  }
  return out
}

// Only an https URL may be opened from the tab, so `javascript:` or `file:` values in a job file are dropped.
function httpsUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  try {
    return new URL(raw).protocol === 'https:' ? raw : undefined
  } catch {
    return undefined
  }
}

// The review keys that this job's rounds recorded, current and past: a worker that is not a role may have a model or an
// agent label only when the job really had it as a reviewer. Anything else in the file is still dropped.
function recordedKeys(raw: { reviews?: unknown; history?: unknown }): ReadonlySet<string> {
  const keys = new Set<string>()
  const add = (reviews: unknown) => {
    if (reviews && typeof reviews === 'object' && !Array.isArray(reviews)) for (const k of Object.keys(reviews)) keys.add(k)
  }
  add(raw.reviews)
  if (Array.isArray(raw.history)) for (const h of raw.history) add(h?.reviews)
  return keys
}

const isKnownWorker = (k: string, keys: ReadonlySet<string>) => isRole(k) || (keys.has(k) && isWorkerName(k))

// Tolerant like the rest of normalizeJob: bad entries are dropped, never thrown on.
function normalizeModels(raw: unknown, keys: ReadonlySet<string>): Job['models'] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (isKnownWorker(k, keys) && typeof v === 'string' && v.trim() !== '' && v.length <= 100) out[k] = v
  }
  return Object.keys(out).length > 0 ? out : undefined
}

// The label goes into the webview, so only a short program-name charset is kept (agentLabel produces the same).
const AGENT_LABEL = /^[A-Za-z0-9._-]{1,40}$/

function normalizeAgents(raw: unknown, keys: ReadonlySet<string>): Job['agents'] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw)) {
    if ((isExternalRole(k) || (!isRole(k) && isKnownWorker(k, keys))) && typeof v === 'string' && AGENT_LABEL.test(v)) out[k] = v
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export interface StepModels {
  spec?: string
  build?: string
  review?: string
  verify?: string
  approve?: string
  estimate?: string
}

// Display strings for the job screen: who did each pipeline stage, and the estimator for the estimate line. An
// external agent's label wins over the model, because that run did not use a Claude model.
export function stepModels(job: Pick<Job, 'models' | 'agents'> & Partial<Pick<Job, 'reviews' | 'history'>>): StepModels {
  const m = { ...job.models, ...job.agents }
  if (!job.models && !job.agents) return {}
  const out: StepModels = {}
  if (m['spec-writer']) out.spec = m['spec-writer']
  if (m.builder) out.build = m.builder
  if (m.verifier) out.verify = m.verifier
  if (m.approver) out.approve = m.approver
  if (m.estimator) out.estimate = m.estimator
  // The reviewers this job really had, not a fixed four: one value stands for all only when each of them has it.
  const keys = jobReviewKeys(job)
  const reviewers = keys.map(r => [r, ownValue(m, reviewerOfKey(r))] as const).filter(([, v]) => !!v)
  if (reviewers.length > 0) {
    const all = new Set(reviewers.map(([, v]) => v))
    out.review =
      all.size === 1 && reviewers.length === keys.length
        ? reviewers[0][1]!
        : reviewers.map(([r, v]) => `${r} ${v}`).join(' · ')
  }
  return out
}

// Who did one review: the external agent's label, else the recorded model. `kind` is a review key: security, ux, ui or
// code, or the name of a reviewer the repo added.
export function reviewerWho(job: Pick<Job, 'models' | 'agents'>, kind: string): string | undefined {
  const role = reviewerOfKey(kind)
  return ownValue(job.agents, role) ?? ownValue(job.models, role)
}

export function needsHuman(board: Board): Job[] {
  return board.jobs.filter(j => j.stage === 'needs-human')
}

// Ids of jobs that are in needs-human now but were not before: used to notify once per escalation.
export function newlyNeedingHuman(before: Board, after: Board): Job[] {
  const was = new Set(needsHuman(before).map(j => j.id))
  return needsHuman(after).filter(j => !was.has(j.id))
}

// The first job (in file order) whose id is not in `known`: the job a run just added to the board.
export function firstNewJob(known: ReadonlySet<string>, board: Board): Job | undefined {
  return board.jobs.find(j => !known.has(j.id))
}

// Approve merges the job's branch, so it needs a build. A job the factory stopped after its spec (a low-confidence
// spec waiting for answers) is needs-human too, but has no build.md and nothing to merge.
export function canApprove(job: Job, hasBuild: boolean): boolean {
  return job.stage === 'needs-human' && hasBuild
}

// Parses one factory/jobs/<dir>/job.json. Only a JSON object whose id matches its folder counts, so a half-written
// file or one copied into the wrong folder never shows up as a job.
export function parseJobFile(text: string | undefined, dir: string): Job | undefined {
  if (!text) return undefined
  try {
    const raw = JSON.parse(text)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.id !== dir) return undefined
    return normalizeJob(raw)
  } catch {
    return undefined
  }
}

// Builds the board from the older board.json (`legacyText`, undefined when the file is missing) and each job's own
// job.json (`jobTexts`, keyed by folder name). Sessions rewrite these files while we read them, so a file that does
// not parse keeps what `last` showed instead of making jobs vanish from the tab for a moment.
export function buildBoard(legacyText: string | undefined, jobTexts: ReadonlyMap<string, string>, last: Board): Board {
  const parsed = parseBoard(legacyText)
  // An existing board.json that does not parse (empty or half-written) is being rewritten by an older skill:
  // keep the last good legacy jobs, minus the ones a job file now owns.
  const rewriting = legacyText !== undefined && parsed === EMPTY_BOARD
  const legacy = rewriting ? last.jobs.filter(j => !jobTexts.has(j.id)) : parsed.jobs
  if (legacy.length === 0 && jobTexts.size === 0) return EMPTY_BOARD

  const fromFiles = new Map<string, Job>()
  for (const dir of [...jobTexts.keys()].sort()) {
    const job =
      parseJobFile(jobTexts.get(dir), dir) ?? last.jobs.find(j => j.id === dir) ?? legacy.find(j => j.id === dir)
    if (job) fromFiles.set(dir, job)
  }

  const legacyIds = new Set(legacy.map(j => j.id))
  const jobs = [
    // A job file replaces the legacy entry in place: an older job approved or reworked after the switch keeps its spot.
    ...legacy.map(j => fromFiles.get(j.id) ?? j),
    // New jobs come after, in folder (id) order, so the newest is last and firstNewJob still finds it.
    ...[...fromFiles.values()].filter(j => !legacyIds.has(j.id)),
  ]
  let updated = rewriting ? '' : parsed.updated
  for (const j of jobs) if (j.updated > updated) updated = j.updated
  return { updated, jobs }
}
