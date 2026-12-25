// The stage plan of a job and the `next` function that routes it. Today's loop (triage, spec, build with checks,
// parallel reviews with 2 reworks, approve, land) is the one built-in plan, kept with each job as plan.json, and a
// repo may replace it with its own stages in factory.yaml. Pure: no `vscode`, no `yaml` and no disk, so the table of
// transitions is tested directly and the skill's script only wraps it.
import type { ResolvedFactory } from './factoryfile'
import { checkExternalAgent, isObject, isValidModel, type PartialSettings } from './settings'
import {
  BUILTIN_REVIEWERS,
  DEFAULT_STAGE_REWORKS,
  FACTORY_REVIEW_KEYS,
  MAX_STAGE_REWORKS,
  STAGE_VERDICTS,
  canHaveCommand,
  builtinKind,
  hasOwn,
  isBuiltinWorker,
  isReservedName,
  isReservedStageName,
  isStageStation,
  isWorkerKind,
  isWorkerName,
  reviewKey,
  STAGE_STATIONS,
  type StageStation,
  type WorkerKind,
} from './workers'

export const PLAN_VERSION = 1
export const PLAN_FILE = 'plan.json'

// Fixed rules, not part of the plan: a plan can never change them.
export const MAX_REWORKS = 2
export const MAX_CHECK_FIXES = 2

// What a job can run besides its reviewers. The planner is not part of a job.
export const FIXED_WORKERS = [
  ['triager', 'triager'],
  ['spec-writer', 'spec-writer'],
  ['builder', 'builder'],
  ['estimator', 'estimator'],
  ['verifier', 'verifier'],
  ['approver', 'approver'],
  ['retro', 'retro'],
  ['scorer', 'scorer'],
] as const satisfies readonly (readonly [string, WorkerKind])[]

export interface PlanGate {
  when?: string
  ask: string
}

export interface PlanStage {
  worker?: string
  workers?: string[]
  prompt?: string
  checks?: boolean
  gate?: PlanGate
  maxReworks?: number
  next: string | Record<string, string>
  station?: StageStation
}

export type PlanStages = {
  triage: { worker: 'triager'; next: 'spec' }
  spec: { worker: 'spec-writer'; next: 'build' }
  build: { worker: 'builder'; checks: true; next: 'review' }
  review: { workers: string[]; maxReworks: number; next: { changes: 'build'; pass: 'approve' } }
  approve: { worker: 'approver'; next: { approve: 'land'; escalate: 'human' } }
}

export interface PlanWorker {
  kind: WorkerKind
  model?: string
  command?: string
  timeoutMin?: number
  prompt?: string
}

export interface StagePlan {
  version: 1
  // Custom plans name their first stage; absent for the built-in plan (whose start is triage).
  start?: string
  stages: Record<string, PlanStage>
  workers: Record<string, PlanWorker>
}

// `workers` of `review` is the job's reviewer list.
export function builtinStages(reviewers: readonly string[]): PlanStages {
  return {
    triage: { worker: 'triager', next: 'spec' },
    spec: { worker: 'spec-writer', next: 'build' },
    build: { worker: 'builder', checks: true, next: 'review' },
    review: { workers: [...reviewers], maxReworks: MAX_REWORKS, next: { changes: 'build', pass: 'approve' } },
    approve: { worker: 'approver', next: { approve: 'land', escalate: 'human' } },
  }
}

// ---- building a plan ----

function entry(kind: WorkerKind, from: { model?: string; command?: string; timeoutMin?: number; prompt?: string }): PlanWorker {
  return {
    kind,
    ...(from.model !== undefined ? { model: from.model } : {}),
    ...(canHaveCommand(kind) && from.command !== undefined ? { command: from.command } : {}),
    ...(canHaveCommand(kind) && from.command !== undefined && from.timeoutMin !== undefined
      ? { timeoutMin: from.timeoutMin }
      : {}),
    ...(from.prompt !== undefined ? { prompt: from.prompt } : {}),
  }
}

function workerNames(reviewers: readonly string[]): [string, WorkerKind][] {
  return [...FIXED_WORKERS.map(([n, k]): [string, WorkerKind] => [n, k]), ...reviewers.map((n): [string, WorkerKind] => [n, 'reviewer'])]
}

const isBuiltinPlan = (plan: StagePlan): boolean => plan.start === undefined

function stageWorkers(stage: PlanStage): string[] {
  if (stage.workers !== undefined) return stage.workers
  return stage.worker !== undefined ? [stage.worker] : []
}

function stageKind(plan: StagePlan, stage: PlanStage): WorkerKind | undefined {
  const name = stageWorkers(stage)[0]
  if (name === undefined || !hasOwn(plan.workers, name)) return undefined
  return plan.workers[name].kind
}

function isReviewerMap(plan: StagePlan, stage: PlanStage): boolean {
  return stageKind(plan, stage) === 'reviewer' && isObject(stage.next)
}

function initialReworkCounts(plan: StagePlan): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const [name, stage] of Object.entries(plan.stages)) {
    if (stage.maxReworks !== undefined || isReviewerMap(plan, stage)) counts[name] = 0
  }
  return counts
}

function factoryStageKind(
  name: string,
  factory: Pick<ResolvedFactory, 'workers'>,
): WorkerKind | undefined {
  if (isBuiltinWorker(name)) return builtinKind(name)
  return hasOwn(factory.workers, name) ? factory.workers[name].kind : undefined
}

