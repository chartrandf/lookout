import { describe, expect, it } from 'vitest'
import { fixArrow } from './arrowfix'

describe('fixArrow', () => {
  it('turns "-" then ">" typed back to back into the arrow character', () => {
    // caret sits right after the ">", mid-text; two chars become one so the caret steps back
    expect(fixArrow('cmd -> file', 6)).toEqual({ text: 'cmd → file', caret: 5 })
  })

  it('treats a smart dash as the "-" too (macOS may have rewritten the hyphen)', () => {
    expect(fixArrow('cmd –> file', 6)).toEqual({ text: 'cmd → file', caret: 5 })
    expect(fixArrow('cmd —> file', 6)).toEqual({ text: 'cmd → file', caret: 5 })
  })

  it('fixes the arrow at the start and at the end of the text', () => {
    expect(fixArrow('->', 2)).toEqual({ text: '→', caret: 1 })
    expect(fixArrow('run ->', 6)).toEqual({ text: 'run →', caret: 5 })
  })

  it('leaves a > without a dash right before it', () => {
    expect(fixArrow('a > b', 3)).toBeNull()
    expect(fixArrow('<>', 2)).toBeNull()
  })

  it('leaves a dash with no > after it (plain text, ranges, minus sign)', () => {
    expect(fixArrow('a – b', 5)).toBeNull()
    expect(fixArrow('3–5', 3)).toBeNull()
    expect(fixArrow('3-5', 3)).toBeNull()
  })

  it('returns null on an empty or short text', () => {
    expect(fixArrow('', 0)).toBeNull()
    expect(fixArrow('>', 1)).toBeNull()
  })
})
