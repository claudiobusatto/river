// A factory described as code: factory/factory.yaml plus factory/workers/<name>/worker.md. Unlike factory/settings.json,
// one problem is enough to refuse the whole factory. The extension and the skill's script (scripts/factory-cli.ts) share
// this module, so it stays free of `vscode`. The rules of the settings keys live in settings.ts and are reused here.
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readdirSync, type Stats } from 'node:fs'
import { join } from 'node:path'
import { LineCounter, isAlias, isMap, isScalar, isSeq, parseAllDocuments, type Node } from 'yaml'
import { DEFAULT_AUTONOMY, type AutonomyLevel } from './autonomy'
import { absPath, DEFAULT_PATHS, type FactoryPaths } from './layout'
import type { Harness } from './harness'
import { CONTAINER_KEYS, type ContainerSettings, type Isolation } from './isolation'
import {
  DEFAULT_SETTINGS,
  MODEL_PROBLEM,
  checkExternalAgent,
  isObject,
  isValidModel,
  parseChecks,
  parseSettingsData,
  problemText,
  REPO_SETTINGS_FILE,
  type Budget,
  type MergeMode,
  type PartialSettings,
  type SettingsProblem,
} from './settings'
import {
  BUILTIN_REVIEWERS,
  COMMAND_KINDS,
  DEFAULT_GATE_ASK,
  DEFAULT_STAGE_REWORKS,
  MAX_STAGE_REWORKS,
  MAX_WORKER_NAME,
  RESERVED_NAMES,
  RESERVED_STAGE_NAMES,
  STAGE_VERDICTS,
  STAGE_STATIONS,
  WORKER_KINDS,
  WORKER_NAME,
  builtinKind,
  canHaveCommand,
  hasOwn,
  isBuiltinWorker,
  isReservedName,
  isReservedStageName,
  isStageStation,
  isWorkerKind,
  isWorkerName,
  type StageStation,
  type WorkerKind,
} from './workers'

export const FACTORY_FILE = 'factory/factory.yaml'
export const WORKERS_DIR = 'factory/workers'
export const WORKER_FILE = 'worker.md'

// Every accepted key. The JSON Schema lists the same ones (a test compares them).
export const FACTORY_KEYS = [
  'version',
  'name',
  'defaults',
  'checks',
  'merge',
  'baseBranch',
  'autonomy',
  'alwaysEscalate',
  'maxParallel',
  'reviewers',
  'backgroundWaitMin',
  'preview',
  'budget',
  'isolation',
  'container',
  'issueLabel',
  'stages',
  'approvers',
  'notify',
] as const
export const DEFAULTS_KEYS = ['harness', 'model'] as const
export const PREVIEW_KEYS = ['command', 'setup', 'port', 'path'] as const
export const BUDGET_KEYS = ['perJobUsd', 'perDayUsd'] as const
export { CONTAINER_KEYS }
export const WORKER_KEYS = ['description', 'kind', 'model', 'command', 'timeoutMin'] as const
export const STAGE_KEYS = ['worker', 'workers', 'prompt', 'checks', 'gate', 'maxReworks', 'next', 'station'] as const
export const GATE_KEYS = ['when', 'ask'] as const
export const PROMPT_FILE_KEYS = ['file'] as const
export const STAGE_TARGETS = ['land', 'human'] as const
export { DEFAULT_GATE_ASK, DEFAULT_STAGE_REWORKS, MAX_STAGE_REWORKS, STAGE_VERDICTS }

// Top-level keys whose name and rule are the ones of factory/settings.json.
const SHARED_KEYS = [
  'merge',
  'baseBranch',
  'autonomy',
  'alwaysEscalate',
  'maxParallel',
  'backgroundWaitMin',
  'preview',
  'budget',
  'isolation',
  'container',
  'issueLabel',
  'approvers',
  'notify',
] as const

// Keys people will type from settings.json or from later versions of the format.
const WORKER_HINT = 'is not a key of factory.yaml: it goes in factory/workers/<name>/worker.md'
const TOP_LEVEL_HINTS = new Map([
  ['harness', 'is not a top-level key: it goes under defaults'],
  ['models', WORKER_HINT],
  ['agents', WORKER_HINT],
])

export interface FactoryProblem {
  file: string // repo-relative, with `/`
  line: number // 1-based
  path: string // the key path in that file, empty for the whole file
  message: string // never holds a value from the file
}

export interface ResolvedWorker {
  description?: string
  kind?: WorkerKind
  model?: string
  command?: string
  timeoutMin?: number
  prompt?: string
}

export interface ResolvedGate {
  when?: string
  ask: string
}

export interface ResolvedStage {
  worker?: string
  workers?: string[]
  prompt?: string
  checks?: boolean
  gate?: ResolvedGate
  maxReworks?: number
  next: string | Record<string, string>
  station?: StageStation
}

export interface ResolvedFactory {
  version: 1
  name: string
  harness: Harness
  model?: string
  checks?: string[]
  merge: MergeMode
  baseBranch: string
  autonomy: AutonomyLevel
  alwaysEscalate: string[]
  maxParallel: number
  // The workers that review each round, always filled in: the four built-in ones when factory.yaml has no list.
  reviewers: string[]
  backgroundWaitMin: number
  preview?: NonNullable<PartialSettings['preview']>
  budget?: Budget
  // Only when set, like `checks`: without it the skill runs a job's commands in its worktree, on the host.
  isolation?: Isolation
  container?: ContainerSettings
  // The custom stages in file order, when factory.yaml has `stages`. Absent for the built-in plan.
  stages?: Record<string, ResolvedStage>
  workers: Record<string, ResolvedWorker>
}

export interface FactoryResult {
  factory?: ResolvedFactory
  problems: FactoryProblem[]
}

// What the extension needs beside the resolved factory, which has its defaults filled in and so cannot say whether a
// value came from a worker, from `defaults` or from nobody.
export interface FactoryDetails extends FactoryResult {
  // Only the keys the file sets. Empty when there is a problem, so nobody runs on half a factory.
  settings: PartialSettings
  defaultModel?: string
  // Things that are valid but have no effect yet. They never make the factory invalid.
  notices: FactoryProblem[]
  // What a skill must know to run this factory: a `reviewers` list, or a worker with a prompt of its own.
  uses?: { reviewers: boolean; prompts: boolean }
}