// From a valid factory.yaml. `defaults.model` is applied here, to every worker that has no model of its own.
export function planFromFactory(factory: Pick<ResolvedFactory, 'reviewers' | 'workers' | 'model' | 'stages'>): StagePlan {
  if (factory.stages !== undefined) {
    const stages: Record<string, PlanStage> = {}
    const used: string[] = []
    for (const [name, raw] of Object.entries(factory.stages)) {
      for (const w of raw.workers ?? (raw.worker !== undefined ? [raw.worker] : [])) if (!used.includes(w)) used.push(w)
      const kind = factoryStageKind(stageWorkers(raw)[0] ?? '', factory)
      const reviewerMap = kind === 'reviewer' && isObject(raw.next)
      const maxReworks = reviewerMap ? (raw.maxReworks ?? DEFAULT_STAGE_REWORKS) : raw.maxReworks
      stages[name] = {
        ...(raw.worker !== undefined ? { worker: raw.worker } : {}),
        ...(raw.workers !== undefined ? { workers: [...raw.workers] } : {}),
        ...(raw.prompt !== undefined ? { prompt: raw.prompt } : {}),
        ...(raw.checks !== undefined ? { checks: raw.checks } : {}),
        ...(raw.gate !== undefined
          ? { gate: { ...(raw.gate.when !== undefined ? { when: raw.gate.when } : {}), ask: raw.gate.ask } }
          : {}),
        ...(maxReworks !== undefined ? { maxReworks } : {}),
        ...(raw.station !== undefined ? { station: raw.station } : {}),
        next: typeof raw.next === 'string' ? raw.next : { ...raw.next },
      }
    }
    const workers: Record<string, PlanWorker> = {}
    for (const name of used) {
      const kind = factoryStageKind(name, factory)
      if (kind === undefined) continue
      const own = hasOwn(factory.workers, name) ? factory.workers[name] : undefined
      workers[name] = entry(kind, { ...own, model: own?.model ?? factory.model })
    }
    const start = Object.keys(stages)[0]
    return { version: PLAN_VERSION, ...(start !== undefined ? { start } : {}), stages, workers }
  }
  const workers: Record<string, PlanWorker> = {}
  for (const [name, kind] of workerNames(factory.reviewers)) {
    const own = hasOwn(factory.workers, name) ? factory.workers[name] : undefined
    workers[name] = entry(kind, { ...own, model: own?.model ?? factory.model })
  }
  return { version: PLAN_VERSION, stages: builtinStages(factory.reviewers), workers }
}

// From the `models` and `agents` of settings.json (already parsed: a bad entry is skipped there), or from nothing.
export function planFromSettings(settings: Pick<PartialSettings, 'models' | 'agents'>): StagePlan {
  const own = <T>(map: Partial<Record<string, T>> | undefined, key: string): T | undefined =>
    hasOwn(map, key) ? map?.[key] : undefined
  const reviewers = [...BUILTIN_REVIEWERS]
  const workers: Record<string, PlanWorker> = {}
  for (const [name, kind] of workerNames(reviewers)) {
    const agent = own(settings.agents, name)
    workers[name] = entry(kind, { model: own(settings.models, name), ...agent })
  }
  return { version: PLAN_VERSION, stages: builtinStages(reviewers), workers }
}

// ---- checking a saved plan ----

const PLAN_KEYS = ['version', 'stages', 'workers', 'start']
const WORKER_ENTRY_KEYS = ['kind', 'model', 'command', 'timeoutMin', 'prompt']
const PLAN_STAGE_KEYS = ['worker', 'workers', 'prompt', 'checks', 'gate', 'maxReworks', 'next', 'station']
const SOME = ['land', 'human'] as const

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

function checkWorker(name: string, kind: WorkerKind, raw: unknown): string | undefined {
  const at = `workers.${name}`
  if (!isObject(raw)) return `${at} must be an object`
  for (const key of Object.keys(raw)) if (!WORKER_ENTRY_KEYS.includes(key)) return `${at}.${key} is not a key of a worker`
  if (raw.kind !== kind) return `${at}.kind must be ${kind}`
  if ('model' in raw && !isValidModel(raw.model)) return `${at}.model is not a valid model`
  if ('prompt' in raw && (typeof raw.prompt !== 'string' || raw.prompt.trim() === '')) return `${at}.prompt must be a non-empty string`
  if ('command' in raw) {
    if (!canHaveCommand(kind)) return `${at}.command is not allowed for a worker of kind ${kind}`
    const checked = checkExternalAgent({ command: raw.command, ...('timeoutMin' in raw ? { timeoutMin: raw.timeoutMin } : {}) })
    if (!checked.agent) return `${at}.${checked.problems[0].path} ${checked.problems[0].message}`
  } else if ('timeoutMin' in raw) return `${at}.timeoutMin needs a command`
  return undefined
}

function isText(v: unknown): v is string {
  return typeof v === 'string' && v.trim() !== ''
}

