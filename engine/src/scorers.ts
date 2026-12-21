// Stage scorers: `factory/scorers/<name>/scorer.md` rubrics, deterministic sampling and result validation. Pure: no
// vscode, no Node, no fs and no DOM; the CLI reads and writes the files. Every function accepts untrusted text and
// never throws, and problems never hold a value from the file.
import { LineCounter, isAlias, isMap, isScalar, isSeq, parseAllDocuments, type Node } from 'yaml'
import { MODEL_PROBLEM, isValidModel } from './settings'

export const SCORER_TARGETS = ['spec', 'build', 'reviews', 'verify', 'task'] as const
export type ScorerTarget = (typeof SCORER_TARGETS)[number]

export function isScorerTarget(v: unknown): v is ScorerTarget {
  return typeof v === 'string' && (SCORER_TARGETS as readonly string[]).includes(v)
}

export const SCORER_NAME = /^[a-z0-9][a-z0-9-]*$/
export const MAX_SCORER_NAME = 100

export function isScorerName(v: unknown): v is string {
  return typeof v === 'string' && v.length <= MAX_SCORER_NAME && SCORER_NAME.test(v)
}

export const DEFAULT_SAMPLING_RATE = 100
export const MAX_RATIONALE_CHARS = 2000
export const SCORER_KEYS = ['name', 'targets', 'samplingRate', 'passingScore', 'labels', 'model'] as const

export interface ScorerLabel {
  value: string
  score: number
}

export interface Scorer {
  name: string
  targets: ScorerTarget[]
  samplingRate: number
  passingScore: number
  labels: ScorerLabel[]
  model?: string
  rubric: string
  path: string
  version: string
}

// Same shape as FactoryProblem, so formatProblem prints it the same way.
export interface ScorerProblem {
  file: string
  line: number
  path: string
  message: string
}

interface LineProblem {
  path: string
  message: string
  line: number
}

const DEFAULT_DIR = 'factory/scorers'

const whole = (file: string, line: number, message: string): LineProblem => ({ path: '', message, line })

