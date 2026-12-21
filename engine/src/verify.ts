// The verifier's output contract and gate: parse factory/jobs/<id>/round-<N>/verify.md, report structural problems
// and derive PASS, FAIL or UNKNOWN without ever mapping UNKNOWN to PASS. Pure on purpose (no vscode, Node or DOM), so
// the skill, the tab and the tests share the same rules on untrusted job text.
import { parseAcceptanceCriteria } from './acceptance'

export type VerifierStatus = 'PASS' | 'FAIL' | 'UNKNOWN'
export type VerifierFileVerdict = 'PASS' | 'FAIL'
export type VerifyGateOutcome = VerifierStatus | 'SKIP'

export interface VerifyRow {
  id: string
  status: VerifierStatus
  evidence: string
  line: number
}

export interface VerifyDoc {
  // Undefined when the first line is missing or not exactly `VERDICT: PASS` or `VERDICT: FAIL`.
  verdict?: VerifierFileVerdict
  summary: string
  rows: VerifyRow[]
  gaps: string[]
  // Structural problems, safe to show: they never quote the file's text.
  problems: string[]
  outcome: VerifierStatus
  // True when the file is missing or has at least one structural problem.
  malformed: boolean
}

export interface VerifyGateInput {
  // The text of round-<N>/verify.md, undefined when the file is missing.
  text: string | undefined
  // The text of spec.md; its numbered criteria are the ids the rows must cover.
  spec: string
  // False for a round of an older job/skill that never recorded verifier state.
  expected: boolean
  // 1 for the first verifier attempt, 2 after the single retry. Defaults to 1.
  attempt?: number
}

export interface VerifyGateResult {
  outcome: VerifyGateOutcome
  // True only on the first attempt of a missing or malformed file: request one retry.
  retry: boolean
  doc?: VerifyDoc
  problems: string[]
}

const VERDICT_LINE = /^VERDICT: (PASS|FAIL)$/
const ROW_LINE = /^(AC-\d+): (PASS|FAIL|UNKNOWN) —(?: (.*))?$/
const GAPS_HEADING = '## Gaps'

function outcomeOf(verdict: VerifierFileVerdict | undefined, rows: VerifyRow[], problems: string[]): VerifierStatus {
  if (verdict === 'FAIL' || problems.length > 0 || rows.some(r => r.status === 'FAIL')) return 'FAIL'
  // A PASS verdict with an UNKNOWN row is still UNKNOWN, never PASS.
  if (rows.some(r => r.status === 'UNKNOWN')) return 'UNKNOWN'
  return 'PASS'
}

// Parses verify.md against the spec's numbered criteria. Never throws and never echoes text from the file.
export function parseVerify(text: string | undefined, spec: string): VerifyDoc {
  const problems: string[] = []
  const rows: VerifyRow[] = []
  const gaps: string[] = []
  let verdict: VerifierFileVerdict | undefined
  let summary = ''
  if (typeof text !== 'string' || text.trim() === '') {
    return {
      summary: '',
      rows,
      gaps,
      problems: ['verify.md is missing'],
      outcome: 'FAIL',
      malformed: true,
    }
  }

  const expected = parseAcceptanceCriteria(typeof spec === 'string' ? spec : '').criteria.map(c => c.id)
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  const first = (lines[0] ?? '').trim()
  const firstMatch = VERDICT_LINE.exec(first)
  if (firstMatch) verdict = firstMatch[1] as VerifierFileVerdict
  else problems.push('line 1: missing or malformed VERDICT: PASS or VERDICT: FAIL')

  let inGaps = false
  let sawGaps = false
  let sawRow = false
  const seen = new Set<string>()
  for (let i = 1; i < lines.length; i++) {
    const lineNo = i + 1
    const raw = lines[i]!
    const line = raw.trim()
    if (!inGaps && /^## Gaps[ \t]*$/.test(line)) {
      if (sawGaps) problems.push(`line ${lineNo}: duplicate ## Gaps heading`)
      sawGaps = true
      inGaps = true
      continue
    }
    if (inGaps) {
      if (line !== '') gaps.push(line)
      continue
    }
    if (line === '') continue
    if (line.startsWith('AC-')) {
      sawRow = true
      const match = ROW_LINE.exec(line)
      if (!match) {
        problems.push(`line ${lineNo}: malformed AC row`)
        continue
      }
      const id = match[1]!
      const status = match[2] as VerifierStatus
      const evidence = (match[3] ?? '').trim()
      if (!evidence) {
        problems.push(`line ${lineNo}: empty evidence for ${id}`)
        continue
      }
      if (seen.has(id)) {
        problems.push(`line ${lineNo}: duplicate row for ${id}`)
        continue
      }
      seen.add(id)
      if (expected.length > 0 && !expected.includes(id)) {
        problems.push(`line ${lineNo}: unknown criterion id ${id}`)
      }
      rows.push({ id, status, evidence, line: lineNo })
      continue
    }
    if (!sawRow && summary === '') {
      summary = line
      continue
    }
    problems.push(`line ${lineNo}: unexpected text before ## Gaps`)
  }
  if (!sawGaps) problems.push('missing ## Gaps heading')

  // Missing and unknown AC ids are checked against the spec's criteria. A legacy spec requires no rows.
  for (const id of expected) {
    if (!seen.has(id)) problems.push(`missing row for ${id}`)
  }
  if (expected.length === 0) {
    for (const id of seen) problems.push(`unknown criterion id ${id}`)
  }

  const outcome = outcomeOf(verdict, rows, problems)
  return {
    ...(verdict !== undefined ? { verdict } : {}),
    summary,
    rows,
    gaps,
    problems,
    outcome,
    malformed: problems.length > 0,
  }
}

// The gate: PASS, FAIL or UNKNOWN over verify.md, SKIP for a round of an older job, and one retry for a missing or
// malformed file.
export function verifierGate(input: VerifyGateInput): VerifyGateResult {
  if (!input.expected) {
    const doc = typeof input.text === 'string' ? parseVerify(input.text, input.spec) : undefined
    return { outcome: 'SKIP', retry: false, ...(doc ? { doc } : {}), problems: [] }
  }
  const doc = parseVerify(input.text, input.spec)
  const attempt = typeof input.attempt === 'number' && Number.isInteger(input.attempt) && input.attempt >= 1 ? input.attempt : 1
  if (doc.malformed) return { outcome: 'FAIL', retry: attempt < 2, doc, problems: doc.problems }
  return { outcome: doc.outcome, retry: false, doc, problems: doc.problems }
}

// Convenience for callers that only need the outcome of one verify file: never throws.
export function verifyOutcome(text: string | undefined, spec: string): VerifierStatus {
  return parseVerify(text, spec).outcome
}