// A custom plan of plan.json, checked without reading disk. Prompt text is plain text, never a file path.
function parseCustomPlan(data: Record<string, unknown>): { plan: StagePlan } | { error: string } {
  const err = (message: string): { error: string } => ({ error: `plan.json: ${message}` })
  const stagesRaw = data.stages as Record<string, unknown>
  const workersRaw = data.workers as Record<string, unknown>
  const stageNames = Object.keys(stagesRaw)
  if (stageNames.length === 0) return err('stages must list at least one stage')
  if (!isText(data.start)) return err('start must name the first stage')
  const start = data.start.trim()
  if (!stageNames.includes(start)) return err('start must name the first stage')

  // Workers first: a stage's verdicts and maxReworks depend on the kind of its workers.
  const kinds: Record<string, WorkerKind> = {}
  for (const [name, raw] of Object.entries(workersRaw)) {
    if (!isWorkerName(name)) return err('workers has a name that is not a worker name')
    if (isReservedName(name) && !isBuiltinWorker(name))
      return err(`workers.${name} has a name that the factory uses for something else`)
    if (!isObject(raw)) return err(`workers.${name} must be an object`)
    if (!isWorkerKind(raw.kind)) return err(`workers.${name}.kind must be a worker kind`)
    const problem = checkWorker(name, raw.kind, raw)
    if (problem) return err(problem)
    kinds[name] = raw.kind
  }

  const usedWorkers = new Set<string>()
  const stageInfo: { name: string; kind: WorkerKind; next: string | Record<string, string>; edges: { to: string; bounded: boolean }[] }[] = []
  const targetOk = (t: string) => (SOME as readonly string[]).includes(t) || stageNames.includes(t)

  for (const name of stageNames) {
    const path = `stages.${name}`
    if (!isWorkerName(name)) return err('stages has a name that is not a valid stage name')
    if (isReservedStageName(name)) return err(`${path} is a name that the factory uses for something else`)
    const raw = stagesRaw[name]
    if (!isObject(raw)) return err(`${path} must be an object`)
    for (const key of Object.keys(raw)) if (!PLAN_STAGE_KEYS.includes(key)) return err(`${path}.${key} is not a key of a stage`)

    const hasWorker = hasOwn(raw, 'worker')
    const hasWorkers = hasOwn(raw, 'workers')
    const named: string[] = []
    let kind: WorkerKind | undefined
    if (!hasWorker && !hasWorkers) return err(`${path} must have a worker or a workers list`)
    if (hasWorker && hasWorkers) return err(`${path}.workers cannot be used together with worker`)
    if (hasWorker) {
      if (!isText(raw.worker)) return err(`${path}.worker must be the name of a worker`)
      named.push(raw.worker.trim())
    } else {
      if (!Array.isArray(raw.workers) || raw.workers.length === 0) return err(`${path}.workers must list at least one worker`)
      for (let i = 0; i < raw.workers.length; i++) {
        const w = raw.workers[i]
        if (!isText(w)) return err(`${path}.workers[${i}] must be the name of a worker`)
        if (named.includes(w.trim())) return err(`${path}.workers[${i}] is listed twice: remove one of them`)
        named.push(w.trim())
      }
    }
    for (const worker of named) {
      if (!hasOwn(kinds, worker)) return err(`${path}.${hasWorker ? 'worker' : 'workers'} names a worker that is not in workers`)
      if (kind === undefined) kind = kinds[worker]
      else if (kind !== kinds[worker]) return err(`${path}.workers must name workers of one kind`)
      usedWorkers.add(worker)
    }
    if (kind === undefined) return err(`${path}.worker must be the name of a worker`)

    const edges: { to: string; bounded: boolean }[] = []
    const pushEdge = (target: string, bounded: boolean) => {
      if (stageNames.includes(target)) edges.push({ to: target, bounded })
    }
    if (!hasOwn(raw, 'next')) return err(`${path}.next is required`)
    const nextRaw = raw.next
    let nextResolved: string | Record<string, string>
    if (typeof nextRaw === 'string') {
      if (!isText(nextRaw)) return err(`${path}.next must be a stage name or a map of verdict to stage`)
      const target = nextRaw.trim()
      if (!targetOk(target))
        return err(`${path}.next is not a stage, land, or human: check the stage names and land/human`)
      pushEdge(target, false)
      nextResolved = target
    } else if (isObject(nextRaw)) {
      const verdicts = STAGE_VERDICTS[kind]
      if (verdicts === undefined) return err(`${path}.next is a verdict map, which only a reviewer or approver stage may use`)
      const map: Record<string, string> = {}
      for (const verdict of verdicts)
        if (!hasOwn(nextRaw, verdict)) return err(`${path}.next.${verdict} is required`)
      for (const key of Object.keys(nextRaw)) {
        if (!verdicts.includes(key)) return err(`${path}.next.${key} is not a verdict of a ${kind} stage`)
        const value = nextRaw[key]
        if (!isText(value)) return err(`${path}.next.${key} must be a stage name`)
        const target = value.trim()
        if (!targetOk(target))
          return err(`${path}.next.${key} is not a stage, land, or human: check the stage names and land/human`)
        pushEdge(target, kind === 'reviewer' && key === 'changes')
        map[key] = target
      }
      nextResolved = map
    } else {
      return err(`${path}.next must be a stage name or a map of verdict to stage`)
    }

    const reviewerMap = kind === 'reviewer' && isObject(nextRaw)
    if (hasOwn(raw, 'maxReworks')) {
      const max = raw.maxReworks
      if (typeof max !== 'number' || !Number.isInteger(max) || max < 0 || max > MAX_STAGE_REWORKS)
        return err(`${path}.maxReworks must be a whole number from 0 to ${MAX_STAGE_REWORKS}`)
      if (!reviewerMap) return err(`${path}.maxReworks is only allowed on a reviewer stage with a next map`)
    }
    if (hasOwn(raw, 'checks') && typeof raw.checks !== 'boolean') return err(`${path}.checks must be true or false`)
    if (hasOwn(raw, 'prompt') && !isText(raw.prompt)) return err(`${path}.prompt must be a non-empty string`)
    if (hasOwn(raw, 'station') && !isStageStation(raw.station))
      return err(`${path}.station must be one of: ${STAGE_STATIONS.join(', ')}`)
    if (hasOwn(raw, 'gate')) {
      const gate = raw.gate
      if (!isObject(gate)) return err(`${path}.gate must be an object with when and ask`)
      for (const key of Object.keys(gate)) if (key !== 'when' && key !== 'ask') return err(`${path}.gate.${key} is not a key of a gate`)
      if (hasOwn(gate, 'when') && !isText(gate.when)) return err(`${path}.gate.when must be a non-empty string`)
      if (!isText(gate.ask)) return err(`${path}.gate.ask must be a non-empty string`)
    }
    stageInfo.push({ name, kind, next: nextResolved, edges })
  }

  for (const name of Object.keys(workersRaw))
    if (!usedWorkers.has(name)) return err(`workers.${name} is not a worker of this plan`)

  // Reachability from the start stage through every verdict target.
  const first = start
  const reached = new Set<string>([first])
  const queue = [first]
  while (queue.length > 0) {
    const name = queue.shift()!
    for (const edge of stageInfo.find((s) => s.name === name)?.edges ?? [])
      if (!reached.has(edge.to)) {
        reached.add(edge.to)
        queue.push(edge.to)
      }
  }
  for (const stage of stageInfo)
    if (!reached.has(stage.name)) return err(`stages.${stage.name} cannot be reached from the start stage`)

  // A bounded reviewer changes loop ends at its limit; every other edge must end in land or human.
  const byName = new Map(stageInfo.map((s) => [s.name, s]))
  const state = new Map<string, 'gray' | 'black'>()
  let looping: string | undefined
  const visit = (name: string): void => {
    if (looping !== undefined) return
    state.set(name, 'gray')
    for (const edge of byName.get(name)?.edges ?? []) {
      if (edge.bounded) continue
      const seen = state.get(edge.to)
      if (seen === 'gray') {
        looping = edge.to
        return
      }
      if (seen === undefined) visit(edge.to)
    }
    state.set(name, 'black')
  }
  for (const stage of stageInfo) {
    if (looping !== undefined) break
    if (reached.has(stage.name) && state.get(stage.name) === undefined) visit(stage.name)
  }
  if (looping !== undefined) return err(`stages.${looping} can run for ever without reaching land or human`)

  return { plan: data as unknown as StagePlan }
}

