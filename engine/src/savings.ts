// The estimator's guess of how long a job would take by hand, the time it took in the factory, and the day's score in
// the status bar. Pure (no fs, no vscode) so the rules can be tested.
import type { Board, Job } from './board'
import { daySpentUsd, sameLocalDay } from './cost'

export interface Estimate {
  minutes: number
  // One line on what the guess rests on.
  basis: string
}

// estimate.md: first line `ESTIMATE: <minutes>`, second line the basis. "ESTIMATE: 90 min" and "ESTIMATE: 1.5 h"
// read too, since a small model does not always keep to the format.
export function parseEstimate(text: string | undefined): Estimate | undefined {
  const lines = (text ?? '').split(/\r?\n/)
  const m = /^\s*ESTIMATE:\s*(\d+(?:\.\d+)?)\s*(h|hours?|m|min|mins|minutes)?\s*$/i.exec(lines[0] ?? '')
  if (!m) return undefined
  const n = Number(m[1])
  const minutes = Math.round(/^h/i.test(m[2] ?? '') ? n * 60 : n)
  if (!(minutes > 0)) return undefined
  return { minutes, basis: (lines.slice(1).find((l) => l.trim()) ?? '').trim() }
}

// Minutes the factory spent on a job: from its start to the approver's decision. Undefined while either time is
// missing, so older jobs (written before the factory recorded them) show no factory time instead of a wrong one.
// `now` gives the time so far for a job still running.
export function factoryMinutes(job: Job, now?: number): number | undefined {
  const start = Date.parse(job.started ?? '')
  if (!Number.isFinite(start)) return undefined
  const end = Date.parse(job.builtAt ?? '')
  const at = Number.isFinite(end) ? end : now
  if (at === undefined || at < start) return undefined
  return Math.max(1, Math.round((at - start) / 60_000))
}

// "45 min", "2 h", "2 h 30 min".
export function formatMinutes(min: number): string {
  if (!Number.isFinite(min) || min < 0) return ''
  const m = Math.round(min)
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60)
  const r = m % 60
  return r ? `${h} h ${r} min` : `${h} h`
}

// When a job merged: mergedAt, else its last update (older boards have no mergedAt).
export function mergedAt(job: Job): number | undefined {
  if (job.stage !== 'merged') return undefined
  const t = Date.parse(job.mergedAt ?? job.updated)
  return Number.isFinite(t) ? t : undefined
}

export interface Today {
  merged: number
  // Hand-coding time of today's merged jobs, by the estimator. Jobs with no estimate add nothing.
  savedMin: number
  // How many of today's merged jobs have an estimate.
  estimated: number
  // Over every job with both numbers: estimate by hand divided by factory time. Undefined without such a job.
  speedup?: number
  // What the runs started from Factory that ended today cost, at API prices.
  spentUsd: number
}

function scoreParts(t: Today): string {
  return (
    `${t.merged} merged` +
    (t.estimated > 0 ? ` · ~${formatMinutes(t.savedMin)} saved` : '') +
    (t.spentUsd > 0 ? ` · $${t.spentUsd.toFixed(2)} spent` : '')
  )
}

// "Today: 2 merged · ~1 h 30 min saved · $3.40 spent".
export function todayText(t: Today): string {
  return `Today: ${scoreParts(t)}`
}

// The same for the status bar, without the prefix. Empty on a day with nothing merged and nothing spent.
export function scoreText(t: Today): string {
  return t.merged > 0 || t.spentUsd > 0 ? scoreParts(t) : ''
}

// The day's numbers. `estimateOf` gives a job's estimate (the board's estimateMin, else estimate.md).
export function todayStats(board: Board, estimateOf: (j: Job) => number | undefined, now: number): Today {
  const today = board.jobs.filter((j) => {
    const t = mergedAt(j)
    return t !== undefined && sameLocalDay(t, now)
  })
  let savedMin = 0
  let estimated = 0
  for (const j of today) {
    const e = estimateOf(j)
    if (e === undefined) continue
    savedMin += e
    estimated++
  }
  let byHand = 0
  let inFactory = 0
  for (const j of board.jobs) {
    const e = estimateOf(j)
    const f = j.builtAt ? factoryMinutes(j) : undefined
    if (e === undefined || f === undefined) continue
    byHand += e
    inFactory += f
  }
  return {
    merged: today.length,
    savedMin,
    estimated,
    speedup: inFactory ? byHand / inFactory : undefined,
    spentUsd: daySpentUsd(board, now),
  }
}
