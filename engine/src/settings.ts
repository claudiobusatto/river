// Project settings that can live in the repo (factory/settings.json, or factory/factory.yaml through factoryfile.ts) and
// be overridden by VSCode settings.
// This is the only place with the validation and precedence rules, so it stays free of `vscode` and is tested directly.

import {
  DEFAULT_AUTONOMY as DEFAULT_AUTONOMY_LEVEL,
  MAX_GLOBS,
  isAutonomy,
  isValidGlob,
  type AutonomyLevel,
} from './autonomy'
import { isAutopilotKey, levelOf } from './autopilot'
import type { Harness } from './harness'
import { checkIsolation, type ContainerSettings, type Isolation } from './isolation'
import { isValidLogin } from './approvers'

export const REPO_SETTINGS_FILE = 'factory/settings.json'

// Where a save of the Models form or the Autopilot popover goes, for the repo settings file in use. With a factory.yaml
// the role models live in the worker files.
export function savedIn(file: string): string {
  if (file === REPO_SETTINGS_FILE || file.endsWith('/settings.json') || file === 'settings.json') return file
  if (file.endsWith('/factory.yaml') || file === 'factory.yaml') {
    const base = file.slice(0, -'factory.yaml'.length)
    return `${file} and ${base}workers/`
  }
  return `${file} and factory/workers/`
}

// `local` merges an approved job into the base branch; `pr` pushes its branch and opens a GitHub pull request.
export type MergeMode = 'local' | 'pr'

export function isMergeMode(v: unknown): v is MergeMode {
  return v === 'local' || v === 'pr'
}

export interface FactorySettings {
  // Which CLI headless runs use: Claude Code (the default) or OpenCode.
  harness: Harness
  baseBranch: string
  merge: MergeMode
  preview: { command: string; setup: string; port: number; path: string }
  // How many /factory runs the tab keeps going at once. 1 is the one-at-a-time behaviour from before.
  maxParallel: number
  // How many whole minutes a `claude -p` run may wait in the background. 0 means no limit.
  backgroundWaitMin: number
  // Spending caps, from the repo file only. Absent means no cap.
  budget?: Budget
  // The GitHub issue label the extension imports and comments on. Repo file only; DEFAULT_ISSUE_LABEL fills a gap.
  issueLabel?: string
  // GitHub logins that may approve from the extension. Repo file only; empty means no restriction.
  approvers?: string[]
  // Slack alert when a job newly enters needs-human. Repo file only; the webhook URL stays in the named env var.
  notify?: NotifySettings
}

export interface NotifySettings {
  slackWebhookEnv: string
}

// The fallback when the repo settings file leaves issueLabel out.
export const DEFAULT_ISSUE_LABEL = 'factory'

// What the tab-started runs may cost, at API prices: per job (stops rework) and per local day (stops every new run).
export interface Budget {
  perJobUsd?: number
  perDayUsd?: number
}

export type PartialSettings = {
  harness?: Harness
  baseBranch?: string
  merge?: MergeMode
  preview?: Partial<FactorySettings['preview']>
  maxParallel?: number
  backgroundWaitMin?: number
  // The model per factory role. Only the repo file sets it; there is no VSCode setting per role.
  models?: Partial<Record<string, string>>
  // Roles the orchestrator runs as a shell command (another coding agent CLI) instead of a Claude subagent.
  agents?: Partial<Record<string, ExternalAgent>>
  // Only the repo file sets it, like models: there is no VSCode setting.
  budget?: Budget
  // How much the factory may merge on its own, and paths that always escalate. Repo file only: the approver reads
  // them from the base checkout, and a VSCode setting would not reach it.
  autonomy?: AutonomyLevel
  alwaysEscalate?: string[]
  // Where a job's commands run. Repo file only: the skill reads both keys from the base checkout.
  isolation?: Isolation
  container?: ContainerSettings
  // The GitHub issue label to import. Repo file only: there is no VSCode setting and it is never passed to a shell.
  issueLabel?: string
  // Who may approve from the extension and where the Slack alert goes. Repo file only.
  approvers?: string[]
  notify?: NotifySettings
}

// Must match the `default` values in package.json `contributes.configuration` (a test compares them).
export const DEFAULT_SETTINGS: FactorySettings = {
  harness: 'claude',
  baseBranch: 'main',
  merge: 'local',
  preview: { command: 'bun run start', setup: '', port: 3100, path: '/' },
  maxParallel: 1,
  backgroundWaitMin: 120,
}