// ASCII only: control characters never reach a terminal as they are.
function escapeText(s: string): string {
  return JSON.stringify(s).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

function keyText(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : escapeText(key)
}

function scorerFile(dir: unknown, folder: unknown): string {
  const base = (typeof dir === 'string' ? dir : DEFAULT_DIR).replace(/\/+$/, '')
  const name = typeof folder === 'string' ? folder : ''
  return base === '' || base === '.' ? `${name}/scorer.md` : `${base}/${name}/scorer.md`
}

// ---- YAML frontmatter ----

const MAX_DEPTH = 50

interface Yaml {
  readable: boolean
  data?: unknown
  problems: LineProblem[]
  lineOf(path: string): number
}

// One document of plain data with the line of every key path, following the rules of factoryfile.ts: anchors, aliases
// and tags are refused, duplicate keys are reported at their path, and library messages (which quote the file) are
// never passed on.
function readYaml(text: string): Yaml {
  const problems: LineProblem[] = []
  const lines = new Map<string, number>()
  const lineOf = (path: string) => lines.get(path) ?? lines.get(path.replace(/\.[^.]*$/, '')) ?? 1
  const unreadable = (found: LineProblem[]): Yaml => ({ readable: false, problems: found, lineOf })
  const tooDeep = 'is nested too deeply'
  try {
    const counter = new LineCounter()
    const lineAt = (offset: number) => Math.max(1, counter.linePos(offset).line)
    const parsed = parseAllDocuments(`${text}\n`, {
      lineCounter: counter,
      prettyErrors: false,
      uniqueKeys: false,
      logLevel: 'silent',
    })
    const docs = [...parsed]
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
    return unreadable([{ path: '', message: 'could not be read as YAML', line: 1 }])
  }
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

// The normalized text the version hashes: BOM removed and CRLF turned into LF.
function normalizedText(text: unknown): string {
  return typeof text === 'string' ? text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n') : ''
}

// ---- hashing ----

// FNV-1a 32-bit over UTF-16 code units, unsigned.
export function fnv1a32(text: string): number {
  const s = typeof text === 'string' ? text : ''
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

export function scorerVersion(text: string): string {
  return (fnv1a32(normalizedText(text)) >>> 0).toString(16).padStart(8, '0')
}

// ---- parsing one scorer.md ----

function splitFence(text: string): { frontmatter?: string; body?: string; closeLine?: number; problem?: { line: number; message: string } } {
  const norm = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const lines = norm.split('\n')
  const isFence = (line: string) => /^---[ \t]*$/.test(line)
  if (!isFence(lines[0] ?? '')) {
    return { problem: { line: 1, message: 'must start with a --- line and a YAML frontmatter mapping' } }
  }
  const close = lines.findIndex((line, i) => i > 0 && isFence(line))
  if (close < 0) {
    return { problem: { line: 1, message: 'has a frontmatter that is never closed: add a second --- line after its keys' } }
  }
  return { frontmatter: lines.slice(1, close).join('\n'), body: lines.slice(close + 1).join('\n'), closeLine: close + 1 }
}

const NAME_RULE = `must be a non-empty scorer name: lowercase letters, digits and -, starting with a letter or a digit, at most ${MAX_SCORER_NAME} characters`
const TARGET_LIST = SCORER_TARGETS.join(', ')
const KNOWN_KEYS = SCORER_KEYS.join(', ')

function parseScorerInner(
  folder: string,
  text: string,
  dir?: string,
): { scorer?: Scorer; problems: ScorerProblem[] } {
  const file = scorerFile(dir, folder)
  const problems: LineProblem[] = []
  if (typeof text !== 'string') {
    return { problems: [{ file, line: 1, path: '', message: 'must be text' }] }
  }
  const parts = splitFence(text)
  if (parts.problem) {
    return { problems: [{ file, line: parts.problem.line, path: '', message: parts.problem.message }] }
  }
  const body = (parts.body ?? '').trim()
  if (body === '') {
    return { problems: [{ file, line: 1, path: '', message: 'rubric must be non-empty: write it below the closing --- line' }] }
  }

  const yaml = readYaml(parts.frontmatter ?? '')
  // The frontmatter starts on the second line of the file. An error the parser places on the newline appended
  // after the frontmatter belongs to its last line, never to the closing fence.
  const maxFrontmatterLine = Math.max(2, (parts.closeLine ?? 2) - 1)
  const inFile = (p: LineProblem): LineProblem => ({ ...p, line: Math.min(p.line + 1, maxFrontmatterLine) })
  const yamlProblems = yaml.problems.map(inFile)
  if (!yaml.readable) {
    return { problems: [...yamlProblems.map((p) => ({ file, ...p }))].sort(compareProblems) }
  }
  if (yaml.data === null || !isObject(yaml.data)) {
    return {
      problems: [...yamlProblems.map((p) => ({ file, ...p })), { file, line: 2, path: '', message: 'must have a frontmatter that is a mapping of keys' }].sort(
        compareProblems,
      ),
    }
  }
  const data = yaml.data
  const found: LineProblem[] = []
  const at = (path: string, message: string) => found.push({ path, message, line: yaml.lineOf(path) })

  for (const key of Object.keys(data)) {
    if (!(SCORER_KEYS as readonly string[]).includes(key)) {
      at(keyText(key), `is not a known key (known: ${KNOWN_KEYS})`)
    }
  }

  let name: string | undefined
  if (!('name' in data)) at('name', 'is required: add a name')
  else if (!isText(data.name) || !isScorerName(data.name.trim())) at('name', NAME_RULE)
  else if (data.name.trim() !== folder) at('name', 'must equal the scorer folder name')
  else name = data.name.trim()

  let targets: ScorerTarget[] | undefined
  if (!('targets' in data)) at('targets', `is required: list at least one target (${TARGET_LIST})`)
  else if (!Array.isArray(data.targets)) at('targets', `must be a list of targets (${TARGET_LIST})`)
  else if (data.targets.length === 0) at('targets', `is empty: list at least one target (${TARGET_LIST})`)
  else {
    const list: ScorerTarget[] = []
    data.targets.forEach((entry, i) => {
      const path = `targets[${i}]`
      const value = typeof entry === 'string' ? entry.trim() : ''
      if (!isScorerTarget(value)) {
        at(path, `must be one of: ${TARGET_LIST}`)
        return
      }
      if (list.includes(value)) {
        at(path, 'is listed twice: remove one of them')
        return
      }
      list.push(value)
    })
    if (list.length > 0) targets = list
  }

  let samplingRate = DEFAULT_SAMPLING_RATE
  if ('samplingRate' in data) {
    if (!isFiniteNumber(data.samplingRate) || data.samplingRate < 0 || data.samplingRate > 100) {
      at('samplingRate', 'must be a number from 0 to 100')
    } else samplingRate = data.samplingRate
  }

  let passingScore: number | undefined
  if (!('passingScore' in data)) at('passingScore', 'is required: add a finite number')
  else if (!isFiniteNumber(data.passingScore)) at('passingScore', 'must be a finite number')
  else passingScore = data.passingScore

  let labels: ScorerLabel[] | undefined
  if (!('labels' in data)) at('labels', 'is required: add at least two labels with value and score')
  else if (!Array.isArray(data.labels)) at('labels', 'must be a list of at least two labels')
  else if (data.labels.length < 2) at('labels', 'must have at least 2 labels')
  else {
    const list: ScorerLabel[] = []
    const values = new Set<string>()
    const scores = new Set<number>()
    let entriesOk = true
    let scoresOk = true
    data.labels.forEach((raw, i) => {
      const path = `labels[${i}]`
      if (!isObject(raw)) {
        at(path, 'must be a mapping with value and score')
        entriesOk = false
        return
      }
      for (const key of Object.keys(raw)) {
        if (key !== 'value' && key !== 'score') at(path, 'has an unknown key (known: value, score)')
      }
      let value: string | undefined
      if (!isText(raw.value)) {
        at(`${path}.value`, 'must be a non-empty string')
        entriesOk = false
      } else {
        value = raw.value.trim()
        if (values.has(value)) {
          at(`${path}.value`, 'is a duplicate label value: use a different value')
          entriesOk = false
        }
      }
      let score: number | undefined
      if (!isFiniteNumber(raw.score)) {
        at(`${path}.score`, 'must be a finite number')
        entriesOk = false
        scoresOk = false
      } else {
        score = raw.score
        if (scores.has(score)) {
          at(`${path}.score`, 'is a duplicate label score: use a different score')
          entriesOk = false
        }
      }
      if (value !== undefined) values.add(value)
      if (score !== undefined) scores.add(score)
      if (value !== undefined && score !== undefined) list.push({ value, score })
    })
    if (scoresOk && list.length >= 2 && passingScore !== undefined) {
      const above = list.some((l) => l.score >= passingScore!)
      const below = list.some((l) => l.score < passingScore!)
      if (!above || !below) {
        at('labels', 'needs at least one label at or above passingScore and one below')
      }
    }
    if (entriesOk && list.length >= 2) labels = list
  }

  let model: string | undefined
  if ('model' in data) {
    if (isValidModel(data.model)) model = (data.model as string).trim()
    else at('model', MODEL_PROBLEM)
  }

  const problemsAll = [...yamlProblems, ...found.map(inFile)].map((p) => ({ file, ...p }))
  problemsAll.sort(compareProblems)
  if (problemsAll.length > 0) return { problems: problemsAll }

  return {
    scorer: {
      name: name!,
      targets: targets!,
      samplingRate,
      passingScore: passingScore!,
      labels: labels!,
      ...(model !== undefined ? { model } : {}),
      rubric: body,
      path: file,
      version: scorerVersion(text),
    },
    problems: [],
  }
}

function compareProblems(a: ScorerProblem, b: ScorerProblem): number {
  return (
    (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) ||
    a.line - b.line ||
    (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) ||
    (a.message < b.message ? -1 : a.message > b.message ? 1 : 0)
  )
}

export function parseScorer(folder: string, text: string, dir?: string): { scorer?: Scorer; problems: ScorerProblem[] } {
  try {
    return parseScorerInner(folder, text, dir)
  } catch {
    const file = scorerFile(dir, typeof folder === 'string' ? folder : '')
    return { problems: [{ file, line: 1, path: '', message: 'could not be read as a scorer' }] }
  }
}

export interface ScorerSource {
  name: string
  text: string | undefined
  problem?: string
}

export function validateScorers(
  files: ScorerSource[],
  dir?: string,
): { scorers: Scorer[]; problems: ScorerProblem[] } {
  const scorers: Scorer[] = []
  const problems: ScorerProblem[] = []
  const seen = new Set<string>()
  for (const source of Array.isArray(files) ? files : []) {
    if (!source || typeof source !== 'object') continue
    const folder = typeof source.name === 'string' ? source.name : ''
    const file = scorerFile(dir, folder)
    if (typeof source.problem === 'string' && source.problem !== '') {
      problems.push({ file, line: 1, path: '', message: source.problem })
      continue
    }
    if (typeof source.text !== 'string') {
      problems.push({ file, line: 1, path: '', message: 'scorer.md is missing: add it, or remove the folder' })
      continue
    }
    const parsed = parseScorer(folder, source.text, dir)
    for (const p of parsed.problems) problems.push(p)
    if (!parsed.scorer) continue
    if (seen.has(parsed.scorer.name)) {
      problems.push({ file: parsed.scorer.path, line: 2, path: 'name', message: 'is a duplicate scorer name: choose a unique name' })
      continue
    }
    seen.add(parsed.scorer.name)
    scorers.push(parsed.scorer)
  }
  scorers.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  problems.sort(compareProblems)
  return { scorers, problems }
}

// ---- sampling and selection ----

export function isSampled(samplingRate: number, jobId: string): boolean {
  return typeof samplingRate === 'number' && samplingRate > 0 && fnv1a32(jobId) % 100 < samplingRate
}

export function isFinishedStage(stage: unknown): boolean {
  return stage === 'merged' || stage === 'needs-human'
}

export function matchingTargets(
  scorer: Pick<Scorer, 'targets'>,
  present: ReadonlySet<ScorerTarget> | Partial<Record<ScorerTarget, boolean>>,
): ScorerTarget[] {
  const declared = Array.isArray(scorer?.targets) ? scorer.targets : []
  const has = (t: ScorerTarget): boolean => {
    if (!present || typeof present !== 'object') return false
    if (typeof (present as { has?: unknown }).has === 'function') {
      return (present as ReadonlySet<ScorerTarget>).has(t)
    }
    return hasOwn(present, t) && (present as Partial<Record<ScorerTarget, boolean>>)[t] === true
  }
  return declared.filter(isScorerTarget).filter(has)
}

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key)
}

export function selectDueScorers(
  scorers: readonly Scorer[],
  jobId: string,
  finished: boolean,
  present: ReadonlySet<ScorerTarget> | Partial<Record<ScorerTarget, boolean>>,
): { scorer: Scorer; targets: ScorerTarget[] }[] {
  if (!finished) return []
  const out: { scorer: Scorer; targets: ScorerTarget[] }[] = []
  for (const scorer of Array.isArray(scorers) ? scorers : []) {
    if (!scorer || typeof scorer !== 'object' || typeof scorer.name !== 'string') continue
    if (!isSampled(scorer.samplingRate, jobId)) continue
    const targets = matchingTargets(scorer, present)
    if (targets.length === 0) continue
    out.push({ scorer, targets })
  }
  return out.sort((a, b) => (a.scorer.name < b.scorer.name ? -1 : a.scorer.name > b.scorer.name ? 1 : 0))
}

// ---- results and display parsing ----

export interface ScoreResult {
  label: string
  score: number
  rationale: string
}

export interface StoredScore {
  label?: string
  score?: number
  rationale?: string
  error?: string
  version?: string
}

// Control characters other than newline and tab become spaces; CRLF becomes LF; the text is trimmed and bounded.
export function normalizeRationale(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value
    .replace(/\r\n/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, ' ')
    .trim()
    .slice(0, MAX_RATIONALE_CHARS)
}

function labelList(scorer: Pick<Scorer, 'labels'> | undefined): ScorerLabel[] {
  const labels = scorer && Array.isArray(scorer.labels) ? scorer.labels : []
  return labels.filter(
    (l): l is ScorerLabel =>
      isObject(l) && typeof l.value === 'string' && l.value.trim() !== '' && typeof l.score === 'number' && Number.isFinite(l.score),
  )
}

export function parseScoreResult(
  text: string | undefined,
  scorer: Pick<Scorer, 'labels'>,
): { result?: ScoreResult; problems: string[] } {
  try {
    if (typeof text !== 'string' || text.trim() === '') {
      return { problems: ['result file is missing or empty'] }
    }
    if (text.trimStart().startsWith('```')) {
      return { problems: ['result must be one JSON object with no markdown fence'] }
    }
    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch {
      return { problems: ['result is not valid JSON'] }
    }
    if (!isObject(raw)) return { problems: ['result must be one JSON object'] }

    const problems: string[] = []
    const labels = labelList(scorer)
    let matched: ScorerLabel | undefined
    if (typeof raw.label !== 'string' || raw.label.trim() === '') {
      problems.push('label must be one of the scorer label values')
    } else {
      const label = raw.label.trim()
      matched = labels.find((l) => l.value === label)
      if (!matched) problems.push('label must be one of the scorer label values')
    }
    if (!isFiniteNumber(raw.score)) {
      problems.push('score must be a finite number')
    } else if (matched && raw.score !== matched.score) {
      problems.push('score must equal the chosen label score')
    }
    const rationale = normalizeRationale(raw.rationale)
    if (rationale === '') problems.push('rationale must be a non-empty string')
    if (problems.length > 0) return { problems }
    return { result: { label: matched!.value, score: matched!.score, rationale }, problems: [] }
  } catch {
    return { problems: ['result could not be read'] }
  }
}

function boundedText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const t = value.trim()
  if (t === '') return undefined
  return t.slice(0, max)
}

export function parseStoredScore(text: string | undefined): StoredScore | undefined {
  try {
    if (typeof text !== 'string' || text.trim() === '') return undefined
    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch {
      return undefined
    }
    if (!isObject(raw)) return undefined
    const versionRaw = raw.version
    const version =
      typeof versionRaw === 'string' && versionRaw.trim() !== '' && versionRaw.trim().length <= 100
        ? versionRaw.trim()
        : undefined
    const error = normalizeRationale(raw.error)
    if (typeof raw.error === 'string' && error !== '') {
      return { error, ...(version !== undefined ? { version } : {}) }
    }
    const label = boundedText(raw.label, 100)
    if (label === undefined) return undefined
    if (!isFiniteNumber(raw.score)) return undefined
    if (typeof raw.rationale !== 'string') return undefined
    return {
      label,
      score: raw.score,
      rationale: normalizeRationale(raw.rationale),
      ...(version !== undefined ? { version } : {}),
    }
  } catch {
    return undefined
  }
}