// The plan in plan.json text, or what is wrong with it. Messages name `plan.json` and never hold a value from the file.
export function parsePlan(text: string): { plan: StagePlan } | { error: string } {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return { error: 'plan.json is not valid JSON' }
  }
  if (!isObject(data)) return { error: 'plan.json: the top level must be an object' }
  for (const key of Object.keys(data)) if (!PLAN_KEYS.includes(key)) return { error: `plan.json: ${key} is not a key of a plan` }
  if (data.version !== PLAN_VERSION) return { error: `plan.json: version must be ${PLAN_VERSION}` }
  if (!isObject(data.stages) || !isObject(data.workers)) return { error: 'plan.json: stages and workers must be objects' }
  if ('start' in data) return parseCustomPlan(data)

  const review = data.stages.review
  const listed = isObject(review) ? review.workers : undefined
  if (!Array.isArray(listed) || listed.length === 0) return { error: 'plan.json: stages.review.workers must list at least one reviewer' }
  const reviewers: string[] = []
  const keys = new Set<string>()
  for (const name of listed) {
    if (!isWorkerName(name)) return { error: 'plan.json: stages.review.workers has a name that is not a worker name' }
    if (reviewers.includes(name)) return { error: 'plan.json: stages.review.workers lists a reviewer twice' }
    const key = reviewKey(name)
    if (keys.has(key) || (FACTORY_REVIEW_KEYS as readonly string[]).includes(key))
      return { error: 'plan.json: stages.review.workers has a review key that is already used' }
    if (isReservedName(name) && !(BUILTIN_REVIEWERS as readonly string[]).includes(name))
      return { error: 'plan.json: stages.review.workers has a name that the factory uses for something else' }
    keys.add(key)
    reviewers.push(name)
  }
  if (!sameJson(data.stages, builtinStages(reviewers)))
    return { error: 'plan.json: stages differ from the built-in stages in more than the reviewer list' }

  const expected = workerNames(reviewers)
  for (const key of Object.keys(data.workers))
    if (!expected.some(([name]) => name === key)) return { error: `plan.json: workers.${key} is not a worker of this plan` }
  for (const [name, kind] of expected) {
    // Plans saved before the verifier or the retro existed have no entry for it: they must stay valid.
    if (!hasOwn(data.workers, name)) {
      if (name === 'verifier' || name === 'retro' || name === 'scorer') continue
      return { error: `plan.json: workers.${name} is missing` }
    }
    const problem = checkWorker(name, kind, data.workers[name])
    if (problem) return { error: `plan.json: ${problem}` }
  }
  return { plan: data as unknown as StagePlan }
}

// ---- next ----

export const REASONS = [
  'start',
  'triage-ready',
  'triage-stopped',
  'triage-failed',
  'spec-needs-answers',
  'spec-waits-for-approval',
  'spec-ready',
  'checks-passed',
  'checks-failed',
  'checks-failed-after-fixes',
  'checks-infra-retry',
  'base-broken',
  'infra',
  'changes',
  'reworks-used-up',
  'scenarios-failed',
  'reviews-passed',
  'tests-removed',
  'conflict-rework',
  'escalated',
  'autonomy-guard',
  'approved',
  'failed',
  'spec-approved',
  'human-approved',
  'nothing-built',
  'rework-spec',
  'rework',
  'gate',
  'gate-rework',
  'no-approval',
  'approval-outdated',
  'merge-clean',
  'merge-conflict',
  'resolve-conflict',
  'resolution-unfinished',
  'resolution-guarded-path',
  'resolution-checked',
  'resolution-rejected',
  'approval-kept',
] as const
export type Reason = (typeof REASONS)[number]

// The reasons that end at a person: stage `needs-human`. SKILL.md has one table with the note of each.
export const HUMAN_REASONS: readonly Reason[] = [
  'triage-stopped',
  'spec-needs-answers',
  'spec-waits-for-approval',
  'checks-failed-after-fixes',
  'base-broken',
  'infra',
  'tests-removed',
  'scenarios-failed',
  'conflict-rework',
  'escalated',
  'autonomy-guard',
  'failed',
  'gate',
  'no-approval',
  'approval-outdated',
  'merge-conflict',
  'resolution-unfinished',
  'resolution-guarded-path',
  'resolution-rejected',
]

export interface Counters {
  round: number
  reworksLeft: number
  checkFixes: number
}

export interface NextResult {
  next: string | null
  reason: Reason
  round: number
  reworksLeft?: number
  checkFixes: number
  reworkCounts?: Record<string, number>
  gate?: { stage: string; ask: string }
  // Who reads a conflict resolution, only with `resolution-checked`.
  reviewer?: string
}

// The steps of an approved job whose turn it is to land. The colon keeps them apart from the stages of a custom plan.
export const LAND_STAGES = ['land:merge', 'land:resolve', 'land:review'] as const
type LandStage = (typeof LAND_STAGES)[number]
const isLandStage = (v: unknown): v is LandStage => (LAND_STAGES as readonly unknown[]).includes(v)

export const STAGES_IN = ['new', 'triage', 'spec', 'build', 'review', 'approve', 'land', 'command:approve', 'command:rework', ...LAND_STAGES] as const
type StageIn = (typeof STAGES_IN)[number]

const FACT_KEYS = [
  'stage',
  'failed',
  'round',
  'reworksLeft',
  'checkFixes',
  'verdict',
  'confidence',
  'autonomy',
  'checks',
  'baseChecks',
  'infraRetries',
  'reviews',
  'verify',
  'scenarios',
  'decisions',
  'decision',
  'testsChanges',
  'conflictRework',
  'guardedPaths',
  'stoppedAtSpec',
  'hasBuild',
  'reworkCounts',
  'gateStop',
  'gateAnswer',
  'approval',
  'changed',
  'merge',
  'resolved',
  'resolution',
  'resolutionReview',
] as const
const LAND_FACTS = ['approval', 'changed', 'merge', 'resolved', 'resolution', 'resolutionReview'] as const
const CUSTOM_ONLY_FACTS = ['reworkCounts', 'gateStop', 'gateAnswer', 'decisions'] as const