// Above 4 parallel sessions the lock and the subscription's rate limits make extra runs mostly wait.
export const MAX_PARALLEL = 4

export function isMaxParallel(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MAX_PARALLEL
}

// Whole minutes, 0 for no limit.
export function isBackgroundWaitMin(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0
}

export function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

// One thing that is wrong in a settings file: the key path (empty for the whole file) and what is wrong with it. Apart,
// because src/factoryfile.ts looks up the line of the path. No message holds the value someone typed.
export interface SettingsProblem {
  path: string
  message: string
}

export function problemText(p: SettingsProblem): string {
  return p.path === '' ? p.message : `${p.path} ${p.message}`
}

export function parseRepoSettings(text: string): { settings: PartialSettings; problems: string[] } {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch (e) {
    return { settings: {}, problems: [`not valid JSON (${e instanceof Error ? e.message : String(e)})`] }
  }
  if (!isObject(data)) return { settings: {}, problems: ['the top level must be a JSON object'] }
  const { settings, problems } = parseSettingsData(data)
  return { settings, problems: problems.map(problemText) }
}

// The rules of every settings key, over parsed data: factory/settings.json and factory/factory.yaml share them.
// A bad field is skipped with a problem, so one typo does not throw away the rest of the file.
export function parseSettingsData(data: Record<string, unknown>): {
  settings: PartialSettings
  problems: SettingsProblem[]
} {
  const settings: PartialSettings = {}
  const problems: SettingsProblem[] = []
  const problem = (path: string, message: string) => problems.push({ path, message })
  const nonEmpty = (v: unknown) => typeof v === 'string' && v.trim() !== ''

  if ('harness' in data) {
    const h = typeof data.harness === 'string' ? data.harness.trim() : undefined
    if (h === 'claude' || h === 'opencode') settings.harness = h
    else problem('harness', 'must be "claude" or "opencode"')
  }

  if ('baseBranch' in data) {
    if (nonEmpty(data.baseBranch)) settings.baseBranch = (data.baseBranch as string).trim()
    else problem('baseBranch', 'must be a non-empty string')
  }

  if ('merge' in data) {
    const m = typeof data.merge === 'string' ? data.merge.trim() : undefined
    if (isMergeMode(m)) settings.merge = m
    else problem('merge', 'must be "local" or "pr"')
  }

  if ('maxParallel' in data) {
    if (isMaxParallel(data.maxParallel)) settings.maxParallel = data.maxParallel
    else problem('maxParallel', `must be an integer from 1 to ${MAX_PARALLEL}`)
  }

  if ('backgroundWaitMin' in data) {
    if (isBackgroundWaitMin(data.backgroundWaitMin)) settings.backgroundWaitMin = data.backgroundWaitMin
    else problem('backgroundWaitMin', 'must be a non-negative integer')
  }

  if ('preview' in data) {
    const p = data.preview
    if (!isObject(p)) {
      problem('preview', 'must be an object')
    } else {
      const preview: NonNullable<PartialSettings['preview']> = {}
      if ('command' in p) {
        if (nonEmpty(p.command)) preview.command = (p.command as string).trim()
        else problem('preview.command', 'must be a non-empty string')
      }
      if ('setup' in p) {
        if (typeof p.setup === 'string') preview.setup = p.setup.trim()
        else problem('preview.setup', 'must be a string')
      }
      if ('path' in p) {
        if (typeof p.path === 'string') preview.path = p.path.trim()
        else problem('preview.path', 'must be a string')
      }
      if ('port' in p) {
        // Validated here because the port goes into the preview URL and the PORT env of a shell.
        if (typeof p.port === 'number' && Number.isInteger(p.port) && p.port >= 1 && p.port <= 65535)
          preview.port = p.port
        else problem('preview.port', 'must be an integer from 1 to 65535')
      }
      if (Object.keys(preview).length > 0) settings.preview = preview
    }
  }

  if ('models' in data) {
    const models = parseModels(data.models, problems)
    if (models) settings.models = models
  }

  if ('agents' in data) {
    const agents = parseAgents(data.agents, problems)
    if (agents) settings.agents = agents
  }

  if ('budget' in data) {
    const budget = parseBudget(data.budget, problems)
    if (budget) settings.budget = budget
  }

  if ('autonomy' in data) {
    if (isAutonomy(data.autonomy)) settings.autonomy = data.autonomy
    else problem('autonomy', AUTONOMY_RULE)
  }

  if ('alwaysEscalate' in data) {
    const globs = parseAlwaysEscalate(data.alwaysEscalate, problems)
    if (globs) settings.alwaysEscalate = globs
  }

  if ('issueLabel' in data) {
    const v = typeof data.issueLabel === 'string' ? data.issueLabel.trim() : ''
    // The label reaches `gh issue list --label <value>` as an argument, so it must not look like a flag.
    if (v !== '' && !v.startsWith('-')) settings.issueLabel = v
    else problem('issueLabel', 'must be a non-empty label name that does not start with "-"')
  }

  const { isolation, container, problems: isolationProblems } = checkIsolation(data)
  if (isolation) settings.isolation = isolation
  if (container) settings.container = container
  problems.push(...isolationProblems)

  if ('approvers' in data) {
    const approvers = parseApprovers(data.approvers, problems)
    if (approvers) settings.approvers = approvers
  }

  if ('notify' in data) {
    const notify = parseNotify(data.notify, problems)
    if (notify) settings.notify = notify
  }

  return { settings, problems }
}

