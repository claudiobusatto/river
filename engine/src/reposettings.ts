// The one reader of a repo's settings. factory/factory.yaml is the only settings file where it exists; everywhere else
// factory/settings.json works as it always did. Also why a run may not start on a bad factory.yaml. No `vscode`.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { absPath, DEFAULT_PATHS, type FactoryPaths } from './layout'
import {
  formatProblem,
  hasFactoryFile,
  inspectFactory,
  loadFactory,
  type FactoryProblem,
} from './factoryfile'
import type { Harness } from './harness'
import { parseRepoSettings, type PartialSettings } from './settings'
import { BUILTIN_REVIEWERS } from './workers'

export interface RepoSettings {
  // The file in use, also when it does not exist yet or is invalid.
  file: string
  // Only what the file sets. Empty for an invalid factory.yaml, and nobody may run on that (factoryRefusal).
  settings: PartialSettings
  // `defaults.model` of factory.yaml.
  defaultModel?: string
  // Each starts with the name of its file.
  problems: string[]
  // About factory.yaml only: valid things that have no effect. Never a reason to stop or to notify.
  notices: FactoryProblem[]
  // factory.yaml has a problem.
  invalid: boolean
}

// The settings file text, or undefined when there is none. Other read errors throw, so a save never mistakes an
// unreadable file for a missing one and replaces it.
export function readSettingsTextAt(root: string, paths: FactoryPaths = DEFAULT_PATHS): string | undefined {
  try {
    return readFileSync(absPath(root, paths.settings), 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw e
  }
}

// Never throws, and never reads settings.json when a factory.yaml is there, whatever is wrong with it.
export function readRepoSettings(root: string, paths: FactoryPaths = DEFAULT_PATHS): RepoSettings {
  if (hasFactoryFile(root, paths)) {
    const { factory, settings, defaultModel, problems, notices } = inspectFactory(root, paths)
    return {
      file: paths.factoryYaml,
      settings,
      ...(defaultModel !== undefined ? { defaultModel } : {}),
      problems: problems.map(formatProblem),
      notices,
      invalid: !factory,
    }
  }
  const none = { file: paths.settings, settings: {}, problems: [], notices: [], invalid: false }
  try {
    const text = readSettingsTextAt(root, paths)
    // A missing file is the normal case for a project that keeps its settings in VSCode.
    if (text === undefined) return none
    const { settings, problems } = parseRepoSettings(text)
    return { ...none, settings, problems: problems.map((p) => `${paths.settings}: ${p}`) }
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e)
    return { ...none, problems: [`${paths.settings}: could not be read (${why})`] }
  }
}

// The workers that review each round: `reviewers` of a valid factory.yaml, else the four built-in ones.
export function reviewersAt(root: string, paths: FactoryPaths = DEFAULT_PATHS): string[] {
  const factory = hasFactoryFile(root, paths) ? inspectFactory(root, paths).factory : undefined
  return factory ? [...factory.reviewers] : [...BUILTIN_REVIEWERS]
}

// alwaysEscalate from the repo's settings in the base checkout, never a worktree. [] when there is no settings file
// or key; undefined when a settings file exists but cannot be read or parsed, so risk scoring treats it as unknown.
export function alwaysEscalateAt(root: string, paths: FactoryPaths = DEFAULT_PATHS): string[] | undefined {
  if (hasFactoryFile(root, paths)) {
    const { factory, settings } = inspectFactory(root, paths)
    if (!factory) return undefined
    return Array.isArray(settings.alwaysEscalate) ? [...settings.alwaysEscalate] : []
  }
  let text: string | undefined
  try {
    text = readSettingsTextAt(root, paths)
  } catch {
    return undefined
  }
  if (text === undefined) return []
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return undefined
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  if (!Object.prototype.hasOwnProperty.call(raw, 'alwaysEscalate')) return []
  const { settings } = parseRepoSettings(text)
  if (Array.isArray(settings.alwaysEscalate)) return [...settings.alwaysEscalate]
  return Array.isArray((raw as Record<string, unknown>).alwaysEscalate) ? [] : undefined
}

export interface Refusal {
  text: string
  // Where the first problem is, for the button that opens it.
  file: string
  line: number
}

// Why nothing may run at `root`: an invalid factory.yaml. Undefined when it is valid or not there.
export function factoryRefusal(root: string, paths: FactoryPaths = DEFAULT_PATHS): Refusal | undefined {
  if (!hasFactoryFile(root, paths)) return undefined
  const { factory, problems } = loadFactory(root, paths)
  if (factory) return undefined
  const [first] = problems
  const others = problems.length - 1
  const more = others > 0 ? ` (and ${others} more problem${others === 1 ? '' : 's'})` : ''
  return { text: `${formatProblem(first)}${more}. Nothing was started.`, file: first.file, line: first.line }
}

// An older /factory skill does not know factory.yaml: it would run on settings.json or on the defaults. A Claude repo
// without a local copy (plugin-only) is not refused here: start() refuses it when no plugin is enabled, and otherwise
// the plugin's skill is used.
export function skillRefusal(root: string, harness: Harness, paths: FactoryPaths = DEFAULT_PATHS): string | undefined {
  if (!hasFactoryFile(root, paths)) return undefined
  const skill = `${harness === 'opencode' ? '.opencode' : '.claude'}/skills/factory/SKILL.md`
  const path = join(root, skill)
  if (harness === 'claude' && !existsSync(path)) return undefined
  let text = ''
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    // Not readable: it cannot be shown to know the file either.
  }
  if (!/^## Repo settings[ \t]*\r?$/m.test(text))
    return `this project has ${paths.factoryYaml}, but its ${skill} is older and does not read that file. Update the /factory skill, then try again. Nothing was started.`
  // A skill from before the workers does not know `reviewers` or a worker's prompt: it would run the four built-in
  // reviewers and the built-in prompts, which is not what the repo wrote.
  const { uses } = inspectFactory(root, paths)
  if (!uses || (!uses.reviewers && !uses.prompts)) return undefined
  const what = uses.reviewers ? `sets reviewers${uses.prompts ? ' and has worker prompts' : ''}` : 'has worker prompts'
  if (!/^## Workers[ \t]*\r?$/m.test(text))
    return `this project's ${paths.factoryYaml} ${what}, but its ${skill} is older and has no "## Workers" section. Update the /factory skill, then try again. Nothing was started.`
  const agent = '.opencode/agents/custom-worker.md'
  if (harness === 'opencode' && uses.prompts && !existsSync(join(root, agent)))
    return `this project's ${paths.factoryYaml} has worker prompts, but ${agent} is missing. Copy it from the factory repo's .opencode/, then try again. Nothing was started.`
  return undefined
}
