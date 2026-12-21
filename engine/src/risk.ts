// One job's risk level and the short reasons behind it, from the job's own facts: changed paths, diff size, tests,
// reworks, check fixes, check results, reviews, verifier/scenario failures, open findings and repo settings.
// Pure on purpose (no vscode, Node, fs, shell or YAML), so the extension, the skill's bundled script and the tests
// share one scorer. Unknown or missing data never lowers the risk.
import { CI, isProtectedPath } from './autonomy'
import { DEFAULT_PATHS, type FactoryPaths } from './layout'
import { matchGlob, parseScenarioReport } from './scenarios'
import { parseVerify } from './verify'

export type RiskLevel = 'low' | 'medium' | 'high'
export const RISK_LEVELS: readonly RiskLevel[] = ['low', 'medium', 'high']
export interface RiskResult {
  level: RiskLevel
  reasons: string[]
}

export const isRiskLevel = (v: unknown): v is RiskLevel => v === 'low' || v === 'medium' || v === 'high'

export const MAX_RISK_REASON = 200
export const MAX_RISK_REASONS = 20
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/

// Stored risk from job.json is untrusted text that reaches the webview. A valid level with an array of reasons is
// kept; each reason is trimmed, bounded, free of control characters and de-duplicated. Anything else drops the whole
// risk object, never throws.
export function normalizeRisk(raw: unknown): RiskResult | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const { level, reasons } = raw as { level?: unknown; reasons?: unknown }
  if (!isRiskLevel(level)) return undefined
  if (!Array.isArray(reasons)) return undefined
  const clean: string[] = []
  for (const value of reasons) {
    if (typeof value !== 'string') continue
    const text = value.trim()
    if (text === '' || text.length > MAX_RISK_REASON || CONTROL_CHARS.test(text)) continue
    if (!clean.includes(text)) clean.push(text)
    if (clean.length >= MAX_RISK_REASONS) break
  }
  return { level, reasons: clean }
}

export interface RiskCheck {
  command: string
  exitCode: number | null
}

export interface RiskOutcomeCounts {
  fail: number
  unknown: boolean
  // True when a selected verifier/scenario report was malformed and could not be read in full.
  unreadable?: boolean
}

export interface RiskFindings {
  blocker: number
  major: number
}

export interface RiskFacts {
  changedPaths?: readonly string[]
  linesChanged?: number
  testsChanged?: number
  reworks?: number
  checkFixes?: number
  checks?: readonly RiskCheck[]
  reviews?: readonly string[]
  verifier?: RiskOutcomeCounts
  scenarios?: RiskOutcomeCounts
  findings?: RiskFindings
  alwaysEscalate?: readonly string[]
  // Configured factory layout, so protected paths follow the repo's paths.
  layout?: FactoryPaths
}

const AUTH = /(^|[\/._-])(auth|oauth|login|passport|jwt|permissions?)([\/._-]|$)/i
const PAYMENTS = /(^|[\/._-])(payment|payments|billing|checkout|stripe|invoice)([\/._-]|$)/i
const MIGRATIONS = /(^|[\/._-])(migration|migrations|migrate)([\/._-]|$)/i
const SECRETS =
  /(^|[\/._-])(secrets?|credentials?)([\/._-]|$)|(^|\/)\.env(\.|$)|\.(pem|key|p12)$|(^|\/)id_(rsa|ed25519)/i
const DEPENDENCY =
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|requirements[^/]*\.txt|Pipfile(\.lock)?|poetry\.lock|go\.(mod|sum)|Cargo\.(toml|lock)|Gemfile(\.lock)?|\.npmrc)$/
const CONFIG =
  /(^|\/)(tsconfig[^/]*\.json|[^/]+\.config\.(js|cjs|mjs|ts)|\.eslintrc[^/]*|\.prettierrc[^/]*|esbuild\.mjs|\.vscodeignore|Dockerfile|docker-compose[^/]*)$|\.(ya?ml|toml|ini)$|(^|\/)\.claude\//

const isPackageJson = (path: string): boolean => /(^|\/)package\.json$/.test(path)