// GitHub logins, trimmed, with one leading `@` stripped, deduplicated case-insensitively (first spelling wins). Bad
// entries are skipped with a problem naming their index, never the typed value. An empty list means no restriction.
function parseApprovers(a: unknown, problems: SettingsProblem[]): string[] | undefined {
  if (!Array.isArray(a)) {
    problems.push({ path: 'approvers', message: 'must be an array of GitHub logins' })
    return undefined
  }
  const logins: string[] = []
  const seen = new Set<string>()
  a.forEach((entry, i) => {
    const raw = typeof entry === 'string' ? entry.trim() : undefined
    const login = raw !== undefined && raw.startsWith('@') ? raw.slice(1) : raw
    if (!isValidLogin(login)) {
      problems.push({ path: `approvers[${i}]`, message: 'is not a GitHub login' })
      return
    }
    const key = login.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    logins.push(login)
  })
  return logins.length > 0 ? logins : undefined
}

// Only an object with a valid environment variable name in slackWebhookEnv. Unknown nested keys are ignored like budget.
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

function parseNotify(n: unknown, problems: SettingsProblem[]): NotifySettings | undefined {
  if (!isObject(n)) {
    problems.push({ path: 'notify', message: 'must be an object' })
    return undefined
  }
  const name = 'slackWebhookEnv' in n ? n.slackWebhookEnv : undefined
  if (typeof name !== 'string' || !ENV_NAME.test(name)) {
    problems.push({ path: 'notify.slackWebhookEnv', message: 'must be an environment variable name' })
    return undefined
  }
  return { slackWebhookEnv: name }
}

// The value a person set in any scope, in VSCode's own precedence. `get()` cannot tell this apart from the default.
export function explicitValue<T>(
  inspected: { globalValue?: T; workspaceValue?: T; workspaceFolderValue?: T } | undefined,
): T | undefined {
  if (!inspected) return undefined
  return inspected.workspaceFolderValue ?? inspected.workspaceValue ?? inspected.globalValue
}

// Field by field: the VSCode setting a person set, then the repo file, then the default.
export function resolveSettings(repo: PartialSettings, user: PartialSettings): FactorySettings {
  const d = DEFAULT_SETTINGS.preview
  const r = repo.preview ?? {}
  const u = user.preview ?? {}
  return {
    harness: user.harness ?? repo.harness ?? DEFAULT_SETTINGS.harness,
    baseBranch: user.baseBranch ?? repo.baseBranch ?? DEFAULT_SETTINGS.baseBranch,
    merge: user.merge ?? repo.merge ?? DEFAULT_SETTINGS.merge,
    preview: {
      command: u.command ?? r.command ?? d.command,
      setup: u.setup ?? r.setup ?? d.setup,
      port: u.port ?? r.port ?? d.port,
      path: u.path ?? r.path ?? d.path,
    },
    maxParallel: user.maxParallel ?? repo.maxParallel ?? DEFAULT_SETTINGS.maxParallel,
    backgroundWaitMin: user.backgroundWaitMin ?? repo.backgroundWaitMin ?? DEFAULT_SETTINGS.backgroundWaitMin,
    ...(repo.budget ? { budget: repo.budget } : {}),
    ...(repo.issueLabel !== undefined ? { issueLabel: repo.issueLabel } : {}),
    ...(repo.approvers ? { approvers: repo.approvers } : {}),
    ...(repo.notify ? { notify: repo.notify } : {}),
  }
}

