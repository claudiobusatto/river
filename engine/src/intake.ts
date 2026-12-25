// Intakes: sources that add items to the backlog. Each one is <factory folder>/intakes/<name>/intake.md, with a schedule,
// where its items go and a prompt. The /factory skill runs it (`/factory intake <name>`); a client such as factory-app
// starts it on its schedule. Schedules are five-field cron expressions in the computer's local time.
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { isMap, parseDocument } from 'yaml'
import { appendIdea, appendItem, parseBacklog } from './backlog'
import { splitFrontmatter } from './factoryfile'
import { absPath, intakesDir, type FactoryPaths } from './layout'
import { OPENCODE_DEEPSEEK_MODEL, isOpencodeModel, isValidModel } from './settings'

export const INTAKE_FILE = 'intake.md'
export const INTAKE_KEYS = ['schedule', 'to', 'model', 'maxItems', 'enabled'] as const
export const INTAKE_TARGETS = ['ideas', 'ready'] as const
export type IntakeTarget = (typeof INTAKE_TARGETS)[number]
export const DEFAULT_INTAKE_ITEMS = 5
export const MAX_INTAKE_ITEMS = 20

// An intake may name a Claude model (Claude Code's Agent tool) or an OpenCode provider/model id (`--model`). Each form
// picks the harness that can run it.
export function isIntakeModel(v: unknown): v is string {
  if (typeof v !== 'string') return false
  const s = v.trim()
  return isValidModel(s) || isOpencodeModel(s)
}

export const INTAKE_MODEL_PROBLEM = `must be opus, sonnet, haiku, fable, a full model id such as claude-… or an OpenCode provider/model id such as ${OPENCODE_DEEPSEEK_MODEL}`

export interface Intake {
  name: string
  schedule: string
  /** `ideas` waits for a person; `ready` joins the queue the factory works through. */
  to: IntakeTarget
  model?: string
  /** The most items one run may add. */
  maxItems: number
  /** False pauses the schedule; the intake can still be run by hand. */
  enabled: boolean
  prompt: string
}

export type IntakeValues = Omit<Intake, 'name'>

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/
export const isIntakeName = (v: unknown): v is string => typeof v === 'string' && NAME.test(v)
export const INTAKE_NAME_PROBLEM = 'must be lower-case letters, digits and dashes, at most 40 characters'

export function intakeFile(paths: FactoryPaths, name: string): string {
  return `${intakesDir(paths)}/${name}/${INTAKE_FILE}`
}

// ---- schedule ----

export interface Schedule {
  minutes: number[]
  hours: number[]
  days: Set<number>
  months: Set<number>
  weekdays: Set<number>
  /** Cron's rule: when both day fields are set, a day that matches either one counts. */
  eitherDay: boolean
}

export const SCHEDULE_PROBLEM =
  'must be a cron expression with five fields (minute hour day month weekday), such as "0 10 * * *"'

function cronField(text: string, min: number, max: number): Set<number> | undefined {
  const out = new Set<number>()
  for (const part of text.split(',')) {
    const m = /^(\*|(\d{1,2})(?:-(\d{1,2}))?)(?:\/(\d{1,2}))?$/.exec(part)
    if (!m) return undefined
    const step = m[4] === undefined ? 1 : Number(m[4])
    const from = m[1] === '*' ? min : Number(m[2])
    const to = m[1] === '*' || (m[3] === undefined && m[4] !== undefined) ? max : Number(m[3] ?? m[2])
    if (step < 1 || from < min || to > max || from > to) return undefined
    for (let v = from; v <= to; v += step) out.add(v)
  }
  return out
}

export function parseSchedule(text: unknown): Schedule | undefined {
  if (typeof text !== 'string') return undefined
  const fields = text.trim().split(/\s+/)
  if (fields.length !== 5) return undefined
  const minutes = cronField(fields[0]!, 0, 59)
  const hours = cronField(fields[1]!, 0, 23)
  const days = cronField(fields[2]!, 1, 31)
  const months = cronField(fields[3]!, 1, 12)
  const weekdays = cronField(fields[4]!, 0, 7)
  if (!minutes || !hours || !days || !months || !weekdays) return undefined
  if (weekdays.has(7)) weekdays.add(0)
  const sorted = (set: Set<number>) => [...set].sort((a, b) => a - b)
  return {
    minutes: sorted(minutes),
    hours: sorted(hours),
    days,
    months,
    weekdays,
    eitherDay: !fields[2]!.startsWith('*') && !fields[4]!.startsWith('*'),
  }
}

