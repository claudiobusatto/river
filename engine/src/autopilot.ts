// The Autopilot dial: three named choices for how far the factory goes on its own, over the `autonomy` key of
// factory/settings.json (src/autonomy.ts holds the five levels behind it). Also the state a job is in while it waits
// for a person after its spec, at level 1. Pure and bundled in the webviews: no `vscode`, no `node:` import.
import type { AutonomyLevel } from './autonomy'
import type { Job } from './board'

export type AutopilotKey = 'every-stage' | 'before-merge' | 'when-green'

export interface AutopilotChoice {
  key: AutopilotKey
  level: AutonomyLevel
  label: string
  // What the level really does: the labels are short and promise slightly more.
  text: string
}

export const AUTOPILOT_CHOICES: readonly AutopilotChoice[] = [
  {
    key: 'every-stage',
    level: 1,
    label: 'Ask me at every stage',
    text: 'The job waits for you after the spec and again before merge.',
  },
  {
    key: 'before-merge',
    level: 3,
    label: 'Ask before merge',
    text: "Today's rules (default): the approver asks you whenever a job needs a person.",
  },
  {
    key: 'when-green',
    level: 5,
    label: 'Merge when green',
    text: "A low-risk job merges on its own when every check passes. Riskier jobs still follow today's rules.",
  },
]

export function isAutopilotKey(v: unknown): v is AutopilotKey {
  return AUTOPILOT_CHOICES.some(c => c.key === v)
}

export function levelOf(key: AutopilotKey): AutonomyLevel {
  return AUTOPILOT_CHOICES.find(c => c.key === key)!.level
}

// undefined for levels 2 and 4: they have no choice and are set only in the Models form.
export function choiceOf(level: number): AutopilotChoice | undefined {
  return AUTOPILOT_CHOICES.find(c => c.level === level)
}

export function autopilotLabel(level: number): string {
  return choiceOf(level)?.label.toLowerCase() ?? `custom (level ${level})`
}

// ---------- status bar ----------

export interface StatusBarInput {
  waiting: number
  // Runs going now.
  running: number
  level: number
  // The job the only run works on, once it is tied to one. stageName is the stage's own name on a custom plan.
  job?: { id: string; stage: string; stageName?: string }
  // The day's score (scoreText in src/savings.ts). Empty or absent on a day with nothing to show.
  score?: string
}

const ACTIVITY: Readonly<Record<string, string>> = {
  spec: 'writing spec',
  build: 'building',
  review: 'reviewing',
  approve: 'approving',
}

// What Factory is doing in a few words: nothing, "starting", "building 022" or "2 running".
function activity({ running, job }: StatusBarInput): string {
  if (running <= 0) return ''
  if (running >= 2) return `${running} running`
  if (!job) return 'starting'
  const what = job.stageName ?? ACTIVITY[job.stage] ?? 'running'
  return `${what} ${/^\d+/.exec(job.id)?.[0] ?? job.id}`
}

export function statusBarText(i: StatusBarInput): string {
  const doing = activity(i)
  const bell = i.waiting > 0 ? ` $(bell) ${i.waiting}` : ''
  return (
    `$(beaker) Factory${doing ? `: ${doing}` : ''}${i.score ? ` · ${i.score}` : ''} · ${autopilotLabel(i.level)}` +
    `${bell}${i.running > 0 ? ' $(sync~spin)' : ''}`
  )
}

export function statusBarTooltip({
  waiting,
  running,
  level,
  project,
  budget,
}: StatusBarInput & { project: string; budget?: { perDayUsd: number; spentUsd: number } }): string {
  const tip = waiting > 0 ? `${waiting} job(s) need you` : `Factory: ${project}`
  const left = budget
    ? ` · $${Math.max(0, budget.perDayUsd - budget.spentUsd).toFixed(2)} of today's $${budget.perDayUsd.toFixed(2)} budget left`
    : ''
  return `${tip}${running >= 2 ? ` · ${running} running` : ''} · Autopilot: ${autopilotLabel(level)}${left}`
}

// ---------- waiting after the spec ----------

// The exact note both SKILL.md copies write when level 1 stops a job after a high-confidence spec.
export const SPEC_WAIT_NOTE = 'spec waits for approval'

export const SPEC_READY = 'The spec is ready. Approve it to start the build.'
export const APPROVE_SPEC = 'Approve spec and build'

export function isSpecWaiting(job: Pick<Job, 'stage' | 'note'> | undefined, hasBuild: boolean): boolean {
  return job?.stage === 'needs-human' && !hasBuild && (job.note ?? '').trim().toLowerCase() === SPEC_WAIT_NOTE
}

// A project with an older /factory skill only stops before the merge at level 1, and the popover says so.
export function skillStopsAfterSpec(skillText: string | undefined): boolean {
  return skillText?.includes(SPEC_WAIT_NOTE) ?? false
}