const isPositive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0

// A bad cap is skipped with a problem and the other one is kept, like every other field.
function parseBudget(b: unknown, problems: SettingsProblem[]): Budget | undefined {
  if (!isObject(b)) {
    problems.push({ path: 'budget', message: 'must be an object' })
    return undefined
  }
  const budget: Budget = {}
  if ('perJobUsd' in b) {
    if (isPositive(b.perJobUsd)) budget.perJobUsd = b.perJobUsd
    else problems.push({ path: 'budget.perJobUsd', message: 'must be a positive number' })
  }
  if ('perDayUsd' in b) {
    if (isPositive(b.perDayUsd)) budget.perDayUsd = b.perDayUsd
    else problems.push({ path: 'budget.perDayUsd', message: 'must be a positive number' })
  }
  return Object.keys(budget).length > 0 ? budget : undefined
}

// A ref name with nothing a shell or git could read as an option or syntax. Only such a base branch reaches the run.
const SAFE_REF = /^[A-Za-z0-9._/-]+$/

export function isSafeRef(ref: string): boolean {
  if (!SAFE_REF.test(ref) || ref.startsWith('-')) return false
  if (ref.startsWith('/') || ref.endsWith('/') || ref.includes('//') || ref.includes('..')) return false
  if (ref.endsWith('.lock') || ref.includes('.lock/') || ref.includes('@{')) return false
  return ref.split('/').every((p) => p !== '' && !p.startsWith('.') && !p.endsWith('.'))
}

// The environment the extension adds to the `/factory` runs it starts, because the skill inside `claude -p` cannot
// read VSCode settings. A run started by hand sees only the repo settings file.
export function runEnv(settings: FactorySettings): Record<string, string> {
  const env: Record<string, string> = { FACTORY_MERGE: settings.merge === 'pr' ? 'pr' : 'local' }
  const base = settings.baseBranch
  if (isSafeRef(base)) env.FACTORY_BASE_BRANCH = base
  return env
}

// The extra variables of a run the tab starts: FACTORY_STARTED_BY tells the skill's audit trail who started it. Kept out
// of runEnv, because Join session uses that too and a joined session is a person in a terminal.
export function tabRunEnv(extra: Record<string, string> = {}): Record<string, string> {
  return { ...extra, FACTORY_STARTED_BY: 'tab' }
}

// The wording of Approve in each merge mode, shared by the tab, the modal and the command palette.
export function approveText(mode: MergeMode): { button: string; verb: string; toast: string } {
  if (mode === 'pr') return { button: 'Approve and open PR', verb: 'Opens a pull request for', toast: 'Opening PR for' }
  return { button: 'Approve and merge', verb: 'Merges', toast: 'Merged' }
}

// The factory's agent roles, one per `.claude/agents/<role>.md`, in the order the Models form lists them.
export const ROLES = [
  'planner',
  'triager',
  'spec-writer',
  'builder',
  'estimator',
  'security-reviewer',
  'ux-reviewer',
  'ui-reviewer',
  'code-reviewer',
  'verifier',
  'approver',
  'retro',
  'scorer',
] as const
export type Role = (typeof ROLES)[number]

export const MODEL_ALIASES = ['opus', 'sonnet', 'haiku', 'fable'] as const

export function isRole(v: unknown): v is Role {
  return typeof v === 'string' && (ROLES as readonly string[]).includes(v)
}

// Strict on purpose: the value goes to the Agent tool, so a typo such as `opsu` is caught here instead of in a run.
const MODEL_ID = /^claude-[a-z0-9][a-z0-9.@_-]*$/
export function isValidModel(v: unknown): boolean {
  if (typeof v !== 'string') return false
  const s = v.trim()
  if ((MODEL_ALIASES as readonly string[]).includes(s)) return true
  return s.length <= 100 && MODEL_ID.test(s)
}

export const MODEL_PROBLEM = 'must be opus, sonnet, haiku, fable or a full model id such as claude-…'

// OpenCode's --model takes provider/model, optionally with a #variant. Claude aliases such as `opus` are not models here.
export const OPENCODE_MODEL = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._#-]*$/
export const OPENCODE_DEEPSEEK_MODEL = 'opencode-go/deepseek-v4.1-flash'
export const OPENCODE_KIMI_MODEL = 'opencode-go/kimi-k3.1-pro'

