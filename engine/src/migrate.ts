// The `migrate` command of the skill's script: factory/settings.json as a factory.yaml and worker files that resolve to
// the same settings. settings.json itself is never changed. No `vscode`.
import { lstatSync, readFileSync, readdirSync, type Stats } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { stringify } from 'yaml'
import {
  BUDGET_KEYS,
  FACTORY_KEYS,
  PREVIEW_KEYS,
  WORKER_FILE,
  WORKER_KEYS,
  factoryDetails,
  formatProblem,
} from './factoryfile'
import { absPath, DEFAULT_PATHS, type FactoryPaths } from './layout'
import { saveFiles, type FileChange } from './factorywriter'
import {
  ROLES,
  isExternalRole,
  isObject,
  parseChecks,
  parseSettingsData,
  problemText,
  type SettingsProblem,
} from './settings'

// Every key that some version of the extension or the skill reads from settings.json.
const SETTINGS_KEYS: readonly string[] = [
  ...FACTORY_KEYS.filter(key => !['version', 'name', 'defaults'].includes(key)),
  'harness',
  'models',
  'agents',
]

// A key that someone typed goes to a terminal: only printable ASCII gets there.
const printable = (s: string) =>
  s.replace(/[^\x20-\x7e]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)

// Pure over strings. `notes` are the keys that settings.json ignores, so nothing of them is lost by leaving them out.
export function planMigration(
  name: string,
  settingsText: string,
  paths: FactoryPaths = DEFAULT_PATHS,
): { files: FileChange[]; notes: string[] } | { errors: string[] } {
  const inSettings = (p: SettingsProblem) => printable(`${paths.settings}: ${problemText(p)}`)
  let data: unknown
  try {
    data = JSON.parse(settingsText)
  } catch {
    // The parser's own message can quote the file, so it is left out.
    return { errors: [inSettings({ path: '', message: 'is not valid JSON' })] }
  }
  if (!isObject(data)) return { errors: [inSettings({ path: '', message: 'the top level must be a JSON object' })] }
  const { settings, problems } = parseSettingsData(data)
  const checks = 'checks' in data ? parseChecks(data.checks) : { problems: [] }
  const found = [...problems, ...checks.problems]
  if (found.length > 0) return { errors: found.map(inSettings) }

  const notes: string[] = []
  const ignored = (obj: unknown, known: readonly string[], parent = '') => {
    if (!isObject(obj)) return
    for (const key of Object.keys(obj))
      if (!known.includes(key)) notes.push(printable(`${parent}${key} was not copied`))
  }
  ignored(data, SETTINGS_KEYS)
  ignored(data.preview, PREVIEW_KEYS, 'preview.')
  ignored(data.budget, BUDGET_KEYS, 'budget.')
  const rawAgents = isObject(data.agents) ? data.agents : {}
  for (const [role, entry] of Object.entries(rawAgents)) ignored(entry, ['command', 'timeoutMin'], `agents.${role}.`)

  const { harness, models = {}, agents = {}, ...rest } = settings
  const values: Record<string, unknown> = {
    version: 1,
    name,
    ...(harness !== undefined ? { defaults: { harness } } : {}),
    ...(checks.checks ? { checks: checks.checks } : {}),
    ...rest,
  }
  const print = (keys: readonly string[], from: Record<string, unknown>) =>
    stringify(Object.fromEntries(keys.filter(k => from[k] !== undefined).map(k => [k, from[k]])), { lineWidth: 0 })

  const files: FileChange[] = []
  const workers: { name: string; text: string }[] = []
  for (const role of ROLES) {
    const agent = isExternalRole(role) ? agents[role] : undefined
    const model = models[role]
    if (model === undefined && !agent) continue
    const raw = rawAgents[role]
    // The default time limit is not written when nobody set it.
    const timeoutMin = isObject(raw) && 'timeoutMin' in raw ? agent?.timeoutMin : undefined
    const text = `---\n${print(WORKER_KEYS, { model, command: agent?.command, timeoutMin })}---\n`
    workers.push({ name: role, text })
    files.push({ file: `${paths.workers}/${role}/${WORKER_FILE}`, text })
  }
  const factoryText = print(FACTORY_KEYS, values)
  // Last, because the repo starts to use the new files when this one is there.
  files.push({ file: paths.factoryYaml, text: factoryText })

  const result = factoryDetails({ factoryText, workers, paths })
  if (!result.factory) return { errors: result.problems.map(formatProblem) }
  if (!isDeepStrictEqual([result.settings, result.factory.checks], [settings, checks.checks]))
    return { errors: [`${paths.settings}: cannot be migrated to the same settings, so write ${paths.factoryYaml} by hand`] }
  return { files, notes }
}

// Migrates the repo at `root`. Nothing is written when it gives errors.
export function migrate(root: string, paths: FactoryPaths = DEFAULT_PATHS): { written: string[]; notes: string[] } | { errors: string[] } {
  const refuse = (file: string, why: string) => ({ errors: [`${file}: ${why}`] })
  const link = 'is a symbolic link, which is not followed'
  let settingsText: string
  try {
    const stat = (file: string): Stats | undefined => lstatSync(join(root, ...file.split('/')), { throwIfNoEntry: false })
    if (stat(paths.dir)?.isSymbolicLink()) return refuse(paths.dir, link)
    if (stat(paths.factoryYaml)) return refuse(paths.factoryYaml, 'already exists, and is never overwritten')
    const workers = stat(paths.workers)
    if (workers?.isSymbolicLink()) return refuse(paths.workers, link)
    if (workers && !workers.isDirectory()) return refuse(paths.workers, 'is not a folder')
    const entries = workers ? readdirSync(absPath(root, paths.workers), { withFileTypes: true }) : []
    // The same entries that the loader takes for a worker.
    if (entries.some(e => !e.name.startsWith('.') && (e.isDirectory() || e.isSymbolicLink())))
      return refuse(paths.workers, 'already has a worker folder')
    const settings = stat(paths.settings)
    if (!settings) return refuse(paths.settings, 'does not exist, so there is nothing to migrate')
    if (settings.isSymbolicLink()) return refuse(paths.settings, link)
    if (!settings.isFile()) return refuse(paths.settings, 'is not a file')
    settingsText = readFileSync(absPath(root, paths.settings), 'utf8')
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    return refuse(paths.settings, `the factory folder could not be read${code ? ` (${code})` : ''}`)
  }
  const plan = planMigration(basename(resolve(root)) || 'factory', settingsText, paths)
  if ('errors' in plan) return plan
  const error = saveFiles(root, plan.files, true)
  return error === undefined ? { written: plan.files.map(f => f.file), notes: plan.notes } : { errors: [error] }
}
