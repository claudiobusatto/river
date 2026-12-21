// Structured review findings: parse the optional fenced `findings` YAML block of a review, track each finding from
// raised to resolved or dismissed, and compute the effective verdicts and open findings of a round. Pure on purpose
// (no vscode, Node or DOM): the skill's script, the host and the tests share the same rules on untrusted review text.
import { parse } from 'yaml'

export const FINDING_SEVERITIES = ['blocker', 'major', 'minor'] as const
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number]
export const FINDING_STATUSES = ['resolved', 'still_open', 'not_reviewed'] as const
export type FindingStatus = (typeof FINDING_STATUSES)[number]
export const FINDING_ID = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/
export const isFindingId = (v: unknown): v is string => typeof v === 'string' && FINDING_ID.test(v)

export const DISMISSED_FILE = 'dismissed.json'

export type FindingState = 'open' | FindingStatus | 'dismissed'

export interface RaisedFinding {
  id: string
  severity: FindingSeverity
  file: string
  line?: number
  claim: string
  evidence: string
  suggested_proof: string
}

export interface FindingUpdate {
  id: string
  status: FindingStatus
}

export interface ParsedFindings {
  hasBlock: boolean
  raised: RaisedFinding[]
  updates: FindingUpdate[]
  // Structural problems, safe to show: they never quote claim, evidence, suggested_proof or file text.
  problems: string[]
}

export interface FindingReviewInput {
  kind: string
  verdict: string
  text: string
}

export interface FindingRoundInput {
  n: number
  reviews: readonly FindingReviewInput[]
}

export interface FindingProblem {
  round: number
  kind: string
  message: string
}

export interface TrackedFinding {
  id: string
  kind: string
  round: number
  severity: FindingSeverity
  file: string
  line?: number
  claim: string
  evidence: string
  suggested_proof: string
  state: FindingState
}

export interface OpenFinding {
  id: string
  kind: string
  round: number
  severity: FindingSeverity
  file: string
  line?: number
  claim: string
  state: FindingState
}

export interface TrackFindingsResult {
  findings: TrackedFinding[]
  problems: FindingProblem[]
}

export interface FindingsGateResult {
  verdicts: Record<string, 'PASS' | 'CHANGES'>
  open: OpenFinding[]
  problems: FindingProblem[]
}

const SEVERITIES = new Set<string>(FINDING_SEVERITIES)
const STATUSES = new Set<string>(FINDING_STATUSES)
const NEW_KEYS = new Set(['id', 'severity', 'file', 'line', 'claim', 'evidence', 'suggested_proof'])
const STATUS_KEYS = new Set(['id', 'status'])
const IGNORED_KINDS = new Set(['human', 'tests', 'review-human', 'review-tests'])

const hasOwn = (o: object, key: string): boolean => Object.prototype.hasOwnProperty.call(o, key)

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)

const nonEmpty = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined

const FENCE_OPEN = '```findings'
const FENCE_CLOSE = '```'