export function isOpencodeModel(model: string | undefined): boolean {
  return typeof model === 'string' && OPENCODE_MODEL.test(model)
}

// The orchestrator accepts the CLI default and the selected harness's own model forms. Role models stay Claude-only.
export function isOrchestratorModel(harness: Harness, value: unknown): value is string {
  if (typeof value !== 'string') return false
  const model = value.trim()
  if (model === '') return true
  return harness === 'claude' ? isValidModel(model) : isOpencodeModel(model)
}

// The built-in orchestrator choices, plus the current custom or incompatible value so a render never hides it.
export function orchestratorModelChoices(harness: Harness, current: string): { value: string; label: string }[] {
  const choices: { value: string; label: string }[] = [{ value: '', label: 'CLI default' }]
  if (harness === 'claude') {
    for (const value of MODEL_ALIASES) choices.push({ value, label: value })
  } else {
    choices.push({
      value: OPENCODE_DEEPSEEK_MODEL,
      label: `DeepSeek V4.1 Flash (${OPENCODE_DEEPSEEK_MODEL})`,
    })
    choices.push({
      value: OPENCODE_KIMI_MODEL,
      label: `Kimi K3.1 Pro (${OPENCODE_KIMI_MODEL})`,
    })
  }
  const value = current.trim()
  if (value && !choices.some(choice => choice.value === value)) {
    const valid = isOrchestratorModel(harness, value)
    const harnessName = harness === 'claude' ? 'Claude Code' : 'OpenCode'
    choices.push({ value, label: valid ? value : `${value} (not valid for ${harnessName})` })
  }
  return choices
}

// A failed VS Code update needs both its cause and a way forward; bound arbitrary errors before showing them in the page.
export function runSettingsSaveError(setting: 'harness' | 'model', error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  const flattened = raw.replace(/\s+/g, ' ').trim() || 'Unknown error'
  const reason = flattened.length > 160 ? `${flattened.slice(0, 159).trimEnd()}…` : flattened
  const label = setting === 'harness' ? 'harness' : 'orchestrator model'
  const punctuation = /[.!?…]$/.test(reason) ? '' : '.'
  return `Factory could not save the ${label} to VS Code settings: ${reason}${punctuation} Check the project VS Code settings file and its permissions, then retry; or edit factory.${setting} in native VS Code Settings.`
}

// Problems for unknown keys name the key only: the value is whatever someone typed and is not echoed back.
function parseModels(m: unknown, problems: SettingsProblem[]): PartialSettings['models'] {
  if (!isObject(m)) {
    problems.push({ path: 'models', message: 'must be an object' })
    return undefined
  }
  const models: Partial<Record<Role, string>> = {}
  for (const [key, value] of Object.entries(m)) {
    if (!isRole(key))
      problems.push({ path: `models.${key}`, message: `is not a factory role (roles: ${ROLES.join(', ')})` })
    else if (!isValidModel(value)) problems.push({ path: `models.${key}`, message: MODEL_PROBLEM })
    else models[key] = (value as string).trim()
  }
  return Object.keys(models).length > 0 ? models : undefined
}

