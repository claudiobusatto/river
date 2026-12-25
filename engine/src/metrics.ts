// The Metrics page: cost, merge time, rework, escalations, reviewer CHANGES and regret-free merges, per local week
// and over every job. Pure (no fs, no vscode, no git): the controller passes the board and the parsed revert commits.
import type { Board, Job } from './board'
import { jobSpentUsd } from './cost'
import { escalationCategory, type RetroCategory } from './retro'
import type { RiskLevel } from './risk'
import { mergedAt } from './savings'
import { hasOwn } from './workers'

export const WEEKS = 8
const DAY_MS = 24 * 60 * 60 * 1000
export const REGRET_DAYS = 30

// The local Mondays at 00:00 of the last n weeks, oldest first; the last one starts the week of `now`.
export function weekStarts(now: number, n = WEEKS): number[] {
  const d = new Date(now)
  const back = (d.getDay() + 6) % 7 // days since Monday; Sunday is 6
  const out: number[] = []
  // Built from the date parts, not by subtracting milliseconds, so a DST change keeps every start at midnight.
  for (let i = n - 1; i >= 0; i--) out.push(new Date(d.getFullYear(), d.getMonth(), d.getDate() - back - 7 * i).getTime())
  return out
}

function weekEnd(start: number): number {
  const d = new Date(start)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7).getTime()
}

export interface Revert {
  at: number
  text: string
}

// The output of `git log --format=%cI%x1f%s%x1f%b%x1e`: records end with 0x1e, fields split by 0x1f. A body may hold
// newlines. A record without three fields or with a date that does not parse is skipped.
export function parseReverts(gitLogText: string): Revert[] {
  const out: Revert[] = []
  for (const record of gitLogText.split('\x1e')) {
    const r = record.replace(/^\s+/, '')
    if (!r) continue
    const parts = r.split('\x1f')
    if (parts.length !== 3) continue
    const at = Date.parse(parts[0]!.trim())
    if (!Number.isFinite(at)) continue
    out.push({ at, text: `${parts[1]}\n${parts[2]}`.trim() })
  }
  return out
}

export type EscalationCause = 'budget' | 'merge conflict' | 'triage' | 'spec questions' | 'approver' | 'other'
export const ESCALATION_CAUSES: readonly EscalationCause[] = [
  'budget',
  'merge conflict',
  'triage',
  'spec questions',
  'approver',
  'other',
]

export function isEscalated(job: Pick<Job, 'stage' | 'decision'>): boolean {
  return job.stage === 'needs-human' || job.decision === 'ESCALATE'
}

// The skill keeps no escalation log, so the cause comes from the job's current note and decision.
export function escalationCause(job: Pick<Job, 'note' | 'decision'>): EscalationCause {
  const note = (job.note ?? '').trim().toLowerCase()
  if (note.startsWith('budget')) return 'budget'
  if (note.startsWith('merge conflict') || note.startsWith('conflict resolution')) return 'merge conflict'
  if (note.startsWith('triage:')) return 'triage'
  if (note.startsWith('spec needs answers')) return 'spec questions'
  if (job.decision === 'ESCALATE') return 'approver'
  return 'other'
}

// A revert counts for a job when it lands within 30 days of the merge and names the job id as a whole token, so a
// revert of `027-x-old` is not one of `027-x`.
export function revertedBy(job: Job, mergedMs: number, reverts: readonly Revert[]): boolean {
  const id = job.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`(?<![A-Za-z0-9-])${id}(?![A-Za-z0-9-])`)
  const until = mergedMs + REGRET_DAYS * DAY_MS
  return reverts.some((r) => r.at >= mergedMs && r.at <= until && re.test(r.text))
}

export interface MergedByRisk {
  low: number
  medium: number
  high: number
}

// Per-level regret-free counts and rate. merged is 0 with rate 0 when the bucket has no merged job of that level.
export interface RiskRegret {
  rate: number
  regretFree: number
  merged: number
  young: number
}

export interface MetricsBucket {
  // usd is undefined when none of the merged jobs has cost data.
  costPerMergedJob?: { usd?: number; withCost: number; merged: number }
  timeToMergeMin?: { median: number; count: number }
  reworkRate?: { rate: number; reworked: number; merged: number }
  escalationRate?: { rate: number; escalated: number; jobs: number }
  escalationCauses: Partial<Record<EscalationCause, number>>
  // The same escalated jobs, grouped by the retrospective root-cause categories.
  rootCauses: Partial<Record<RetroCategory, number>>
  // Job scores per scorer over the jobs that entered in the bucket: the mean and how many jobs have a score.
  scoresByScorer: Record<string, { mean: number; count: number }>
  changesByReviewer: Record<string, { changes: number; reviewed: number }>
  // Tracked review findings of the jobs that entered in the bucket, per review key.
  findingsByReviewer: Record<string, { raised: number; resolved: number; dismissed: number }>
  // Verifier outcomes recorded on the jobs that entered in the bucket: PASS, FAIL and UNKNOWN kept apart.
  verifier: Partial<Record<'PASS' | 'FAIL' | 'UNKNOWN', number>>
  // young: merged less than 30 days ago with no revert, counted as regret-free so far.
  regretFreeRate?: { rate: number; regretFree: number; merged: number; young: number }
  // Merged jobs of the bucket by risk level, and each level's regret-free rate. Missing or unsafe risk data floors
  // a job at medium, never low.
  mergedByRisk: MergedByRisk
  regretFreeByRisk: Record<RiskLevel, RiskRegret>
}

