// Behavior scenarios: factory/scenarios/<slug>.md files, their selection by changed paths, and the parser and gate of
// the verifier's round-<N>/scenarios.md report. Pure on purpose (no vscode, Node or DOM), so the skill, the CLI, the
// tab and the tests share the same rules on untrusted repo and job text.
import { isValidGlob } from './autonomy'

// A scenario filename (without .md) and the path it lives at, repo-relative as git prints it.
export const SCENARIO_SLUG = /^[a-z0-9][a-z0-9-]{0,59}$/
export const SCENARIO_DIR = 'factory/scenarios'

export type ScenarioStatus = 'PASS' | 'FAIL' | 'UNKNOWN'
export type ScenarioGateOutcome = ScenarioStatus | 'SKIP'

export interface ScenarioProblem {
  // 1-based line in the scenario file, or 0 for the slug.
  line: number
  message: string
}

export interface Scenario {
  slug: string
  title: string
  // Repo-relative path globs; empty means always relevant.
  when: string[]
  steps: string[]
  expected: string[]
  path: string
}

export interface ScenarioFileProblem {
  path: string
  line: number
  message: string
}

export interface SelectResult {
  selected: Scenario[]
  problems: ScenarioFileProblem[]
}

export interface ScenarioRow {
  slug: string
  status: ScenarioStatus
  evidence: string
  line: number
}

export interface ScenarioSatisfaction {
  passed: number
  total: number
}

export interface ScenarioReport {
  // Counted from the rows: only PASS rows count in passed, never UNKNOWN. total is the selected count when the
  // caller names it, else the number of rows in the file.
  satisfaction: ScenarioSatisfaction
  rows: ScenarioRow[]
  // Structural problems, safe to show: they never quote the file's text.
  problems: string[]
  outcome: ScenarioStatus
  // True when the file is missing or has at least one structural problem.
  malformed: boolean
}

export interface ScenarioGateInput {
  // The text of round-<N>/scenarios.md, undefined when the file is missing.
  text: string | undefined
  // Slugs of the selected scenarios; empty when the repo has no scenario file that matched the changed paths.
  selected: readonly string[]
  // 1 for the first verifier attempt, 2 after the single retry. Defaults to 1.
  attempt?: number
}

export interface ScenarioGateResult {
  outcome: ScenarioGateOutcome
  // True only on the first attempt of a missing or malformed file: request one retry.
  retry: boolean
  satisfaction: ScenarioSatisfaction
  doc?: ScenarioReport
  problems: string[]
}

export function scenarioPath(slug: string, dir: string = SCENARIO_DIR): string {
  return `${dir}/${slug}.md`
}

const FRONTMATTER_KEY = /^([A-Za-z][A-Za-z0-9_-]*):(.*)$/
const STEP_LINE = /^(\d+)\.(?:\s+(.*))?$/
const EXPECTED_LINE = /^Expected:(.*)$/

