// The approvers setting: who may approve from the extension, and the pure rules of the gate. No vscode, no node: the
// controller runs `gh api user` through pr.ts, settings.ts validates the list, and tests cover every rule.

// GitHub logins: 1 to 39 characters, alphanumeric or hyphen, not starting or ending with a hyphen.
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/

export function isValidLogin(v: unknown): v is string {
  return typeof v === 'string' && LOGIN.test(v)
}

export function isApprover(approvers: readonly string[], login: string): boolean {
  const who = login.toLowerCase()
  return approvers.some((a) => a.toLowerCase() === who)
}

// One argument array, no shell.
export function ghUserArgs(): string[] {
  return ['api', 'user']
}

// Only a JSON object with a valid, non-empty login string counts. Never throws.
export function parseGhUser(json: string): string | undefined {
  try {
    const data: unknown = JSON.parse(json)
    if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined
    const login = (data as Record<string, unknown>).login
    return isValidLogin(login) ? login : undefined
  } catch {
    return undefined
  }
}

export interface GhUserResult {
  login?: string
  error?: string
}

export interface GateResult {
  allowed: boolean
  reason?: string
}

// The first five allowed logins, then "and N more".
function loginList(approvers: readonly string[]): string {
  const shown = approvers.slice(0, 5).join(', ')
  const extra = approvers.length - 5
  return extra > 0 ? `${shown} and ${extra} more` : shown
}

const withPeriod = (text: string) => (/[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`)

// Allowed when the signed-in login is listed; otherwise a reason that names who may approve and who is signed in, or
// what went wrong reading the login with the next step.
export function approvalGate(approvers: readonly string[], result: GhUserResult): GateResult {
  if (!result.login) {
    const raw = (result.error ?? '').trim() || 'Could not read the signed-in GitHub login with gh api user.'
    const hint = /gh auth login|GitHub CLI/i.test(raw)
      ? ''
      : ' Check that gh is installed and signed in (gh auth login).'
    return { allowed: false, reason: withPeriod(`${raw}${hint}`) }
  }
  if (isApprover(approvers, result.login)) return { allowed: true }
  return {
    allowed: false,
    reason: withPeriod(`Only ${loginList(approvers)} may approve this job; you are signed in as ${result.login}.`),
  }
}

// The reason shown under the action row when the tab cannot approve for this person, or the gate's reason.
export function approvalReason(approvers: readonly string[], result: GhUserResult): string | undefined {
  const gate = approvalGate(approvers, result)
  return gate.allowed ? undefined : gate.reason
}
