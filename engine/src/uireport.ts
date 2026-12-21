// Objective UI evidence: the per-round shots/report.json the ui-reviewer's checks write (console errors, an axe-core
// accessibility scan and a before/after pixel diff), its validation, the gate on new serious issues, the
// `## Allowed UI exceptions` waivers in spec.md, and the plain-text lines both the job tab and the skill's script show.
// Pure on purpose: no vscode, no node module, no DOM, and it never throws on untrusted report text.

export const A11Y_IMPACTS = ['minor', 'moderate', 'serious', 'critical'] as const
export type A11yImpact = (typeof A11Y_IMPACTS)[number]

export interface A11yIssue {
  rule: string
  impact: A11yImpact
  selector: string
}

export interface UiScan {
  consoleErrors: string[]
  a11y: A11yIssue[]
}

// One screen as validated and derived from the report. consoleErrors and seriousA11y are the counts of the after scan
// (or of the before scan for a screen that exists on main only); newConsoleErrors and newSeriousA11y compare after to
// before and are zero without an after scan.
export interface UiScreen {
  slug: string
  url?: string
  consoleErrors: number
  seriousA11y: number
  newConsoleErrors: number
  newSeriousA11y: number
  diffPercent?: number
  hasAfter: boolean
}

export type GateOutcome = 'skip' | 'pass' | 'changes' | 'not_taken'

export interface UiGate {
  outcome: GateOutcome
  changes: string[]
}

export interface UiReportParse {
  screens: UiScreen[]
  problems: string[]
  notTaken?: string
  gate: UiGate
}

export type UiChecksStatus =
  | { status: 'taken' }
  | { status: 'none'; reason: string }
  | { status: 'not taken'; reason: string }

// Same slug rule as shot files, so a report can only name a screen that can have an image.
const SLUG = /^[a-z0-9][a-z0-9-]{0,59}$/
export function isUiSlug(value: unknown): value is string {
  return typeof value === 'string' && SLUG.test(value)
}

// Bounds keep a hostile or broken report small: the report is untrusted job text.
export const MAX_UI_TEXT = 2000
export const MAX_UI_A11Y_TEXT = 1000
const MAX_TEXT = MAX_UI_TEXT
const MAX_A11Y_TEXT = MAX_UI_A11Y_TEXT
const MAX_LIST = 200
const MAX_A11Y = 500
const MAX_SCREENS = 200

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

const nonEmptyString = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.trim() !== '' && v.length <= max

const isImpact = (v: unknown): v is A11yImpact => typeof v === 'string' && (A11Y_IMPACTS as readonly string[]).includes(v)

interface RawScreen {
  slug: string
  url?: string
  before?: UiScan
  after?: UiScan
  diffPercent?: number
}

function badScan(v: unknown, path: string, problems: string[]): UiScan | undefined {
  if (!isObject(v)) {
    problems.push(`${path} must be an object`)
    return undefined
  }
  let ok = true
  const consoleErrors: string[] = []
  const rawErrors = v.consoleErrors
  if (!Array.isArray(rawErrors) || rawErrors.length > MAX_LIST) {
    problems.push(`${path}.consoleErrors must be an array of strings`)
    ok = false
  } else {
    rawErrors.forEach((entry, i) => {
      if (!nonEmptyString(entry, MAX_TEXT)) {
        problems.push(`${path}.consoleErrors[${i}] must be a non-empty string`)
        ok = false
      } else consoleErrors.push(entry)
    })
  }
  const a11y: A11yIssue[] = []
  const rawA11y = v.a11y
  if (!Array.isArray(rawA11y) || rawA11y.length > MAX_A11Y) {
    problems.push(`${path}.a11y must be an array`)
    ok = false
  } else {
    rawA11y.forEach((entry, i) => {
      const at = `${path}.a11y[${i}]`
      if (!isObject(entry)) {
        problems.push(`${at} must be an object`)
        ok = false
        return
      }
      let entryOk = true
      if (!nonEmptyString(entry.rule, MAX_A11Y_TEXT)) {
        problems.push(`${at}.rule is invalid`)
        entryOk = false
      }
      if (!isImpact(entry.impact)) {
        problems.push(`${at}.impact is invalid`)
        entryOk = false
      }
      if (!nonEmptyString(entry.selector, MAX_A11Y_TEXT)) {
        problems.push(`${at}.selector is invalid`)
        entryOk = false
      }
      if (!entryOk) {
        ok = false
        return
      }
      a11y.push({ rule: entry.rule as string, impact: entry.impact as A11yImpact, selector: entry.selector as string })
    })
  }
  return ok ? { consoleErrors, a11y } : undefined
}

