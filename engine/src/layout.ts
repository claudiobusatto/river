// Where the factory's files live, repo-relative: the configured layout (`factory.factoryDir` and `factory.paths` in
// VSCode settings, or `FACTORY_DIR` and `FACTORY_PATHS` in the environment), defaulting to `factory/` and `.worktrees/`.
// Pure (no vscode, no yaml), so the extension, the skill's bundled scripts and tests share the same rules.

export const PATH_KEYS = [
  'backlog',
  'board',
  'jobs',
  'ideas',
  'missions',
  'settings',
  'factoryYaml',
  'constitution',
  'learnings',
  'workers',
  'stages',
  'lock',
  'scenarios',
  'scorers',
  'worktrees',
] as const
export type PathKey = (typeof PATH_KEYS)[number]

export interface FactoryPaths {
  dir: string
  backlog: string
  board: string
  jobs: string
  ideas: string
  missions: string
  settings: string
  factoryYaml: string
  constitution: string
  learnings: string
  workers: string
  stages: string
  lock: string
  scenarios: string
  scorers: string
  worktrees: string
}

export type PathOverrides = Partial<Record<PathKey, string>>

export interface LayoutConfig {
  dir?: unknown
  paths?: unknown
}

export interface LayoutResult {
  paths: FactoryPaths
  problems: string[]
}

export const DEFAULT_DIR = 'factory'
export const DEFAULT_WORKTREES = '.worktrees'

// The paths every key gets when `dir` is `factory` and nothing is overridden.
export function defaultPaths(dir: string = DEFAULT_DIR): FactoryPaths {
  const under = (name: string) => (dir === '.' ? name : `${dir}/${name}`)
  return {
    dir,
    backlog: under('backlog.md'),
    board: under('board.json'),
    jobs: under('jobs'),
    ideas: under('ideas'),
    missions: under('missions'),
    settings: under('settings.json'),
    factoryYaml: under('factory.yaml'),
    constitution: under('constitution.md'),
    learnings: under('learnings.md'),
    workers: under('workers'),
    stages: under('stages'),
    lock: under('.lock'),
    scenarios: under('scenarios'),
    scorers: under('scorers'),
    worktrees: DEFAULT_WORKTREES,
  }
}

export const DEFAULT_PATHS: FactoryPaths = defaultPaths()

// Where the intakes live. It follows the factory folder and has no override of its own.
export function intakesDir(paths: FactoryPaths): string {
  return paths.dir === '.' ? 'intakes' : `${paths.dir}/intakes`
}

const ABSOLUTE = /^([/\\]|[A-Za-z]:)/

// A repo-relative path with `/` separators, or undefined when it is not one. `allowDot` lets the factory folder itself
// be the repo root (`.`), which turns `<dir>/backlog.md` into `backlog.md`.
function cleanPath(value: unknown, allowDot: boolean): string | undefined {
  if (typeof value !== 'string') return undefined
  const raw = value.trim().replace(/\\/g, '/')
  if (raw === '') return undefined
  if (/[\0-\x1f\x7f]/.test(raw)) return undefined
  if (ABSOLUTE.test(raw)) return undefined
  let text = raw
  while (text.startsWith('./')) text = text.slice(2)
  while (text.length > 1 && text.endsWith('/')) text = text.slice(0, -1)
  if (text === '' || text === '.') return allowDot ? '.' : undefined
  const parts = text.split('/')
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return undefined
  return parts.join('/')
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

// Resolves the layout from raw settings values. A bad value is left out and reported as a problem, and the default
// for it is used, so one typo never hides the rest.
export function resolveLayout(config: LayoutConfig = {}): LayoutResult {
  const problems: string[] = []
  let dir = DEFAULT_DIR
  if (config.dir !== undefined) {
    const cleaned = cleanPath(config.dir, true)
    if (cleaned === undefined) problems.push('factory.factoryDir must be a relative path inside the project')
    else dir = cleaned
  }
  const paths = defaultPaths(dir)
  if (config.paths !== undefined) {
    if (!isRecord(config.paths)) problems.push('factory.paths must be an object of repo-relative paths')
    else {
      for (const key of PATH_KEYS) {
        if (!(key in config.paths) || config.paths[key] === undefined) continue
        const cleaned = cleanPath(config.paths[key], false)
        if (cleaned === undefined) problems.push(`factory.paths.${key} must be a relative path inside the project`)
        else paths[key] = cleaned
      }
    }
  }
  return { paths, problems }
}

// Joins a repo root and a `/`-separated repo-relative path, without importing node:path: webview modules import this
// file through autonomy.ts.
export function absPath(root: string, rel: string): string {
  if (rel === '.') return root
  const sep = root.includes('\\') && !root.includes('/') ? '\\' : '/'
  const base = root.length > 1 ? root.replace(/[\\/]+$/, '') : root
  const prefix = base === '/' || /^[A-Za-z]:[\\/]$/.test(base) ? base : `${base}${sep}`
  return `${prefix}${rel.split('/').join(sep)}`
}

// The setting values that reproduce this layout: the base folder, and only the overrides that differ from it.
export function layoutConfigOf(paths: FactoryPaths): { dir: string; paths: PathOverrides } {
  const defaults = defaultPaths(paths.dir)
  const overrides: PathOverrides = {}
  for (const key of PATH_KEYS) if (paths[key] !== defaults[key]) overrides[key] = paths[key]
  return { dir: paths.dir, paths: overrides }
}

// The environment variables that carry a layout to a `/factory` run.
export function layoutEnv(paths: FactoryPaths): Record<string, string> {
  const { dir, paths: overrides } = layoutConfigOf(paths)
  const env: Record<string, string> = { FACTORY_DIR: dir }
  if (Object.keys(overrides).length > 0) env.FACTORY_PATHS = JSON.stringify(overrides)
  return env
}

// The layout from environment variables, or undefined for a variable that is not set.
export function envConfig(env: Record<string, string | undefined>): LayoutConfig {
  const config: LayoutConfig = {}
  if (typeof env.FACTORY_DIR === 'string' && env.FACTORY_DIR.trim() !== '') config.dir = env.FACTORY_DIR
  if (typeof env.FACTORY_PATHS === 'string' && env.FACTORY_PATHS.trim() !== '') {
    try {
      const raw = JSON.parse(env.FACTORY_PATHS)
      config.paths = isRecord(raw) ? raw : env.FACTORY_PATHS
    } catch {
      // Left as a string so resolveLayout reports the same problem as a bad setting.
      config.paths = env.FACTORY_PATHS
    }
  }
  return config
}
