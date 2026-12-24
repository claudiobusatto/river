// Reader and writer for factory/backlog.md.
// An item is a line "- [ ] text" or "- [x] text → <job-id>". Indented lines under it are its details.
//
// Sections. An item under a `## Ideas` heading (up to the next markdown heading or the end of the file) is an idea:
// it never runs until a person promotes it or a refine interview moves it out. Every other item is Refined, and the unchecked Refined items are
// the queue `/factory next` takes from. A backlog with no `## Ideas` heading is all Refined, so it runs as it did
// before ideas existed. The extension never writes a `## Refined` heading, only `## Ideas`, at the end of the file.

export interface BacklogItem {
  done: boolean
  text: string
  jobId?: string
  details: string[]
  line: number // 0-based line of the "- [ ]" line
  // True for an item in the `## Ideas` section.
  idea: boolean
}

const ITEM = /^- \[( |x|X)\] (.*)$/
const JOB_SUFFIX = /\s*→\s*(\S+)\s*$/
// Any markdown heading line ends the section above it. The Ideas heading match ignores case and trailing spaces.
const HEADING = /^#{1,6}\s/
const IDEAS_HEADING = /^## ideas\s*$/i

const isIdeasHeading = (line: string) => IDEAS_HEADING.test(line)

export function parseBacklog(text: string): BacklogItem[] {
  const lines = text.split(/\r?\n/)
  const items: BacklogItem[] = []
  let current: BacklogItem | undefined
  let inIdeas = false
  lines.forEach((line, i) => {
    if (HEADING.test(line)) inIdeas = isIdeasHeading(line)
    const m = ITEM.exec(line)
    if (m) {
      const done = m[1] !== ' '
      let body = m[2]
      let jobId: string | undefined
      const suffix = JOB_SUFFIX.exec(body)
      if (done && suffix) {
        jobId = suffix[1]
        body = body.slice(0, suffix.index)
      }
      current = { done, text: body, jobId, details: [], line: i, idea: inIdeas }
      items.push(current)
    } else if (current && /^\s+\S/.test(line)) {
      current.details.push(line.trim().replace(/^- /, ''))
    } else if (line.trim() !== '') {
      current = undefined
    }
  })
  return items
}

// Details as itemBlock writes them. A lone \r, U+0085, U+2028 or U+2029 becomes a space, because some readers
// (possibly the skill's) treat it as a line break, and a detail must never look like a line of its own.
function cleanDetails(details: string[]): string[] {
  return details.map((d) => d.replace(/[\r\u0085\u2028\u2029]/g, ' ').trim()).filter(Boolean)
}

function itemBlock(idea: string, details: string[]): string[] {
  const title = idea.replace(/\s+/g, ' ').trim()
  if (!title) throw new Error('The idea is empty.')
  return [`- [ ] ${title}`, ...cleanDetails(details).map((d) => `  - ${d}`)]
}

// The queue: unchecked Refined items, in file order. `/factory next` takes from these only.
export function refinedItems(items: BacklogItem[]): BacklogItem[] {
  return items.filter((i) => !i.done && !i.idea)
}

// Unchecked items in the `## Ideas` section, in file order. They never run until they move to Refined.
export function ideaItems(items: BacklogItem[]): BacklogItem[] {
  return items.filter((i) => !i.done && i.idea)
}

// Returns the backlog text with a new unchecked item put first in the queue,
// so the next `/factory next` picks it. With no unchecked item it is appended.
export function insertFirst(text: string, idea: string, details: string[] = []): string {
  return insertAt(text, 0, idea, details)
}

// Returns the backlog text with a new unchecked item put at queue position `index` (0 is first), before the item
// that sits there now. Past the end of the queue it is appended.
export function insertAt(text: string, index: number, idea: string, details: string[] = []): string {
  const block = itemBlock(idea, details)
  const at = refinedItems(parseBacklog(text))[Math.max(0, index)]
  if (!at) return appendItem(text, idea, details)
  const lines = text.split(/\r?\n/)
  lines.splice(at.line, 0, ...block)
  return lines.join('\n')
}

