import { describe, expect, test } from 'bun:test'
import { dropIndex, moveItem, moveItemTo, moveLocked, parseBacklog, queueLocked } from '../src/backlog'

// Queued items with details, a checked item and prose between them.
const MIXED = `# Backlog

Intro.

- [ ] First
  - one
- [x] Done → 001-done
- [ ] Second
  - two
  - more

Some prose.

- [ ] Third
  - three
`

const ref = (text: string, title: string) => {
  const item = parseBacklog(text).find(i => i.text === title && !i.done)!
  return { line: item.line, text: item.text }
}
const queue = (text: string) => parseBacklog(text).filter(i => !i.done)
const order = (text: string) => queue(text).map(i => i.text)

describe('moveItemTo', () => {
  for (const [name, eol] of [
    ['LF', '\n'],
    ['CRLF', '\r\n'],
  ] as const) {
    const src = MIXED.replace(/\n/g, eol)

    test(`AC1 (${name}): last to first keeps details and gaps, and moves back exactly`, () => {
      const out = moveItemTo(src, ref(src, 'Third'), 0)
      expect(out).toBe(
        [
          '# Backlog',
          '',
          'Intro.',
          '',
          '- [ ] Third',
          '  - three',
          '- [x] Done → 001-done',
          '- [ ] First',
          '  - one',
          '',
          'Some prose.',
          '',
          '- [ ] Second',
          '  - two',
          '  - more',
          '',
        ].join(eol),
      )
      expect(queue(out)[0]).toMatchObject({ text: 'Third', details: ['three'] })
      expect(queue(out)[2]).toMatchObject({ text: 'Second', details: ['two', 'more'] })
      expect(moveItemTo(out, ref(out, 'Third'), 2)).toBe(src)
    })

    test(`AC1 (${name}): first to last keeps details and gaps, and moves back exactly`, () => {
      const out = moveItemTo(src, ref(src, 'First'), 2)
      expect(order(out)).toEqual(['Second', 'Third', 'First'])
      expect(queue(out)[2]).toMatchObject({ text: 'First', details: ['one'] })
      const lines = out.split(eol)
      // The checked item still follows the first queued block, and the prose still precedes the last one.
      expect(lines.slice(4, 9)).toEqual(['- [ ] Second', '  - two', '  - more', '- [x] Done → 001-done', '- [ ] Third'])
      expect(lines.slice(9, 15)).toEqual(['  - three', '', 'Some prose.', '', '- [ ] First', '  - one'])
      expect(out.endsWith(eol)).toBe(true)
      expect(moveItemTo(out, ref(out, 'First'), 0)).toBe(src)
    })
  }

  test('a move by one position equals moveItem', () => {
    expect(moveItemTo(MIXED, ref(MIXED, 'Second'), 0)).toBe(moveItem(MIXED, ref(MIXED, 'Second'), 'up'))
    expect(moveItemTo(MIXED, ref(MIXED, 'Second'), 2)).toBe(moveItem(MIXED, ref(MIXED, 'Second'), 'down'))
  })

  test('keeps a missing trailing newline', () => {
    const bare = '- [ ] a\n  - x\n- [ ] b'
    expect(moveItemTo(bare, ref(bare, 'a'), 1)).toBe('- [ ] b\n- [ ] a\n  - x')
  })

  test('AC2: a middle position puts the block before the item that now follows it', () => {
    const abcd = '- [ ] A\n- [ ] B\n  - b\n- [ ] C\n- [ ] D\n'
    const a2 = moveItemTo(abcd, ref(abcd, 'A'), 2)
    expect(order(a2)).toEqual(['B', 'C', 'A', 'D'])
    expect(a2).toBe('- [ ] B\n  - b\n- [ ] C\n- [ ] A\n- [ ] D\n')
    const d1 = moveItemTo(abcd, ref(abcd, 'D'), 1)
    expect(order(d1)).toEqual(['A', 'D', 'B', 'C'])
    expect(d1).toBe('- [ ] A\n- [ ] D\n- [ ] B\n  - b\n- [ ] C\n')
  })

  test('AC3: same position returns the input, bad positions throw, a stale ref throws the stale error', () => {
    expect(moveItemTo(MIXED, ref(MIXED, 'Second'), 1)).toBe(MIXED)
    const r = ref(MIXED, 'First')
    expect(() => moveItemTo(MIXED, r, -1)).toThrow(/outside the queue/)
    expect(() => moveItemTo(MIXED, r, 3)).toThrow(/outside the queue/)
    expect(() => moveItemTo(MIXED, r, 1.5)).toThrow(/outside the queue/)
    expect(() => moveItemTo(MIXED, r, Number.NaN)).toThrow(/outside the queue/)
    expect(() => moveItemTo(MIXED, { line: r.line + 1, text: 'First' }, 1)).toThrow(/backlog changed/)
    expect(() => moveItemTo(MIXED, { line: r.line, text: 'Other' }, 1)).toThrow(/backlog changed/)
    const checkedOff = MIXED.replace('- [ ] First', '- [x] First → 002-first')
    expect(() => moveItemTo(checkedOff, r, 1)).toThrow(/backlog changed/)
  })
})

describe('dropIndex', () => {
  test('AC4: drops on and next to the dragged card keep it in place; the ends map to the ends', () => {
    // [from, over, after, expected], queue of 4.
    const cases: [number, number, boolean, number][] = [
      [2, 2, false, 2], // upper half of itself
      [2, 2, true, 2], // lower half of itself
      [2, 1, true, 2], // lower half of the card before it
      [2, 3, false, 2], // upper half of the card after it
      [2, 0, false, 0], // upper half of card 0
      [0, 0, false, 0],
      [2, 3, true, 3], // lower half of the last card
      [0, 3, true, 3],
      [3, 3, true, 3],
      [0, 1, true, 1],
      [3, 1, false, 1],
      [3, 1, true, 2],
    ]
    for (const [from, over, after, expected] of cases) expect(dropIndex(from, over, after)).toBe(expected)
  })
})

describe('moveLocked', () => {
  test('AC5: never locked when idle; while running, locked exactly when position 0 is involved', () => {
    for (let from = 0; from < 4; from++) {
      for (let to = 0; to < 4; to++) {
        expect(moveLocked(from, to, false)).toBe(false)
        expect(moveLocked(from, to, true)).toBe(from === 0 || to === 0)
      }
    }
  })

  test('agrees with queueLocked for moves by one', () => {
    for (let i = 0; i < 4; i++) {
      if (i > 0) expect(moveLocked(i, i - 1, true)).toBe(queueLocked(i, 'up', true))
      expect(moveLocked(i, i + 1, true)).toBe(queueLocked(i, 'down', true))
    }
  })
})