// Parses one scenario file. Never throws; a bad slug is line 0 and every other problem carries its 1-based line.
export function parseScenario(
  slug: string,
  text: string,
  dir: string = SCENARIO_DIR,
): { scenario?: Scenario; problems: ScenarioProblem[] } {
  const problems: ScenarioProblem[] = []
  if (typeof slug !== 'string' || !SCENARIO_SLUG.test(slug))
    problems.push({ line: 0, message: 'slug must match [a-z0-9][a-z0-9-]{0,59}' })

  const lines = (typeof text === 'string' ? text : '').replace(/^\uFEFF/, '').split(/\r?\n/)
  if ((lines[0] ?? '').trim() !== '---') {
    problems.push({ line: 1, message: 'missing frontmatter: the first line must be ---' })
    return { problems }
  }
  let close = -1
  for (let i = 1; i < lines.length; i++) {
    if ((lines[i] ?? '').trim() === '---') {
      close = i
      break
    }
  }
  if (close < 0) {
    problems.push({ line: 1, message: 'unclosed frontmatter: missing closing ---' })
    return { problems }
  }

  let titleSeen = false
  let title = ''
  let whenSeen = false
  let whenLine = 1
  let when: string[] = []
  let block: 'title' | 'when' | undefined
  for (let i = 1; i < close; i++) {
    const lineNo = i + 1
    const line = (lines[i] ?? '').trim()
    if (line === '') continue
    if (line.startsWith('-')) {
      if (block !== 'when') {
        problems.push({ line: lineNo, message: 'unexpected frontmatter line' })
        continue
      }
      const glob = line.slice(1).trim()
      if (!isValidGlob(glob)) {
        problems.push({ line: lineNo, message: 'invalid glob in when' })
        continue
      }
      when.push(glob)
      continue
    }
    const m = FRONTMATTER_KEY.exec(line)
    if (!m) {
      problems.push({ line: lineNo, message: 'unexpected frontmatter line' })
      continue
    }
    const key = m[1]!
    const rest = (m[2] ?? '').trim()
    if (key === 'title') {
      block = 'title'
      if (titleSeen) {
        problems.push({ line: lineNo, message: 'duplicate key title' })
        continue
      }
      titleSeen = true
      if (rest === '') {
        problems.push({ line: lineNo, message: 'title must be non-empty' })
        continue
      }
      title = rest
    } else if (key === 'when') {
      block = 'when'
      if (whenSeen) {
        problems.push({ line: lineNo, message: 'duplicate key when' })
        continue
      }
      whenSeen = true
      whenLine = lineNo
      if (rest !== '') problems.push({ line: lineNo, message: 'when must be a block list of globs' })
    } else {
      block = undefined
      problems.push({ line: lineNo, message: 'unknown frontmatter key' })
    }
  }
  if (!titleSeen) problems.push({ line: 1, message: 'missing title' })
  if (whenSeen && when.length === 0) problems.push({ line: whenLine, message: 'when must list at least one glob' })

  const steps: string[] = []
  const expected: string[] = []
  let nextStep = 1
  for (let i = close + 1; i < lines.length; i++) {
    const lineNo = i + 1
    const line = (lines[i] ?? '').trim()
    if (line === '') continue
    const step = STEP_LINE.exec(line)
    if (step) {
      const n = Number(step[1])
      const body = (step[2] ?? '').trim()
      if (body === '') {
        problems.push({ line: lineNo, message: 'step has no text' })
        continue
      }
      if (n !== nextStep) problems.push({ line: lineNo, message: `steps must be numbered in order, starting at 1` })
      nextStep = Math.max(nextStep, n + 1)
      steps.push(body)
      continue
    }
    const outcome = EXPECTED_LINE.exec(line)
    if (outcome) {
      const body = (outcome[1] ?? '').trim()
      if (body === '') problems.push({ line: lineNo, message: 'Expected line has no text' })
      else expected.push(body)
      continue
    }
    problems.push({ line: lineNo, message: 'unexpected line' })
  }
  if (steps.length === 0) problems.push({ line: 1, message: 'a scenario needs at least one numbered step' })
  if (expected.length === 0) problems.push({ line: 1, message: 'a scenario needs at least one Expected: outcome' })

  if (problems.length > 0) return { problems }
  return { scenario: { slug, title, when, steps, expected, path: scenarioPath(slug, dir) }, problems }
}

// A segment of a glob: `*` and `?` never cross a `/`. Linear DP rather than a regex, so untrusted `when:` globs with
// many `*` cannot trigger catastrophic backtracking.
function segmentMatches(pattern: string, segment: string): boolean {
  let prev = new Array<boolean>(segment.length + 1).fill(false)
  prev[0] = true
  for (const ch of pattern) {
    const cur = new Array<boolean>(segment.length + 1).fill(false)
    if (ch === '*') {
      cur[0] = prev[0]!
      for (let j = 1; j <= segment.length; j++) cur[j] = prev[j]! || cur[j - 1]!
    } else if (ch === '?') {
      for (let j = 1; j <= segment.length; j++) cur[j] = prev[j - 1]!
    } else {
      for (let j = 1; j <= segment.length; j++) cur[j] = prev[j - 1]! && segment[j - 1] === ch
    }
    prev = cur
  }
  return prev[segment.length] === true
}

// The skill's alwaysEscalate glob syntax: `*` and `?` within one path segment, `**` across any number of segments
// including zero, and a pattern ending in `/` matching everything under that folder.
export function matchGlob(pattern: string, path: string): boolean {
  if (typeof pattern !== 'string' || typeof path !== 'string') return false
  const p = pattern.trim()
  if (p === '') return false
  const pat = (p.endsWith('/') ? `${p}**` : p).split('/')
  const segs = path.replace(/^\.\//, '').split('/')
  const memo = new Map<string, boolean>()
  const go = (i: number, j: number): boolean => {
    const key = `${i},${j}`
    const hit = memo.get(key)
    if (hit !== undefined) return hit
    let result: boolean
    if (i === pat.length) result = j === segs.length
    else if (pat[i] === '**') result = go(i + 1, j) || (j < segs.length && go(i, j + 1))
    else result = j < segs.length && segmentMatches(pat[i]!, segs[j]!) && go(i + 1, j + 1)
    memo.set(key, result)
    return result
  }
  return go(0, 0)
}

// Selects the valid scenarios relevant to the changed repo-relative paths: no `when` means always relevant, else any
// changed path must match any of its globs. Invalid files are reported and never selected. Never throws.
export function selectScenarios(
  files: readonly { slug: string; text: string }[] | undefined,
  changedPaths: readonly string[] | undefined,
  dir: string = SCENARIO_DIR,
): SelectResult {
  const selected: Scenario[] = []
  const problems: ScenarioFileProblem[] = []
  const list = Array.isArray(files) ? files : []
  const changed = (Array.isArray(changedPaths) ? changedPaths : []).filter((p): p is string => typeof p === 'string')
  for (const file of list) {
    if (!file || typeof file !== 'object') continue
    const slug = typeof file.slug === 'string' ? file.slug : ''
    const parsed = parseScenario(slug, typeof file.text === 'string' ? file.text : '', dir)
    if (parsed.problems.length > 0 || !parsed.scenario) {
      for (const problem of parsed.problems)
        problems.push({ path: scenarioPath(slug, dir), line: problem.line, message: problem.message })
      continue
    }
    const scenario = parsed.scenario
    if (scenario.when.length === 0 || scenario.when.some((g) => changed.some((c) => matchGlob(g, c))))
      selected.push(scenario)
  }
  selected.sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
  problems.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line))
  return { selected, problems }
}