// Returns the backlog text with a new unchecked item appended after the last Refined item (any item outside
// `## Ideas`). With no Refined item but an Ideas section, it goes right above the `## Ideas` heading, so it stays
// Refined.
export function appendItem(text: string, idea: string, details: string[] = []): string {
  const block = itemBlock(idea, details)

  const lines = text.split(/\r?\n/)
  const refined = parseBacklog(text).filter((i) => !i.idea)
  if (refined.length === 0) {
    const heading = lines.findIndex(isIdeasHeading)
    if (heading >= 0) {
      lines.splice(heading, 0, ...block, '')
      return lines.join('\n')
    }
    const body = text.replace(/\s*$/, '')
    return (body ? body + '\n\n' : '') + block.join('\n') + '\n'
  }
  // Insert after the last item and its details.
  const last = refined[refined.length - 1]
  let end = last.line + 1
  while (end < lines.length && /^\s+\S/.test(lines[end])) end++
  lines.splice(end, 0, ...block)
  let out = lines.join('\n')
  if (!out.endsWith('\n')) out += '\n'
  return out
}

// The item a `/factory next` takes when no mission rule holds it back: the first unchecked Refined item.
export function nextItem(items: BacklogItem[]): BacklogItem | undefined {
  return items.find((i) => !i.done && !i.idea)
}

// ---- editing queued items ----
// The webview names an item by the `line` and `text` it showed. The file may have changed since
// (the factory checked the item off, an editor shifted lines), so every writer re-parses the text
// and refuses unless that line is still the same unchecked item.

export interface ItemRef {
  line: number
  text: string
}

export type QueueOp = 'edit' | 'delete' | 'up' | 'down'

const STALE = 'The backlog changed since the tab showed it. Try again.'

// Splits keeping the file's line ending, so untouched lines are written back byte for byte.
// The last element is '' when the text ends with a newline, which keeps that newline on join.
function splitLines(text: string): { lines: string[]; eol: string } {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  return { lines: text.split('\n').map((l) => l.replace(/\r$/, '')), eol }
}

// End (exclusive) of an item's block: its line plus the indented lines right under it, as appendItem computes it.
function blockEnd(lines: string[], start: number): number {
  let end = start + 1
  while (end < lines.length && /^\s+\S/.test(lines[end])) end++
  return end
}

function queueOf(text: string): BacklogItem[] {
  return refinedItems(parseBacklog(text))
}

const sameItem = (ref: ItemRef) => (i: BacklogItem) => i.line === ref.line && i.text === ref.text

// Position of the referenced item in the queue (unchecked Refined items in file order), or -1 when it is not there
// any more or is an idea.
export function queueIndex(text: string, ref: ItemRef): number {
  return queueOf(text).findIndex(sameItem(ref))
}

// Finds the ref in one list of the file's items: the queue by default.
function locate(
  text: string,
  ref: ItemRef,
  pick: (items: BacklogItem[]) => BacklogItem[] = refinedItems,
): { queue: BacklogItem[]; index: number } {
  const queue = pick(parseBacklog(text))
  const index = queue.findIndex(sameItem(ref))
  if (index < 0) throw new Error(STALE)
  return { queue, index }
}

// Any unchecked item, in either section: Edit and Delete work on ideas too.
const anyOpen = (items: BacklogItem[]) => items.filter((i) => !i.done)

export function editItem(text: string, ref: ItemRef, newTitle: string, newDetails: string[]): string {
  const { queue, index } = locate(text, ref, anyOpen)
  const block = itemBlock(newTitle, newDetails)
  const { lines, eol } = splitLines(text)
  const start = queue[index].line
  lines.splice(start, blockEnd(lines, start) - start, ...block)
  return lines.join(eol)
}