// Reads the first fenced ```findings block; the rest of the file (the VERDICT line included) is ignored.
export function parseFindings(text: string): ParsedFindings {
  const empty = (): ParsedFindings => ({ hasBlock: false, raised: [], updates: [], problems: [] })
  const raw = typeof text === 'string' ? text.replace(/^\uFEFF/, '') : ''
  const lines = raw.split(/\r?\n/)

  let open = -1
  for (let i = 0; i < lines.length; i++) {
    if ((lines[i] ?? '').trim() === FENCE_OPEN) {
      open = i
      break
    }
  }
  if (open < 0) return empty()

  const problems: string[] = []
  const raised: RaisedFinding[] = []
  const updates: FindingUpdate[] = []
  let close = -1
  for (let i = open + 1; i < lines.length; i++) {
    if ((lines[i] ?? '').trim() === FENCE_CLOSE) {
      close = i
      break
    }
  }
  if (close < 0) {
    problems.push('unclosed findings fence')
    return { hasBlock: true, raised, updates, problems }
  }
  for (let i = close + 1; i < lines.length; i++) {
    if ((lines[i] ?? '').trim() === FENCE_OPEN) {
      problems.push('second findings fence')
      break
    }
  }

  let parsed: unknown
  try {
    parsed = parse(lines.slice(open + 1, close).join('\n'), { logLevel: 'silent' })
  } catch {
    problems.push('invalid YAML in findings block')
    return { hasBlock: true, raised, updates, problems }
  }
  if (parsed === null || parsed === undefined) return { hasBlock: true, raised, updates, problems }
  if (!Array.isArray(parsed)) {
    problems.push('findings block must be a list')
    return { hasBlock: true, raised, updates, problems }
  }

  const seen = new Set<string>()
  parsed.forEach((entry: unknown, index: number) => {
    const at = index + 1
    let ok = true
    const bad = (message: string) => {
      ok = false
      problems.push(`entry ${at}: ${message}`)
    }
    const required = (value: unknown, field: string): string | undefined => {
      const text = nonEmpty(value)
      if (text !== undefined) return text
      const empty = value === undefined || value === null || (typeof value === 'string' && value.trim() === '')
      bad(empty ? `missing ${field}` : `invalid ${field}`)
      return undefined
    }
    if (!isRecord(entry)) {
      bad('not a mapping')
      return
    }
    const record = entry
    const id = isFindingId(record.id) ? record.id : undefined
    if (record.id === undefined || record.id === null || record.id === '') bad('missing id')
    else if (!id) bad('invalid id')

    if (hasOwn(record, 'status')) {
      for (const key of Object.keys(record)) {
        if (!STATUS_KEYS.has(key)) bad('status entry takes only id and status')
      }
      if (typeof record.status !== 'string' || !STATUSES.has(record.status)) bad('invalid status')
      if (!ok || !id) return
      if (seen.has(id)) {
        problems.push(`entry ${at}: duplicate id ${id}`)
        return
      }
      seen.add(id)
      updates.push({ id, status: record.status as FindingStatus })
      return
    }

    for (const key of Object.keys(record)) {
      if (!NEW_KEYS.has(key)) bad('unknown key')
    }
    const severity = typeof record.severity === 'string' && SEVERITIES.has(record.severity)
      ? (record.severity as FindingSeverity)
      : undefined
    if (record.severity === undefined || record.severity === null || record.severity === '') bad('missing severity')
    else if (!severity) bad('invalid severity')

    const file = required(record.file, 'file')

    let line: number | undefined
    if (record.line !== undefined) {
      if (typeof record.line === 'number' && Number.isInteger(record.line) && record.line >= 1) line = record.line
      else bad('invalid line')
    }

    const claim = required(record.claim, 'claim')
    const evidence = required(record.evidence, 'evidence')
    const proof = required(record.suggested_proof, 'suggested_proof')

    if (!ok || !id || !severity || !file || !claim || !evidence || !proof) return
    if (seen.has(id)) {
      problems.push(`entry ${at}: duplicate id ${id}`)
      return
    }
    seen.add(id)
    raised.push({ id, severity, file, ...(line !== undefined ? { line } : {}), claim, evidence, suggested_proof: proof })
  })

  return { hasBlock: true, raised, updates, problems }
}

interface ProcessedReview {
  round: number
  kind: string
  verdict: string
  parsed: ParsedFindings
}

interface Analysis {
  findings: TrackedFinding[]
  problems: FindingProblem[]
  reviews: ProcessedReview[]
  dismissed: Set<string>
}