// One folder of factory/workers: `text` is its worker.md, undefined when it has none.
export interface WorkerSource {
  name: string
  text: string | undefined
}

// ASCII only: control characters, C1 ones and bidi marks included, never reach a terminal as they are.
function escapeText(s: string): string {
  return JSON.stringify(s).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

function keyText(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : escapeText(key)
}

// `<file>:<line>: <path> <message>`. The file is escaped too, because a folder name can hold any character.
export function formatProblem(p: FactoryProblem): string {
  const file = /^[\x20-\x7e]*$/.test(p.file) ? p.file : escapeText(p.file)
  return `${file}:${p.line}: ${problemText(p)}`
}

// ---- YAML ----

// Nothing in the format needs more than three levels.
const MAX_DEPTH = 50

type LineProblem = SettingsProblem & { line: number }

interface Yaml {
  // False when the text is not one document of YAML, so there is nothing to check.
  readable: boolean
  data?: unknown
  problems: LineProblem[]
  lineOf(path: string): number
}

// One document of plain data, with the line of every key path. The library's messages quote the file, so only its error
// codes are passed on.
function readYaml(text: string): Yaml {
  const problems: LineProblem[] = []
  const lines = new Map<string, number>()
  // A missing key has no line of its own: use the line of the mapping it belongs in.
  const lineOf = (path: string) => lines.get(path) ?? lines.get(path.replace(/\.[^.]*$/, '')) ?? 1
  const unreadable = (found: LineProblem[]): Yaml => ({ readable: false, problems: found, lineOf })
  const tooDeep = 'is nested too deeply'
  try {
    const counter = new LineCounter()
    const lineAt = (offset: number) => Math.max(1, counter.linePos(offset).line)
    // The newline ends a last line that has only a CR. Duplicate keys are found below, with their path.
    const parsed = parseAllDocuments(`${text}\n`, {
      lineCounter: counter,
      prettyErrors: false,
      uniqueKeys: false,
      logLevel: 'silent',
    })
    const docs = [...parsed]
    // Text without a document has its errors on the list itself. An unknown directive is only a warning for the library.
    const reports = 'empty' in parsed ? [parsed] : docs
    const found = reports.flatMap((d) => [...d.errors, ...d.warnings.filter((w) => w.code === 'BAD_DIRECTIVE')])
    const errors = new Map<string, LineProblem>()
    for (const e of found) {
      const line = lineAt(e.pos[0])
      const message = e.code === 'RESOURCE_EXHAUSTION' ? tooDeep : `is not valid YAML (${e.code})`
      errors.set(`${line} ${message}`, { path: '', message, line })
    }
    if (errors.size > 0) return unreadable([...errors.values()])
    if (docs.length > 1) {
      const line = lineAt(docs[1].range[0])
      return unreadable([{ path: '', message: 'must hold one YAML document, but a second one starts here', line }])
    }

    // Anchors, aliases and tags are refused: plain data has no alias bombs, and every key path sits on one line.
    const checkPlain = (node: Node, path: string, line: number) => {
      const refuse = (what: string, sign: string) =>
        problems.push({
          path,
          message: `uses a YAML ${what}, which is not allowed (put quotes around text that starts with ${sign})`,
          line,
        })
      if (isAlias(node)) refuse('alias', '*')
      else {
        if (node.anchor !== undefined) refuse('anchor', '&')
        if (node.tag !== undefined) refuse('tag', '!')
      }
    }

    const walk = (node: Node | null, path: string, line: number, depth: number): unknown => {
      if (!node) return null
      if (depth > MAX_DEPTH) {
        problems.push({ path: '', message: tooDeep, line })
        return null
      }
      checkPlain(node, path, line)
      if (isScalar(node)) {
        // `%YAML 1.1` can turn plain text into a Date: keep what was written.
        return typeof node.value === 'object' && node.value !== null ? (node.source ?? '') : node.value
      }
      if (isSeq(node)) {
        return (node.items as (Node | null)[]).map((item, i) => {
          const itemPath = `${path}[${i}]`
          const at = item?.range ? lineAt(item.range[0]) : line
          lines.set(itemPath, at)
          return walk(item, itemPath, at, depth + 1)
        })
      }
      if (!isMap(node)) return null
      // No prototype, so a key such as `constructor` or `__proto__` is like any other.
      const out: Record<string, unknown> = Object.create(null)
      for (const pair of node.items) {
        const key = pair.key as Node | null
        const at = key?.range ? lineAt(key.range[0]) : line
        if (!isScalar(key) || key.value === null) {
          problems.push({ path, message: 'has a key that is not plain text', line: at })
          continue
        }
        const name = typeof key.value === 'string' ? key.value : (key.source ?? String(key.value))
        const keyPath = path === '' ? keyText(name) : `${path}.${keyText(name)}`
        checkPlain(key, keyPath, at)
        const duplicate = name in out
        if (duplicate) problems.push({ path: keyPath, message: 'is a duplicate key', line: at })
        else lines.set(keyPath, at)
        const value = walk(pair.value as Node | null, keyPath, at, depth + 1)
        if (!duplicate) out[name] = value
      }
      return out
    }
    const data = walk((docs[0]?.contents ?? null) as Node | null, '', 1, 0)
    return { readable: true, data, problems, lineOf }
  } catch {
    // The library turns a stack overflow into an error most of the time, but not always.
    return unreadable([{ path: '', message: 'could not be read as YAML', line: 1 }])
  }
}

// ---- validation ----

function unknownKeys(
  obj: Record<string, unknown>,
  known: readonly string[],
  parent: string,
  hints?: Map<string, string>,
): SettingsProblem[] {
  return Object.keys(obj)
    .filter((key) => !known.includes(key))
    .map((key) => ({
      path: parent === '' ? keyText(key) : `${parent}.${keyText(key)}`,
      message: hints?.get(key) ?? `is not a known key (known: ${known.join(', ')})`,
    }))
}

const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''

type Root = Omit<ResolvedFactory, 'workers' | 'reviewers'>

// `reviewers` as written, checked later against the workers: the list needs to know which workers there are.
interface RawReviewers {
  present: boolean
  value: unknown
  lineOf(path: string): number
}

// `stages` as written. Checked in resolve, where the workers are already resolved and their kinds known.
interface RawStages {
  value: unknown
  lineOf(path: string): number
}

function parseRoot(text: string): {
  root?: Root
  settings?: PartialSettings
  model?: string
  reviewers?: RawReviewers
  stages?: RawStages
  problems: LineProblem[]
} {
  const yaml = readYaml(text)
  if (!yaml.readable) return { problems: yaml.problems }
  const { data } = yaml
  const whole = (message: string) => ({ problems: [...yaml.problems, { path: '', message, line: 1 }] })
  if (data === null) return whole('is empty: it needs at least version: 1 and a name')
  if (!isObject(data)) return whole('must be a mapping of keys at the top level')

  const found: SettingsProblem[] = unknownKeys(data, FACTORY_KEYS, '', TOP_LEVEL_HINTS)
  // `stages` replaces `reviewers`: they never describe the same thing at once.
  if ('stages' in data && 'reviewers' in data)
    found.push({ path: 'reviewers', message: 'cannot be used together with stages: remove one of them' })
  if (data.version !== 1)
    found.push({ path: 'version', message: 'version' in data ? 'must be the number 1' : 'is required: add version: 1' })
  if (!isText(data.name))
    found.push({ path: 'name', message: 'name' in data ? 'must be a non-empty string' : 'is required: add a name' })

  const shared: Record<string, unknown> = {}
  for (const key of SHARED_KEYS) if (key in data) shared[key] = data[key]
  if (isObject(data.preview)) found.push(...unknownKeys(data.preview, PREVIEW_KEYS, 'preview'))
  if (isObject(data.budget)) found.push(...unknownKeys(data.budget, BUDGET_KEYS, 'budget'))
  if (isObject(data.container)) {
    const { container } = data
    found.push(...unknownKeys(container, CONTAINER_KEYS, 'container'))
    // The shared rule names an unknown key as it is typed. Here it is escaped, so only the known keys go on.
    shared.container = Object.fromEntries(CONTAINER_KEYS.filter((k) => k in container).map((k) => [k, container[k]]))
  }

  let model: string | undefined
  if (isObject(data.defaults)) {
    const { defaults } = data
    found.push(...unknownKeys(defaults, DEFAULTS_KEYS, 'defaults'))
    if ('harness' in defaults) shared.harness = defaults.harness
    if ('model' in defaults) {
      if (isValidModel(defaults.model)) model = (defaults.model as string).trim()
      else found.push({ path: 'defaults.model', message: MODEL_PROBLEM })
    }
  } else if ('defaults' in data) found.push({ path: 'defaults', message: 'must be a mapping' })

  const { settings, problems: settingsProblems } = parseSettingsData(shared)
  for (const p of settingsProblems) found.push(p.path === 'harness' ? { ...p, path: 'defaults.harness' } : p)

  let checks: string[] | undefined
  if ('checks' in data) {
    const parsed = parseChecks(data.checks)
    checks = parsed.checks
    found.push(...parsed.problems)
  }

  const problems = [...yaml.problems, ...found.map((p) => ({ ...p, line: yaml.lineOf(p.path) }))]
  const reviewers: RawReviewers = { present: 'reviewers' in data, value: data.reviewers, lineOf: yaml.lineOf }
  const stages: RawStages | undefined = 'stages' in data ? { value: data.stages, lineOf: yaml.lineOf } : undefined
  if (problems.length > 0) return { model, reviewers, stages, problems }
  return {
    model,
    reviewers,
    stages,
    problems,
    settings,
    root: {
      version: 1,
      name: (data.name as string).trim(),
      harness: settings.harness ?? DEFAULT_SETTINGS.harness,
      ...(model !== undefined ? { model } : {}),
      ...(checks ? { checks } : {}),
      merge: settings.merge ?? DEFAULT_SETTINGS.merge,
      baseBranch: settings.baseBranch ?? DEFAULT_SETTINGS.baseBranch,
      autonomy: settings.autonomy ?? DEFAULT_AUTONOMY,
      alwaysEscalate: settings.alwaysEscalate ?? [],
      maxParallel: settings.maxParallel ?? DEFAULT_SETTINGS.maxParallel,
      backgroundWaitMin: settings.backgroundWaitMin ?? DEFAULT_SETTINGS.backgroundWaitMin,
      ...(settings.preview ? { preview: settings.preview } : {}),
      ...(settings.budget ? { budget: settings.budget } : {}),
      ...(settings.isolation ? { isolation: settings.isolation } : {}),
      ...(settings.container ? { container: settings.container } : {}),
    },
  }
}

export interface WorkerText {
  // The text between a leading `---` line and the next one. Absent when the file is all prompt.
  frontmatter?: string
  body: string
  // Where the frontmatter's first line and its closing `---` line start, for the writer.
  start: number
  end: number
}

export function splitFrontmatter(text: string): WorkerText | undefined {
  const lines = text.split('\n')
  const isFence = (line: string) => /^---[ \t]*\r?$/.test(line)
  if (!isFence(lines[0])) return { body: text, start: 0, end: 0 }
  const close = lines.findIndex((line, i) => i > 0 && isFence(line))
  if (close < 0) return undefined
  const start = lines[0].length + 1
  const inside = lines.slice(1, close)
  return {
    frontmatter: inside.join('\n'),
    body: lines.slice(close + 1).join('\n'),
    start,
    end: inside.reduce((at, line) => at + line.length + 1, start),
  }
}

const KIND_LIST = WORKER_KINDS.join(', ')

function parseWorker(name: string, text: string): { worker: ResolvedWorker; problems: LineProblem[] } {
  const parts = splitFrontmatter(text.replace(/^﻿/, ''))
  if (!parts) {
    const message = 'has a frontmatter that is never closed: add a second --- line after its keys'
    return { worker: {}, problems: [{ path: '', message, line: 1 }] }
  }
  const prompt = parts.body.trim()
  const withPrompt = prompt !== '' ? { prompt } : {}
  const builtin = isBuiltinWorker(name)
  // A worker that the factory does not have is only a prompt and a kind, so it needs both.
  const needed: LineProblem[] = builtin || prompt !== '' ? [] : [{ path: '', message: NO_PROMPT, line: 1 }]
  const noKind: LineProblem = { path: 'kind', message: KIND_REQUIRED, line: 1 }

  if (parts.frontmatter === undefined)
    return { worker: withPrompt, problems: builtin ? needed : [...needed, noKind] }

  const yaml = readYaml(parts.frontmatter)
  // The frontmatter starts on the second line of the file.
  const inFile = (p: LineProblem): LineProblem => ({ ...p, line: p.line + 1 })
  const problems = [...yaml.problems.map(inFile), ...needed]
  if (!yaml.readable || yaml.data === null) {
    if (yaml.readable && !builtin) problems.push(noKind)
    return { worker: withPrompt, problems }
  }
  const { data } = yaml
  if (!isObject(data)) {
    problems.push({ path: '', message: 'must have a frontmatter that is a mapping of keys', line: 2 })
    return { worker: {}, problems }
  }

  const found = unknownKeys(data, WORKER_KEYS, '')
  const worker: ResolvedWorker = {}
  if (isText(data.description)) worker.description = data.description.trim()
  else if ('description' in data) found.push({ path: 'description', message: 'must be a non-empty string' })

  // The kind of a built-in worker is its own: it may be left out or repeated.
  const own = builtinKind(name)
  let kind: WorkerKind | undefined = own
  if ('kind' in data) {
    if (!isWorkerKind(data.kind)) found.push({ path: 'kind', message: `must be one of: ${KIND_LIST}` })
    else if (own !== undefined && data.kind !== own)
      found.push({ path: 'kind', message: `cannot be changed for a built-in worker: its kind is always ${own}` })
    else kind = data.kind
  } else if (!builtin) found.push({ path: 'kind', message: KIND_REQUIRED })
  if (kind !== undefined) worker.kind = kind

  if (isValidModel(data.model)) worker.model = (data.model as string).trim()
  else if ('model' in data) found.push({ path: 'model', message: MODEL_PROBLEM })
  if ('command' in data) {
    // Without a valid kind there is nothing to judge, and the kind has its own problem.
    if (kind !== undefined && !canHaveCommand(kind))
      found.push({
        path: 'command',
        message: `is not allowed for a worker of kind ${kind} (allowed kinds: ${COMMAND_KINDS.join(', ')})`,
      })
    const checked = checkExternalAgent(data)
    if (checked.agent) Object.assign(worker, checked.agent)
    found.push(...checked.problems)
  } else if ('timeoutMin' in data) {
    found.push({ path: 'timeoutMin', message: 'needs a command: it is the time limit of that command' })
  }
  problems.push(...found.map((p) => inFile({ ...p, line: yaml.lineOf(p.path) })))
  return { worker: { ...worker, ...withPrompt }, problems }
}

const NO_PROMPT = "has no prompt: write the worker's instructions below the frontmatter"
const KIND_REQUIRED = `is required for a worker that the factory does not have: add kind: reviewer (or one of ${KIND_LIST})`

// ---- the factory ----

const whole = (file: string, message: string): FactoryProblem => ({ file, line: 1, path: '', message })

// Pure over strings: `factoryText` is undefined when there is no factory.yaml. Never throws.
export function parseFactory(input: {
  factoryText: string | undefined
  workers: WorkerSource[]
  readPrompt?: PromptReader
  paths?: FactoryPaths
}): FactoryResult {
  return result(factoryDetails(input))
}

// parseFactory with the details. `problems` are the ones found before parsing, such as a file that is a symlink.
export function factoryDetails(input: {
  factoryText: string | undefined
  workers: WorkerSource[]
  problems?: FactoryProblem[]
  readPrompt?: PromptReader
  paths?: FactoryPaths
}): FactoryDetails {
  const paths = input.paths ?? DEFAULT_PATHS
  const missing = whole(paths.factoryYaml, 'does not exist: create it with version: 1 and a name')
  return resolve({ ...input, paths, problems: input.problems ?? (input.factoryText === undefined ? [missing] : []) })
}

const result = ({ factory, problems }: FactoryDetails): FactoryResult =>
  factory ? { factory, problems } : { problems }

const WORKER_RULE = 'use lowercase letters, digits and -, starting with a letter or a digit'
const NOT_RUN = 'is a reviewer that no run uses: add it to reviewers in factory.yaml, or delete the file'

// The default list, and the one a `reviewers` key replaces.
const defaultReviewers = (): string[] => [...BUILTIN_REVIEWERS]

// `reviewers` of factory.yaml, checked against the workers. Problems say what to do and never show the value.
function checkReviewers(
  raw: RawReviewers | undefined,
  workers: Record<string, ResolvedWorker>,
  paths: FactoryPaths = DEFAULT_PATHS,
): { list: string[]; problems: LineProblem[] } {
  if (!raw?.present) return { list: defaultReviewers(), problems: [] }
  const at = (path: string, message: string): LineProblem => ({ path, message, line: raw.lineOf(path) })
  const { value } = raw
  if (!Array.isArray(value)) return { list: [], problems: [at('reviewers', 'must be a list of worker names')] }
  if (value.length === 0)
    return { list: [], problems: [at('reviewers', 'is empty: list at least one reviewer, so no approval rests on no review')] }
  const list: string[] = []
  const problems: LineProblem[] = []
  value.forEach((entry, i) => {
    const path = `reviewers[${i}]`
    if (!isText(entry)) return void problems.push(at(path, 'must be the name of a worker'))
    const name = entry.trim()
    if (list.includes(name)) return void problems.push(at(path, 'is listed twice: remove one of them'))
    const exists = isBuiltinWorker(name) || hasOwn(workers, name)
    if (!exists)
      return void problems.push(
        at(path, `is not a worker: add ${paths.workers}/<name>/worker.md with kind: reviewer, or use a built-in reviewer`),
      )
    const kind = isBuiltinWorker(name) ? builtinKind(name) : workers[name].kind
    // A worker file with a problem of its own has said so already.
    if (kind === undefined) return
    if (kind !== 'reviewer') return void problems.push(at(path, `is a worker of kind ${kind}, not a reviewer: list reviewers only`))
    list.push(name)
  })
  return { list, problems }
}

// Reads one stage prompt path, relative to `factory/`, with no symlink followed. Problems never hold the path.
export type PromptReader = (path: string) => { text?: string; problem?: string }

const STAGE_NAME_RULE = 'use lowercase letters, digits and -, starting with a letter or a digit'
const RESERVED_STAGE_LIST = RESERVED_STAGE_NAMES.join(', ')
// A relative path inside factory/: no absolute path, no `..` and no backslash that could hide one.
function isPromptPath(path: string): boolean {
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path) || path.includes('\\') || /[\0-\x1f\x7f]/.test(path)) return false
  const parts = path.split('/')
  return parts.length > 0 && parts.every((part) => part !== '' && part !== '.' && part !== '..')
}