export function moveItem(text: string, ref: ItemRef, direction: 'up' | 'down'): string {
  const { queue, index } = locate(text, ref)
  const other = direction === 'up' ? index - 1 : index + 1
  if (other < 0 || other >= queue.length) {
    throw new Error(direction === 'up' ? 'The item is already first in the queue.' : 'The item is already last in the queue.')
  }
  const { lines, eol } = splitLines(text)
  // Swap the two blocks. Whatever sits between them (checked items, prose, blank lines) stays put.
  const a0 = queue[Math.min(index, other)].line
  const b0 = queue[Math.max(index, other)].line
  const a1 = blockEnd(lines, a0)
  const b1 = blockEnd(lines, b0)
  const out = [...lines.slice(0, a0), ...lines.slice(b0, b1), ...lines.slice(a1, b0), ...lines.slice(a0, a1), ...lines.slice(b1)]
  return out.join(eol)
}

// Moves the item at `index` of `list` to position `to`. The list's blocks are reordered among the places they take up
// now, and whatever lies between them (checked items, prose, blank lines, another section) stays in its gap. So a move
// by one swaps two neighbours, and moving the item back to where it was restores the text exactly.
function reorder(text: string, list: BacklogItem[], index: number, to: number, name: string): string {
  if (!Number.isInteger(to) || to < 0 || to >= list.length) {
    throw new Error(`${name} position ${to} is outside the ${name.toLowerCase()} (0 to ${list.length - 1}).`)
  }
  if (to === index) return text
  const { lines, eol } = splitLines(text)
  const blocks = list.map((q) => ({ start: q.line, end: blockEnd(lines, q.line) }))
  const order = blocks.map((_, k) => k)
  order.splice(index, 1)
  order.splice(to, 0, index)
  const out = lines.slice(0, blocks[0].start)
  order.forEach((from, k) => {
    out.push(...lines.slice(blocks[from].start, blocks[from].end))
    // The gap after slot k keeps its lines, whichever block now fills the slot.
    const gapEnd = k + 1 < blocks.length ? blocks[k + 1].start : lines.length
    out.push(...lines.slice(blocks[k].end, gapEnd))
  })
  return out.join(eol)
}

// Moves the referenced queued item so it sits at queue position `to` (0-based, in the queue after the move).
export function moveItemTo(text: string, ref: ItemRef, to: number): string {
  const { queue, index } = locate(text, ref)
  return reorder(text, queue, index, to, 'Queue')
}

// The same as moveItemTo within the Ideas list. A Refined, checked or changed ref is stale.
export function moveIdeaTo(text: string, ref: ItemRef, to: number): string {
  const { queue, index } = locate(text, ref, ideaItems)
  return reorder(text, queue, index, to, 'Ideas')
}

// Adds raw item lines at the end of the Ideas section: after its last item, or right after the heading when it has
// none. With no `## Ideas` heading, the section is first created at the end of the file, with a blank line before and
// after the heading. Every other line is kept byte for byte.
function addToIdeas(text: string, block: string[]): string {
  const { lines, eol } = splitLines(text)
  let heading = -1
  lines.forEach((l, i) => {
    if (isIdeasHeading(l)) heading = i
  })
  if (heading < 0) {
    const body = text.replace(/\s*$/, '')
    return (body ? body + eol + eol : '') + ['## Ideas', '', ...block].join(eol) + eol
  }
  const own = parseBacklog(text).filter((i) => i.idea && i.line > heading)
  const insert = [...block]
  let at: number
  if (own.length) {
    at = blockEnd(lines, own[own.length - 1].line)
  } else {
    at = heading + 1
    // `lines` ends with '' when the file ends with a newline: that one is the terminator, not a blank line.
    const last = lines.length - 1
    if (at < last && lines[at].trim() === '') at++
    else insert.unshift('')
  }
  // Keep a blank line before whatever follows in the section (prose, the next heading).
  if (at < lines.length && lines[at].trim() !== '' && !own.length) insert.push('')
  lines.splice(at, 0, ...insert)
  if (lines[lines.length - 1] !== '') lines.push('')
  return lines.join(eol)
}

// Returns the backlog text with a new idea at the end of the `## Ideas` section, which is created at the end of the
// file when missing. An idea never runs until a person promotes it or a refine interview moves it to Refined.
export function appendIdea(text: string, idea: string, details: string[] = []): string {
  return addToIdeas(text, itemBlock(idea, details))
}