type Facts = Record<string, unknown>

class FactError extends Error {}
const bad = (fact: string, rule: string): never => {
  throw new FactError(`fact ${fact} ${rule}`)
}

const count = (f: Facts, key: string): number => {
  const v = f[key]
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) return bad(key, 'must be a whole number, 0 or more')
  return v
}
const flag = (f: Facts, key: string): boolean => {
  const v = f[key]
  if (typeof v !== 'boolean') return bad(key, 'must be true or false')
  return v
}
const oneOf = <T extends string>(f: Facts, key: string, values: readonly T[]): T => {
  const v = f[key]
  if (typeof v !== 'string' || !(values as readonly string[]).includes(v)) return bad(key, `must be one of: ${values.join(', ')}`)
  return v as T
}
const level = (f: Facts): number => {
  const v = f.autonomy
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 5) return bad('autonomy', 'must be a whole number from 1 to 5')
  return v
}

function allPassed(f: Facts): number | null {
  const checks = f.checks
  if (!Array.isArray(checks) || checks.length === 0) return bad('checks', 'must be a list with at least one exit code')
  let failed = false
  let skipped = false
  for (const code of checks) {
    if (code === null) skipped = true
    else if (typeof code !== 'number' || !Number.isInteger(code)) return bad('checks', 'must hold only whole numbers and null')
    else if (code !== 0) failed = true
  }
  // A check that did not run is only explained by an earlier failure.
  if (skipped && !failed) return bad('checks', 'has a null (not run) without a failed check')
  return failed ? 1 : 0
}

// The first branch check that failed (a non-zero exit code), or null when every check passed.
function failedCheckIndex(f: Facts): number | null {
  if (allPassed(f) === 0) return null
  const checks = f.checks as unknown[]
  return checks.findIndex(code => typeof code === 'number' && code !== 0)
}

const NEW_CHECK_FACTS = ['baseChecks', 'infraRetries'] as const

function validateBaseChecks(v: unknown, failedIndex: number): number[] {
  if (!Array.isArray(v) || v.length === 0)
    return bad('baseChecks', 'must be a list with at least one base check exit code')
  for (const code of v)
    if (typeof code !== 'number' || !Number.isInteger(code))
      return bad('baseChecks', 'must hold only whole-number exit codes')
  for (let i = 0; i < v.length - 1; i++)
    if (v[i] !== 0) return bad('baseChecks', 'must be zero before its last entry')
  if (v.length > failedIndex + 1)
    return bad('baseChecks', 'must not be longer than the checks before the failed branch check')
  if (v[v.length - 1] === 0 && v.length !== failedIndex + 1)
    return bad('baseChecks', 'must reach the failed branch check when every entry is zero')
  return v as number[]
}

function outcomeForFailedChecks(
  checksStage: string,
  f: Facts,
  failedIndex: number,
  checkFixes: number,
): { next: string; reason: Reason; checkFixes?: number } {
  if (hasOwn(f, 'infraRetries')) {
    const retries = f.infraRetries
    if (typeof retries !== 'number' || !Number.isInteger(retries) || (retries !== 0 && retries !== 1))
      return bad('infraRetries', 'must be 0 or 1')
    return retries === 0
      ? { next: checksStage, reason: 'checks-infra-retry' }
      : { next: 'human', reason: 'infra' }
  }
  if (hasOwn(f, 'baseChecks')) {
    const base = validateBaseChecks(f.baseChecks, failedIndex)
    if (base[base.length - 1] !== 0) return { next: 'human', reason: 'base-broken' }
  }
  if (checkFixes < MAX_CHECK_FIXES)
    return { next: checksStage, reason: 'checks-failed', checkFixes: checkFixes + 1 }
  return { next: 'human', reason: 'checks-failed-after-fixes' }
}

// New check facts belong to a checks stage whose checks failed. Validate that before routing, so an
// invalid `baseChecks` or `infraRetries` always names its fact, whichever stage or plan is in use.
function validateNewCheckFacts(plan: StagePlan, f: Facts, builtin: boolean): void {
  const hasBase = hasOwn(f, 'baseChecks')
  const hasInfra = hasOwn(f, 'infraRetries')
  if (!hasBase && !hasInfra) return
  if (hasBase && hasInfra)
    throw new FactError('fact baseChecks and infraRetries cannot be used together')
  const key = hasBase ? 'baseChecks' : 'infraRetries'
  const stageName = f.stage
  const checksStage =
    typeof stageName === 'string' &&
    (stageName === 'land:resolve' ||
      (builtin ? stageName === 'build' : hasOwn(plan.stages, stageName) && plan.stages[stageName].checks === true))
  if (!checksStage) throw new FactError(`fact ${key} is only for a stage with checks: true`)
  let failedIndex: number | null
  try {
    failedIndex = failedCheckIndex(f)
  } catch {
    failedIndex = null
  }
  if (failedIndex === null) throw new FactError(`fact ${key} needs a failed check`)
}

function reviewsOf(f: Facts, plan: StagePlan): boolean {
  const reviews = f.reviews
  if (!isObject(reviews)) return bad('reviews', 'must be an object of review key to PASS or CHANGES')
  for (const [key, value] of Object.entries(reviews))
    if (value !== 'PASS' && value !== 'CHANGES') bad(`reviews.${key}`, 'must be PASS or CHANGES')
  const reviewStage = plan.stages.review as unknown as PlanStages['review']
  for (const name of reviewStage.workers)
    if (!hasOwn(reviews, reviewKey(name))) bad(`reviews.${reviewKey(name)}`, 'is missing: that reviewer has no verdict')
  return Object.values(reviews).some((v) => v === 'CHANGES')
}

// The next stage of a job, over its plan and the facts of the step that just ended. Never throws: a bad fact is `error`.
export function nextStep(plan: StagePlan, input: unknown): NextResult | { error: string } {
  try {
    return route(plan, input)
  } catch (e) {
    if (e instanceof FactError) return { error: e.message }
    throw e
  }
}

