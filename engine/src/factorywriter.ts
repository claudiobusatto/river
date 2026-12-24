// What a save of the Models form, the Autopilot popover or the app's Settings page changes in factory/factory.yaml and the worker files. The
// texts are edited by hand-sized cuts, so comments, quotes and line endings outside the changed key stay as they are.
// Pure over strings apart from saveFiles. Never in a webview bundle: it needs `yaml` and Node.
import {
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { Pair, Scalar, YAMLSeq, isMap, isScalar, isSeq, parseDocument, type YAMLMap } from 'yaml'
import { isAutonomy } from './autonomy'
import { isAutopilotKey, levelOf } from './autopilot'
import {
  WORKER_FILE,
  factoryDetails,
  formatProblem,
  splitFrontmatter,
  type FactoryDetails,
  type FactorySources,
  type ResolvedFactory,
} from './factoryfile'
import { isHarness, type Harness } from './harness'
import { DEFAULT_PATHS, type FactoryPaths } from './layout'
import {
  AUTONOMY_PROBLEM,
  DEFAULT_AGENT_TIMEOUT_MIN,
  DEFAULT_SETTINGS,
  MAX_PARALLEL,
  MODEL_PROBLEM,
  cleanGlobs,
  isMaxParallel,
  isValidModel,
} from './settings'
import { builtinKind, hasOwn, isBuiltinWorker, isWorkerName, ownValue } from './workers'

export interface FileChange {
  file: string // repo-relative, with `/`
  text: string
}

// The files that change, none when the values are already there, or why nothing may be written.
export type FactoryWrite = { files: FileChange[] } | { error: string }

interface Edits {
  autonomy?: number
  alwaysEscalate?: string[]
  // '' removes the worker's own model. Only workers the factory has: see isWorker.
  models: Partial<Record<string, string>>
  // null removes the key, so the default applies again.
  maxParallel?: number | null
  harness?: Harness | null
  // Only the changed keys of a worker. A null command removes its time limit too.
  commands?: Record<string, { command?: string | null; timeoutMin?: number }>
}

// The path comes from a name that matches the worker rule and is a built-in role or a worker that has a file, never from
// the message as it came.
const workerFile = (name: string, paths: FactoryPaths = DEFAULT_PATHS) => `${paths.workers}/${name}/${WORKER_FILE}`
const isWorker = (factory: Pick<ResolvedFactory, 'workers'>, name: string) =>
  isWorkerName(name) && (isBuiltinWorker(name) || hasOwn(factory.workers, name))

// The Models form's Save. A value that the factory already resolves to is not written, so a key that is absent and gets
// its default stays absent.
export function writeFactoryForm(
  sources: FactorySources,
  value: { models: Partial<Record<string, string>>; autonomy: unknown; alwaysEscalate: unknown },
): FactoryWrite {
  return write(sources, ({ factory, settings }) => {
    if (!isAutonomy(value.autonomy)) return { error: AUTONOMY_PROBLEM }
    const checked = cleanGlobs(value.alwaysEscalate)
    if ('error' in checked) return checked
    const edits: Edits = { models: {} }
    if (value.autonomy !== factory.autonomy) edits.autonomy = value.autonomy
    if (!isDeepStrictEqual(checked.globs, factory.alwaysEscalate)) edits.alwaysEscalate = checked.globs
    // Only the workers that the message names: one that has no row in the form keeps its model.
    for (const [name, model] of Object.entries(value.models)) {
      if (!isWorker(factory, name)) continue
      const error = addModel(edits, settings.models, name, model ?? '')
      if (error !== undefined) return { error }
    }
    return edits
  })
}

// The popover's choice. The default level is written too, because the person picked it.
export function writeFactoryAutopilot(sources: FactorySources, key: unknown): FactoryWrite {
  return write(sources, ({ settings }) => {
    if (!isAutopilotKey(key)) return { error: 'autopilot must be every-stage, before-merge or when-green' }
    const level = levelOf(key)
    return level === settings.autonomy ? { models: {} } : { autonomy: level, models: {} }
  })
}

// One role's model, removed when `model` is empty.
export function writeFactoryRoleModel(sources: FactorySources, role: unknown, model: unknown): FactoryWrite {
  return write(sources, ({ settings, factory }) => {
    if (typeof role !== 'string' || !isWorker(factory, role)) return { error: 'models: not a factory role' }
    const edits: Edits = { models: {} }
    const error = addModel(edits, settings.models, role, model)
    return error === undefined ? edits : { error }
  })
}

export interface WorkerChange {
  model?: string // '' removes it
  command?: string // '' removes it, with its time limit
  timeoutMin?: number
}

// The Settings page's Save: only what the message names changes. A null `maxParallel` or `harness` goes back to
// the default.
export function writeFactorySettings(
  sources: FactorySources,
  value: { maxParallel?: number | null; harness?: Harness | null; workers?: Record<string, WorkerChange> },
): FactoryWrite {
  return write(sources, ({ factory, settings }) => {
    const edits: Edits = { models: {}, commands: {} }
    const { maxParallel } = value
    if (maxParallel !== undefined) {
      if (maxParallel !== null && !isMaxParallel(maxParallel))
        return { error: `maxParallel must be an integer from 1 to ${MAX_PARALLEL}` }
      if (maxParallel !== (settings.maxParallel ?? null)) edits.maxParallel = maxParallel
    }
    const { harness } = value
    if (harness !== undefined) {
      if (harness !== null && !isHarness(harness)) return { error: 'harness must be "claude" or "opencode"' }
      if (harness !== (settings.harness ?? null)) edits.harness = harness
    }
    for (const [name, change] of Object.entries(value.workers ?? {})) {
      if (!isWorker(factory, name)) return { error: `${JSON.stringify(name)} is not a worker of this factory` }
      if (change.model !== undefined) {
        const error = addModel(edits, settings.models, name, change.model)
        if (error !== undefined) return { error }
      }
      const now = ownValue(factory.workers, name)
      const command = change.command === undefined ? now?.command : change.command.trim() || undefined
      const edit: { command?: string | null; timeoutMin?: number } = {}
      if (command !== now?.command) edit.command = command ?? null
      if (command === undefined) {
        if (change.timeoutMin !== undefined) return { error: `${name}: a time limit needs a command` }
      } else if (change.timeoutMin !== undefined && change.timeoutMin !== now?.timeoutMin) edit.timeoutMin = change.timeoutMin
      if (Object.keys(edit).length > 0) edits.commands![name] = edit
    }
    return edits
  })
}

function addModel(
  edits: Edits,
  own: Partial<Record<string, string>> | undefined,
  role: string,
  model: unknown,
): string | undefined {
  const value = typeof model === 'string' ? model.trim() : undefined
  if (value === undefined || (value !== '' && !isValidModel(value))) return `models.${role} ${MODEL_PROBLEM}`
  if (value !== (ownValue(own, role) ?? '')) edits.models[role] = value
  return undefined
}

type Valid = FactoryDetails & { factory: ResolvedFactory }

function write(sources: FactorySources, choose: (before: Valid) => Edits | { error: string }): FactoryWrite {
  const paths = sources.paths ?? DEFAULT_PATHS
  const before = factoryDetails({ ...sources, paths })
  const { factory } = before
  // A form never edits a factory with a problem: it shows none of its values, so a save would wipe them.
  if (!factory || sources.factoryText === undefined) return refuse(before)
  const edits = choose({ ...before, factory })
  if ('error' in edits) return edits

  const files: FileChange[] = []
  // The prompt reader stays attached, so a stage prompt file under factory/ still resolves when the edited text is read
  // back. Without it a valid custom-stage repo could never save a form.
  const after = { factoryText: sources.factoryText, workers: [...sources.workers], readPrompt: sources.readPrompt, paths }
  try {
    const { autonomy, alwaysEscalate } = edits
    if (autonomy !== undefined) after.factoryText = setScalar(after.factoryText, 'autonomy', String(autonomy))
    if (alwaysEscalate) after.factoryText = setGlobs(after.factoryText, alwaysEscalate)
    const { maxParallel } = edits
    if (maxParallel === null) after.factoryText = withoutBom(after.factoryText, text => removeKey(text, 'maxParallel'))
    else if (maxParallel !== undefined) after.factoryText = setScalar(after.factoryText, 'maxParallel', String(maxParallel))
    if (edits.harness !== undefined) after.factoryText = setDefault(after.factoryText, 'harness', edits.harness)
    if (after.factoryText !== sources.factoryText) files.push({ file: paths.factoryYaml, text: after.factoryText })
    for (const role of new Set([...Object.keys(edits.models), ...Object.keys(edits.commands ?? {})])) {
      const model = ownValue(edits.models, role)
      const command = ownValue(edits.commands, role)
      const i = after.workers.findIndex(w => w.name === role)
      let text = i < 0 ? undefined : after.workers[i].text
      if (model !== undefined) text = setModel(text, model)
      if (command) text = setCommand(text, command)
      if (text === undefined) continue
      if (i < 0) after.workers.push({ name: role, text })
      else after.workers[i] = { name: role, text }
      files.push({ file: workerFile(role, paths), text })
    }
  } catch (e) {
    if (e instanceof CannotEdit) return { error: cannotEdit(paths) }
    throw e
  }

  // Read back what would be written: only the changed values may differ.
  const result = factoryDetails(after)
  if (!result.factory) return refuse(result)
  const { expected, models } = withEdits(before, factory, edits)
  if (!isDeepStrictEqual([result.factory, result.settings.models ?? {}], [expected, models]))
    return { error: cannotEdit(paths) }
  // The resolved harness is the same for `claude` and for no harness, so the key itself is checked too.
  if (edits.harness !== undefined && (result.settings.harness ?? null) !== edits.harness) return { error: cannotEdit(paths) }
  return { files }
}

const cannotEdit = (paths: FactoryPaths) => `${paths.factoryYaml} or a worker file is written in a way that this form cannot change safely. Edit it by hand. Nothing was saved.`
class CannotEdit extends Error {}

function refuse({ problems }: FactoryDetails): { error: string } {
  return { error: `${formatProblem(problems[0])}. Nothing was saved.` }
}

function withEdits(before: FactoryDetails, factory: ResolvedFactory, { autonomy, alwaysEscalate, maxParallel, harness, models, commands }: Edits) {
  const expected = structuredClone(factory)
  const own: Partial<Record<string, string>> = { ...before.settings.models }
  if (autonomy !== undefined) expected.autonomy = autonomy as ResolvedFactory['autonomy']
  if (alwaysEscalate) expected.alwaysEscalate = alwaysEscalate
  for (const [role, model] of Object.entries(models)) {
    if (model === undefined) continue
    if (model === '') delete own[role]
    else own[role] = model
    if (!hasOwn(expected.workers, role)) expected.workers[role] = { kind: builtinKind(role) }
    const worker = expected.workers[role]
    const now = own[role] ?? before.defaultModel
    if (now === undefined) delete worker.model
    else worker.model = now
  }
  if (harness !== undefined) expected.harness = harness ?? DEFAULT_SETTINGS.harness
  if (maxParallel !== undefined) expected.maxParallel = maxParallel ?? DEFAULT_SETTINGS.maxParallel
  for (const [role, { command, timeoutMin }] of Object.entries(commands ?? {})) {
    // A worker that gets a file also gets the factory's default model, as every worker with one has.
    if (!hasOwn(expected.workers, role))
      expected.workers[role] = { kind: builtinKind(role), ...(before.defaultModel !== undefined ? { model: before.defaultModel } : {}) }
    const worker = expected.workers[role]
    if (command === null) {
      delete worker.command
      delete worker.timeoutMin
      continue
    }
    if (command !== undefined) worker.command = command
    worker.timeoutMin = timeoutMin ?? worker.timeoutMin ?? DEFAULT_AGENT_TIMEOUT_MIN
  }
  return { expected, models: own }
}

// ---- text edits ----

const BOM = '﻿'
const eolOf = (text: string) => (text.includes('\r\n') ? '\r\n' : '\n')

// Offsets in the result are offsets in the text only without a BOM, so it is set apart.
function withoutBom(text: string, edit: (text: string) => string): string {
  return text.startsWith(BOM) ? BOM + edit(text.slice(1)) : edit(text)
}

function parse(text: string) {
  const doc = parseDocument(text, { keepSourceTokens: true, logLevel: 'silent' })
  if (doc.errors.length > 0 || (doc.contents !== null && !isMap(doc.contents))) throw new CannotEdit()
  return { doc, map: doc.contents as YAMLMap | null }
}

const pairOf = (map: YAMLMap | null, key: string): Pair | undefined =>
  map?.items.find(p => isScalar(p.key) && p.key.value === key)

// A JSON-style file is printed again: its comments, key order and values stay, its spacing may not.
function reprint(text: string, doc: ReturnType<typeof parse>['doc']): string {
  return String(doc.toString({ lineWidth: 0 })).replace(/\n/g, eolOf(text))
}

// A new key is quoted when the first one is, so JSON stays JSON.
function setNode(map: YAMLMap, key: string, value: Scalar | YAMLSeq) {
  const pair = pairOf(map, key)
  if (pair) {
    pair.value = value
    return
  }
  const first = map.items[0]?.key
  const isQuoted = isScalar(first) && first.type === 'QUOTE_DOUBLE'
  map.items.push(new Pair<unknown, unknown>(isQuoted ? quotedNode(key) : new Scalar(key), value))
}

const lineStart = (text: string, at: number) => text.lastIndexOf('\n', at - 1) + 1
const nextLine = (text: string, at: number) => {
  const i = text.indexOf('\n', at)
  return i < 0 ? text.length : i + 1
}

// The spaces before a node that must be the first thing on its line.
function indentAt(text: string, at: number): string {
  const indent = text.slice(lineStart(text, at), at)
  if (/[^ ]/.test(indent)) throw new CannotEdit()
  return indent
}

function rangeOf(node: unknown): [number, number, number] {
  const range = (node as { range?: [number, number, number] | null } | null)?.range
  if (!range) throw new CannotEdit()
  return range
}

// Adds lines after the last key of a block mapping, before any comment that closes the file.
function appendLines(text: string, map: YAMLMap | null, lines: string[]): string {
  const eol = eolOf(text)
  const [first] = map?.items ?? []
  const indent = first ? indentAt(text, rangeOf(first.key)[0]) : ''
  const end = map ? rangeOf(map)[2] : text.length
  const at = end === 0 || text[end - 1] === '\n' ? end : nextLine(text, end)
  const before = text.slice(0, at)
  const added = lines.map(line => indent + line + eol).join('')
  return before + (before === '' || before.endsWith('\n') ? '' : eol) + added + text.slice(at)
}

function setScalar(whole: string, key: string, value: string): string {
  return withoutBom(whole, text => {
    const { doc, map } = parse(text)
    if (map?.flow) {
      // A number stays a number in JSON.
      setNode(map, key, /^\d+$/.test(value) ? new Scalar(Number(value)) : quotedNode(value))
      return reprint(text, doc)
    }
    const pair = pairOf(map, key)
    if (!pair) return appendLines(text, map, [`${key}: ${value}`])
    if (!isScalar(pair.value)) throw new CannotEdit()
    const [start, end] = rangeOf(pair.value)
    const quote = /^['"]/.exec(text.slice(start, end))?.[0] ?? ''
    return text.slice(0, start) + quote + value + quote + text.slice(end)
  })
}

// `model` in a worker.md: '' removes the key and keeps the rest, also an empty frontmatter.
function setModel(whole: string | undefined, model: string): string {
  if (whole === undefined) return `---\nmodel: ${model}\n---\n`
  return withoutBom(whole, text => {
    const eol = eolOf(text)
    const parts = splitFrontmatter(text)
    if (!parts) throw new CannotEdit()
    if (parts.frontmatter === undefined) return `---${eol}model: ${model}${eol}---${eol}${text}`
    const inside = text.slice(parts.start, parts.end)
    const next = model === '' ? removeKey(inside, 'model') : setScalar(inside, 'model', model)
    return text.slice(0, parts.start) + (next === '' || next.endsWith('\n') ? next : next + eol) + text.slice(parts.end)
  })
}

// One key under `defaults`, removed when `value` is null. `defaults` goes with its last key.
function setDefault(whole: string, key: string, value: string | null): string {
  return withoutBom(whole, text => {
    const { doc, map } = parse(text)
    const eol = eolOf(text)
    const pair = pairOf(map, 'defaults')
    if (map?.flow) {
      if (value === null) {
        doc.deleteIn(['defaults', key])
        if (isMap(pair?.value) && pair.value.items.length === 0) doc.delete('defaults')
      } else doc.setIn(['defaults', key], quotedNode(value))
      return reprint(text, doc)
    }
    if (!pair) {
      if (value === null) throw new CannotEdit()
      return appendLines(text, map, ['defaults:', `  ${key}: ${value}`])
    }
    const defaults = pair.value
    if (!isMap(defaults)) throw new CannotEdit()
    const own = pairOf(defaults, key)
    if (own && value !== null) {
      const [start, end] = rangeOf(own.value)
      return text.slice(0, start) + value + text.slice(end)
    }
    if (!own && value === null) throw new CannotEdit()
    if (own && defaults.items.length === 1) {
      const start = rangeOf(pair.key)[0]
      indentAt(text, start)
      return text.slice(0, start) + text.slice(nextLine(text, defaults.flow ? rangeOf(defaults)[1] : rangeOf(own.value)[1]))
    }
    if (defaults.flow) {
      const [start, end] = rangeOf(defaults)
      const kept = defaults.items.filter(p => p !== own).map(p => text.slice(rangeOf(p.key)[0], rangeOf(p.value)[1]))
      return `${text.slice(0, start)}{ ${[...(value === null ? [] : [`${key}: ${value}`]), ...kept].join(', ')} }${text.slice(end)}`
    }
    if (own) {
      const start = rangeOf(own.key)[0]
      indentAt(text, start)
      return text.slice(0, lineStart(text, start)) + text.slice(nextLine(text, rangeOf(own.value)[1]))
    }
    const first = rangeOf(defaults.items[0].key)[0]
    const indent = indentAt(text, first)
    return `${text.slice(0, first)}${key}: ${value}${eol}${indent}${text.slice(first)}`
  })
}

// `command` and `timeoutMin` in a worker.md, with the rest of the file kept.
function setCommand(whole: string | undefined, edit: { command?: string | null; timeoutMin?: number }): string {
  return withoutBom(whole ?? '---\n---\n', text => {
    const eol = eolOf(text)
    const parts = splitFrontmatter(text)
    if (!parts) throw new CannotEdit()
    let inside = parts.frontmatter === undefined ? '' : text.slice(parts.start, parts.end)
    const fresh = inside === ''
    if (edit.command === null) {
      inside = removeKey(inside, 'command')
      if (pairOf(parse(inside).map, 'timeoutMin')) inside = removeKey(inside, 'timeoutMin')
    } else {
      if (edit.command !== undefined) inside = setQuoted(inside, 'command', edit.command)
      if (edit.timeoutMin !== undefined) inside = setScalar(inside, 'timeoutMin', String(edit.timeoutMin))
    }
    if (fresh) inside = inside.replace(/\n/g, eol)
    if (inside !== '' && !inside.endsWith('\n')) inside += eol
    if (parts.frontmatter === undefined) return `---${eol}${inside}---${eol}${text}`
    return text.slice(0, parts.start) + inside + text.slice(parts.end)
  })
}

// Text that may hold any character, such as a shell command: always written in double quotes.
function setQuoted(text: string, key: string, value: string): string {
  const { doc, map } = parse(text)
  if (map?.flow) {
    setNode(map, key, quotedNode(value))
    return reprint(text, doc)
  }
  const pair = pairOf(map, key)
  if (!pair) return appendLines(text, map, [`${key}: ${quoted(value)}`])
  // A block scalar (`|`, `>`) takes up lines of its own.
  if (!isScalar(pair.value) || pair.value.type?.startsWith('BLOCK')) throw new CannotEdit()
  const [start, end] = rangeOf(pair.value)
  return text.slice(0, start) + quoted(value) + text.slice(end)
}

function removeKey(text: string, key: string): string {
  const { doc, map } = parse(text)
  const pair = pairOf(map, key)
  if (!pair) throw new CannotEdit()
  if (map!.flow) {
    doc.delete(key)
    return reprint(text, doc)
  }
  const start = rangeOf(pair.key)[0]
  indentAt(text, start)
  return text.slice(0, lineStart(text, start)) + text.slice(nextLine(text, rangeOf(pair.value)[1]))
}

// JSON strings are YAML double-quoted strings, and a glob such as `*.md` needs the quotes.
const quoted = (glob: string) => JSON.stringify(glob)

function setGlobs(whole: string, globs: string[]): string {
  return withoutBom(whole, text => {
    const { doc, map } = parse(text)
    const key = 'alwaysEscalate'
    const pair = pairOf(map, key)
    if (map?.flow) {
      const seq = pair && isSeq(pair.value) ? pair.value : new YAMLSeq()
      seq.items = globItems(seq, globs, quotedNode)
      seq.flow = true
      if (!pair) setNode(map, key, seq)
      return reprint(text, doc)
    }
    if (!pair) {
      // An absent list that stays empty never gets here: it has not changed.
      return appendLines(text, map, [`${key}:`, ...globs.map(g => `  - ${quoted(g)}`)])
    }
    const seq = pair.value
    if (!isSeq(seq)) throw new CannotEdit()
    return seq.flow ? setFlowGlobs(text, pair, seq, globs) : setBlockGlobs(text, pair, seq, globs)
  })
}

// JSON has no other kind of string.
function quotedNode(value: string): Scalar {
  const node = new Scalar(value)
  node.type = 'QUOTE_DOUBLE'
  return node
}

const globOf = (item: unknown) => (isScalar(item) && typeof item.value === 'string' ? item.value.trim() : undefined)

// The list in its new order: the item that is already there for a kept glob, and a new one for the others.
function globItems<T>(seq: YAMLSeq, globs: string[], make: (glob: string) => T): (Scalar | T)[] {
  return globs.map(g => (seq.items.find(item => globOf(item) === g) as Scalar | undefined) ?? make(g))
}

function setFlowGlobs(text: string, pair: Pair, seq: YAMLSeq, globs: string[]): string {
  const [start, end] = rangeOf(seq)
  const items = globItems(seq, globs, g => g)
  const source = (item: Scalar | string) =>
    typeof item === 'string' ? quoted(item) : text.slice(rangeOf(item)[0], rangeOf(item)[1])
  const comments = (c: string | null | undefined) =>
    (c ?? '').split('\n').flatMap(line => (line === '' ? [] : [`#${line}`]))
  // The library adds the comments after the bracket to the ones inside it. Those are not part of the list.
  const outside = text.slice(end, rangeOf(seq)[2]).split('\n').filter(line => /^\s*#/.test(line)).length
  const last = comments(seq.comment)
  last.length -= Math.min(outside, last.length)
  const hasComments = last.length > 0 || seq.items.some(i => isScalar(i) && (i.comment || i.commentBefore))
  let list = `[${items.map(source).join(', ')}]`
  if (hasComments) {
    // One entry a line, so each comment ends with its own line.
    const base = indentAt(text, rangeOf(pair.key)[0])
    const lines = items.flatMap(item => {
      const kept = typeof item === 'string' ? undefined : item
      const [own, ...more] = comments(kept?.comment)
      return [...comments(kept?.commentBefore), `${source(item)},${own ? ` ${own}` : ''}`, ...more]
    })
    list = ['[', ...[...lines, ...last].map(line => `${base}  ${line}`), `${base}]`].join(eolOf(text))
  }
  return text.slice(0, start) + list + text.slice(end)
}

interface SeqToken {
  items: { start: { type: string; offset: number }[] }[]
}

// Each entry keeps its own line and the comment lines above it. The comments above a removed entry stay too, because
// they may be about the entries after it.
function setBlockGlobs(text: string, pair: Pair, seq: YAMLSeq, globs: string[]): string {
  const eol = eolOf(text)
  const tokens = (seq.srcToken as unknown as SeqToken | undefined)?.items ?? []
  const dashes = tokens.flatMap(t => t.start.filter(s => s.type === 'seq-item-ind').map(s => s.offset))
  if (dashes.length === 0 || dashes.length !== seq.items.length) throw new CannotEdit()
  const indent = indentAt(text, dashes[0])
  const start = lineStart(text, dashes[0])

  const kept = new Map<string, string>()
  let above = ''
  let end = start
  seq.items.forEach((item, i) => {
    const own = lineStart(text, dashes[i])
    indentAt(text, dashes[i])
    above += text.slice(end, own)
    end = nextLine(text, rangeOf(item)[1])
    const glob = globOf(item)
    if (glob === undefined || !globs.includes(glob) || kept.has(glob)) return
    const line = text.slice(own, end)
    kept.set(glob, above + (line.endsWith('\n') ? line : line + eol))
    above = ''
  })
  const rest = text.slice(end)
  if (globs.length === 0) {
    const colon = text.indexOf(':', rangeOf(pair.key)[1])
    return `${text.slice(0, colon + 1)} []${text.slice(colon + 1, start)}${above}${rest}`
  }
  const lines = globs.map(g => kept.get(g) ?? `${indent}- ${quoted(g)}${eol}`).join('') + above
  // A file that had no line break at its end still has none.
  const open = rest === '' && !text.endsWith('\n') && lines.endsWith(eol)
  return text.slice(0, start) + (open ? lines.slice(0, -eol.length) : lines) + rest
}

// ---- the disk ----

const codeOf = (e: unknown) => {
  const code = (e as NodeJS.ErrnoException | undefined)?.code
  return typeof code === 'string' ? ` (${code})` : ''
}

// Writes the files of a save, or none of them: when one fails, the ones before it get their old content back. Returns
// why it failed. Links are never followed, so nothing is written outside the repo. With `onlyNew` a file that exists is
// a failure too.
export function saveFiles(root: string, files: FileChange[], onlyNew = false): string | undefined {
  const undo: (() => void)[] = []
  for (const { file, text } of files) {
    try {
      makeFolders(root, dirname(file), undo)
      const path = join(root, file)
      const stat = lstatSync(path, { throwIfNoEntry: false })
      if (stat && !stat.isFile()) throw new Error('not a plain file')
      const old = stat && !onlyNew ? readFileSync(path) : undefined
      const flags = old
        ? constants.O_WRONLY | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0)
        : constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL
      const fd = openSync(path, flags, 0o666)
      undo.push(() => (old ? writeFileSync(path, old) : rmSync(path, { force: true })))
      try {
        writeFileSync(fd, text)
      } finally {
        closeSync(fd)
      }
    } catch (e) {
      const end = undoAll(undo) ? 'Nothing was saved.' : 'A file before it could not be put back: check git diff.'
      return `${file} could not be written${codeOf(e)}. ${end}`
    }
  }
  return undefined
}

// Each folder of a repo-relative path that does not exist yet, one by one, so a link in the path is seen.
function makeFolders(root: string, folder: string, undo: (() => void)[]) {
  let path = root
  for (const name of folder.split('/')) {
    path = join(path, name)
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (stat?.isDirectory()) continue
    if (stat) throw new Error('not a plain folder')
    mkdirSync(path)
    const made = path
    undo.push(() => rmdirSync(made))
  }
}

function undoAll(undo: (() => void)[]): boolean {
  let ok = true
  for (const step of undo.reverse()) {
    try {
      step()
    } catch {
      ok = false
    }
  }
  return ok
}