const SATISFACTION_LINE = /^SATISFACTION: (\d+)\/(\d+)$/
const REPORT_ROW = /^([a-z0-9][a-z0-9-]{0,59}): (PASS|FAIL|UNKNOWN) —(?: (.*))?$/

// Parses round-<N>/scenarios.md. When selectedSlugs is given, checks the total, missing rows and unknown rows against
// it; omitted (for display) it checks the satisfaction line against the rows it found. Never throws and never echoes
// text from the file in its problems.
export function parseScenarioReport(text: string | undefined, selectedSlugs?: readonly string[]): ScenarioReport {
  const expected =
    selectedSlugs === undefined
      ? undefined
      : Array.isArray(selectedSlugs)
        ? selectedSlugs.filter((s): s is string => typeof s === 'string')
        : []
  if (typeof text !== 'string' || text.trim() === '') {
    return {
      satisfaction: { passed: 0, total: expected ? expected.length : 0 },
      rows: [],
      problems: ['scenarios.md is missing'],
      outcome: 'FAIL',
      malformed: true,
    }
  }
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  const problems: string[] = []
  const rows: ScenarioRow[] = []
  const first = (lines[0] ?? '').trim()
  const match = SATISFACTION_LINE.exec(first)
  let parsed: ScenarioSatisfaction | undefined
  if (match) parsed = { passed: Number(match[1]), total: Number(match[2]) }
  else problems.push('line 1: missing or malformed SATISFACTION: <passed>/<total>')

  const seen = new Set<string>()
  const allowed = expected ? new Set(expected) : undefined
  for (let i = 1; i < lines.length; i++) {
    const lineNo = i + 1
    const line = (lines[i] ?? '').trim()
    if (line === '') continue
    const row = REPORT_ROW.exec(line)
    if (!row) {
      problems.push(`line ${lineNo}: malformed scenario row`)
      continue
    }
    const slug = row[1]!
    const status = row[2] as ScenarioStatus
    const evidence = (row[3] ?? '').trim()
    if (!evidence) {
      problems.push(`line ${lineNo}: empty evidence`)
      continue
    }
    if (allowed && !allowed.has(slug)) {
      problems.push(`line ${lineNo}: unknown scenario slug`)
      continue
    }
    if (seen.has(slug)) {
      problems.push(`line ${lineNo}: duplicate scenario row`)
      continue
    }
    seen.add(slug)
    rows.push({ slug, status, evidence, line: lineNo })
  }
  if (expected) {
    for (const slug of expected) {
      if (!seen.has(slug)) problems.push(`missing row for ${slug}`)
    }
  }
  if (parsed) {
    const total = expected ? expected.length : rows.length
    if (parsed.total !== total) problems.push('line 1: total must equal the selected scenario count')
    const passRows = rows.filter((r) => r.status === 'PASS').length
    if (parsed.passed !== passRows) problems.push('line 1: passed must equal the number of PASS rows')
  }
  const satisfaction: ScenarioSatisfaction = {
    passed: rows.filter((r) => r.status === 'PASS').length,
    total: expected ? expected.length : rows.length,
  }
  const outcome: ScenarioStatus =
    problems.length > 0 || rows.some((r) => r.status === 'FAIL')
      ? 'FAIL'
      : rows.some((r) => r.status === 'UNKNOWN')
        ? 'UNKNOWN'
        : 'PASS'
  return { satisfaction, rows, problems, outcome, malformed: problems.length > 0 }
}

// The gate over round-<N>/scenarios.md: SKIP when no scenario is selected, FAIL on a missing or malformed file
// (retried once, then final) or when any row is FAIL, UNKNOWN when any row is UNKNOWN and no FAIL, else PASS.
export function scenarioGate(input: ScenarioGateInput): ScenarioGateResult {
  const selected = Array.isArray(input?.selected)
    ? input.selected.filter((s): s is string => typeof s === 'string')
    : []
  if (selected.length === 0)
    return { outcome: 'SKIP', retry: false, satisfaction: { passed: 0, total: 0 }, problems: [] }
  const doc = parseScenarioReport(input?.text, selected)
  const attempt =
    typeof input?.attempt === 'number' && Number.isInteger(input.attempt) && input.attempt >= 1 ? input.attempt : 1
  if (doc.malformed)
    return { outcome: 'FAIL', retry: attempt < 2, satisfaction: doc.satisfaction, doc, problems: doc.problems }
  return { outcome: doc.outcome, retry: false, satisfaction: doc.satisfaction, doc, problems: doc.problems }
}