// The times of one local day, in order. A time the clocks skip that day is left out; a repeated one counts once.
function timesOn(s: Schedule, year: number, month: number, day: number): Date[] {
  const date = new Date(year, month, day)
  const inMonth = s.days.has(date.getDate())
  const inWeek = s.weekdays.has(date.getDay())
  if (!s.months.has(date.getMonth() + 1) || !(s.eitherDay ? inMonth || inWeek : inMonth && inWeek)) return []
  return s.hours.flatMap((hour) =>
    s.minutes
      .map((minute) => new Date(year, month, day, hour, minute))
      .filter((at) => at.getHours() === hour),
  )
}

// Long enough to reach the next 29 February.
const MAX_DAYS = 366 * 8 + 1

/** The first scheduled time after `now`, or undefined when there is none (31 February). */
export function nextTime(s: Schedule, now: Date): Date | undefined {
  for (let i = 0; i < MAX_DAYS; i++) {
    const at = timesOn(s, now.getFullYear(), now.getMonth(), now.getDate() + i).find((t) => t > now)
    if (at) return at
  }
  return undefined
}

/** The latest scheduled time after `after` and not after `now`: several missed times count as one. */
export function dueTime(s: Schedule, after: Date, now: Date): Date | undefined {
  for (let i = 0; i < MAX_DAYS; i++) {
    const at = timesOn(s, now.getFullYear(), now.getMonth(), now.getDate() - i).filter((t) => t <= now)
    const last = at[at.length - 1]
    if (last) return last > after ? last : undefined
    if (new Date(now.getFullYear(), now.getMonth(), now.getDate() - i) <= after) return undefined
  }
  return undefined
}

// ---- the file ----

export interface IntakeResult {
  intake?: Intake
  problems: string[]
}