// The same config/dependency set decision.ts's blocksLowRisk names, so an old rule and the new table agree.
function isConfigOrDependency(path: string): boolean {
  return (
    isPackageJson(path) ||
    CI.test(path) ||
    SECRETS.test(path) ||
    AUTH.test(path) ||
    DEPENDENCY.test(path) ||
    CONFIG.test(path)
  )
}

export function isTestFile(path: string): boolean {
  const p = path.replace(/^\.\//, '')
  if (/(^|\/)(test|tests|__tests__|spec)\//.test(p)) return true
  const base = p.slice(p.lastIndexOf('/') + 1)
  return (
    /\.(test|spec)\.[^/]+$/.test(base) ||
    /_test\.go$/.test(base) ||
    /^test_.*\.py$/.test(base)
  )
}

function countOf(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined
}

function pathsOf(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined
  const out: string[] = []
  for (const p of v) {
    if (typeof p !== 'string') continue
    if (!out.includes(p)) out.push(p)
  }
  return out
}

function withMore(paths: readonly string[]): string {
  return `${paths[0]}${paths.length > 1 ? ` (+${paths.length - 1} more)` : ''}`
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

// The fixed table in spec 058: every triggered rule's reason, high rules first in table order, then medium rules,
// de-duplicated in first-seen order. The level is the highest triggered one; low only when every fact is known and
// no rule triggered.
export function scoreRisk(facts: RiskFacts): RiskResult {
  const high: string[] = []
  const medium: string[] = []
  const layout = facts.layout ?? DEFAULT_PATHS
  const paths = pathsOf(facts.changedPaths)
  const globs = Array.isArray(facts.alwaysEscalate)
    ? facts.alwaysEscalate.filter((g): g is string => typeof g === 'string')
    : undefined
  const linesChanged = countOf(facts.linesChanged)
  const testsChanged = countOf(facts.testsChanged)
  const reworks = countOf(facts.reworks)
  const checkFixes = countOf(facts.checkFixes)
  const checks = Array.isArray(facts.checks) ? facts.checks : undefined
  const reviews = Array.isArray(facts.reviews) ? facts.reviews : undefined
  const verifierFail = facts.verifier ? countOf(facts.verifier.fail) : undefined
  const scenarioFail = facts.scenarios ? countOf(facts.scenarios.fail) : undefined
  const blocker =
    facts.findings && typeof facts.findings === 'object' ? countOf(facts.findings.blocker) : undefined
  const major = facts.findings && typeof facts.findings === 'object' ? countOf(facts.findings.major) : undefined

  // ---------- high rules, in table order ----------
  if (paths && globs) {
    const matched = paths.filter((p) => globs.some((g) => matchGlob(g, p)))
    if (matched.length > 0) high.push(`matches alwaysEscalate: ${withMore(matched)}`)
  }
  if (paths) {
    const categories: { kind: string; test: (p: string) => boolean }[] = [
      { kind: 'auth', test: (p) => AUTH.test(p) },
      { kind: 'payments', test: (p) => PAYMENTS.test(p) },
      { kind: 'migrations', test: (p) => MIGRATIONS.test(p) },
      { kind: 'secrets', test: (p) => SECRETS.test(p) },
      { kind: 'CI', test: (p) => CI.test(p) },
      { kind: 'package.json', test: (p) => isPackageJson(p) },
      { kind: 'protected', test: (p) => !CI.test(p) && isProtectedPath(p, layout) },
    ]
    for (const category of categories) {
      const matched = paths.filter(category.test)
      if (matched.length > 0) high.push(`sensitive path (${category.kind}): ${withMore(matched)}`)
    }
  }
  if (checks) {
    for (const c of checks) {
      if (!c || typeof c !== 'object') continue
      const command = typeof c.command === 'string' ? c.command : ''
      if (c.exitCode === null) high.push(`check not run: ${command}`)
      else if (c.exitCode !== 0) high.push(`check failed: ${command}`)
    }
  }
  if (blocker !== undefined && blocker >= 1)
    high.push(plural(blocker, 'open blocker finding', 'open blocker findings'))
  if (reworks !== undefined && reworks >= 2) high.push(`${reworks} rework rounds`)
  if (checkFixes !== undefined && checkFixes >= 2) high.push(`${checkFixes} check fix attempts`)
  if (verifierFail !== undefined && verifierFail >= 2) high.push(`${verifierFail} verifier failures`)
  if (scenarioFail !== undefined && scenarioFail >= 2) high.push(`${scenarioFail} scenario failures`)
  if (linesChanged !== undefined && linesChanged > 500) high.push(`${linesChanged} lines changed`)

  // ---------- medium rules, in table order ----------
  if (linesChanged !== undefined && linesChanged > 150 && linesChanged <= 500)
    medium.push(`${linesChanged} lines changed`)
  if (reworks === 1) medium.push('1 rework round')
  if (checkFixes === 1) medium.push('1 check fix attempt')
  if (verifierFail === 1) medium.push('1 verifier failure')
  if (scenarioFail === 1) medium.push('1 scenario failure')
  if (major !== undefined && major >= 1) medium.push(plural(major, 'open major finding', 'open major findings'))
  if (testsChanged !== undefined && testsChanged >= 1)
    medium.push(plural(testsChanged, 'test file changed', 'test files changed'))
  if (paths && paths.some(isConfigOrDependency)) medium.push('touches config or dependency files')
  if (reviews && reviews.some((v) => String(v).trim().toUpperCase() !== 'PASS'))
    medium.push('not every reviewer approves')
  if (facts.verifier && verifierFail !== undefined && facts.verifier.unknown) medium.push('verifier result unknown')
  if (facts.scenarios && scenarioFail !== undefined && facts.scenarios.unknown) medium.push('scenario result unknown')

  // ---------- unknown or missing facts, never lowering the risk ----------
  if (!paths) medium.push('unknown: changed files')
  if (linesChanged === undefined) medium.push('unknown: change size')
  if (testsChanged === undefined) medium.push('unknown: tests')
  if (reworks === undefined) medium.push('unknown: rework rounds')
  if (checkFixes === undefined) medium.push('unknown: check fix attempts')
  if (!checks) medium.push('unknown: checks')
  if (!reviews) medium.push('unknown: reviews')
  if (!facts.verifier || verifierFail === undefined) medium.push('unknown: verifier result')
  if (!facts.scenarios || scenarioFail === undefined) medium.push('unknown: scenario results')
  else if (facts.scenarios.unreadable) medium.push('unknown: scenario results')
  if (blocker === undefined || major === undefined) medium.push('unknown: findings')
  if (globs === undefined) medium.push('unknown: alwaysEscalate')

  const reasons: string[] = []
  for (const r of [...high, ...medium]) if (!reasons.includes(r)) reasons.push(r)
  const level: RiskLevel = high.length > 0 ? 'high' : medium.length > 0 ? 'medium' : 'low'
  return { level, reasons }
}

// ---------- facts from an already-parsed job snapshot ----------

export interface RiskFileChange {
  path: string
  added: number | null
  removed: number | null
}

export interface RiskRoundSnapshot {
  n: number
  verify?: string
  scenarios?: string
}

export interface RiskJobFields {
  round?: number
  history?: readonly { round?: number; verify?: string }[] | undefined
  verify?: string | undefined
  reviews?: Readonly<Record<string, string>> | undefined
  checks?: readonly RiskCheck[] | undefined
  checkFixes?: number | undefined
  satisfaction?: { passed?: number; total?: number } | undefined
}

export interface RiskJobSnapshot {
  job?: RiskJobFields | undefined
  rounds?: readonly RiskRoundSnapshot[] | undefined
  spec?: string | undefined
  // Tracked findings with dismissals already applied, or undefined when they could not be read.
  findings?: readonly { severity?: string; state?: string }[] | undefined
  changedFiles?: readonly RiskFileChange[] | undefined
  alwaysEscalate?: readonly string[] | undefined
  layout?: FactoryPaths | undefined
  // The approver's `risk:` and `risk reasons:` from decision.md, when there is one. A higher approver level wins,
  // never a lower one.
  approverRisk?: string | undefined
  approverReasons?: readonly string[] | undefined
}

function verifyOutcomeText(text: string, spec: string | undefined): 'PASS' | 'FAIL' | 'UNKNOWN' {
  if (spec !== undefined) return parseVerify(text, spec).outcome
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  const verdict = /^VERDICT: (PASS|FAIL)$/.exec((lines[0] ?? '').trim())?.[1]
  if (!verdict) return 'FAIL'
  const statuses: string[] = []
  for (const line of lines.slice(1)) {
    const m = /^AC-\d+: (PASS|FAIL|UNKNOWN) —(?: .+)?$/.exec(line.trim())
    if (m) statuses.push(m[1]!)
  }
  if (verdict === 'FAIL' || statuses.includes('FAIL')) return 'FAIL'
  if (statuses.includes('UNKNOWN')) return 'UNKNOWN'
  return 'PASS'
}

function reworksOf(job: RiskJobFields | undefined): number | undefined {
  if (!job) return undefined
  const history = Array.isArray(job.history) ? job.history : undefined
  const round = typeof job.round === 'number' && Number.isFinite(job.round) ? job.round : undefined
  if (history === undefined) return round !== undefined && round > 1 ? undefined : 0
  if (history.length === 0 && round !== undefined && round > 1) return undefined
  return history.length
}

function reviewsOf(job: RiskJobFields | undefined): string[] | undefined {
  if (!job || !job.reviews || typeof job.reviews !== 'object' || Array.isArray(job.reviews)) return undefined
  const values = Object.values(job.reviews)
  if (values.length === 0) return undefined
  return values.map((v) => (typeof v === 'string' ? v : String(v ?? '')))
}

function verifierOf(job: RiskJobFields | undefined, rounds: readonly RiskRoundSnapshot[], spec: string | undefined) {
  const outcomes = new Map<string, 'PASS' | 'FAIL' | 'UNKNOWN'>()
  const valid = (v: unknown): v is 'PASS' | 'FAIL' | 'UNKNOWN' => v === 'PASS' || v === 'FAIL' || v === 'UNKNOWN'
  const key = (n: unknown, fallback: string) => (typeof n === 'number' && Number.isInteger(n) ? `r${n}` : fallback)
  if (job) {
    const history = Array.isArray(job.history) ? job.history : []
    history.forEach((h, i) => {
      if (h && valid(h.verify)) outcomes.set(key(h.round, `h${i}`), h.verify)
    })
    if (valid(job.verify)) outcomes.set(key(job.round, 'current'), job.verify)
  }
  rounds.forEach((r, i) => {
    if (typeof r?.verify === 'string') outcomes.set(key(r.n, `doc${i}`), verifyOutcomeText(r.verify, spec))
  })
  if (outcomes.size === 0) return undefined
  const values = [...outcomes.values()]
  return { fail: values.filter((v) => v === 'FAIL').length, unknown: values.includes('UNKNOWN') }
}

function scenariosOf(job: RiskJobFields | undefined, rounds: readonly RiskRoundSnapshot[]) {
  let docs = 0
  let fail = 0
  let unknown = false
  let unreadable = false
  for (const r of rounds) {
    if (typeof r?.scenarios !== 'string') continue
    docs++
    const report = parseScenarioReport(r.scenarios)
    for (const row of report.rows) {
      if (row.status === 'FAIL') fail++
      if (row.status === 'UNKNOWN') unknown = true
    }
    if (report.malformed) unreadable = true
  }
  const selected = docs > 0 || job?.satisfaction !== undefined
  if (!selected) return { fail: 0, unknown: false }
  if (docs === 0) return undefined
  return { fail, unknown, ...(unreadable ? { unreadable } : {}) }
}

function findingsOf(findings: RiskJobSnapshot['findings']): RiskFindings | undefined {
  if (!Array.isArray(findings)) return undefined
  let blocker = 0
  let major = 0
  for (const f of findings) {
    if (!f || typeof f !== 'object') continue
    if (f.state === 'resolved' || f.state === 'dismissed') continue
    if (f.severity === 'blocker') blocker++
    else if (f.severity === 'major') major++
  }
  return { blocker, major }
}

// Pure facts builder shared by the extension fallback and the bundled `risk` command: omit an input (leave it
// undefined) when it could not be read and it becomes an unknown fact; pass empty arrays/zeros when a job genuinely
// has none.
export function riskFactsFromSnapshot(s: RiskJobSnapshot): RiskFacts {
  const job = s.job
  const rounds = Array.isArray(s.rounds) ? s.rounds : []
  const files = Array.isArray(s.changedFiles)
    ? s.changedFiles.filter(
        (f): f is RiskFileChange => Boolean(f) && typeof f === 'object' && typeof f.path === 'string',
      )
    : undefined
  const paths = files ? files.map((f) => f.path) : undefined
  const lines = files
    ? files.reduce(
        (sum, f) => sum + (typeof f.added === 'number' && Number.isFinite(f.added) ? f.added : 0) +
          (typeof f.removed === 'number' && Number.isFinite(f.removed) ? f.removed : 0),
        0,
      )
    : undefined
  const tests = paths ? paths.filter(isTestFile).length : undefined
  const checks = job && Array.isArray(job.checks) ? job.checks : undefined
  const alwaysEscalate = Array.isArray(s.alwaysEscalate)
    ? s.alwaysEscalate.filter((g): g is string => typeof g === 'string')
    : undefined
  return {
    changedPaths: paths,
    linesChanged: lines,
    testsChanged: tests,
    reworks: reworksOf(job),
    checkFixes: job ? job.checkFixes : undefined,
    checks,
    reviews: reviewsOf(job),
    verifier: verifierOf(job, rounds, s.spec),
    scenarios: scenariosOf(job, rounds),
    findings: findingsOf(s.findings),
    alwaysEscalate,
    ...(s.layout ? { layout: s.layout } : {}),
  }
}

// Parses `git diff --numstat` lines as the bundled `risk` command reads them on stdin. `-` counts are binary (0
// lines, but the path still counts for sensitive rules). Empty or malformed input is undefined (unknown change facts),
// never an empty known diff.
export function parseNumstatInput(text: string): RiskFileChange[] | undefined {
  if (typeof text !== 'string' || text.trim() === '') return undefined
  const out: RiskFileChange[] = []
  for (const raw of text.split(/\r?\n/)) {
    if (raw.trim() === '') continue
    const parts = raw.split('\t')
    if (parts.length !== 3) return undefined
    const [addedText, removedText, path] = parts
    if (!path || path === '') return undefined
    const count = (value: string | undefined): number | null | undefined => {
      if (value === '-') return null
      if (value === undefined || !/^\d+$/.test(value)) return undefined
      return Number(value)
    }
    const added = count(addedText)
    const removed = count(removedText)
    if (added === undefined || removed === undefined) return undefined
    out.push({ path, added, removed })
  }
  return out.length > 0 ? out : undefined
}

export function riskFromSnapshot(s: RiskJobSnapshot): RiskResult {
  return scoreRisk(riskFactsFromSnapshot(s))
}

// The approver's level cap, matching the approver prompts: level 1 approves no risk, level 2 only low, levels 3-5
// low or medium, and high is never approved.
export function maxRiskForLevel(level: number): 'none' | RiskLevel {
  if (level === 1) return 'none'
  if (level === 2) return 'low'
  return 'medium'
}

export function approverMayApprove(level: number, risk: RiskLevel): boolean {
  if (risk === 'high') return false
  const max = maxRiskForLevel(level)
  if (max === 'none') return false
  return RISK_LEVELS.indexOf(risk) <= RISK_LEVELS.indexOf(max)
}

// Stored risk wins when it is valid; a missing or malformed stored risk is computed from the job snapshot and never
// defaults to low. An approver-raised risk in decision.md (the approver may raise risk with evidence, never lower
// it) wins when it is higher, so the pill, the palette and Metrics all read one resolved level.
export function resolveRisk(stored: unknown, s: RiskJobSnapshot): RiskResult {
  const base = normalizeRisk(stored) ?? riskFromSnapshot(s)
  const raised = isRiskLevel(s.approverRisk) ? s.approverRisk : undefined
  if (!raised || RISK_LEVELS.indexOf(raised) <= RISK_LEVELS.indexOf(base.level)) return base
  const reasons = [...base.reasons]
  const cleaned = normalizeRisk({
    level: raised,
    reasons: Array.isArray(s.approverReasons) ? s.approverReasons : [],
  })
  const added = cleaned?.reasons ?? []
  for (const r of added) if (!reasons.includes(r)) reasons.push(r)
  if (added.length === 0) {
    const fallback = `approver risk: ${raised}`
    if (!reasons.includes(fallback)) reasons.push(fallback)
  }
  return { level: raised, reasons }
}