interface RawStageEntry {
  name: string
  keyPath: string
  body: unknown
}

interface StageDraft {
  name: string
  keyPath: string
  resolved: ResolvedStage
  kind?: WorkerKind
  edges: { to: string; bounded: boolean }[]
}

function stageWorkerKind(name: string, workers: Record<string, ResolvedWorker>): WorkerKind | undefined {
  if (isBuiltinWorker(name)) return builtinKind(name)
  return hasOwn(workers, name) ? workers[name].kind : undefined
}

function isKnownStageWorker(name: string, workers: Record<string, ResolvedWorker>): boolean {
  return isBuiltinWorker(name) || (hasOwn(workers, name) && workers[name].kind !== undefined)
}

function checkStages(
  raw: RawStages,
  workers: Record<string, ResolvedWorker>,
  readPrompt?: PromptReader,
  paths: FactoryPaths = DEFAULT_PATHS,
): { stages?: Record<string, ResolvedStage>; problems: LineProblem[]; used: string[] } {
  const problems: LineProblem[] = []
  const at = (path: string, message: string): LineProblem => ({ path, message, line: raw.lineOf(path) })
  const value = raw.value
  if (!isObject(value)) {
    problems.push(at('stages', Array.isArray(value) ? 'must be a mapping of stage name to stage, not a list' : 'must be a mapping of stage name to stage'))
    return { problems, used: [] }
  }
  const entries = Object.entries(value)
  if (entries.length === 0) {
    problems.push(at('stages', 'is empty: add at least one stage'))
    return { problems, used: [] }
  }

  // Pass one: stage names, so a later stage can target any stage in the file.
  const valid: RawStageEntry[] = []
  for (const [name, body] of entries) {
    const keyPath = `stages.${keyText(name)}`
    if (!WORKER_NAME.test(name) || name.length > MAX_WORKER_NAME) {
      const rule = name.length > MAX_WORKER_NAME ? `use at most ${MAX_WORKER_NAME} characters` : STAGE_NAME_RULE
      problems.push(at(keyPath, `is not a valid stage name: ${rule}`))
      continue
    }
    if (isReservedStageName(name)) {
      problems.push(at(keyPath, `is a name that the factory keeps for something else: choose another (reserved: ${RESERVED_STAGE_LIST})`))
      continue
    }
    valid.push({ name, keyPath, body })
  }
  const stageNames = new Set(valid.map((s) => s.name))
  const isTarget = (target: string) =>
    (STAGE_TARGETS as readonly string[]).includes(target) || stageNames.has(target)

  const drafts: StageDraft[] = []
  const used: string[] = []
  for (const { name, keyPath, body } of valid) {
    const edges: StageDraft['edges'] = []
    const pushEdge = (target: string, bounded: boolean) => {
      if (stageNames.has(target)) edges.push({ to: target, bounded })
    }
    const p = (suffix: string) => `${keyPath}${suffix}`
    if (!isObject(body)) {
      problems.push(at(keyPath, 'must be a mapping of stage keys'))
      drafts.push({ name, keyPath, resolved: { next: '' }, edges })
      continue
    }

    for (const unknown of unknownKeys(body, STAGE_KEYS, keyPath)) problems.push(at(unknown.path, unknown.message))

    // worker or workers, exactly one of the two.
    const hasWorker = hasOwn(body, 'worker')
    const hasWorkers = hasOwn(body, 'workers')
    const named: string[] = []
    let kind: WorkerKind | undefined
    if (!hasWorker && !hasWorkers) {
      problems.push(at(keyPath, 'must have a worker or a workers list'))
    } else if (hasWorker && hasWorkers) {
      problems.push(at(p('.workers'), 'cannot be used together with worker: list the workers in one key or the other'))
    } else if (hasWorker) {
      if (!isText(body.worker)) problems.push(at(p('.worker'), 'must be the name of a worker'))
      else {
        const worker = body.worker.trim()
        if (!isKnownStageWorker(worker, workers))
          problems.push(at(p('.worker'), `is not a worker: add its ${paths.workers}/<name>/worker.md with a kind, or use a built-in worker`))
        else {
          named.push(worker)
          kind = stageWorkerKind(worker, workers)
        }
      }
    } else {
      const list = body.workers
      if (!Array.isArray(list)) problems.push(at(p('.workers'), 'must be a list of worker names'))
      else if (list.length === 0) problems.push(at(p('.workers'), 'is empty: list at least one worker'))
      else {
        const kinds = new Set<WorkerKind>()
        list.forEach((entry, i) => {
          const path = p(`.workers[${i}]`)
          if (!isText(entry)) {
            problems.push(at(path, 'must be the name of a worker'))
            return
          }
          const worker = entry.trim()
          if (named.includes(worker)) {
            problems.push(at(path, 'is listed twice: remove one of them'))
            return
          }
          if (!isKnownStageWorker(worker, workers)) {
            problems.push(
              at(path, `is not a worker: add its ${paths.workers}/<name>/worker.md with a kind, or use a built-in worker`),
            )
            return
          }
          named.push(worker)
          const k = stageWorkerKind(worker, workers)
          if (k !== undefined) kinds.add(k)
        })
        if (kinds.size > 1) problems.push(at(p('.workers'), 'must name workers of one kind'))
        kind = kinds.size === 1 ? [...kinds][0] : undefined
      }
    }
    for (const worker of named) if (!used.includes(worker)) used.push(worker)

    // next: a stage name, or a map from every verdict of the kind to a stage.
    let nextResolved: string | Record<string, string> | undefined
    const hasNext = hasOwn(body, 'next')
    if (!hasNext) problems.push(at(p('.next'), 'is required: add a stage name or a map of verdict to stage'))
    else {
      const nextRaw = body.next
      if (typeof nextRaw === 'string') {
        if (!isText(nextRaw)) problems.push(at(p('.next'), 'must be a stage name or a map of verdict to stage'))
        else {
          const target = nextRaw.trim()
          if (!isTarget(target))
            problems.push(at(p('.next'), 'is not a stage, land, or human: check the stage names and land/human'))
          else pushEdge(target, false)
          nextResolved = target
        }
      } else if (isObject(nextRaw)) {
        const verdicts = kind !== undefined ? STAGE_VERDICTS[kind] : undefined
        if (kind !== undefined && verdicts === undefined)
          problems.push(at(p('.next'), 'is a verdict map, which only a reviewer or approver stage may use: use a single next stage'))
        const map: Record<string, string> = {}
        const keys = Object.keys(nextRaw)
        if (verdicts) {
          for (const verdict of verdicts)
            if (!hasOwn(nextRaw, verdict))
              problems.push(at(p(`.next.${verdict}`), `is required: add the ${verdict} target`))
        } else if (keys.length === 0 && kind !== undefined) {
          problems.push(at(p('.next'), 'is empty: add a verdict target'))
        }
        for (const key of keys) {
          const path = p(`.next.${keyText(key)}`)
          if (verdicts && !verdicts.includes(key))
            problems.push(at(path, `is not a verdict of a ${kind} stage (verdicts: ${verdicts.join(', ')})`))
          const targetRaw = nextRaw[key]
          if (!isText(targetRaw)) {
            problems.push(at(path, 'must be a stage name'))
            continue
          }
          const target = targetRaw.trim()
          if (!isTarget(target))
            problems.push(at(path, 'is not a stage, land, or human: check the stage names and land/human'))
          else pushEdge(target, kind === 'reviewer' && key === 'changes')
          map[key] = target
        }
        nextResolved = map
      } else {
        problems.push(at(p('.next'), 'must be a stage name or a map of verdict to stage'))
      }
    }

    // maxReworks: only on a reviewer stage with a verdict map; default 2 there.
    let maxReworks: number | undefined
    const reviewerMap = kind === 'reviewer' && isObject(body.next)
    if (hasOwn(body, 'maxReworks')) {
      const rawMax = body.maxReworks
      const validMax = typeof rawMax === 'number' && Number.isInteger(rawMax) && rawMax >= 0 && rawMax <= MAX_STAGE_REWORKS
      if (!validMax) problems.push(at(p('.maxReworks'), `must be a whole number from 0 to ${MAX_STAGE_REWORKS}`))
      if (kind !== undefined && !reviewerMap)
        problems.push(at(p('.maxReworks'), 'is only allowed on a reviewer stage with a next map'))
      if (validMax && reviewerMap) maxReworks = rawMax
    }
    if (reviewerMap && maxReworks === undefined) maxReworks = DEFAULT_STAGE_REWORKS

    // checks: true or false. It never switches off the checks before landing.
    let checks: boolean | undefined
    if (hasOwn(body, 'checks')) {
      if (typeof body.checks === 'boolean') checks = body.checks
      else problems.push(at(p('.checks'), 'must be true or false'))
    }

    // station: where the stage sits on the Line's stations, else the display derives it from the worker kind.
    let station: StageStation | undefined
    if (hasOwn(body, 'station')) {
      if (isStageStation(body.station)) station = body.station
      else problems.push(at(p('.station'), `must be one of: ${STAGE_STATIONS.join(', ')}`))
    }

    // gate: always stops when there is no when; ask defaults to one clear question.
    let gate: ResolvedGate | undefined
    if (hasOwn(body, 'gate')) {
      const rawGate = body.gate
      if (!isObject(rawGate)) problems.push(at(p('.gate'), 'must be a mapping with when and ask'))
      else {
        for (const unknown of unknownKeys(rawGate, GATE_KEYS, p('.gate')))
          problems.push(at(unknown.path, unknown.message))
        let when: string | undefined
        let ask: string | undefined
        if (hasOwn(rawGate, 'when')) {
          if (isText(rawGate.when)) when = rawGate.when.trim()
          else problems.push(at(p('.gate.when'), 'must be a non-empty string'))
        }
        if (hasOwn(rawGate, 'ask')) {
          if (isText(rawGate.ask)) ask = rawGate.ask.trim()
          else problems.push(at(p('.gate.ask'), 'must be a non-empty string'))
        }
        gate = { ...(when !== undefined ? { when } : {}), ask: ask ?? DEFAULT_GATE_ASK }
      }
    }

    // prompt: text, or a file resolved inside factory/ with no symlink on the way.
    let prompt: string | undefined
    if (hasOwn(body, 'prompt')) {
      const rawPrompt = body.prompt
      if (typeof rawPrompt === 'string') {
        if (isText(rawPrompt)) prompt = rawPrompt.trim()
        else problems.push(at(p('.prompt'), 'must be a non-empty string or a mapping with file'))
      } else if (isObject(rawPrompt)) {
        for (const unknown of unknownKeys(rawPrompt, PROMPT_FILE_KEYS, p('.prompt')))
          problems.push(at(unknown.path, unknown.message))
        if (!hasOwn(rawPrompt, 'file'))
          problems.push(at(p('.prompt.file'), `is required: give a path under ${paths.dir}/`))
        else if (!isText(rawPrompt.file))
          problems.push(at(p('.prompt.file'), `must be a non-empty string: a path under ${paths.dir}/`))
        else {
          const path = rawPrompt.file.trim()
          if (!isPromptPath(path))
            problems.push(at(p('.prompt.file'), `must be a relative path inside ${paths.dir}/: no leading / and no ..`))
          else if (!readPrompt)
            problems.push(at(p('.prompt.file'), 'cannot be resolved from the factory text alone: load the factory from its repo'))
          else {
            const read = readPrompt(path)
            if (read.problem) problems.push(at(p('.prompt.file'), read.problem))
            else if (!isText(read.text)) problems.push(at(p('.prompt.file'), 'is empty: give the stage prompt some text'))
            else prompt = read.text.trim()
          }
        }
      } else {
        problems.push(at(p('.prompt'), 'must be a non-empty string or a mapping with file'))
      }
    }

    const resolved: ResolvedStage = {
      ...(hasWorker && isText(body.worker) ? { worker: body.worker.trim() } : {}),
      ...(hasWorkers && Array.isArray(body.workers)
        ? { workers: body.workers.filter(isText).map((w) => w.trim()) }
        : {}),
      ...(prompt !== undefined ? { prompt } : {}),
      ...(checks !== undefined ? { checks } : {}),
      ...(gate !== undefined ? { gate } : {}),
      ...(maxReworks !== undefined ? { maxReworks } : {}),
      ...(station !== undefined ? { station } : {}),
      next: nextResolved ?? '',
    }
    drafts.push({ name, keyPath, resolved, kind, edges })
  }

  // Reachability from the first stage, through every verdict target.
  const first = valid[0]
  if (first) {
    const byName = new Map(drafts.map((d) => [d.name, d]))
    const reached = new Set<string>([first.name])
    const queue = [first.name]
    while (queue.length > 0) {
      const name = queue.shift()!
      for (const edge of byName.get(name)?.edges ?? [])
        if (!reached.has(edge.to)) {
          reached.add(edge.to)
          queue.push(edge.to)
        }
    }
    for (const draft of drafts)
      if (!reached.has(draft.name))
        problems.push(at(draft.keyPath, 'cannot be reached from the first stage: add it to a next target, or remove the stage'))

    // A bounded reviewer `changes` loop ends at its limit; every other edge must end in land or human.
    const state = new Map<string, 'gray' | 'black'>()
    let looping: string | undefined
    const visit = (name: string): void => {
      if (looping !== undefined) return
      state.set(name, 'gray')
      for (const edge of byName.get(name)?.edges ?? []) {
        if (edge.bounded) continue
        const seen = state.get(edge.to)
        if (seen === 'gray') {
          looping = edge.to
          return
        }
        if (seen === undefined) visit(edge.to)
      }
      state.set(name, 'black')
    }
    for (const draft of drafts) {
      if (looping !== undefined) break
      if (reached.has(draft.name) && state.get(draft.name) === undefined) visit(draft.name)
    }
    if (looping !== undefined) {
      const draft = byName.get(looping)
      problems.push(
        at(draft?.keyPath ?? 'stages', 'can run for ever without reaching land or human: give the loop a bound with maxReworks, or route a verdict to land or human'),
      )
    }
  }

  if (problems.length > 0) return { problems, used }
  const stages: Record<string, ResolvedStage> = {}
  for (const draft of drafts) stages[draft.name] = draft.resolved
  return { stages, problems, used }
}

