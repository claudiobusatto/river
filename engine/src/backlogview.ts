// Markup for backlog items in the Factory tab. Pure (no DOM, no vscode) so the escaping and keys can be tested;
// the webview inserts these strings with innerHTML, so every piece of backlog text must pass through escapeHtml.
import type { BacklogItem } from './backlog'

export function escapeHtml(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

// Keyed on what the item says, not on its line (which shifts as other items move or get checked off)
// nor on the selected job, so an expanded item stays expanded across re-renders.
export function itemKey(item: BacklogItem): string {
  return `item|${item.done ? 'x' : ' '}|${item.text}`
}

export function itemDetailsHtml(item: BacklogItem): string {
  const n = item.details.length
  if (!n) return ''
  const label = n === 1 ? '1 detail line' : `${n} detail lines`
  const lines = item.details.map(d => `<li>${escapeHtml(d)}</li>`).join('')
  return `<details class="item-details" data-key="${escapeHtml(itemKey(item))}"><summary class="muted small">${label}</summary><ul>${lines}</ul></details>`
}