function badScreen(v: unknown, index: number, problems: string[]): RawScreen | undefined {
  const at = `screens[${index}]`
  if (!isObject(v)) {
    problems.push(`${at} must be an object`)
    return undefined
  }
  let ok = true
  if (!isUiSlug(v.slug)) {
    problems.push(`${at}.slug is invalid`)
    ok = false
  }
  let url: string | undefined
  if (v.url !== undefined) {
    if (!nonEmptyString(v.url, MAX_TEXT)) {
      problems.push(`${at}.url is invalid`)
      ok = false
    } else url = v.url
  }
  let before: UiScan | undefined
  if (v.before !== undefined) {
    before = badScan(v.before, `${at}.before`, problems)
    if (!before) ok = false
  }
  let after: UiScan | undefined
  if (v.after !== undefined) {
    after = badScan(v.after, `${at}.after`, problems)
    if (!after) ok = false
  }
  if (v.before === undefined && v.after === undefined) {
    problems.push(`${at} must have before or after`)
    ok = false
  }
  let diffPercent: number | undefined
  if (v.diffPercent === undefined) {
    if (before && after) {
      problems.push(`${at}.diffPercent is required when before and after are present`)
      ok = false
    }
  } else if (typeof v.diffPercent !== 'number' || !Number.isFinite(v.diffPercent) || v.diffPercent < 0 || v.diffPercent > 100) {
    problems.push(`${at}.diffPercent must be a number from 0 to 100`)
    ok = false
  } else diffPercent = v.diffPercent
  if (!ok) return undefined
  return {
    slug: v.slug as string,
    ...(url !== undefined ? { url } : {}),
    ...(before ? { before } : {}),
    ...(after ? { after } : {}),
    ...(diffPercent !== undefined ? { diffPercent } : {}),
  }
}

const unique = (values: readonly string[]): string[] => [...new Set(values)]

const issueKey = (issue: A11yIssue): string => `${issue.rule}\u0000${issue.impact}\u0000${issue.selector}`

function seriousOf(scan: UiScan): A11yIssue[] {
  return scan.a11y.filter((issue) => issue.impact === 'serious' || issue.impact === 'critical')
}

