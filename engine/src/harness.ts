// Harness-specific argv, environment and stream parsing, kept pure so tests can cover both CLIs.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { ROLES, isOpencodeModel } from './settings'
import { describeTool, parseEvent, type LogLine, type RunResult, type Tokens } from './stream'

export { isOpencodeModel }

export type Harness = 'claude' | 'opencode'
export const DEFAULT_HARNESS: Harness = 'claude'

export function isHarness(v: unknown): v is Harness {
  return v === 'claude' || v === 'opencode'
}

export interface HarnessArgsOptions {
  command: string
  permissionMode: string
  model?: string
  sessionId?: string
}

export interface HarnessEnvOptions {
  useSubscription?: boolean
  oauthToken?: string
  extra?: Record<string, string>
  // Claude only: whole minutes a `claude -p` run may wait in the background (0 = no limit).
  backgroundWaitMin?: number
}

export interface HarnessInvocationOptions extends HarnessArgsOptions, HarnessEnvOptions {
  path: string
}

export interface HarnessCommandOptions extends HarnessArgsOptions {
  path?: string
}

export interface HarnessInvocation {
  harness: Harness
  file: string
  args: string[]
  env: NodeJS.ProcessEnv
}

export interface ParserPush {
  lines: LogLine[]
  result?: RunResult
  sessionId?: string
}

export interface StreamParser {
  push(line: string): ParserPush
  finish(exitCode: number | null): RunResult | undefined
}

// OpenCode's run command never takes Claude's flags, and --auto only follows the user's own bypassPermissions choice.
// OpenCode's --session only accepts an existing OpenCode session id (`ses_…`); a UUID from the host is rejected.
export function isOpencodeSessionId(s: unknown): s is string {
  return typeof s === 'string' && /^ses_[A-Za-z0-9_-]{1,128}$/.test(s)
}

export function harnessArgs(harness: Harness, opts: HarnessArgsOptions): string[] {
  if (harness === 'opencode') {
    const args = ['run', '--format', 'json']
    if (opts.sessionId && isOpencodeSessionId(opts.sessionId)) args.push('--session', opts.sessionId)
    if (opts.model && isOpencodeModel(opts.model)) args.push('--model', opts.model)
    if (opts.permissionMode === 'bypassPermissions') args.push('--auto')
    args.push(opts.command)
    return args
  }
  const args = ['-p', opts.command, '--output-format', 'stream-json', '--verbose', '--permission-mode', opts.permissionMode]
  if (opts.model) args.push('--model', opts.model)
  if (opts.sessionId) args.push('--session-id', opts.sessionId)
  return args
}

// OpenCode uses its own auth store: never add CLAUDE_CODE_OAUTH_TOKEN and never touch provider keys in its env.
export function harnessEnv(harness: Harness, base: NodeJS.ProcessEnv, opts: HarnessEnvOptions = {}): NodeJS.ProcessEnv {
  const env = { ...base, ...opts.extra }
  if (harness === 'opencode') return env
  if (opts.useSubscription) {
    delete env.ANTHROPIC_API_KEY
    delete env.ANTHROPIC_AUTH_TOKEN
  }
  if (opts.oauthToken) env.CLAUDE_CODE_OAUTH_TOKEN = opts.oauthToken
  // The CLI gives the launch environment precedence over .claude/settings.json env, so this value wins.
  if (opts.backgroundWaitMin !== undefined) {
    const ms = Math.round(opts.backgroundWaitMin * 60_000)
    // An absurdly large minute value overflows milliseconds to Infinity; 0 keeps the env well-formed and means no limit.
    env.CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS = String(Number.isFinite(ms) ? ms : 0)
  }
  return env
}

export function harnessInvocation(
  harness: Harness,
  opts: HarnessInvocationOptions,
  base: NodeJS.ProcessEnv,
): HarnessInvocation {
  return {
    harness,
    file: opts.path,
    args: harnessArgs(harness, opts),
    env: harnessEnv(harness, base, opts),
  }
}

// The one-line `$ …` system line. It shows the core invocation, not every optional flag, like the Claude line did.
export function harnessCommandLine(harness: Harness, opts: HarnessCommandOptions): string {
  const file = opts.path?.trim() || (harness === 'opencode' ? 'opencode' : 'claude')
  const command = opts.command.replace(/[\r\n]+/g, ' ')
  if (harness === 'opencode') {
    const session = opts.sessionId ? ` --session ${opts.sessionId}` : ''
    return `$ ${file} run --format json${session} "${command}"`
  }
  return `$ ${file} -p "${command}"`
}

function oneLine(s: unknown, max = 160): string {
  const text = String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  return text.length > max ? text.slice(0, max - 1) + '…' : text
}

function messageOf(v: unknown): string {
  if (typeof v === 'string') return v.trim()
  if (v && typeof v === 'object' && typeof (v as { message?: unknown }).message === 'string') {
    return ((v as { message: string }).message ?? '').trim()
  }
  return ''
}

const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)

function claudeParser(): StreamParser {
  let result: RunResult | undefined
  return {
    push(line: string): ParserPush {
      const parsed = parseEvent(line)
      if (parsed.result) result = parsed.result
      let sessionId: string | undefined
      try {
        const ev = JSON.parse(line)
        if (typeof ev?.session_id === 'string' && ev.session_id) sessionId = ev.session_id
      } catch {
        // parseEvent already turned a malformed line into a system line.
      }
      return {
        lines: parsed.lines,
        ...(parsed.result ? { result: parsed.result } : {}),
        ...(sessionId ? { sessionId } : {}),
      }
    },
    finish(): RunResult | undefined {
      return result
    },
  }
}