function resolve(input: {
  factoryText: string | undefined
  workers: WorkerSource[]
  problems: FactoryProblem[]
  readPrompt?: PromptReader
  paths?: FactoryPaths
}): FactoryDetails {
  const paths = input.paths ?? DEFAULT_PATHS
  const problems = [...input.problems]
  const parsed = input.factoryText === undefined ? undefined : parseRoot(input.factoryText.replace(/^﻿/, ''))
  for (const p of parsed?.problems ?? []) problems.push({ file: paths.factoryYaml, ...p })

  const workers: Record<string, ResolvedWorker> = {}
  const files: Record<string, string> = {}
  const models: Partial<Record<string, string>> = {}
  const agents: NonNullable<PartialSettings['agents']> = {}
  const sources = [...input.workers].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  for (const { name, text } of sources) {
    const folder = `${paths.workers}/${name}`
    if (!WORKER_NAME.test(name) || name.length > MAX_WORKER_NAME) {
      const rule = name.length > MAX_WORKER_NAME ? `use at most ${MAX_WORKER_NAME} characters` : WORKER_RULE
      problems.push(whole(folder, `is not a valid worker folder name: ${rule}`))
      continue
    }
    const file = `${folder}/${WORKER_FILE}`
    if (text === undefined) {
      problems.push(whole(file, 'does not exist: add it, or remove the folder'))
      continue
    }
    // A name the factory keeps for itself would overwrite one of its files or look like another agent.
    if (!isBuiltinWorker(name) && isReservedName(name))
      problems.push(whole(folder, `is a name that the factory uses for something else: choose another (reserved: ${RESERVED_NAMES.join(', ')})`))
    const { worker, problems: found } = parseWorker(name, text)
    for (const p of found) problems.push({ file, ...p })
    const kind = worker.kind ?? builtinKind(name)
    if (kind !== undefined) worker.kind = kind
    if (worker.model !== undefined) models[name] = worker.model
    const { command, timeoutMin } = worker
    if (canHaveCommand(kind) && command !== undefined && timeoutMin !== undefined) agents[name] = { command, timeoutMin }
    files[name] = file
    const { description, model = parsed?.model, ...rest } = worker
    workers[name] = {
      ...(description !== undefined ? { description } : {}),
      ...(model !== undefined ? { model } : {}),
      ...rest,
    }
  }

  const checked = checkReviewers(parsed?.reviewers, workers, paths)
  for (const p of checked.problems) problems.push({ file: paths.factoryYaml, ...p })
  const reviewers = parsed?.reviewers?.present && checked.problems.length > 0 ? defaultReviewers() : checked.list

  const stageCheck = parsed?.stages ? checkStages(parsed.stages, workers, input.readPrompt, paths) : undefined
  for (const p of stageCheck?.problems ?? []) problems.push({ file: paths.factoryYaml, ...p })

  // A worker file that no run uses: a reviewer outside the list (or no custom stage), or a new worker of another kind
  // (only a built-in name fills those roles without stages). A notice never stops a run.
  const notices: FactoryProblem[] = []
  for (const [name, worker] of Object.entries(workers)) {
    if (stageCheck !== undefined) {
      if (stageCheck.used.includes(name)) continue
      if (worker.kind === 'reviewer')
        notices.push(whole(files[name], 'is a reviewer that no stage uses: add it to a stage in factory.yaml, or delete the file'))
      else if (worker.kind !== undefined && !isBuiltinWorker(name))
        notices.push(whole(files[name], `is a worker of kind ${worker.kind} that no stage uses: add it to a stage, or delete the file`))
    } else if (worker.kind === 'reviewer' && !reviewers.includes(name)) notices.push(whole(files[name], NOT_RUN))
    else if (worker.kind !== undefined && worker.kind !== 'reviewer' && !isBuiltinWorker(name))
      notices.push(
        whole(files[name], `is a worker of kind ${worker.kind}, which no run uses yet: only the built-in ${worker.kind} fills that role`),
      )
  }

  if (problems.length > 0 || !parsed?.root) {
    problems.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line))
    return { problems, notices, settings: {} }
  }
  return {
    factory: { ...parsed.root, reviewers, ...(stageCheck?.stages ? { stages: stageCheck.stages } : {}), workers },
    problems,
    notices,
    uses: { reviewers: parsed.reviewers?.present === true, prompts: Object.values(workers).some((w) => w.prompt !== undefined) },
    settings: {
      ...parsed.settings,
      ...(Object.keys(models).length > 0 ? { models } : {}),
      ...(Object.keys(agents).length > 0 ? { agents } : {}),
    },
    ...(parsed.model !== undefined ? { defaultModel: parsed.model } : {}),
  }
}