function derive(raw: RawScreen): { screen: UiScreen; newErrors: string[]; newA11y: A11yIssue[] } {
  const before = raw.before
  const after = raw.after
  const beforeErrors = new Set(before?.consoleErrors ?? [])
  const newErrors = after ? unique(after.consoleErrors.filter((text) => !beforeErrors.has(text))) : []
  const beforeKeys = new Set((before?.a11y ?? []).map(issueKey))
  const newA11y = after ? unique(after.a11y.map(issueKey)).map((key) => after.a11y.find((i) => issueKey(i) === key)!)
    .filter((issue) => (issue.impact === 'serious' || issue.impact === 'critical') && !beforeKeys.has(issueKey(issue)))
    : []
  const side = after ?? before
  const screen: UiScreen = {
    slug: raw.slug,
    ...(raw.url !== undefined ? { url: raw.url } : {}),
    consoleErrors: side ? side.consoleErrors.length : 0,
    seriousA11y: side ? seriousOf(side).length : 0,
    newConsoleErrors: newErrors.length,
    newSeriousA11y: newA11y.length,
    ...(raw.diffPercent !== undefined ? { diffPercent: raw.diffPercent } : {}),
    hasAfter: after !== undefined,
  }
  return { screen, newErrors, newA11y }
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// The first H2 section titled exactly `Allowed UI exceptions`, up to the next H2 or EOF. Blank lines are ignored and
// list bullets stripped; CRLF works. Every remaining line is one exception.
export function parseAllowedUiExceptions(spec: string | undefined): string[] {
  if (typeof spec !== 'string') return []
  const lines = spec.split(/\r?\n/)
  const start = lines.findIndex((line) => {
    const m = /^##\s+(.*)$/.exec(line)
    return m !== null && m[1].trim() === 'Allowed UI exceptions'
  })
  if (start < 0) return []
  const out: string[] = []
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##(?:\s|$)/.test(lines[i])) break
    const text = lines[i].trim().replace(/^[-*+]\s+/, '').trim()
    if (text !== '') out.push(text)
  }
  return out
}

const slugToken = (slug: string): RegExp => new RegExp(`(?<![a-z0-9-])${escapeRegExp(slug)}(?![a-z0-9-])`)
const ruleToken = (rule: string): RegExp => new RegExp(`(?<![A-Za-z0-9_-])${escapeRegExp(rule)}(?![A-Za-z0-9_-])`)

// Waives a console error when an exception line names the screen slug as a whole token and contains the exact trimmed
// error text as a literal substring. Case-sensitive.
export function consoleErrorWaived(slug: string, error: string, exceptions: readonly string[]): boolean {
  const text = error.trim()
  if (!text) return false
  const slugRe = slugToken(slug)
  return exceptions.some((line) => slugRe.test(line) && line.includes(text))
}

// Waives an a11y violation when an exception line names the screen slug and rule id as whole tokens and contains the
// exact selector as a literal substring. Case-sensitive.
export function a11yWaived(slug: string, issue: A11yIssue, exceptions: readonly string[]): boolean {
  const slugRe = slugToken(slug)
  const ruleRe = ruleToken(issue.rule)
  return exceptions.some((line) => slugRe.test(line) && ruleRe.test(line) && line.includes(issue.selector))
}

const emptyParse = (problems: string[], outcome: GateOutcome, notTaken?: string): UiReportParse => ({
  screens: [],
  problems,
  ...(notTaken !== undefined ? { notTaken } : {}),
  gate: { outcome, changes: [] },
})