// The `model:` line of an agent file's leading `---` frontmatter, which Claude Code uses when no model is passed.
export function agentFileModel(text: string | undefined): string | undefined {
  if (!text) return undefined
  const lines = text.replace(/^﻿/, '').split(/\r?\n/)
  if (lines[0]?.trim() !== '---') return undefined
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]
    if (line.trim() === '---') return undefined
    const m = /^model:\s*(.*)$/.exec(line)
    if (m) {
      const v = m[1]
        .trim()
        .replace(/^(['"])(.*)\1$/, '$2')
        .trim()
      return v || undefined
    }
  }
  return undefined
}

// `defaults` is `defaults.model` of factory.yaml: the model of every worker without one of its own.
export type RoleModelSource = 'repo' | 'defaults' | 'agent' | 'none'
export interface RoleModel {
  // The worker's name: a role of the factory, or a reviewer that the repo added.
  role: string
  // A worker that the factory does not have: it has no agent file, so its empty choice is the session's model.
  custom?: true
  model: string
  source: RoleModelSource
  agentModel?: string
  defaultModel?: string
}

// The role's own model in the repo settings wins; then the factory's default; then the agent file; otherwise the agent
// inherits the session's model.
export function resolveRoleModels(
  repo: PartialSettings['models'],
  agentModels: Partial<Record<string, string>>,
  defaultModel?: string,
  workers: readonly string[] = ROLES,
): RoleModel[] {
  // Own values only: a worker may be called `constructor`.
  const own = <T>(map: Partial<Record<string, T>> | undefined, key: string): T | undefined =>
    map !== undefined && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined
  return workers.map(role => {
    const agentModel = own(agentModels, role)
    const custom = isRole(role) ? {} : { custom: true as const }
    const base = {
      ...custom,
      ...(agentModel !== undefined ? { agentModel } : {}),
      ...(defaultModel !== undefined ? { defaultModel } : {}),
    }
    const r = own(repo, role)
    if (r !== undefined) return { role, model: r, source: 'repo' as const, ...base }
    if (defaultModel !== undefined) return { role, model: defaultModel, source: 'defaults' as const, ...base }
    if (agentModel !== undefined) return { role, model: agentModel, source: 'agent' as const, ...base }
    return { role, ...custom, model: 'inherit', source: 'none' as const }
  })
}

// What a role without a model of its own runs on: the empty choice of the forms.
export function emptyModelText(r: Pick<RoleModel, 'agentModel' | 'defaultModel' | 'custom'>): string {
  if (r.defaultModel !== undefined) return `Factory default (${r.defaultModel})`
  if (r.custom) return 'Session model'
  return r.agentModel !== undefined ? `Agent file (${r.agentModel})` : 'Agent file (inherits)'
}

// The settings file as an object, for the writers below: `{}` when there is no file, an error when it is not a JSON
// object, so a file that does not parse is never overwritten.
function settingsObject(existingText: string | undefined): { obj: Record<string, unknown> } | { error: string } {
  if (existingText === undefined) return { obj: {} }
  let data: unknown
  try {
    data = JSON.parse(existingText)
  } catch (e) {
    return { error: `factory/settings.json is not valid JSON (${e instanceof Error ? e.message : String(e)})` }
  }
  if (!isObject(data)) return { error: 'factory/settings.json: the top level must be a JSON object' }
  return { obj: data }
}

// The new settings file text with `models` replaced. Everything else in the file (preview shell commands included)
// keeps its value and key order, and a file that does not parse is never overwritten.
export function writeModels(
  existingText: string | undefined,
  models: Partial<Record<Role, string>>,
): { text: string } | { error: string } {
  const existing = settingsObject(existingText)
  if ('error' in existing) return existing
  const { obj } = existing
  const next: Record<string, string> = {}
  // Unknown keys stay: they are still reported as problems, but saving the form must not drop them silently.
  if (isObject(obj.models)) {
    for (const [k, v] of Object.entries(obj.models)) if (!isRole(k)) next[k] = v as string
  }
  for (const role of ROLES) {
    if (!(role in models)) continue
    const v = models[role]
    if (!isValidModel(v)) return { error: `models.${role} ${MODEL_PROBLEM}` }
    next[role] = (v as string).trim()
  }
  const out: Record<string, unknown> = { ...obj }
  if (Object.keys(next).length > 0) out.models = next
  else delete out.models
  return { text: JSON.stringify(out, null, 2) + '\n' }
}

const AUTONOMY_RULE = 'must be an integer from 1 to 5'
const ALWAYS_ESCALATE_RULE = 'must be an array of path globs'
export const AUTONOMY_PROBLEM = `autonomy ${AUTONOMY_RULE}`
export const ALWAYS_ESCALATE_PROBLEM = `alwaysEscalate ${ALWAYS_ESCALATE_RULE}`

// A bad entry is skipped with a problem naming its index, never its text, like the other fields.
function parseAlwaysEscalate(a: unknown, problems: SettingsProblem[]): string[] | undefined {
  if (!Array.isArray(a)) {
    problems.push({ path: 'alwaysEscalate', message: ALWAYS_ESCALATE_RULE })
    return undefined
  }
  const globs: string[] = []
  a.forEach((g, i) => {
    if (i >= MAX_GLOBS) return
    if (isValidGlob(g)) {
      const t = g.trim()
      if (!globs.includes(t)) globs.push(t)
    } else problems.push({ path: `alwaysEscalate[${i}]`, message: 'is not a valid path glob' })
  })
  if (a.length > MAX_GLOBS) problems.push({ path: 'alwaysEscalate', message: `has more than ${MAX_GLOBS} entries` })
  return globs.length > 0 ? globs : undefined
}

// The globs of a save, trimmed and without duplicates, or what is wrong with them.
export function cleanGlobs(list: unknown): { globs: string[] } | { error: string } {
  if (!Array.isArray(list)) return { error: ALWAYS_ESCALATE_PROBLEM }
  const globs: string[] = []
  for (let i = 0; i < list.length; i++) {
    const g: unknown = list[i]
    if (!isValidGlob(g)) return { error: `alwaysEscalate[${i}] is not a valid path glob` }
    const t = g.trim()
    if (!globs.includes(t)) globs.push(t)
  }
  if (globs.length > MAX_GLOBS) return { error: `alwaysEscalate has more than ${MAX_GLOBS} entries` }
  return { globs }
}

// The new settings file text with `autonomy` and `alwaysEscalate` set, under the same contract as writeModels: every
// other key keeps its value and order, and a file that does not parse is never overwritten. The default level and an
// empty list remove their keys, so a repo that never changed them keeps a file without them.
export function writeAutonomy(
  existingText: string | undefined,
  value: { autonomy: number; alwaysEscalate: string[] },
): { text: string } | { error: string } {
  const existing = settingsObject(existingText)
  if ('error' in existing) return existing
  const { obj } = existing
  if (!isAutonomy(value.autonomy)) return { error: AUTONOMY_PROBLEM }
  const checked = cleanGlobs(value.alwaysEscalate)
  if ('error' in checked) return checked
  const { globs } = checked
  const out: Record<string, unknown> = { ...obj }
  if (value.autonomy === DEFAULT_AUTONOMY_LEVEL) delete out.autonomy
  else out.autonomy = value.autonomy
  if (globs.length > 0) out.alwaysEscalate = globs
  else delete out.alwaysEscalate
  return { text: JSON.stringify(out, null, 2) + '\n' }
}

// The Autopilot popover's one-field write: only `autonomy` changes. Unlike writeAutonomy it leaves alwaysEscalate alone,
// bad entries included, and writes the default level explicitly, because the person picked it.
export function writeAutopilot(
  existingText: string | undefined,
  key: unknown,
): { text: string } | { error: string } {
  const existing = settingsObject(existingText)
  if ('error' in existing) return existing
  if (!isAutopilotKey(key)) return { error: 'autopilot must be every-stage, before-merge or when-green' }
  return { text: JSON.stringify({ ...existing.obj, autonomy: levelOf(key) }, null, 2) + '\n' }
}

// Sets one role's model, or removes it when `model` is empty. Other entries of `models`, invalid ones included, stay.
export function writeRoleModel(
  existingText: string | undefined,
  role: unknown,
  model: unknown,
): { text: string } | { error: string } {
  const existing = settingsObject(existingText)
  if ('error' in existing) return existing
  const { obj } = existing
  if (!isRole(role)) return { error: 'models: not a factory role' }
  const value = typeof model === 'string' ? model.trim() : undefined
  if (value !== '' && !isValidModel(value)) return { error: `models.${role} ${MODEL_PROBLEM}` }
  if ('models' in obj && !isObject(obj.models)) return { error: 'factory/settings.json: models must be an object' }
  const models: Record<string, unknown> = { ...(obj.models as Record<string, unknown> | undefined) }
  if (value === '') delete models[role]
  else models[role] = value
  const out: Record<string, unknown> = { ...obj }
  if (Object.keys(models).length > 0) out.models = models
  else delete out.models
  return { text: JSON.stringify(out, null, 2) + '\n' }
}

// The roles an external agent CLI may take. triager, spec-writer, approver, planner and the orchestrator stay Claude,
// because they decide what gets built and merged; the verifier cannot merge or land, so it may run externally.
export const EXTERNAL_ROLES = [
  'builder',
  'estimator',
  'security-reviewer',
  'ux-reviewer',
  'ui-reviewer',
  'code-reviewer',
  'verifier',
  'retro',
  'scorer',
] as const
export type ExternalRole = (typeof EXTERNAL_ROLES)[number]

export function isExternalRole(v: unknown): v is ExternalRole {
  return typeof v === 'string' && (EXTERNAL_ROLES as readonly string[]).includes(v)
}

export const DEFAULT_AGENT_TIMEOUT_MIN = 30
// The Bash tool's background calls stop at 2 hours, so a longer timeout could never be honoured.
export const MAX_AGENT_TIMEOUT_MIN = 120

export interface ExternalAgent {
  command: string
  timeoutMin: number
}

// `{name}` not preceded by `$`: a shell `${VAR}` is the shell's business, any other placeholder would be a typo or an
// attempt to put job text on the command line, which only `{promptFile}` (a path the orchestrator writes) may do.
const PLACEHOLDER = /(^|[^$])\{([^{}]*)\}/g

function onlyPromptFilePlaceholder(command: string): boolean {
  for (const m of command.matchAll(PLACEHOLDER)) if (m[2] !== 'promptFile') return false
  return true
}

// The rules of one external agent entry, shared by `agents` in settings.json and the frontmatter of a worker.md. All
// problems are returned, with paths inside the entry; whether the role may have a command is the caller's question.
export function checkExternalAgent(entry: Record<string, unknown>): {
  agent?: ExternalAgent
  problems: SettingsProblem[]
} {
  const problems: SettingsProblem[] = []
  const command = typeof entry.command === 'string' ? entry.command.trim() : ''
  if (command === '') problems.push({ path: 'command', message: 'must be a non-empty string' })
  else if (!onlyPromptFilePlaceholder(command))
    problems.push({ path: 'command', message: 'may only use the {promptFile} placeholder' })
  let timeoutMin = DEFAULT_AGENT_TIMEOUT_MIN
  if ('timeoutMin' in entry) {
    const t = entry.timeoutMin
    if (typeof t === 'number' && Number.isInteger(t) && t >= 1 && t <= MAX_AGENT_TIMEOUT_MIN) timeoutMin = t
    else problems.push({ path: 'timeoutMin', message: `must be an integer from 1 to ${MAX_AGENT_TIMEOUT_MIN}` })
  }
  return problems.length > 0 ? { problems } : { agent: { command, timeoutMin }, problems }
}

// Like parseModels: a bad entry is skipped with a problem that names the key, never the value.
function parseAgents(a: unknown, problems: SettingsProblem[]): PartialSettings['agents'] {
  if (!isObject(a)) {
    problems.push({ path: 'agents', message: 'must be an object' })
    return undefined
  }
  const agents: Partial<Record<ExternalRole, ExternalAgent>> = {}
  for (const [key, entry] of Object.entries(a)) {
    const path = `agents.${key}`
    if (!isExternalRole(key)) {
      problems.push({ path, message: `cannot be an external agent (allowed: ${EXTERNAL_ROLES.join(', ')})` })
      continue
    }
    if (!isObject(entry)) {
      problems.push({ path, message: 'must be an object with a command' })
      continue
    }
    const checked = checkExternalAgent(entry)
    if (checked.agent) agents[key] = checked.agent
    else {
      // Only the first one: settings.json has always reported one problem per entry.
      const [first] = checked.problems
      problems.push({ path: `${path}.${first.path}`, message: first.message })
    }
  }
  return Object.keys(agents).length > 0 ? agents : undefined
}

// The rule of `checks`. parseRepoSettings does not call it: for settings.json only the skill reads `checks`.
// An empty list is refused, because it would turn the checks off without saying so.
export function parseChecks(c: unknown): { checks?: string[]; problems: SettingsProblem[] } {
  if (!Array.isArray(c) || c.length === 0)
    return { problems: [{ path: 'checks', message: 'must be a list with at least one shell command' }] }
  const problems: SettingsProblem[] = []
  const checks: string[] = []
  c.forEach((v, i) => {
    if (typeof v === 'string' && v.trim() !== '') checks.push(v.trim())
    else problems.push({ path: `checks[${i}]`, message: 'must be a non-empty string' })
  })
  return problems.length > 0 ? { problems } : { checks, problems }
}

// Who ran a role, as the job screen shows it: the command's program name. The orchestrator records the same label in
// job.json, and normalizeJob accepts only this charset, so the label is always safe to show.
export function agentLabel(command: string): string {
  const words = command.trim().split(/\s+/)
  let i = 0
  while (i < words.length - 1 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) i++
  const first = (words[i] ?? '').replace(/^(['"])(.*)\1$/, '$2').replace(/^['"]|['"]$/g, '')
  // A substitution such as `$(…)`, `${…}` or a backquote is not a program name: what it runs is not known here.
  if (/^[$`(]/.test(first)) return 'external'
  const base = first.slice(first.lastIndexOf('/') + 1)
  const label = base.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 40)
  return label || 'external'
}