function route(plan: StagePlan, input: unknown): NextResult {
  if (!isObject(input)) throw new FactError('facts must be one JSON object')
  const f: Facts = input
  const builtin = isBuiltinPlan(plan)
  for (const key of Object.keys(f)) {
    if (!(FACT_KEYS as readonly string[]).includes(key)) throw new FactError(`fact ${key} is not known`)
    if (builtin && (CUSTOM_ONLY_FACTS as readonly string[]).includes(key))
      throw new FactError(`fact ${key} is not known`)
    if (!builtin && key === 'verify') throw new FactError('fact verify is not known')
    if (!builtin && key === 'scenarios') throw new FactError('fact scenarios is not known')
    if (!isLandStage(f.stage) && (LAND_FACTS as readonly string[]).includes(key))
      throw new FactError(`fact ${key} is only for a landing stage: ${LAND_STAGES.join(', ')}`)
  }
  validateNewCheckFacts(plan, f, builtin)
  return builtin ? routeBuiltin(plan, f) : routeCustom(plan, f)
}

type LandAnswer = { next: string; reason: Reason; checkFixes?: number; reviewer?: string }

// Who reads a conflict resolution: the code reviewer when the plan has one, else the plan's first reviewer.
function resolutionReviewer(plan: StagePlan): string {
  const reviewers = Object.values(plan.stages)
    .filter((stage) => stageKind(plan, stage) === 'reviewer')
    .flatMap(stageWorkers)
  return reviewers.includes('code-reviewer') ? 'code-reviewer' : (reviewers[0] ?? 'code-reviewer')
}

// The landing of an approved job, the same for every plan. A conflict is resolved once per approval, and the approval
// is kept only when the checks passed and one reviewer accepted the resolution.
function routeLanding(plan: StagePlan, f: Facts, stage: LandStage, checkFixes: number): LandAnswer {
  const human = (reason: Reason): LandAnswer => ({ next: 'human', reason })
  if ('failed' in f && flag(f, 'failed')) return human('failed')

  // A malformed fact is an error also where an earlier rule makes it unnecessary.
  const given = <T>(key: string, read: () => T): T | undefined => (hasOwn(f, key) ? read() : undefined)
  const resolution = () => oneOf(f, 'resolution', ['done', 'unfinished'] as const)
  const merge = () => oneOf(f, 'merge', ['clean', 'conflict'] as const)
  const verdict = () => oneOf(f, 'resolutionReview', ['PASS', 'CHANGES'] as const)
  given('resolution', resolution)
  given('merge', merge)
  given('resolutionReview', verdict)
  for (const key of ['resolved', 'testsChanges', 'guardedPaths']) given(key, () => flag(f, key))

  const approval = oneOf(f, 'approval', ['human', 'approver', 'none'] as const)
  const changed = flag(f, 'changed')
  const autonomy = level(f)
  if (approval === 'none') return human('no-approval')
  if (changed) return human('approval-outdated')
  if (approval === 'approver' && autonomy === 1) return human('autonomy-guard')

  // `land:merge` needs no fact about a resolution, but one that says no still stops the job.
  const needed = (key: string): boolean => stage !== 'land:merge' || hasOwn(f, key)
  if ((stage === 'land:resolve' || hasOwn(f, 'resolution')) && resolution() === 'unfinished') return human('resolution-unfinished')
  if (needed('testsChanges') && flag(f, 'testsChanges')) return human('tests-removed')
  if (needed('guardedPaths') && flag(f, 'guardedPaths')) return human('resolution-guarded-path')
  if (stage === 'land:merge') {
    if (hasOwn(f, 'resolutionReview') && verdict() === 'CHANGES') return human('resolution-rejected')
    if (merge() === 'clean') return { next: 'land', reason: 'merge-clean' }
    if (flag(f, 'resolved')) return human('merge-conflict')
    return { next: 'land:resolve', reason: 'resolve-conflict', checkFixes: 0 }
  }
  if (stage === 'land:resolve') {
    const failedIndex = failedCheckIndex(f)
    if (failedIndex !== null) return outcomeForFailedChecks(stage, f, failedIndex, checkFixes)
    return { next: 'land:review', reason: 'resolution-checked', reviewer: resolutionReviewer(plan) }
  }
  return verdict() === 'PASS' ? { next: 'land', reason: 'approval-kept' } : human('resolution-rejected')
}