// ---- the disk ----

const LINK = 'is a symbolic link, which is not followed: use a real file or folder inside the repo'

// Undefined when there is nothing there. Other errors throw, and the callers turn them into a problem.
function statOf(path: string): Stats | undefined {
  return lstatSync(path, { throwIfNoEntry: false })
}

// A file inside the repo, or a problem. Anything that is not a plain file is refused, so a pipe can never block a read.
function readPlainFile(root: string, file: string): { text?: string; problem?: FactoryProblem } {
  try {
    const stat = statOf(join(root, file))
    if (!stat) return {}
    if (stat.isSymbolicLink()) return { problem: whole(file, LINK) }
    if (!stat.isFile()) return { problem: whole(file, 'is not a file') }
    return { text: readFileSync(join(root, file), 'utf8') }
  } catch (e) {
    return { problem: whole(file, unreadable(e)) }
  }
}

// The error code only: the message of a system error holds the absolute path.
function unreadable(e: unknown): string {
  const code = (e as NodeJS.ErrnoException | undefined)?.code
  return `could not be read${typeof code === 'string' ? ` (${code})` : ''}`
}

function readWorkers(root: string, paths: FactoryPaths = DEFAULT_PATHS): { workers: WorkerSource[]; problems: FactoryProblem[] } {
  const workers: WorkerSource[] = []
  const problems: FactoryProblem[] = []
  try {
    const stat = statOf(absPath(root, paths.workers))
    if (!stat) return { workers, problems }
    if (stat.isSymbolicLink()) return { workers, problems: [whole(paths.workers, LINK)] }
    if (!stat.isDirectory()) return { workers, problems: [whole(paths.workers, 'is not a folder')] }
    for (const entry of readdirSync(absPath(root, paths.workers), { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue
      const folder = `${paths.workers}/${entry.name}`
      if (entry.isSymbolicLink()) {
        problems.push(whole(folder, LINK))
        continue
      }
      if (!entry.isDirectory()) continue
      const read = readPlainFile(root, `${folder}/${WORKER_FILE}`)
      if (read.problem) problems.push(read.problem)
      else workers.push({ name: entry.name, text: read.text })
    }
  } catch (e) {
    problems.push(whole(paths.workers, unreadable(e)))
  }
  return { workers, problems }
}

export interface FactorySources {
  factoryText: string | undefined
  workers: WorkerSource[]
  problems: FactoryProblem[]
  readPrompt?: PromptReader
  paths?: FactoryPaths
}

// Reads a prompt file under factory/ with lstat on every component, so no symlink is followed. Never echoes the path.
function readPromptFile(root: string, path: string, paths: FactoryPaths = DEFAULT_PATHS): { text?: string; problem?: string } {
  const parts = [...(paths.dir === '.' ? [] : paths.dir.split('/')), ...path.split('/')]
  try {
    let at = root
    for (let i = 0; i < parts.length; i++) {
      at = join(at, parts[i]!)
      const s = statOf(at)
      if (!s) {
        return {
          problem:
            i === parts.length - 1
              ? `does not exist: add the file under ${paths.dir}/`
              : `has a folder that does not exist: add it under ${paths.dir}/`,
        }
      }
      if (s.isSymbolicLink()) return { problem: LINK }
      if (i < parts.length - 1) {
        if (!s.isDirectory()) return { problem: 'has a parent that is not a folder' }
      } else if (!s.isFile()) return { problem: 'is not a plain file' }
    }
    const fd = openSync(at, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      if (!fstatSync(fd).isFile()) return { problem: 'is not a plain file' }
      return { text: readFileSync(fd, 'utf8') }
    } finally {
      closeSync(fd)
    }
  } catch (e) {
    return { problem: unreadable(e) }
  }
}

// The texts of the factory at `root`, and what could not be read. Never throws.
export function readFactorySources(root: string, paths: FactoryPaths = DEFAULT_PATHS): FactorySources {
  const file = readPlainFile(root, paths.factoryYaml)
  const { workers, problems } = readWorkers(root, paths)
  if (file.problem) problems.push(file.problem)
  else if (file.text === undefined) problems.push(whole(paths.factoryYaml, 'does not exist: create it with version: 1 and a name'))
  return { factoryText: file.text, workers, problems, readPrompt: (path) => readPromptFile(root, path, paths), paths }
}

// The factory of the repo at `root`, read from disk. Never throws.
export function loadFactory(root: string, paths: FactoryPaths = DEFAULT_PATHS): FactoryResult {
  return result(factoryDetails({ ...readFactorySources(root, paths), paths }))
}

// Whether something has the name, a broken symlink included. Something that cannot be looked at counts as there.
function isThere(path: string): boolean {
  try {
    return statOf(path) !== undefined
  } catch {
    return true
  }
}

// Whether factory.yaml is the repo's settings file. From then on factory/settings.json is never read, also when
// factory.yaml is invalid.
export function hasFactoryFile(root: string, paths: FactoryPaths = DEFAULT_PATHS): boolean {
  return isThere(absPath(root, paths.factoryYaml))
}

// loadFactory with the details, for a repo that has a factory.yaml.
export function inspectFactory(root: string, paths: FactoryPaths = DEFAULT_PATHS): FactoryDetails {
  const details = factoryDetails({ ...readFactorySources(root, paths), paths })
  if (hasFactoryFile(root, paths) && isThere(absPath(root, paths.settings)))
    details.notices.unshift(
      whole(paths.settings, `is ignored, because ${paths.factoryYaml} exists: delete it when you no longer need it`),
    )
  return details
}

// What the editor shows: nothing for a project without a factory.yaml, whose worker files nobody asked to check.
export function editorReport(root: string, paths: FactoryPaths = DEFAULT_PATHS): Pick<FactoryDetails, 'problems' | 'notices'> {
  return hasFactoryFile(root, paths) ? inspectFactory(root, paths) : { problems: [], notices: [] }
}

export function editorProblems(root: string, paths: FactoryPaths = DEFAULT_PATHS): FactoryProblem[] {
  return editorReport(root, paths).problems
}
