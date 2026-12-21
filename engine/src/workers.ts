// What the factory knows about a worker without reading any file: the kinds, the name rule, the names the factory keeps
// for itself, and the review key that names a reviewer's file. Pure and free of `yaml` and `node:`, so the webview can
// bundle it as well as the host and the skill's script.
import { ROLES, type Role } from './settings'

// The kind sets the file a worker writes and the output contract the factory adds to its prompt.
export const WORKER_KINDS = [
  'planner',
  'triager',
  'spec-writer',
  'builder',
  'estimator',
  'reviewer',
  'verifier',
  'approver',
  'retro',
  'scorer',
] as const
export type WorkerKind = (typeof WORKER_KINDS)[number]

export function isWorkerKind(v: unknown): v is WorkerKind {
  return typeof v === 'string' && (WORKER_KINDS as readonly string[]).includes(v)
}

// The kinds that may run as a shell command. The others decide what gets built and merged, so they stay Claude.
export const COMMAND_KINDS = ['builder', 'estimator', 'reviewer', 'verifier', 'retro', 'scorer'] as const
export const canHaveCommand = (kind: WorkerKind | undefined): boolean =>
  kind !== undefined && (COMMAND_KINDS as readonly string[]).includes(kind)

export const WORKER_NAME = /^[a-z0-9][a-z0-9-]*$/
export const MAX_WORKER_NAME = 100
export const isWorkerName = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= MAX_WORKER_NAME && WORKER_NAME.test(v)

// Names the factory uses for something else: a review key, a person, a guard or a file of its own.
export const RESERVED_NAMES = [
  'human',
  'tests',
  'security',
  'ux',
  'ui',
  'code',
  'checks',
  'test-guard',
  'autonomy-guard',
  'orchestrator',
] as const
export const isReservedName = (name: string): boolean => (RESERVED_NAMES as readonly string[]).includes(name)

// Stage names the factory keeps for itself, plus the factory's reserved worker names.
export const RESERVED_STAGE_NAMES = ['land', 'human', 'new', ...RESERVED_NAMES] as const
export const isReservedStageName = (name: string): boolean => (RESERVED_STAGE_NAMES as readonly string[]).includes(name)

// Verdicts of a stage depend on the kind of its workers. Only reviewers and approvers have a verdict map.
export const STAGE_VERDICTS: Partial<Record<WorkerKind, readonly string[]>> = {
  reviewer: ['pass', 'changes'],
  approver: ['approve', 'escalate'],
}

export const DEFAULT_GATE_ASK = 'Approve this stage?'
export const MAX_STAGE_REWORKS = 10
export const DEFAULT_STAGE_REWORKS = 2

// Where a custom stage sits on the Line's four job stations. A stage's own `station` key picks one explicitly.
export const STAGE_STATIONS = ['spec', 'build', 'review', 'approve'] as const
export type StageStation = (typeof STAGE_STATIONS)[number]
export function isStageStation(v: unknown): v is StageStation {
  return typeof v === 'string' && (STAGE_STATIONS as readonly string[]).includes(v)
}

// The four reviewers a factory has without a `reviewers` list, in the order the tab shows them.
export const BUILTIN_REVIEWERS = ['security-reviewer', 'ux-reviewer', 'ui-reviewer', 'code-reviewer'] as const
export const BUILTIN_REVIEW_KEYS = ['security', 'ux', 'ui', 'code'] as const

// Keys that are in `reviews` without being a worker's review: a person's and the test guard's.
export const FACTORY_REVIEW_KEYS = ['human', 'tests'] as const

const BUILTIN_REVIEW_SET: ReadonlySet<string> = new Set(BUILTIN_REVIEWERS)

// Own properties only: a worker may be called `constructor`, and a plain object would answer for it from its prototype.
export const hasOwn = (obj: object | undefined, key: string): boolean =>
  obj !== undefined && Object.prototype.hasOwnProperty.call(obj, key)
export const ownValue = <T>(obj: Partial<Record<string, T>> | undefined, key: string): T | undefined =>
  hasOwn(obj, key) ? obj?.[key] : undefined

// The kind of a built-in worker is fixed: its own name, and `reviewer` for the four `*-reviewer` roles.
export function builtinKind(name: string): WorkerKind | undefined {
  if (BUILTIN_REVIEW_SET.has(name)) return 'reviewer'
  return (ROLES as readonly string[]).includes(name) && isWorkerKind(name) ? name : undefined
}

export const isBuiltinWorker = (name: string): name is Role => (ROLES as readonly string[]).includes(name)

// `security` for security-reviewer, and the full name for any other reviewer, also when it ends in `-reviewer`.
export function reviewKey(worker: string): string {
  return BUILTIN_REVIEW_SET.has(worker) ? worker.slice(0, -'-reviewer'.length) : worker
}

// The other way: the worker's name for a review key.
export function reviewerOfKey(key: string): string {
  return (BUILTIN_REVIEW_KEYS as readonly string[]).includes(key) ? `${key}-reviewer` : key
}

// How a review key reads on the job page: `security review`, `a11y review`, and `a11y-reviewer` as it is.
export function reviewRowName(key: string): string {
  if ((BUILTIN_REVIEW_KEYS as readonly string[]).includes(key) || (FACTORY_REVIEW_KEYS as readonly string[]).includes(key))
    return `${key} review`
  return key.endsWith('-reviewer') ? key : `${key} review`
}

// A reviewer that is not one of the factory's own keys is a custom one: its name is its review key.
export const isCustomReviewKey = (key: string): boolean =>
  !(BUILTIN_REVIEW_KEYS as readonly string[]).includes(key) &&
  !(FACTORY_REVIEW_KEYS as readonly string[]).includes(key) &&
  isWorkerName(key)

// The review keys a job has: the ones its rounds recorded, without a person's and the guard's, else the four. The
// built-in ones come first in their usual order, then the others as the job lists them.
export function jobReviewKeys(job: {
  reviews?: Record<string, unknown>
  history?: { reviews?: Record<string, unknown> }[]
}): string[] {
  const seen = new Set<string>()
  const add = (reviews: Record<string, unknown> | undefined) => {
    if (!reviews || typeof reviews !== 'object') return
    for (const key of Object.keys(reviews)) if (!(FACTORY_REVIEW_KEYS as readonly string[]).includes(key)) seen.add(key)
  }
  for (const h of job.history ?? []) add(h?.reviews)
  add(job.reviews)
  if (seen.size === 0) return [...BUILTIN_REVIEW_KEYS]
  return [...BUILTIN_REVIEW_KEYS.filter(k => seen.has(k)), ...[...seen].filter(k => !(BUILTIN_REVIEW_KEYS as readonly string[]).includes(k))]
}