// Takes an unchecked Refined item and its detail lines, unchanged, to the end of the Ideas section.
export function moveToIdeas(text: string, ref: ItemRef): string {
  const { queue, index } = locate(text, ref)
  const { lines, eol } = splitLines(text)
  const start = queue[index].line
  const end = blockEnd(lines, start)
  const block = lines.slice(start, end)
  lines.splice(start, end - start)
  return addToIdeas(lines.join(eol), block)
}

// Takes an unchecked idea and its detail lines, unchanged, out of the Ideas section to the end of the queue: after the
// last Refined item, or right above the `## Ideas` heading when there is none. This is how a person promotes an idea
// that needs no refine interview. A Refined, checked or changed ref is stale.
export function moveToRefined(text: string, ref: ItemRef): string {
  const { queue, index } = locate(text, ref, ideaItems)
  const { lines, eol } = splitLines(text)
  const start = queue[index].line
  const end = blockEnd(lines, start)
  const block = lines.splice(start, end - start)
  const refined = parseBacklog(lines.join(eol)).filter((i) => !i.idea)
  if (refined.length) lines.splice(blockEnd(lines, refined[refined.length - 1].line), 0, ...block)
  else lines.splice(lines.findIndex(isIdeasHeading), 0, ...block, '')
  if (lines[lines.length - 1] !== '') lines.push('')
  return lines.join(eol)
}

// Target queue position for a card dragged from `from` and dropped on the upper (after = false) or lower
// (after = true) half of the card at `over`. The slot counts positions before the move, and taking the
// card out of the queue shifts every slot below it up by one.
export function dropIndex(from: number, over: number, after: boolean): number {
  const slot = over + (after ? 1 : 0)
  return slot > from ? slot - 1 : slot
}

// The drag version of queueLocked: while a run is going, item 0 cannot move, and nothing can take its place.
export function moveLocked(from: number, to: number, running: boolean): boolean {
  return running && (from === 0 || to === 0)
}

// Whether a queued card gets Run now. Item 0 already has Run next, and while a run is going the item
// cannot start now (Run after queues a run instead).
export function canRunItem(index: number, busy: boolean): boolean {
  return !busy && index > 0
}

// /factory next builds the first unchecked Refined item, so running a chosen item means putting it first.
// Throws like moveItemTo when the ref no longer matches the file, or names an idea.
export function runItemText(text: string, ref: ItemRef): string {
  return moveItemTo(text, ref, 0)
}

export function deleteItem(text: string, ref: ItemRef): string {
  const { queue, index } = locate(text, ref, anyOpen)
  const { lines, eol } = splitLines(text)
  const start = queue[index].line
  lines.splice(start, blockEnd(lines, start) - start)
  return lines.join(eol)
}

// While a run is going, `/factory next` may have read queue item 0 and not yet checked it off.
// Refuse anything that changes what sits at position 0, so the run and the tab never write the same item.
export function queueLocked(queueIndex: number, op: QueueOp, running: boolean): boolean {
  if (!running) return false
  if (queueIndex === 0) return op === 'edit' || op === 'delete' || op === 'down'
  if (queueIndex === 1) return op === 'up'
  return false
}

// What became of a queue item open in the tab's edit form, given the queue the host just sent.
// - 'saved': the item sits at its line with the title and details that were saved, so the form can close.
// - 'open': the item is still there as the tab showed it (no save yet, a refused save, or a state sent before the write).
// - 'lost': the item was checked off, deleted or changed elsewhere, so the typed text must be kept somewhere else.
export function editOutcome(
  queue: BacklogItem[],
  editing: ItemRef,
  saving?: { title: string; details: string },
): 'saved' | 'open' | 'lost' {
  if (saving) {
    const title = saving.title.replace(/\s+/g, ' ').trim()
    const details = cleanDetails(saving.details.split(/\r?\n/)).map((d) => d.replace(/^- /, ''))
    const hit = queue.find((b) => b.line === editing.line && b.text === title)
    if (hit && hit.details.length === details.length && hit.details.every((d, i) => d === details[i])) return 'saved'
  }
  return queue.some((b) => b.line === editing.line && b.text === editing.text) ? 'open' : 'lost'
}