/** Parse, validate and gate a report round. Never throws; structural problems never echo untrusted report text. */
export function parseUiReport(
  text: string | undefined,
  shots: readonly string[],
  spec: string | undefined,
): UiReportParse {
  const shotSlugs = unique(shots.filter(isUiSlug)).sort()
  if (shotSlugs.length === 0) return emptyParse([], 'skip')
  if (typeof text !== 'string' || text.trim() === '') {
    return emptyParse(['report.json is missing'], 'not_taken', 'report.json is missing')
  }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    const problem = 'report.json is not valid JSON'
    return emptyParse([problem], 'not_taken', problem)
  }
  const problems: string[] = []
  const raw: RawScreen[] = []
  if (!isObject(value)) {
    problems.push('report must be an object')
  } else {
    if (value.version !== 1) problems.push('version must be 1')
    if (!Array.isArray(value.screens) || value.screens.length > MAX_SCREENS) {
      problems.push('screens must be an array')
    } else {
      const seen = new Set<string>()
      value.screens.forEach((entry, index) => {
        const screen = badScreen(entry, index, problems)
        if (!screen) return
        if (seen.has(screen.slug)) {
          problems.push(`screens[${index}].slug is duplicated`)
          return
        }
        seen.add(screen.slug)
        raw.push(screen)
      })
    }
  }

  const derived = raw.map(derive)
  const screens = derived.map((d) => d.screen).sort((a, b) => (a.slug < b.slug ? -1 : 1))

  if (problems.length > 0) {
    return { screens, problems, notTaken: problems[0], gate: { outcome: 'not_taken', changes: [] } }
  }

  // Partial screens: every shot needs a report entry and every report entry needs a screenshot.
  const reportSlugs = new Set(raw.map((s) => s.slug))
  const shotSet = new Set(shotSlugs)
  const partial: string[] = []
  for (const slug of shotSlugs) if (!reportSlugs.has(slug)) partial.push(`no report entry for ${slug}`)
  for (const slug of [...reportSlugs].sort()) if (!shotSet.has(slug)) partial.push(`no screenshots for ${slug}`)
  if (partial.length > 0) {
    return {
      screens,
      problems: partial,
      notTaken: partial[0],
      gate: { outcome: 'not_taken', changes: [] },
    }
  }

  const exceptions = parseAllowedUiExceptions(spec)
  const ordered = raw
    .map((r, i) => ({ raw: r, ...derived[i] }))
    .sort((a, b) => (a.raw.slug < b.raw.slug ? -1 : 1))
  const reasons: string[] = []
  for (const { raw: r, newErrors, newA11y } of ordered) {
    const consoleCount = newErrors.filter((text) => !consoleErrorWaived(r.slug, text, exceptions)).length
    const a11yCount = newA11y.filter((issue) => !a11yWaived(r.slug, issue, exceptions)).length
    if (consoleCount > 0) {
      reasons.push(`${r.slug}: ${consoleCount} new console ${consoleCount === 1 ? 'error' : 'errors'}`)
    }
    if (a11yCount > 0) {
      reasons.push(
        `${r.slug}: ${a11yCount} new serious or critical a11y ${a11yCount === 1 ? 'violation' : 'violations'}`,
      )
    }
  }
  return {
    screens,
    problems: [],
    gate: { outcome: reasons.length > 0 ? 'changes' : 'pass', changes: reasons },
  }
}

/** The status in the first non-empty line of a review's `## UI checks` section, or undefined for any other text. */
export function uiChecksStatus(sectionBody: string | undefined): UiChecksStatus | undefined {
  const line = (sectionBody ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l !== '')
  if (line === 'taken') return { status: 'taken' }
  const m = /^(none|not taken):\s*(\S.*)$/.exec(line ?? '')
  return m ? { status: m[1] as 'none' | 'not taken', reason: m[2] } : undefined
}

/**
 * The reason to show when checks were not taken. A `not taken: <reason>` line in the review wins over the parser's
 * reason; otherwise the parser's reason is used. Undefined when the report was fine and the review says taken or none.
 */
export function uiNotTakenReason(
  parsed: Pick<UiReportParse, 'notTaken'>,
  status: UiChecksStatus | undefined,
): string | undefined {
  if (status?.status === 'not taken') return status.reason
  return parsed.notTaken
}

/** A diff percentage: one decimal at most, `0%` for zero, `–` when absent. */
export function formatDiffPercent(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return '–'
  const rounded = Math.round(value * 10) / 10
  return `${rounded === 0 ? 0 : rounded}%`
}

/** Plain-text evidence line(s) for one screen on the decision tab; the HTML layer escapes them. */
export function screenLines(screen: UiScreen): string[] {
  if (screen.hasAfter) {
    return [
      `Console errors: ${screen.consoleErrors} · Serious or critical a11y: ${screen.seriousA11y} · Visual diff: ${formatDiffPercent(screen.diffPercent)}`,
    ]
  }
  return [`On main only · Console errors: ${screen.consoleErrors} · Serious or critical a11y: ${screen.seriousA11y}`]
}

export function notTakenLine(reason: string): string {
  return `UI checks not taken: ${reason}`
}

export function changesLine(reasons: readonly string[]): string {
  return `ui CHANGES: ${reasons.join('; ')}`
}
