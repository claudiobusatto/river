// Which environment failure, if any, a failed check's exit code and output name. The checks gate classifies
// only the failed command's own output with this: an ordinary failing test returns null and goes to the builder.
export type InfraKind = 'missing-tool' | 'disk-full' | 'network'

const MISSING_TOOL =
  /command not found|executable file not found|\bspawn\b[^\n]*\bENOENT\b/i
const DISK_FULL = /ENOSPC|No space left on device|disk quota exceeded|EDQUOT/i
const NETWORK =
  /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|network is unreachable|Temporary failure in name resolution/i

export function classifyInfra(exitCode: number, output: string): InfraKind | null {
  if (exitCode === 0) return null
  if (exitCode === 127 || MISSING_TOOL.test(output)) return 'missing-tool'
  if (DISK_FULL.test(output)) return 'disk-full'
  if (NETWORK.test(output)) return 'network'
  return null
}
