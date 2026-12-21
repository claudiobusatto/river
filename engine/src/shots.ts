// Before and after screenshots of a job's changed screens: the file names the ui-reviewer writes, the status line of
// its review, the round to show, and the markup both decision screens use. Pure on purpose (no vscode, no node
// module, no DOM), because media/main.ts and media/job.ts bundle it.
import { escapeHtml } from './backlogview'

// The only names that count. No slash, dot or capital fits in the slug, so a name can never lead out of its folder.
const SHOT_FILE = /^([a-z0-9][a-z0-9-]{0,59})\.(before|after)\.png$/

export interface ShotPair {
  name: string
  before?: string
  after?: string
}

// The objective UI evidence attached by the host: plain-text lines from src/uireport.ts, escaped here.
export interface ShotsUi {
  notTaken?: string
  gate?: string
  screens: { name: string; lines: string[] }[]
}

export interface ShotsView {
  round: number
  notTaken?: string
  // before and after are whatever the caller shows as the image source: webview URIs on the screens.
  screens: ShotPair[]
  ui?: ShotsUi
}

export type ShotStatus = { status: 'taken' } | { status: 'none'; reason: string } | { status: 'not taken'; reason: string }

export function isShotFile(name: string): boolean {
  return SHOT_FILE.test(name)
}

/** One entry per screen, sorted by name, with the file name of each side that exists. Other names are ignored. */
export function pairShots(files: readonly string[]): ShotPair[] {
  const pairs = new Map<string, ShotPair>()
  for (const file of files) {
    const m = SHOT_FILE.exec(file)
    if (!m) continue
    const pair = pairs.get(m[1]) ?? { name: m[1] }
    pair[m[2] as 'before' | 'after'] = file
    pairs.set(m[1], pair)
  }
  return [...pairs.values()].sort((a, b) => (a.name < b.name ? -1 : 1))
}

/** The status in the first non-empty line of a review's `## Screenshots` section, or undefined for any other text. */
export function shotStatus(sectionBody: string | undefined): ShotStatus | undefined {
  const line = (sectionBody ?? '')
    .split(/\r?\n/)
    .map(l => l.trim())
    .find(l => l !== '')
  if (line === 'taken') return { status: 'taken' }
  const m = /^(none|not taken):\s*(\S.*)$/.exec(line ?? '')
  return m ? { status: m[1] as 'none' | 'not taken', reason: m[2] } : undefined
}

/**
 * The round whose screenshots to show: the newest one, and only once its ui review is written. Until then there is
 * none, rather than an older round, so a half-written image is never loaded and old images never pass for new ones.
 */
export function shotsRound<R extends { n: number; reviews: readonly { kind: string }[] }>(
  rounds: readonly R[],
): R | undefined {
  const newest = rounds.reduce<R | undefined>((a, b) => (a && a.n > b.n ? a : b), undefined)
  return newest?.reviews.some(r => r.kind === 'ui') ? newest : undefined
}

// The reviewer's viewport. As attributes they reserve the image's space before it loads, so a redraw does not jump;
// the CSS scales the image to its column.
const SIZE = 'width="1280" height="800"'

function figure(side: 'Main' | 'Branch', screen: string, uri: string | undefined): string {
  const where = side === 'Main' ? 'on main' : 'on the branch'
  const body = uri
    ? `<img src="${escapeHtml(uri)}" alt="${escapeHtml(`${screen} ${where}`)}" ${SIZE}>`
    : `<p class="compare-missing">No screenshot ${where}</p>`
  return `<figure><figcaption>${side}</figcaption>${body}</figure>`
}

/** The "Before and after" block of both decision screens, or '' when there is nothing to show. */
export function shotsHtml(shots: ShotsView | undefined): string {
  if (!shots) return ''
  const missing = shots.notTaken
    ? `<p class="compare-reason">Screenshots not taken: ${escapeHtml(shots.notTaken)}</p>` +
      `<p class="compare-note">Use <strong>Preview branch</strong> to look at the changed screens yourself.</p>`
    : ''
  const ui = shots.ui
  const checks =
    (ui?.notTaken ? `<p class="compare-reason">UI checks not taken: ${escapeHtml(ui.notTaken)}</p>` : '') +
    (ui?.gate ? `<p class="compare-reason">${escapeHtml(ui.gate)}</p>` : '')
  const screens = shots.screens
    .map(s => {
      const name = s.name.replace(/-/g, ' ')
      const evidence = ui?.screens
        .find(e => e.name === s.name)
        ?.lines.map(line => `<p class="meta compare-evidence">${escapeHtml(line)}</p>`)
        .join('')
      return (
        `<div class="compare-screen"><h3>${escapeHtml(name)}</h3><div class="compare-pair">` +
        `${figure('Main', name, s.before)}${figure('Branch', name, s.after)}</div>${evidence ?? ''}</div>`
      )
    })
    .join('')
  return (
    `<section class="compare"><h2>Before and after <span class="compare-round">round ${escapeHtml(shots.round)}</span></h2>` +
    `${missing}${checks}${screens}</section>`
  )
}