function analyze(rounds: readonly FindingRoundInput[] | undefined, dismissed: readonly string[] | undefined): Analysis {
  const dismissedSet = new Set<string>(
    (Array.isArray(dismissed) ? dismissed : []).filter((id): id is string => isFindingId(id)),
  )
  const input = Array.isArray(rounds) ? rounds : []
  const ordered: { n: number; reviews: { kind: string; verdict: string; text: string }[] }[] = []
  for (const round of input) {
    if (!round || typeof round !== 'object') continue
    const n = typeof round.n === 'number' && Number.isInteger(round.n) && round.n >= 0 ? round.n : undefined
    if (n === undefined) continue
    const reviews: { kind: string; verdict: string; text: string }[] = []
    for (const review of Array.isArray(round.reviews) ? round.reviews : []) {
      if (!review || typeof review !== 'object') continue
      const kind = typeof review.kind === 'string' ? review.kind : ''
      if (!kind || IGNORED_KINDS.has(kind)) continue
      reviews.push({
        kind,
        verdict: typeof review.verdict === 'string' ? review.verdict.trim() : '',
        text: typeof review.text === 'string' ? review.text : '',
      })
    }
    ordered.push({ n, reviews })
  }
  ordered.sort((a, b) => a.n - b.n)

  const problems: FindingProblem[] = []
  const reviews: ProcessedReview[] = []
  for (const round of ordered) {
    for (const review of round.reviews) {
      const parsed = parseFindings(review.text)
      for (const message of parsed.problems) problems.push({ round: round.n, kind: review.kind, message })
      reviews.push({ round: round.n, kind: review.kind, verdict: review.verdict, parsed })
    }
  }

  const findings: TrackedFinding[] = []
  const byId = new Map<string, TrackedFinding>()
  for (const review of reviews) {
    for (const raised of review.parsed.raised) {
      if (byId.has(raised.id)) {
        problems.push({ round: review.round, kind: review.kind, message: `duplicate id ${raised.id}` })
        continue
      }
      const finding: TrackedFinding = {
        id: raised.id,
        kind: review.kind,
        round: review.round,
        severity: raised.severity,
        file: raised.file,
        ...(raised.line !== undefined ? { line: raised.line } : {}),
        claim: raised.claim,
        evidence: raised.evidence,
        suggested_proof: raised.suggested_proof,
        state: 'open',
      }
      findings.push(finding)
      byId.set(finding.id, finding)
    }
  }

  // A status entry must name a finding the same kind raised in an earlier round.
  for (const review of reviews) {
    for (const update of review.parsed.updates) {
      const target = byId.get(update.id)
      if (!target || target.kind !== review.kind || target.round >= review.round) {
        problems.push({ round: review.round, kind: review.kind, message: `status for unknown finding ${update.id}` })
      }
    }
  }

  // A later review of the same kind decides the state: its status entry, or not_reviewed when it has none.
  for (const finding of findings) {
    let state: FindingState = 'open'
    for (const review of reviews) {
      if (review.kind !== finding.kind || review.round <= finding.round) continue
      const update = review.parsed.updates.find((u) => u.id === finding.id)
      state = update ? update.status : 'not_reviewed'
    }
    finding.state = dismissedSet.has(finding.id) ? 'dismissed' : state
  }
  findings.sort((a, b) => a.round - b.round || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

  return { findings, problems, reviews, dismissed: dismissedSet }
}

// Tracks every finding of a job's round reviews, latest status wins, dismissed always wins. Never throws.
export function trackFindings(
  rounds: readonly FindingRoundInput[] | undefined,
  dismissed: readonly string[] | undefined,
): TrackFindingsResult {
  const a = analyze(rounds, dismissed)
  return { findings: a.findings, problems: a.problems }
}

// The effective verdicts of the newest counted round, plus every open finding ordered by round, kind and id.
export function findingsGate(
  rounds: readonly FindingRoundInput[] | undefined,
  dismissed: readonly string[] | undefined,
): FindingsGateResult {
  const a = analyze(rounds, dismissed)
  const verdicts: Record<string, 'PASS' | 'CHANGES'> = {}
  const newest = a.reviews.reduce<number | undefined>(
    (max, r) => (max === undefined || r.round > max ? r.round : max),
    undefined,
  )
  if (newest === undefined) return { verdicts, open: openOf(a.findings), problems: a.problems }

  const kinds = new Set<string>()
  for (const review of a.reviews) if (review.round === newest) kinds.add(review.kind)
  for (const kind of [...kinds].sort()) {
    let changes = false
    for (const review of a.reviews) {
      if (review.round !== newest || review.kind !== kind) continue
      if (review.verdict === 'CHANGES') changes = true
    }
    if (a.problems.some((p) => p.round === newest && p.kind === kind)) changes = true
    if (
      a.findings.some(
        (f) =>
          f.kind === kind &&
          (f.severity === 'blocker' || f.severity === 'major') &&
          f.state !== 'resolved' &&
          f.state !== 'dismissed',
      )
    )
      changes = true
    verdicts[kind] = changes ? 'CHANGES' : 'PASS'
  }
  return { verdicts, open: openOf(a.findings), problems: a.problems }
}

function openOf(findings: readonly TrackedFinding[]): OpenFinding[] {
  return findings
    .filter((f) => f.state === 'open' || f.state === 'still_open' || f.state === 'not_reviewed')
    .map((f) => ({
      id: f.id,
      kind: f.kind,
      round: f.round,
      severity: f.severity,
      file: f.file,
      ...(f.line !== undefined ? { line: f.line } : {}),
      claim: f.claim,
      state: f.state,
    }))
    .sort((a, b) => a.round - b.round || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

// dismissed.json: { "ids": [...] }. Anything malformed is an empty list; valid unique ids are kept.
export function parseDismissed(text: string): string[] {
  let raw: unknown
  try {
    raw = JSON.parse(typeof text === 'string' ? text : '')
  } catch {
    return []
  }
  if (!isRecord(raw) || !Array.isArray(raw.ids)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const id of raw.ids) {
    if (!isFindingId(id) || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

export function addDismissed(existing: readonly string[] | undefined, id: string): string[] {
  const out = new Set<string>()
  for (const value of Array.isArray(existing) ? existing : []) if (isFindingId(value)) out.add(value)
  if (isFindingId(id)) out.add(id)
  return [...out].sort()
}

export function formatDismissed(ids: readonly string[]): string {
  return JSON.stringify({ ids }, null, 2) + '\n'
}
