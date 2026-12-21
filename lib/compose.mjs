// Builds the files a repo gets: core files, with the repo's overrides applied to agents.
//
// Overrides live in the repo, never in the generated folders:
//   .river/overrides/agents/<name>.md             applies to every harness
//   .river/overrides/<harness>/agents/<name>.md   applies to one harness, after the shared one
//
// An override's frontmatter `mode` says how it combines with the core agent of the same name:
//   extend  (default) frontmatter keys replace the core's keys, the body is appended under "## Project additions"
//   prepend           like extend, but the body goes before the core body, under "## Project context"
//   replace           the override is the whole agent (frontmatter keys still fall back to the core's)
// An override with no core agent of that name adds a new agent; it needs `name` and `description`.
// Only agents can be overridden. The skill, its scripts and commands are the factory's foundation (FOUNDATIONS.md).
import { join } from 'node:path'
import { entryValue, parseFrontmatter, readText, renderFrontmatter, walk } from './util.mjs'

export const HARNESS_DIRS = { claude: '.claude', opencode: '.opencode' }
export const MODES = ['extend', 'prepend', 'replace']
export const OVERRIDES_DIR = '.river/overrides'

const AGENT = /^agents\/([a-z0-9][a-z0-9-]*)\.md$/

// The override files of a repo for a harness, in the order they apply.
export function overridesFor(repo, harness) {
  const found = []
  for (const scope of ['', `${harness}/`]) {
    const dir = join(repo, OVERRIDES_DIR, scope)
    for (const rel of walk(dir)) {
      if (scope === '' && Object.keys(HARNESS_DIRS).some(h => rel.startsWith(`${h}/`))) continue
      if (rel.startsWith('.')) continue
      found.push({ rel, path: `${OVERRIDES_DIR}/${scope}${rel}`, text: readText(join(dir, rel)) })
    }
  }
  return found
}

function applyOverride(coreText, override) {
  const core = parseFrontmatter(coreText ?? '')
  const over = parseFrontmatter(override.text)
  const modeEntry = over.entries.find(e => e.key === 'mode')
  const mode = entryValue(modeEntry) ?? 'extend'
  if (!MODES.includes(mode)) throw new Error(`${override.path}: mode must be one of ${MODES.join(', ')}, not "${mode}"`)
  const keys = over.entries.filter(e => e.key && e.key !== 'mode')

  const entries = core.entries.map(e => keys.find(k => k.key === e.key) ?? e)
  for (const k of keys) if (!core.entries.some(e => e.key === k.key)) entries.push(k)

  const extra = over.body.trim()
  let body
  if (mode === 'replace') body = over.body
  else if (extra === '') body = core.body
  else if (mode === 'prepend') body = `\n## Project context\n\n${extra}\n\n${core.body.replace(/^\n+/, '')}`
  else body = `${core.body.replace(/\s*$/, '')}\n\n## Project additions\n\n${extra}\n`
  return renderFrontmatter(entries, body)
}

// Map of repo-relative target path -> { text, from } for one harness. `from` lists the inputs, for the report.
export function composeHarness(coreDir, repo, harness) {
  const base = join(coreDir, 'core', harness)
  const prefix = HARNESS_DIRS[harness]
  const files = new Map()
  for (const rel of walk(base)) files.set(rel, { text: readText(join(base, rel)), from: [`core/${harness}/${rel}`] })

  for (const o of overridesFor(repo, harness)) {
    if (!AGENT.test(o.rel)) {
      throw new Error(`${o.path}: only agents/<name>.md can be overridden; the skill, scripts and commands are locked (see FOUNDATIONS.md)`)
    }
    const existing = files.get(o.rel)
    if (!existing) {
      const fm = parseFrontmatter(o.text)
      for (const key of ['name', 'description']) {
        if (!fm.entries.some(e => e.key === key)) throw new Error(`${o.path}: a new agent needs "${key}" in its frontmatter`)
      }
      const mode = entryValue(fm.entries.find(e => e.key === 'mode'))
      if (mode !== undefined && mode !== 'replace') {
        throw new Error(`${o.path}: there is no core agent "${o.rel}" to ${mode}; drop "mode" to add a new agent`)
      }
    }
    const text = applyOverride(existing?.text, o)
    files.set(o.rel, { text, from: [...(existing?.from ?? []), o.path] })
  }

  return new Map([...files].map(([rel, v]) => [`${prefix}/${rel}`, v]))
}

export function compose(coreDir, repo, harnesses) {
  const all = new Map()
  for (const h of harnesses) {
    if (!HARNESS_DIRS[h]) throw new Error(`unknown harness "${h}" (known: ${Object.keys(HARNESS_DIRS).join(', ')})`)
    for (const [k, v] of composeHarness(coreDir, repo, h)) all.set(k, v)
  }
  return all
}