function routeBuiltin(plan: StagePlan, f: Facts): NextResult {
  const stages = plan.stages as unknown as PlanStages
  const stage = oneOf(f, 'stage', STAGES_IN) as StageIn
  const failed = 'failed' in f ? flag(f, 'failed') : false
  const max = stages.review.maxReworks

  if (stage === 'new') return { next: 'triage', reason: 'start', round: 0, reworksLeft: max, checkFixes: 0 }

  const c: Counters = { round: count(f, 'round'), reworksLeft: count(f, 'reworksLeft'), checkFixes: count(f, 'checkFixes') }
  const go = (next: string | null, reason: Reason, counters: Partial<Counters> = {}): NextResult => ({
    next,
    reason,
    ...c,
    ...counters,
  })
  const human = (reason: Reason) => go('human', reason)

  if (stage === 'command:approve') {
    const stopped = flag(f, 'stoppedAtSpec')
    const built = flag(f, 'hasBuild')
    if (stopped) return go(stages.spec.next, 'spec-approved')
    if (built) return go(stages.approve.next.approve, 'human-approved')
    return go(null, 'nothing-built')
  }
  if (stage === 'command:rework') {
    if (!flag(f, 'hasBuild')) return go(stages.triage.next, 'rework-spec')
    return go(stages.review.next.changes, 'rework', { reworksLeft: max, checkFixes: 0 })
  }
  if (isLandStage(stage)) return { ...c, ...routeLanding(plan, f, stage, c.checkFixes) }
  if (failed) return human('failed')
  if (stage === 'land') throw new FactError('stage land has no next stage: land ends the job')

  switch (stage) {
    case 'triage': {
      const verdict = oneOf(f, 'verdict', ['ready', 'needs-criteria', 'duplicate', 'none'] as const)
      if (verdict === 'ready') return go(stages.triage.next, 'triage-ready')
      if (verdict === 'none') return go(stages.triage.next, 'triage-failed')
      return human('triage-stopped')
    }
    case 'spec': {
      const confidence = oneOf(f, 'confidence', ['high', 'low', 'missing'] as const)
      const autonomy = level(f)
      if (confidence !== 'high') return human('spec-needs-answers')
      if (autonomy === 1) return human('spec-waits-for-approval')
      return go(stages.spec.next, 'spec-ready')
    }
    case 'build': {
      const failedIndex = failedCheckIndex(f)
      if (failedIndex === null) return go(stages.build.next, 'checks-passed', { round: c.round + 1 })
      const outcome = outcomeForFailedChecks('build', f, failedIndex, c.checkFixes)
      return go(
        outcome.next,
        outcome.reason,
        outcome.checkFixes !== undefined ? { checkFixes: outcome.checkFixes } : {},
      )
    }
    case 'review': {
      // The verifier and scenario gates run before the reviewers: a FAIL sends the builder back without needing review
      // verdicts. A scenario FAIL takes precedence at 0 reworks and is one rework even when the verifier also failed.
      const verify = hasOwn(f, 'verify') ? oneOf(f, 'verify', ['PASS', 'FAIL', 'UNKNOWN'] as const) : undefined
      const scenarios = hasOwn(f, 'scenarios')
        ? oneOf(f, 'scenarios', ['PASS', 'FAIL', 'UNKNOWN'] as const)
        : undefined
      if (scenarios === 'FAIL') {
        if (c.reworksLeft > 0) return go(stages.review.next.changes, 'changes', { reworksLeft: c.reworksLeft - 1 })
        return human('scenarios-failed')
      }
      if (verify === 'FAIL') {
        if (c.reworksLeft > 0) return go(stages.review.next.changes, 'changes', { reworksLeft: c.reworksLeft - 1 })
        return go(stages.review.next.pass, 'reworks-used-up')
      }
      if (!reviewsOf(f, plan)) return go(stages.review.next.pass, 'reviews-passed')
      if (c.reworksLeft > 0) return go(stages.review.next.changes, 'changes', { reworksLeft: c.reworksLeft - 1 })
      return go(stages.review.next.pass, 'reworks-used-up')
    }
    case 'approve': {
      // Read every fact first, so a missing one is an error whichever guard would have stopped the job.
      const decision = oneOf(f, 'decision', ['APPROVE', 'ESCALATE'] as const)
      const testsChanges = flag(f, 'testsChanges')
      const conflictRework = flag(f, 'conflictRework')
      const autonomy = level(f)
      const guarded = flag(f, 'guardedPaths')
      if (testsChanges) return human('tests-removed')
      if (conflictRework) return human('conflict-rework')
      if (decision === 'ESCALATE') return human('escalated')
      if (autonomy === 1 || guarded) return human('autonomy-guard')
      return go(stages.approve.next.approve, 'approved')
    }
  }
}

// ---- custom stage routing ----

function reworkCountsOf(f: Facts, plan: StagePlan): Record<string, number> {
  const counts = initialReworkCounts(plan)
  if (!hasOwn(f, 'reworkCounts')) return counts
  const raw = f.reworkCounts
  if (!isObject(raw)) return bad('reworkCounts', 'must be an object of stage to a whole number')
  for (const [key, value] of Object.entries(raw)) {
    if (!hasOwn(plan.stages, key)) return bad(`reworkCounts.${key}`, 'is not a stage of this plan')
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0)
      return bad(`reworkCounts.${key}`, 'must be a whole number, 0 or more')
    counts[key] = value
  }
  return counts
}

function customReviewerVerdict(f: Facts, stage: PlanStage): 'pass' | 'changes' {
  const reviews = f.reviews
  if (!isObject(reviews)) return bad('reviews', 'must be an object of review key to PASS or CHANGES')
  for (const [key, value] of Object.entries(reviews))
    if (value !== 'PASS' && value !== 'CHANGES') bad(`reviews.${key}`, 'must be PASS or CHANGES')
  let changes = false
  for (const name of stageWorkers(stage)) {
    const key = reviewKey(name)
    if (!hasOwn(reviews, key)) bad(`reviews.${key}`, 'is missing: that reviewer has no verdict')
    if (reviews[key] === 'CHANGES') changes = true
  }
  return changes ? 'changes' : 'pass'
}

function customApproverVerdict(f: Facts, stage: PlanStage): 'approve' | 'escalate' {
  const workers = stageWorkers(stage)
  if (hasOwn(f, 'decisions')) {
    const decisions = f.decisions
    if (!isObject(decisions)) return bad('decisions', 'must be an object of approver to APPROVE or ESCALATE')
    for (const [key, value] of Object.entries(decisions))
      if (value !== 'APPROVE' && value !== 'ESCALATE') bad(`decisions.${key}`, 'must be APPROVE or ESCALATE')
    let escalate = false
    for (const name of workers) {
      if (!hasOwn(decisions, name)) bad(`decisions.${name}`, 'is missing: that approver has no verdict')
      if (decisions[name] === 'ESCALATE') escalate = true
    }
    return escalate ? 'escalate' : 'approve'
  }
  if (workers.length === 1 && hasOwn(f, 'decision')) {
    const decision = oneOf(f, 'decision', ['APPROVE', 'ESCALATE'] as const)
    return decision === 'ESCALATE' ? 'escalate' : 'approve'
  }
  return bad('decisions', 'is missing: give each approver an APPROVE or ESCALATE')
}

// Whether the latest round has an approver's APPROVE. Absent approval facts mean no approval, not an error.
function approvedInLatestRound(f: Facts): boolean {
  if (hasOwn(f, 'decision')) return oneOf(f, 'decision', ['APPROVE', 'ESCALATE'] as const) === 'APPROVE'
  if (hasOwn(f, 'decisions')) {
    const decisions = f.decisions
    if (!isObject(decisions)) return bad('decisions', 'must be an object of approver to APPROVE or ESCALATE')
    const entries = Object.entries(decisions)
    for (const [key, value] of entries)
      if (value !== 'APPROVE' && value !== 'ESCALATE') bad(`decisions.${key}`, 'must be APPROVE or ESCALATE')
    return entries.length > 0 && entries.every(([, value]) => value === 'APPROVE')
  }
  return false
}

