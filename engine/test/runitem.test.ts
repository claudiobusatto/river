import { describe, expect, test } from 'bun:test'
import { canRunItem, nextItem, parseBacklog, queueIndex, runItemText } from '../src/backlog'

// Queue A, B, C with a checked item and prose between A and B, and details under C.
const TEXT = `# Backlog

- [ ] A
- [x] Done → 001-done

Some prose.

- [ ] B
- [ ] C
  - c one
  - c two
`

const ref = (text: string, title: string) => {
  const item = parseBacklog(text).find(i => i.text === title && !i.done)!
  return { line: item.line, text: item.text }
}
const order = (text: string) =>
  parseBacklog(text)
    .filter(i => !i.done)
    .map(i => i.text)

describe('canRunItem', () => {
  test('AC1: only items after the first, and only while idle', () => {
    expect(canRunItem(0, false)).toBe(false)
    expect(canRunItem(0, true)).toBe(false)
    expect(canRunItem(3, true)).toBe(false)
    expect(canRunItem(1, false)).toBe(true)
    expect(canRunItem(3, false)).toBe(true)
  })
})

describe('runItemText', () => {
  test('AC2: puts C first with its details, checked item and prose stay in their gaps', () => {
    const result = runItemText(TEXT, ref(TEXT, 'C'))
    expect(order(result)).toEqual(['C', 'A', 'B'])
    expect(result).toBe(`# Backlog

- [ ] C
  - c one
  - c two
- [x] Done → 001-done

Some prose.

- [ ] A
- [ ] B
`)
    expect(nextItem(parseBacklog(result))?.text).toBe('C')
    expect(nextItem(parseBacklog(result))?.details).toEqual(['c one', 'c two'])
    expect(queueIndex(result, ref(result, 'C'))).toBe(0)
  })

  test('AC3: the first item leaves the text unchanged', () => {
    expect(runItemText(TEXT, ref(TEXT, 'A'))).toBe(TEXT)
  })

  test('AC3: a stale ref throws', () => {
    const c = ref(TEXT, 'C')
    expect(() => runItemText(TEXT, { line: c.line, text: 'C changed' })).toThrow()
    expect(() => runItemText(TEXT, { line: c.line + 1, text: c.text })).toThrow()
  })
})