export function checkIntake(name: string, data: Record<string, unknown>, prompt: string): IntakeResult {
  const problems: string[] = []
  if (!isIntakeName(name)) problems.push(`the name ${INTAKE_NAME_PROBLEM}`)
  for (const key of Object.keys(data)) {
    if (!(INTAKE_KEYS as readonly string[]).includes(key)) {
      problems.push(`${JSON.stringify(key)} is not a known key (known: ${INTAKE_KEYS.join(', ')})`)
    }
  }
  if (!parseSchedule(data.schedule)) problems.push(`schedule ${SCHEDULE_PROBLEM}`)
  const to = data.to ?? 'ideas'
  if (!(INTAKE_TARGETS as readonly unknown[]).includes(to)) problems.push('to must be ideas or ready')
  if (data.model !== undefined && !isIntakeModel(data.model)) problems.push(`model ${INTAKE_MODEL_PROBLEM}`)
  const maxItems = data.maxItems ?? DEFAULT_INTAKE_ITEMS
  if (!Number.isInteger(maxItems) || (maxItems as number) < 1 || (maxItems as number) > MAX_INTAKE_ITEMS) {
    problems.push(`maxItems must be an integer from 1 to ${MAX_INTAKE_ITEMS}`)
  }
  const enabled = data.enabled ?? true
  if (typeof enabled !== 'boolean') problems.push('enabled must be true or false')
  if (prompt.trim() === '') problems.push('has no prompt: write what to look for below the frontmatter')
  if (problems.length > 0) return { problems }
  return {
    problems,
    intake: {
      name,
      schedule: (data.schedule as string).trim().replace(/\s+/g, ' '),
      to: to as IntakeTarget,
      ...(data.model !== undefined ? { model: (data.model as string).trim() } : {}),
      maxItems: maxItems as number,
      enabled: enabled as boolean,
      prompt: prompt.trim(),
    },
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export function parseIntake(name: string, text: string): IntakeResult {
  const parts = splitFrontmatter(text.replace(/^\uFEFF/, ''))
  if (!parts) return { problems: ['has a frontmatter that is never closed: add a second --- line after its keys'] }
  let data: unknown
  try {
    const doc = parseDocument(parts.frontmatter ?? '', { logLevel: 'silent' })
    if (doc.errors[0]) return { problems: [`the frontmatter is not valid YAML (${doc.errors[0].code})`] }
    data = doc.toJS({ maxAliasCount: 0 }) ?? {}
  } catch {
    return { problems: ['the frontmatter is not valid YAML'] }
  }
  if (!isRecord(data)) return { problems: ['the frontmatter must be a mapping of keys'] }
  return checkIntake(name, data, parts.body)
}

// The file's text with new values. Comments in the frontmatter of an existing file stay.
export function intakeText(old: string | undefined, values: IntakeValues): string {
  const parts = old === undefined ? undefined : splitFrontmatter(old.replace(/^\uFEFF/, ''))
  let doc = parseDocument((parts?.frontmatter ?? '').replace(/\r/g, ''), { logLevel: 'silent' })
  if (doc.errors.length > 0 || !isMap(doc.contents)) doc = parseDocument('{}')
  if (isMap(doc.contents)) doc.contents.flow = false
  const set = (key: string, value: unknown) => {
    if (value === undefined) doc.delete(key)
    else if (doc.get(key) !== value) doc.set(key, value)
  }
  set('schedule', values.schedule)
  set('to', values.to)
  set('model', values.model)
  set('maxItems', values.maxItems)
  set('enabled', values.enabled ? undefined : false)
  return `---\n${doc.toString().trimEnd()}\n---\n${values.prompt.replace(/\r\n?/g, '\n').trim()}\n`
}

export interface IntakeSource extends IntakeResult {
  name: string
  /** Repo-relative path. */
  file: string
  text?: string
}

// One intake read from disk. Links are never followed, so a prompt always comes from the repo itself.
export function readIntake(root: string, paths: FactoryPaths, name: string): IntakeSource | undefined {
  if (!isIntakeName(name)) return undefined
  const file = intakeFile(paths, name)
  const folder = `${intakesDir(paths)}/${name}`
  try {
    for (const path of [intakesDir(paths), folder, file]) {
      const stat = lstatSync(absPath(root, path), { throwIfNoEntry: false })
      if (!stat) return undefined
      if (stat.isSymbolicLink()) return { name, file, problems: ['is a symbolic link, which is not followed'] }
    }
    const text = readFileSync(absPath(root, file), 'utf8')
    return { name, file, text, ...parseIntake(name, text) }
  } catch (e) {
    return { name, file, problems: [`could not be read (${(e as NodeJS.ErrnoException).code ?? 'error'})`] }
  }
}

/** Every intake of a repo, by name. A folder without an intake.md is left out. */
export function readIntakes(root: string, paths: FactoryPaths): IntakeSource[] {
  let names: string[]
  try {
    names = readdirSync(absPath(root, intakesDir(paths)))
  } catch {
    return []
  }
  return names.sort().flatMap((name) => readIntake(root, paths, name) ?? [])
}

// ---- its items ----

export const INTAKE_DETAIL = /^intake:\s*(\S+)$/i
const MAX_TITLE = 200
const MAX_DETAILS = 20
const MAX_DETAIL = 1000
// Lines the factory reads as instructions about an item. Only a person or the planner writes them.
const RESERVED = /^(mission|feature|after|intake|screenshot)\s*:/i

const oneLine = (text: string) => text.replace(/[\s\u0085\u2028\u2029]+/g, ' ').trim()
const titleKey = (text: string) => oneLine(text).toLowerCase()

export interface IntakeAdded {
  text: string
  added: string[]
  skipped: { title: string; reason: 'duplicate' | 'limit' | 'invalid' }[]
}

// Adds what an intake found to the backlog. Each item gets an `intake: <name>` line, so it shows where it came from. A
// title that is already in the backlog, checked off or not, is skipped.
export function addIntakeItems(
  backlog: string,
  intake: Pick<Intake, 'name' | 'to' | 'maxItems'>,
  raw: unknown,
): IntakeAdded | { error: string } {
  const items = isRecord(raw) ? raw.items : undefined
  if (!Array.isArray(items)) return { error: 'expected {"items": [{"title": "...", "details": ["..."]}]}' }
  const known = new Set(parseBacklog(backlog).map((i) => titleKey(i.text)))
  const out: IntakeAdded = { text: backlog, added: [], skipped: [] }
  for (const item of items as unknown[]) {
    // The arrow marks a job id at the end of a checked item, so it never goes into a title.
    const title = isRecord(item) && typeof item.title === 'string' ? oneLine(item.title.replace(/→/g, '->')) : ''
    const rawDetails = isRecord(item) ? (item.details ?? []) : undefined
    if (title === '' || title.length > MAX_TITLE || !Array.isArray(rawDetails) || rawDetails.some((d) => typeof d !== 'string')) {
      out.skipped.push({ title: title.slice(0, MAX_TITLE), reason: 'invalid' })
      continue
    }
    if (known.has(titleKey(title))) {
      out.skipped.push({ title, reason: 'duplicate' })
      continue
    }
    if (out.added.length >= intake.maxItems) {
      out.skipped.push({ title, reason: 'limit' })
      continue
    }
    const details = (rawDetails as string[])
      .map((d) => oneLine(d).replace(/^[-*]\s+/, '').slice(0, MAX_DETAIL))
      .filter((d) => d !== '' && !RESERVED.test(d))
      .slice(0, MAX_DETAILS)
    const add = intake.to === 'ready' ? appendItem : appendIdea
    out.text = add(out.text, title, [...details, `intake: ${intake.name}`])
    out.added.push(title)
    known.add(titleKey(title))
  }
  return out
}

/** How many backlog items an intake has added so far. */
export function countIntakeItems(backlog: string, name: string): number {
  return parseBacklog(backlog).filter((i) => i.details.some((d) => INTAKE_DETAIL.exec(d)?.[1] === name)).length
}
