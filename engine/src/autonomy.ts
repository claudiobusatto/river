// How much the factory may merge on its own, per repo: `autonomy` and `alwaysEscalate` in factory/settings.json.
// The approver and the orchestrator apply these rules from their markdown prompts; this module holds the values the
// extension validates, shows in the Models form and writes, so it stays free of `vscode` and is tested directly.
import { DEFAULT_PATHS, intakesDir, type FactoryPaths } from './layout'

// CI config, repo-relative as git prints it. src/decision.ts re-exports it for `riskFloor` (a CI change is high
// risk); it is defined here because the webview imports this module and must not pull in decision.ts's node:fs.
export const CI =
  /(^|\/)(\.github\/workflows\/|\.gitlab-ci\.yml$|\.circleci\/|azure-pipelines|Jenkinsfile$|\.buildkite\/)/

export const AUTONOMY_LEVELS = [1, 2, 3, 4, 5] as const
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number]

// Level 3 is the approver's rules from before autonomy existed, so a repo without the key behaves as it did.
export const DEFAULT_AUTONOMY: AutonomyLevel = 3

export function isAutonomy(v: unknown): v is AutonomyLevel {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 5
}

// One line per level for the form. The approver prompt's table says the same in more detail; a text test keeps them
// in step.
export const AUTONOMY_TEXT: Record<AutonomyLevel, string> = {
  1: 'A person approves every job.',
  2: 'Only a low-risk job merges on its own.',
  3: "Today's rules (default).",
  4: "Today's rules, and the constitution's Escalate when list does not stop a low-risk job.",
  5: 'A low-risk job merges with no person.',
}

const CI_DESCRIPTION =
  'CI config (.github/workflows/, .gitlab-ci.yml, .circleci/, azure-pipelines*, Jenkinsfile, .buildkite/)'

// Paths that hold the factory's own rules, for the configured layout. A job that changes them always escalates, at
// every level, so agents can never change their own rules in the same job. Display strings: the form and the prompts
// list them as written here.
export function protectedPaths(paths: FactoryPaths = DEFAULT_PATHS): string[] {
  return [
    '.claude/',
    '.opencode/',
    paths.settings,
    paths.constitution,
    paths.learnings,
    paths.factoryYaml,
    `${paths.workers}/`,
    `${paths.stages}/`,
    `${paths.scenarios}/`,
    `${intakesDir(paths)}/`,
    `${paths.scorers}/`,
    CI_DESCRIPTION,
  ]
}

export const PROTECTED_PATHS = protectedPaths() as readonly string[]

// For repo-relative paths as `git diff --name-only` prints them.
export function isProtectedPath(path: string, paths: FactoryPaths = DEFAULT_PATHS): boolean {
  const p = path.replace(/^\.\//, '')
  if (p.startsWith('.claude/') || p.startsWith('.opencode/')) return true
  if (p === paths.settings || p === paths.constitution || p === paths.learnings) return true
  if (p === paths.factoryYaml) return true
  // Without the slash too: git prints a folder that became a symlink as a file.
  for (const folder of [paths.workers, paths.stages, intakesDir(paths), paths.scenarios, paths.scorers])
    if (p === folder || p.startsWith(`${folder}/`)) return true
  return CI.test(p)
}

// The rule names the approver may write on its `rule:` line.
export const AUTONOMY_RULES = [
  'level-1',
  'low-risk-only',
  'todays-rules',
  'escalate-when-waived',
  'low-risk-merges',
  'protected-path',
  'always-escalate',
  'high-risk',
] as const
export type AutonomyRule = (typeof AUTONOMY_RULES)[number]

export const MAX_GLOB_LENGTH = 200
export const MAX_GLOBS = 50

// Only a shape check: the extension never matches globs, the approver and the orchestrator do. An absolute path or a
// `..` segment could never match a repo-relative path, so it would be a rule that silently does nothing.
export function isValidGlob(s: unknown): s is string {
  if (typeof s !== 'string') return false
  const t = s.trim()
  if (t === '' || t.length > MAX_GLOB_LENGTH) return false
  if (/[\r\n]/.test(t)) return false
  if (t.startsWith('/')) return false
  return !t.split('/').includes('..')
}

// The Models form's textarea, one glob per line. Blank lines are ignored; `bad` holds the 1-based line numbers of
// lines that are not valid globs, so the form can name them.
export function parseGlobLines(text: string): { globs: string[]; bad: number[]; tooMany: boolean } {
  const globs: string[] = []
  const bad: number[] = []
  text.split(/\r?\n/).forEach((line, i) => {
    const t = line.trim()
    if (t === '') return
    if (!isValidGlob(t)) bad.push(i + 1)
    else if (!globs.includes(t)) globs.push(t)
  })
  return { globs, bad, tooMany: globs.length > MAX_GLOBS }
}

// The form's message for parseGlobLines' result, or undefined when the list can be saved.
export function globLinesError(r: { bad: number[]; tooMany: boolean }): string | undefined {
  const hint = `Use a repo-relative path such as src/auth/** or migrations/: no leading /, no .., at most ${MAX_GLOB_LENGTH} characters.`
  if (r.bad.length === 1) return `Line ${r.bad[0]} is not a valid path glob. ${hint}`
  if (r.bad.length > 1) return `Lines ${r.bad.join(', ')} are not valid path globs. ${hint}`
  if (r.tooMany) return `At most ${MAX_GLOBS} globs.`
  return undefined
}