export interface Metrics {
  // Local Monday 00:00 of each week, oldest first.
  weeks: number[]
  buckets: MetricsBucket[]
  all: MetricsBucket
  // The escalation causes over the 8 weeks together, for the line under the table.
  recentCauses: Partial<Record<EscalationCause, number>>
  // The root-cause categories over the 8 weeks together, for the line under the table.
  recentRootCauses: Partial<Record<RetroCategory, number>>
  // Merged jobs over all time: the page has nothing to show without one.
  mergedTotal: number
}

function median(values: number[]): number {
  const v = [...values].sort((a, b) => a - b)
  const mid = Math.floor(v.length / 2)
  return v.length % 2 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2
}

// When the job entered the factory, for the escalation and reviewer buckets: started, else its last update.
function startedAt(job: Job): number | undefined {
  const t = Date.parse(job.started ?? job.updated)
  return Number.isFinite(t) ? t : undefined
}

interface Merged {
  job: Job
  at: number
}

// Only the fields the findings metrics count, so callers and tests can pass the tracked findings directly.
export interface MetricsFinding {
  kind: string
  state: string
}

function riskLevelOf(job: Job, risks: Readonly<Record<string, string>> | undefined): RiskLevel {
  const raw = risks && hasOwn(risks, job.id) ? risks[job.id] : job.risk?.level
  return raw === 'low' || raw === 'medium' || raw === 'high' ? raw : 'medium'
}

function emptyRiskRegret(): RiskRegret {
  return { rate: 0, regretFree: 0, merged: 0, young: 0 }
}

type JobScores = Readonly<Record<string, Readonly<Record<string, number>>>>

// Own property only, so a scorer may be called `__proto__` or `constructor`.
function setOwn<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

