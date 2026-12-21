import { describe, expect, test } from 'bun:test'
import { parseEvent } from '../src/stream'

const result = (extra: Record<string, unknown>) =>
  parseEvent(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'done', ...extra })).result!

describe('parseEvent tokens (027 AC1)', () => {
  test('sums modelUsage over every model, subagents included', () => {
    const r = result({
      total_cost_usd: 2.5,
      usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 1, cache_creation_input_tokens: 1 },
      modelUsage: {
        'claude-opus-4': { inputTokens: 100, outputTokens: 50, cacheReadInputTokens: 1000, cacheCreationInputTokens: 10, costUSD: 2 },
        'claude-haiku-4': { inputTokens: 20, outputTokens: 5, cacheReadInputTokens: 300, cacheCreationInputTokens: 2, costUSD: 0.5 },
      },
    })
    expect(r.costUsd).toBe(2.5)
    expect(r.tokens).toEqual({ input: 120, output: 55, cacheRead: 1300, cacheWrite: 12 })
  })

  test('falls back to usage without modelUsage', () => {
    const r = result({
      total_cost_usd: 0.3,
      usage: { input_tokens: 7, output_tokens: 8, cache_read_input_tokens: 9, cache_creation_input_tokens: 10 },
    })
    expect(r.tokens).toEqual({ input: 7, output: 8, cacheRead: 9, cacheWrite: 10 })
  })

  test('has no tokens with neither', () => {
    const r = result({ total_cost_usd: 0.3 })
    expect(r.costUsd).toBe(0.3)
    expect(r.tokens).toBeUndefined()
  })
})

describe('LogLine.at (037 AC5)', () => {
  test('the parsers keep their output unchanged: a parsed line has no at', () => {
    const parsed = parseEvent(
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Building.' }] } }),
    )
    expect(parsed.lines[0]).toEqual({ kind: 'text', text: 'Building.', sub: false })
    expect(parsed.lines[0]).not.toHaveProperty('at')
  })
})