function opencodeParser(): StreamParser {
  let lastText = ''
  let lastError = ''
  let hadError = false
  let cost = 0
  let tokens: Tokens | undefined
  let tokensSeen = false

  return {
    push(line: string): ParserPush {
      let ev: any
      try {
        ev = JSON.parse(line)
      } catch {
        return line.trim() ? { lines: [{ kind: 'system', text: oneLine(line), sub: false }] } : { lines: [] }
      }
      const sessionId = typeof ev?.sessionID === 'string' && ev.sessionID ? ev.sessionID : undefined
      const out: LogLine[] = []
      switch (ev?.type) {
        case 'text': {
          const text = String(ev.part?.text ?? '').trim()
          if (text) {
            lastText = text
            out.push({ kind: 'text', text, sub: false })
          }
          break
        }
        case 'tool_use': {
          const part = ev.part ?? {}
          const tool = typeof part.tool === 'string' ? part.tool : ''
          out.push({ kind: 'tool', text: describeTool(tool, part.state?.input ?? {}), sub: false })
          if (part.state?.status === 'error') {
            const msg = messageOf(part.state?.error) || `Tool ${tool || 'call'} failed`
            lastError = msg
            out.push({ kind: 'error', text: msg, sub: false })
          }
          break
        }
        case 'step_finish': {
          const part = ev.part ?? {}
          if (typeof part.cost === 'number' && Number.isFinite(part.cost) && part.cost >= 0) cost += part.cost
          const t = part.tokens
          if (t && typeof t === 'object' && !Array.isArray(t)) {
            tokensSeen = true
            tokens ??= { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
            tokens.input += count(t.input)
            tokens.output += count(t.output)
            tokens.cacheRead += count(t.cache?.read)
            tokens.cacheWrite += count(t.cache?.write)
          }
          break
        }
        case 'error': {
          const msg = messageOf(ev.error) || 'OpenCode reported an error'
          hadError = true
          lastError = msg
          out.push({ kind: 'error', text: msg, sub: false })
          break
        }
        case 'retry': {
          const attempt = typeof ev.attempt === 'number' || typeof ev.attempt === 'string' ? ev.attempt : '?'
          const msg = messageOf(ev.error)
          out.push({ kind: 'system', text: `Retry attempt ${attempt}${msg ? `: ${oneLine(msg)}` : ''}`, sub: false })
          break
        }
        case 'background_wait': {
          const n = Array.isArray(ev.jobs)
            ? ev.jobs.length
            : typeof ev.jobs === 'number' && Number.isFinite(ev.jobs)
              ? ev.jobs
              : 0
          out.push({ kind: 'system', text: `Waiting on ${n} background ${n === 1 ? 'job' : 'jobs'}`, sub: false })
          break
        }
        default:
          break
      }
      return { lines: out, ...(sessionId ? { sessionId } : {}) }
    },
    finish(exitCode: number | null): RunResult | undefined {
      const isError = exitCode !== 0 || hadError
      const text = isError ? lastError || lastText : lastText
      const result: RunResult = { isError, text }
      if (cost > 0) result.costUsd = cost
      if (tokensSeen && tokens) result.tokens = tokens
      return result
    },
  }
}

export function createParser(harness: Harness): StreamParser {
  return harness === 'opencode' ? opencodeParser() : claudeParser()
}

// Claude's existing auth patterns stay; OpenCode's provider errors come from its own CLI and auth store.
export function isHarnessAuthError(harness: Harness, text: string): boolean {
  if (harness === 'opencode') {
    return /provider authentication failed|authentication failed|failed to authenticate|unauthenticated|not authenticated|no credentials for provider|invalid api key|unauthorized|\b401\b|oauth token (has )?expired|opencode auth login/i.test(
      text,
    )
  }
  return /failed to authenticate|claude auth login|setup-token|not logged in|invalid api key|oauth token (has )?expired/i.test(
    text,
  )
}

export function authHint(harness: Harness): string {
  if (harness === 'opencode') {
    return 'OpenCode is not authenticated. Run `opencode auth login` in a terminal, then run the job again.'
  }
  return 'the claude CLI is not signed in, or its login expired. Nothing ran. Your backlog is unchanged.'
}

export function joinArgs(harness: Harness, sessionId: string): string[] {
  return harness === 'opencode' ? ['--session', sessionId] : ['--resume', sessionId]
}

// One system line when factory.model is not a provider/model id, so the person sees why the default is used.
export function opencodeModelNotice(model: string | undefined): string | undefined {
  const m = (model ?? '').trim()
  if (!m || isOpencodeModel(m)) return undefined
  return `factory.model "${oneLine(m, 80)}" is not a provider/model id, so OpenCode uses its default model.`
}

// The OpenCode port needs its command and all ten role agents; Claude's skill check stays in the controller.
export function missingHarnessFiles(root: string, harness: Harness): string[] {
  if (harness !== 'opencode') return []
  const missing: string[] = []
  const command = '.opencode/commands/factory.md'
  if (!existsSync(join(root, command))) missing.push(command)
  for (const role of ROLES) {
    const path = `.opencode/agents/${role}.md`
    if (!existsSync(join(root, path))) missing.push(path)
  }
  return missing
}