function bucket(
  merged: Merged[],
  entered: Job[],
  reverts: readonly Revert[],
  now: number,
  findings?: Readonly<Record<string, readonly MetricsFinding[]>>,
  risks?: Readonly<Record<string, string>>,
  scores?: JobScores,
): MetricsBucket {
  const out: MetricsBucket = {
    escalationCauses: {},
    rootCauses: {},
    scoresByScorer: {},
    changesByReviewer: {},
    findingsByReviewer: {},
    verifier: {},
    mergedByRisk: { low: 0, medium: 0, high: 0 },
    regretFreeByRisk: { low: emptyRiskRegret(), medium: emptyRiskRegret(), high: emptyRiskRegret() },
  }

  if (merged.length > 0) {
    for (const m of merged) {
      const level = riskLevelOf(m.job, risks)
      out.mergedByRisk[level]++
      const perLevel = out.regretFreeByRisk[level]
      perLevel.merged++
      if (revertedBy(m.job, m.at, reverts)) continue
      perLevel.regretFree++
      if (now - m.at < REGRET_DAYS * DAY_MS) perLevel.young++
    }
    for (const level of ['low', 'medium', 'high'] as const) {
      const perLevel = out.regretFreeByRisk[level]
      if (perLevel.merged > 0) perLevel.rate = perLevel.regretFree / perLevel.merged
    }
    const costs = merged.filter((m) => (m.job.steps?.length ?? 0) > 0).map((m) => jobSpentUsd(m.job))
    out.costPerMergedJob = {
      ...(costs.length > 0 ? { usd: costs.reduce((a, b) => a + b, 0) / costs.length } : {}),
      withCost: costs.length,
      merged: merged.length,
    }

    const times: number[] = []
    for (const m of merged) {
      const start = Date.parse(m.job.started ?? '')
      if (Number.isFinite(start) && m.at >= start) times.push((m.at - start) / 60_000)
    }
    if (times.length > 0) out.timeToMergeMin = { median: median(times), count: times.length }

    const reworked = merged.filter((m) => m.job.history.some((h) => Number(h?.round) >= 1)).length
    out.reworkRate = { rate: reworked / merged.length, reworked, merged: merged.length }

    let regretFree = 0
    let young = 0
    for (const m of merged) {
      if (revertedBy(m.job, m.at, reverts)) continue
      regretFree++
      if (now - m.at < REGRET_DAYS * DAY_MS) young++
    }
    out.regretFreeRate = { rate: regretFree / merged.length, regretFree, merged: merged.length, young }
  }

  if (entered.length > 0) {
    const scoreTotals = new Map<string, { sum: number; count: number }>()
    for (const j of entered) {
      const jobScores = scores !== undefined && hasOwn(scores, j.id) ? scores[j.id] : undefined
      if (!jobScores || typeof jobScores !== 'object') continue
      for (const [name, value] of Object.entries(jobScores)) {
        if (typeof value !== 'number' || !Number.isFinite(value)) continue
        const cur = scoreTotals.get(name) ?? { sum: 0, count: 0 }
        cur.sum += value
        cur.count += 1
        scoreTotals.set(name, cur)
      }
    }
    for (const [name, { sum, count }] of scoreTotals) setOwn(out.scoresByScorer, name, { mean: sum / count, count })
    const escalated = entered.filter(isEscalated)
    out.escalationRate = { rate: escalated.length / entered.length, escalated: escalated.length, jobs: entered.length }
    for (const j of escalated) {
      const c = escalationCause(j)
      out.escalationCauses[c] = (out.escalationCauses[c] ?? 0) + 1
      const r = escalationCategory(j)
      out.rootCauses[r] = (out.rootCauses[r] ?? 0) + 1
    }
    for (const j of entered) {
      const rounds = [...j.history.map((h) => h?.reviews), j.reviews]
      for (const reviews of rounds) {
        if (!reviews || typeof reviews !== 'object') continue
        for (const [who, verdict] of Object.entries(reviews)) {
          if (verdict !== 'PASS' && verdict !== 'CHANGES') continue
          // Own keys only: a reviewer may be called `constructor`.
          if (!hasOwn(out.changesByReviewer, who)) out.changesByReviewer[who] = { changes: 0, reviewed: 0 }
          const r = out.changesByReviewer[who]
          r.reviewed++
          if (verdict === 'CHANGES') r.changes++
        }
      }
      const tracked = findings && hasOwn(findings, j.id) ? findings[j.id] : undefined
      for (const f of Array.isArray(tracked) ? tracked : []) {
        if (!f || typeof f.kind !== 'string' || f.kind === '') continue
        // Own keys only: a reviewer may be called `constructor`.
        if (!hasOwn(out.findingsByReviewer, f.kind)) {
          out.findingsByReviewer[f.kind] = { raised: 0, resolved: 0, dismissed: 0 }
        }
        const row = out.findingsByReviewer[f.kind]!
        row.raised++
        if (f.state === 'resolved') row.resolved++
        if (f.state === 'dismissed') row.dismissed++
      }
      // Verifier outcomes from each history round and the current state; pending and invalid values are ignored.
      for (const v of [...j.history.map((h) => h?.verify), j.verify]) {
        if (v !== 'PASS' && v !== 'FAIL' && v !== 'UNKNOWN') continue
        out.verifier[v] = (out.verifier[v] ?? 0) + 1
      }
    }
  }
  return out
}

export function computeMetrics(
  board: Board,
  reverts: readonly Revert[],
  now: number,
  findings?: Readonly<Record<string, readonly MetricsFinding[]>>,
  risks?: Readonly<Record<string, string>>,
  scores?: JobScores,
): Metrics {
  const weeks = weekStarts(now)
  const merged: Merged[] = []
  for (const job of board.jobs) {
    const at = mergedAt(job)
    if (at !== undefined) merged.push({ job, at })
  }
  const inWeek = (t: number | undefined, start: number) => t !== undefined && t >= start && t < weekEnd(start)
  const buckets = weeks.map((start) =>
    bucket(
      merged.filter((m) => inWeek(m.at, start)),
      board.jobs.filter((j) => inWeek(startedAt(j), start)),
      reverts,
      now,
      findings,
      risks,
      scores,
    ),
  )
  const recentCauses: Partial<Record<EscalationCause, number>> = {}
  for (const b of buckets)
    for (const [c, n] of Object.entries(b.escalationCauses) as [EscalationCause, number][])
      recentCauses[c] = (recentCauses[c] ?? 0) + n
  const recentRootCauses: Partial<Record<RetroCategory, number>> = {}
  for (const b of buckets)
    for (const [c, n] of Object.entries(b.rootCauses) as [RetroCategory, number][])
      recentRootCauses[c] = (recentRootCauses[c] ?? 0) + n
  return {
    weeks,
    buckets,
    all: bucket(merged, board.jobs, reverts, now, findings, risks, scores),
    recentCauses,
    recentRootCauses,
    mergedTotal: merged.length,
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

// "Dec 8": the column label of a week, from its local Monday.
export function weekLabel(start: number): string {
  const d = new Date(start)
  return `${MONTHS[d.getMonth()]} ${d.getDate()}`
}
