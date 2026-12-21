// plan.json of a job on disk: save it at creation, read it for every later command. The only place that touches the
// disk for the stage plan, so src/stageplan.ts stays pure. Never follows a symlink and never reads a worktree. No `vscode`.
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, writeSync, type Stats } from 'node:fs'
import { join } from 'node:path'
import { absPath, DEFAULT_PATHS, type FactoryPaths } from './layout'
import { formatProblem, hasFactoryFile, inspectFactory } from './factoryfile'
import { PLAN_FILE, parsePlan, planFromFactory, planFromSettings, type StagePlan } from './stageplan'
import { isObject, parseSettingsData, problemText, type PartialSettings } from './settings'

// A job id is a folder name under factory/jobs: no separator, no dot-only name, nothing a shell or a path could use.
const JOB_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
export const isSafeJobId = (id: string): boolean => JOB_ID.test(id) && !id.includes('..')

const relative = (id: string, paths: FactoryPaths = DEFAULT_PATHS) => `${paths.jobs}/${id}/${PLAN_FILE}`

function stat(path: string): Stats | undefined {
  return lstatSync(path, { throwIfNoEntry: false })
}

// The job's folder, or why it cannot be used. Every folder on the way must be a real one.
function jobFolder(root: string, id: string, paths: FactoryPaths = DEFAULT_PATHS): { dir: string } | { error: string } {
  if (!isSafeJobId(id)) return { error: 'Bad job id' }
  try {
    let at = root
    const parts = [...(paths.jobs === '.' ? [] : paths.jobs.split('/')), id]
    for (const part of parts) {
      at = join(at, part)
      const s = stat(at)
      if (!s) return { error: `${paths.jobs}/${id} does not exist` }
      if (s.isSymbolicLink() || !s.isDirectory()) return { error: `${at.slice(root.length + 1)} is not a plain folder` }
    }
    return { dir: at }
  } catch (e) {
    return { error: `${paths.jobs}/${id} could not be read (${(e as { code?: string }).code ?? 'unknown error'})` }
  }
}

// The text of plan.json: undefined when there is none. A symlink or anything but a plain file is an error, and the
// file is opened with O_NOFOLLOW, so it cannot be swapped for a link between the check and the read.
function readPlanText(dir: string, id: string, paths: FactoryPaths = DEFAULT_PATHS): { text?: string; error?: string } {
  const file = join(dir, PLAN_FILE)
  const shown = relative(id, paths)
  try {
    const s = stat(file)
    if (!s) return {}
    if (s.isSymbolicLink() || !s.isFile()) return { error: `${shown} is not a plain file` }
    const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      if (!fstatSync(fd).isFile()) return { error: `${shown} is not a plain file` }
      return { text: readFileSync(fd, 'utf8') }
    } finally {
      closeSync(fd)
    }
  } catch (e) {
    return { error: `${shown} could not be read (${(e as { code?: string }).code ?? 'unknown error'})` }
  }
}

// The plan of the repo as it is now: factory.yaml, else the models and agents of settings.json, else the defaults.
export function currentPlan(root: string, paths: FactoryPaths = DEFAULT_PATHS): { plan: StagePlan; notes: string[] } | { errors: string[] } {
  if (hasFactoryFile(root, paths)) {
    const { factory, problems, notices } = inspectFactory(root, paths)
    if (!factory) return { errors: problems.map(formatProblem) }
    return { plan: planFromFactory(factory), notes: notices.map(formatProblem) }
  }
  let text: string | undefined
  try {
    const s = stat(absPath(root, paths.settings))
    if (s?.isSymbolicLink() || (s && !s.isFile())) return { errors: [`${paths.settings} is not a plain file`] }
    text = s ? readFileSync(absPath(root, paths.settings), 'utf8') : undefined
  } catch (e) {
    return { errors: [`${paths.settings} could not be read (${(e as { code?: string }).code ?? 'unknown error'})`] }
  }
  if (text === undefined) return { plan: planFromSettings({}), notes: [] }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return { errors: [`${paths.settings}: not valid JSON`] }
  }
  if (!isObject(data)) return { errors: [`${paths.settings}: the top level must be a JSON object`] }
  const { settings, problems } = parseSettingsData(data)
  const picked: Pick<PartialSettings, 'models' | 'agents'> = { models: settings.models, agents: settings.agents }
  return { plan: planFromSettings(picked), notes: problems.map(p => `${paths.settings}: ${problemText(p)}`) }
}

export type SaveResult =
  | { written: string; notes: string[] }
  | { errors: string[]; exists?: true }

// Writes plan.json for a job that has none. Exclusive, so a plan is never replaced, and nothing is written when the
// factory has a problem or the job folder is not there.
export function savePlan(root: string, id: string, paths: FactoryPaths = DEFAULT_PATHS): SaveResult {
  const folder = jobFolder(root, id, paths)
  if ('error' in folder) return { errors: [folder.error] }
  const file = join(folder.dir, PLAN_FILE)
  if (stat(file)) return { errors: [`${relative(id, paths)} already exists and is never overwritten`], exists: true }
  const current = currentPlan(root, paths)
  if ('errors' in current) return current
  try {
    const fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o644)
    try {
      writeSync(fd, `${JSON.stringify(current.plan, null, 2)}\n`)
    } finally {
      closeSync(fd)
    }
  } catch (e) {
    const code = (e as { code?: string }).code
    if (code === 'EEXIST') return { errors: [`${relative(id, paths)} already exists and is never overwritten`], exists: true }
    return { errors: [`${relative(id, paths)} could not be written (${code ?? 'unknown error'})`] }
  }
  return { written: relative(id, paths), notes: current.notes }
}

export interface JobPlan {
  plan: StagePlan
  // True when it came from the job's plan.json, false for the built-in stages with the workers of the repo now.
  saved: boolean
  notes: string[]
}

// The plan a job uses. A plan.json that exists but is not usable is an error: nothing falls back to another plan.
// Without one, the repo's current plan, and nothing is written (jobs that exist are not backfilled). The repo is only
// read in that case, so a job with a plan runs with a factory.yaml that is invalid.
export function readJobPlan(root: string, id: string, paths: FactoryPaths = DEFAULT_PATHS): JobPlan | { errors: string[] } {
  const folder = jobFolder(root, id, paths)
  if ('error' in folder) {
    // A job that has no folder yet (a plan before creation) uses the current plan, but only for a safe id.
    if (!isSafeJobId(id)) return { errors: [folder.error] }
    if (!folder.error.endsWith('does not exist')) return { errors: [folder.error] }
  }
  if (!('error' in folder)) {
    const read = readPlanText(folder.dir, id, paths)
    if (read.error) return { errors: [read.error] }
    if (read.text !== undefined) {
      const parsed = parsePlan(read.text)
      if ('error' in parsed) return { errors: [`${relative(id, paths)}: ${parsed.error.replace(/^plan\.json:? ?/, '')}`] }
      return { plan: parsed.plan, saved: true, notes: [] }
    }
  }
  const current = currentPlan(root, paths)
  if ('errors' in current) return current
  return { plan: current.plan, saved: false, notes: current.notes }
}
