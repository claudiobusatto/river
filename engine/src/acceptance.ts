// The opt-in acceptance contract shared by the bundled CLI and the job view. This module deliberately handles strings
// only: reading files, judging evidence and rendering it are responsibilities of their respective callers.

export interface AcceptanceCriterion {
  id: string
  outcome: string
  proof: string
}

export interface AcceptanceEvidence {
  id: string
  files: string
  evidence: string
}

export interface AcceptanceProblem {
  source: 'spec' | 'build'
  line: number
  id?: string
  message: string
}

export interface AcceptanceTraceRow extends AcceptanceCriterion {
  files?: string
  evidence?: string
}

export interface AcceptanceTrace {
  criteria: AcceptanceCriterion[]
  evidence: AcceptanceEvidence[]
  rows: AcceptanceTraceRow[]
  problems: AcceptanceProblem[]
}

interface LocatedCriterion extends AcceptanceCriterion {
  line: number
}

interface LocatedEvidence extends AcceptanceEvidence {
  line: number
}

interface ParsedCriteria {
  criteria: LocatedCriterion[]
  problems: AcceptanceProblem[]
}

interface ParsedEvidence {
  evidence: LocatedEvidence[]
  problems: AcceptanceProblem[]
}

interface SourceLine {
  line: number
  text: string
}

// Only an exact H2 opens the record. Deeper headings may add prose, while the next H1/H2 ends it.
function sectionLines(markdown: string, title: string): SourceLine[] {
  const lines = markdown.split(/\r?\n/)
  const start = lines.findIndex(line => new RegExp(`^##[ \\t]+${title}[ \\t]*$`).test(line))
  if (start < 0) return []
  const out: SourceLine[] = []
  for (let i = start + 1; i < lines.length; i++) {
    if (/^#{1,2}[ \t]+/.test(lines[i]!)) break
    out.push({ line: i + 1, text: lines[i]! })
  }
  return out
}

const attemptedId = (line: string) => /^\s*(AC-\d+)\b/i.exec(line)?.[1]
const isAttempt = (line: string) => /^\s*(?:[-*+][ \t]+)?AC-/i.test(line)

function readCriteria(spec: string): ParsedCriteria {
  const criteria: LocatedCriterion[] = []
  const problems: AcceptanceProblem[] = []
  const seen = new Set<string>()
  for (const { line, text } of sectionLines(spec, 'Acceptance criteria')) {
    const source = text.trim()
    if (!isAttempt(source)) continue
    const id = attemptedId(source)
    const match = /^AC-(\d+):[ \t]+(.*?)[ \t]+—[ \t]+Prove:[ \t]*(.*)$/.exec(source)
    const at = { source: 'spec' as const, line, ...(id ? { id } : {}) }
    if (!match) {
      problems.push({ ...at, message: 'malformed criterion syntax' })
      continue
    }
    const criterion: LocatedCriterion = {
      id: `AC-${match[1]}`,
      outcome: match[2]!.trim(),
      proof: match[3]!.trim(),
      line,
    }
    if (!criterion.outcome) problems.push({ ...at, id: criterion.id, message: 'empty outcome' })
    else if (!criterion.proof) problems.push({ ...at, id: criterion.id, message: 'empty proof' })
    else {
      if (seen.has(criterion.id)) problems.push({ ...at, id: criterion.id, message: 'duplicate criterion id' })
      seen.add(criterion.id)
      criteria.push(criterion)
    }
  }
  return { criteria, problems }
}

function readEvidence(build: string): ParsedEvidence {
  const evidence: LocatedEvidence[] = []
  const problems: AcceptanceProblem[] = []
  const seen = new Set<string>()
  for (const { line, text } of sectionLines(build, 'Acceptance evidence')) {
    const source = text.trim()
    if (!isAttempt(source)) continue
    const id = attemptedId(source)
    const match = /^AC-(\d+):[ \t]+Files:[ \t]*(.*?)[ \t]+—[ \t]+Evidence:[ \t]*(.*)$/.exec(source)
    const at = { source: 'build' as const, line, ...(id ? { id } : {}) }
    if (!match) {
      problems.push({ ...at, message: 'malformed evidence syntax' })
      continue
    }
    const row: LocatedEvidence = {
      id: `AC-${match[1]}`,
      files: match[2]!.trim(),
      evidence: match[3]!.trim(),
      line,
    }
    if (!row.files) problems.push({ ...at, id: row.id, message: 'empty files' })
    else if (!row.evidence) problems.push({ ...at, id: row.id, message: 'empty evidence' })
    else {
      if (seen.has(row.id)) problems.push({ ...at, id: row.id, message: 'duplicate evidence id' })
      seen.add(row.id)
      evidence.push(row)
    }
  }
  return { evidence, problems }
}

export function parseAcceptanceCriteria(spec: string): {
  criteria: AcceptanceCriterion[]
  problems: AcceptanceProblem[]
} {
  const { criteria, problems } = readCriteria(spec)
  return { criteria: criteria.map(({ id, outcome, proof }) => ({ id, outcome, proof })), problems }
}

export function parseAcceptanceEvidence(build: string): {
  evidence: AcceptanceEvidence[]
  problems: AcceptanceProblem[]
} {
  const { evidence, problems } = readEvidence(build)
  return { evidence: evidence.map(({ id, files, evidence }) => ({ id, files, evidence })), problems }
}

export function traceAcceptance(spec: string, build = ''): AcceptanceTrace {
  const parsedCriteria = readCriteria(spec)
  const parsedEvidence = readEvidence(build)
  const criteria = parsedCriteria.criteria.map(({ id, outcome, proof }) => ({ id, outcome, proof }))
  const evidence = parsedEvidence.evidence.map(({ id, files, evidence }) => ({ id, files, evidence }))
  const known = new Set(criteria.map(criterion => criterion.id))
  const firstEvidence = new Map<string, LocatedEvidence>()
  const problems = [...parsedCriteria.problems, ...parsedEvidence.problems]

  for (const row of parsedEvidence.evidence) {
    if (!firstEvidence.has(row.id)) firstEvidence.set(row.id, row)
    if (!known.has(row.id))
      problems.push({ source: 'build', line: row.line, id: row.id, message: 'evidence for unknown criterion' })
  }
  for (const criterion of parsedCriteria.criteria) {
    if (!firstEvidence.has(criterion.id))
      problems.push({
        source: 'spec',
        line: criterion.line,
        id: criterion.id,
        message: 'no complete evidence row',
      })
  }

  const rows = criteria.map(criterion => {
    const mapped = firstEvidence.get(criterion.id)
    return mapped ? { ...criterion, files: mapped.files, evidence: mapped.evidence } : criterion
  })
  // Source, then line, makes the CLI stable even though unknown and missing mappings are discovered after parsing.
  problems.sort(
    (a, b) => Number(a.source === 'build') - Number(b.source === 'build') || a.line - b.line,
  )
  return { criteria, evidence, rows, problems }
}

export function formatAcceptanceProblem(problem: AcceptanceProblem): string {
  const source = problem.source === 'spec' ? 'spec.md' : 'build.md'
  return `${source}:${problem.line}: ${problem.id ? `${problem.id}: ` : ''}${problem.message}`
}
