// What each tab-started /factory run cost, recorded per job in job.json, and the budget checks between runs.
// Pure (no fs, no vscode): the controller does the reading, locking and writing.
import type { Board, Job } from './board'
import { REPO_SETTINGS_FILE, type Budget } from './settings'
import type { Tokens } from './stream'

export const STEP_COMMANDS = ['run', 'next', 'rework', 'approve', 'finish', 'resume'] as const
export type StepCommand = (typeof STEP_COMMANDS)[number]

export function isStepCommand(v: unknown): v is StepCommand {
  return typeof v === 'string' && (STEP_COMMANDS as readonly string[]).includes(v)
}

// One /factory run the tab started. The CLI reports cost only per run, so a step is a run, not an agent. `command` is
// only the verb: a rework note or a feature text is never stored.
export interface Step {
  command: StepCommand
  startedAt: string
  endedAt: string
  costUsd: number
  tokens?: Tokens
}

// The verb of a /factory command, or undefined for the commands that record nothing (no job: plan, replan, onboard).
export function stepCommand(command: string): StepCommand | undefined {
  const m = /^\/(?:factory(?::factory)?)\s+(\S+)/.exec(command.trim())
  if (!m) return undefined
  const verb = m[1]!
  if (verb === 'plan' || verb === 'replan' || verb === 'onboard') return undefined
  if (verb === 'next' || verb === 'rework' || verb === 'approve' || verb === 'finish' || verb === 'resume') return verb
  return 'run'
}

// The stages a budget stop applies to: a job that is still going through the loop.
const RUNNING_STAGES = new Set(['spec', 'build', 'review', 'approve'])

const round4 = (n: number) => Math.round(n * 1e4) / 1e4

function stepCost(s: unknown): number {
  const c = (s as { costUsd?: unknown } | null)?.costUsd
  return typeof c === 'number' && Number.isFinite(c) && c >= 0 ? c : 0
}

// The new job.json text with the step appended, or undefined when the text is not a JSON object. Every other key
// keeps its value and position, because the orchestrator owns the rest of the file.
export function addStep(jobText: string, step: Step, budget: Budget | undefined, now: number): string | undefined {
  let obj: unknown
  try {
    obj = JSON.parse(jobText)
  } catch {
    return undefined
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined
  const job = obj as Record<string, unknown>
  const steps = Array.isArray(job.steps) ? [...job.steps, step] : [step]
  job.steps = steps
  const total = round4(steps.reduce((sum: number, s) => sum + stepCost(s), 0))
  job.costUsd = total
  const cap = budget?.perJobUsd
  if (cap !== undefined && total >= cap && typeof job.stage === 'string' && RUNNING_STAGES.has(job.stage)) {
    job.stage = 'needs-human'
    job.note = 'budget'
    job.updated = new Date(now).toISOString()
  }
  return JSON.stringify(job, null, 2) + '\n'
}

export function jobSpentUsd(job: Pick<Job, 'steps'>): number {
  return round4((job.steps ?? []).reduce((sum, s) => sum + stepCost(s), 0))
}

export function sameLocalDay(a: number, b: number): boolean {
  const x = new Date(a)
  const y = new Date(b)
  return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate()
}

// What the steps that ended on the local day of `now` cost, over every job.
export function daySpentUsd(board: Board, now: number): number {
  let sum = 0
  for (const job of board.jobs) {
    for (const s of job.steps ?? []) {
      const t = Date.parse(s.endedAt)
      if (Number.isFinite(t) && sameLocalDay(t, now)) sum += stepCost(s)
    }
  }
  return round4(sum)
}

const usd = (n: number) => `$${n.toFixed(2)}`

// Why a run may not start, or undefined. The cost is known only when a run ends, so this runs between runs; a single
// run can go past a cap. Approve and finish are not held by the job cap: they land work that is already paid for.
// `file` is the repo settings file in use, where the person raises the cap.
export function budgetBlock(
  command: string,
  board: Board,
  budget: Budget | undefined,
  now: number,
  file: string = REPO_SETTINGS_FILE,
): string | undefined {
  if (!budget) return undefined
  if (budget.perDayUsd !== undefined) {
    const spent = daySpentUsd(board, now)
    if (spent >= budget.perDayUsd)
      return `Factory: today's runs cost ${usd(spent)}, the daily budget is ${usd(budget.perDayUsd)} (budget.perDayUsd in ${file}). New runs can start tomorrow, or raise the budget.`
  }
  if (budget.perJobUsd !== undefined) {
    const id = /^\/(?:factory(?::factory)?)\s+rework\s+(\S+)/.exec(command.trim())?.[1]
    const job = id === undefined ? undefined : board.jobs.find((j) => j.id === id)
    if (job) {
      const spent = jobSpentUsd(job)
      if (spent >= budget.perJobUsd)
        return `Factory: ${job.id} has cost ${usd(spent)}, its budget is ${usd(budget.perJobUsd)} (budget.perJobUsd in ${file}). Raise the budget to rework it, or approve it as it is.`
    }
  }
  return undefined
}
