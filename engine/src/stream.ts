// Turns `claude -p --output-format stream-json --verbose` events into short log lines.

export interface LogLine {
  kind: 'text' | 'tool' | 'result' | 'error' | 'system'
  text: string
  sub: boolean // true when the line comes from a subagent
  // Epoch ms when the host saw the line. The parsers leave it out; controller.ts sets it as the line arrives, so a
  // timeline step can show how long it took.
  at?: number
}

export interface RunResult {
  isError: boolean
  text: string
  costUsd?: number
  durationMs?: number
  // Token counts of the whole run, subagents included when the CLI reports modelUsage.
  tokens?: Tokens
}

export interface Tokens {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)

// modelUsage has one entry per model and counts the subagents; usage covers only the main loop, so it is the fallback.
export function resultTokens(ev: any): Tokens | undefined {
  const mu = ev?.modelUsage
  if (mu && typeof mu === 'object' && !Array.isArray(mu) && Object.keys(mu).length > 0) {
    const t: Tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
    for (const m of Object.values<any>(mu)) {
      t.input += count(m?.inputTokens)
      t.output += count(m?.outputTokens)
      t.cacheRead += count(m?.cacheReadInputTokens)
      t.cacheWrite += count(m?.cacheCreationInputTokens)
    }
    return t
  }
  const u = ev?.usage
  if (u && typeof u === 'object' && !Array.isArray(u)) {
    return {
      input: count(u.input_tokens),
      output: count(u.output_tokens),
      cacheRead: count(u.cache_read_input_tokens),
      cacheWrite: count(u.cache_creation_input_tokens),
    }
  }
  return undefined
}

export function describeTool(name: string, input: any): string {
  const i = input ?? {}
  switch (name) {
    case 'Agent':
    case 'Task':
    case 'task':
      return `Agent ${i.subagent_type ?? ''}${i.description ? `: ${i.description}` : ''}`.trim()
    case 'SendMessage':
      return `SendMessage to ${i.to ?? '?'}`
    case 'Bash':
    case 'bash':
      return `Bash: ${oneLine(i.command)}`
    case 'Read':
    case 'read':
      return `Read ${i.file_path ?? i.filePath ?? ''}`.trim()
    case 'Write':
    case 'write':
      return `Write ${i.file_path ?? i.filePath ?? ''}`.trim()
    case 'Edit':
    case 'edit':
      return `Edit ${i.file_path ?? i.filePath ?? ''}`.trim()
    case 'Grep':
    case 'grep':
      return `Grep ${i.pattern ?? ''}`.trim()
    case 'Glob':
    case 'glob':
      return `Glob ${i.pattern ?? ''}`.trim()
    case 'Skill':
    case 'skill':
      return `Skill ${i.skill ?? i.name ?? ''}`.trim()
    default:
      return name
  }
}

function oneLine(s: unknown, max = 160): string {
  const text = String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  return text.length > max ? text.slice(0, max - 1) + '…' : text
}

// One line of the Factory output channel. The tag (a job id, or the command's verb until the run has a job) tells
// parallel runs apart; a subagent line keeps its indent after the tag.
export function outputLine(tag: string, line: LogLine | string): string {
  if (typeof line === 'string') return `[${tag}] ${line}`
  return `[${tag}] ${line.sub ? '    ' : ''}[${line.kind}] ${line.text}`
}

// Parses one stream-json line. Returns the log lines it produces, and the final result when it is the last event.
export function parseEvent(line: string): { lines: LogLine[]; result?: RunResult } {
  let ev: any
  try {
    ev = JSON.parse(line)
  } catch {
    return line.trim() ? { lines: [{ kind: 'system', text: oneLine(line), sub: false }] } : { lines: [] }
  }
  const sub = Boolean(ev.parent_tool_use_id)
  switch (ev.type) {
    case 'system':
      if (ev.subtype === 'init') {
        return { lines: [{ kind: 'system', text: `Session started (${ev.model ?? 'default model'})`, sub }] }
      }
      return { lines: [] }
    case 'assistant': {
      const out: LogLine[] = []
      for (const block of ev.message?.content ?? []) {
        if (block.type === 'text' && block.text?.trim()) out.push({ kind: 'text', text: block.text.trim(), sub })
        if (block.type === 'tool_use') out.push({ kind: 'tool', text: describeTool(block.name, block.input), sub })
      }
      return { lines: out }
    }
    case 'result': {
      const result: RunResult = {
        isError: Boolean(ev.is_error) || ev.subtype !== 'success',
        text: String(ev.result ?? ev.subtype ?? ''),
        costUsd: ev.total_cost_usd,
        durationMs: ev.duration_ms,
      }
      const tokens = resultTokens(ev)
      if (tokens) result.tokens = tokens
      return { lines: [{ kind: result.isError ? 'error' : 'result', text: result.text, sub: false }], result }
    }
    default:
      return { lines: [] }
  }
}