function routeCustom(plan: StagePlan, f: Facts): NextResult {
  const names = Object.keys(plan.stages)
  const allowed: string[] = [...names, 'new', 'land', 'command:approve', 'command:rework', ...LAND_STAGES]
  const stageName = oneOf(f, 'stage', allowed)
  const failed = 'failed' in f ? flag(f, 'failed') : false

  if (stageName === 'new') {
    return {
      next: plan.start ?? null,
      reason: 'start',
      round: 0,
      checkFixes: 0,
      reworkCounts: initialReworkCounts(plan),
    }
  }

  let round = count(f, 'round')
  let checkFixes = count(f, 'checkFixes')
  let reworkCounts = reworkCountsOf(f, plan)
  const go = (
    next: string | null,
    reason: Reason,
    extra: { checkFixes?: number; reworkCounts?: Record<string, number>; gate?: { stage: string; ask: string } } = {},
  ): NextResult => ({
    next,
    reason,
    round,
    checkFixes: extra.checkFixes ?? checkFixes,
    reworkCounts: extra.reworkCounts ?? reworkCounts,
    ...(extra.gate !== undefined ? { gate: extra.gate } : {}),
  })

  if (stageName === 'command:approve') {
    const stopped = flag(f, 'stoppedAtSpec')
    const built = flag(f, 'hasBuild')
    if (stopped) return go(plan.start ?? null, 'spec-approved')
    if (built) return go('land', 'human-approved')
    return go(null, 'nothing-built')
  }
  if (stageName === 'command:rework') {
    if (!flag(f, 'hasBuild')) return go(plan.start ?? null, 'rework-spec')
    const reset = initialReworkCounts(plan)
    const builder = Object.entries(plan.stages).find(([, s]) => {
      const k = stageKind(plan, s)
      return k === 'builder'
    })
    return go(builder?.[0] ?? plan.start ?? null, 'rework', { reworkCounts: reset, checkFixes: 0 })
  }
  if (isLandStage(stageName)) return { round, checkFixes, reworkCounts, ...routeLanding(plan, f, stageName, checkFixes) }
  if (failed) return go('human', 'failed')
  if (stageName === 'land') throw new FactError('stage land has no next stage: land ends the job')

  const stage = plan.stages[stageName]
  if (!stage) throw new FactError(`fact stage must be one of: ${allowed.join(', ')}`)
  const kind = stageKind(plan, stage)

  // A gate stops after the stage's facts are collected, unless the person already answered it.
  if (stage.gate !== undefined) {
    const answer = hasOwn(f, 'gateAnswer') ? oneOf(f, 'gateAnswer', ['approve', 'rework'] as const) : undefined
    if (answer === 'rework') return go(stageName, 'gate-rework')
    if (answer === undefined) {
      const stop =
        stage.gate.when === undefined ? true : flag(f, 'gateStop')
      if (stop) return go('human', 'gate', { gate: { stage: stageName, ask: stage.gate.ask } })
    }
  } else if (hasOwn(f, 'gateAnswer')) {
    throw new FactError('fact gateAnswer is only for a stage with a gate')
  }

  let checksPassed = false
  if (stage.checks === true) {
    const failedIndex = failedCheckIndex(f)
    if (failedIndex !== null) {
      const outcome = outcomeForFailedChecks(stageName, f, failedIndex, checkFixes)
      return go(
        outcome.next,
        outcome.reason,
        outcome.checkFixes !== undefined ? { checkFixes: outcome.checkFixes } : {},
      )
    }
    round += 1
    checksPassed = true
  }

  const routeTarget = (target: string | null, reason: Reason, extra: { reworkCounts?: Record<string, number> } = {}): NextResult => {
    if (target === 'land') return landGuard(f, reason, go, extra)
    if (target === 'human') {
      const humanReason = (HUMAN_REASONS as readonly string[]).includes(reason) ? reason : 'escalated'
      return go('human', humanReason, extra)
    }
    return go(target, reason, extra)
  }

  if (kind === 'reviewer') {
    const verdict = customReviewerVerdict(f, stage)
    if (typeof stage.next === 'string') return routeTarget(stage.next, verdict === 'changes' ? 'changes' : 'reviews-passed')
    const target = stage.next[verdict]
    if (verdict === 'pass') return routeTarget(target, 'reviews-passed')
    const used = reworkCounts[stageName] ?? 0
    const max = stage.maxReworks ?? DEFAULT_STAGE_REWORKS
    if (used < max) {
      const nextCounts = { ...reworkCounts, [stageName]: used + 1 }
      reworkCounts = nextCounts
      return routeTarget(target, 'changes', { reworkCounts: nextCounts })
    }
    return routeTarget(stage.next.pass, 'reworks-used-up')
  }

  if (kind === 'approver') {
    const verdict = customApproverVerdict(f, stage)
    if (typeof stage.next === 'string') return routeTarget(stage.next, verdict === 'escalate' ? 'escalated' : 'approved')
    const target = verdict === 'escalate' ? stage.next.escalate : stage.next.approve
    return routeTarget(target, verdict === 'escalate' ? 'escalated' : 'approved')
  }

  // A builder or another worker without verdicts takes its one next target.
  const target = typeof stage.next === 'string' ? stage.next : null
  const reason: Reason = checksPassed
    ? 'checks-passed'
    : kind === 'triager'
      ? 'triage-ready'
      : kind === 'spec-writer'
        ? 'spec-ready'
        : 'checks-passed'
  return routeTarget(target, reason)
}

function landGuard(
  f: Facts,
  reason: Reason,
  go: (
    next: string | null,
    reason: Reason,
    extra?: { reworkCounts?: Record<string, number>; gate?: { stage: string; ask: string } },
  ) => NextResult,
  extra: { reworkCounts?: Record<string, number> } = {},
): NextResult {
  const approved = approvedInLatestRound(f)
  if (!approved) return go('human', 'no-approval', extra)
  // With an approval, read every guard fact, so a missing one is an error whichever guard would stop the job.
  const testsChanges = flag(f, 'testsChanges')
  const conflictRework = flag(f, 'conflictRework')
  const autonomy = level(f)
  const guarded = flag(f, 'guardedPaths')
  if (testsChanges) return go('human', 'tests-removed', extra)
  if (conflictRework) return go('human', 'conflict-rework', extra)
  if (autonomy === 1 || guarded) return go('human', 'autonomy-guard', extra)
  return go('land', reason, extra)
}
