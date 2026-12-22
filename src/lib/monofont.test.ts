import { describe, expect, it } from 'vitest'
import { MONO_SIZE, monoFontStack, monoZoom } from './monofont'

describe('monoFontStack', () => {
  it('puts the chosen font first, the system monospace behind it', () => {
    expect(monoFontStack('JetBrains Mono')).toBe('"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace')
  })

  it('drops the quotes and spaces typed around the name', () => {
    expect(monoFontStack(' "Fira Code" ')).toBe('"Fira Code", ui-monospace, SFMono-Regular, Menlo, monospace')
  })

  it('takes a comma list, each font tried in turn', () => {
    expect(monoFontStack('Fira Code, "Hack",')).toBe(
      '"Fira Code", "Hack", ui-monospace, SFMono-Regular, Menlo, monospace',
    )
  })

  it('keeps the default for a blank name', () => {
    expect(monoFontStack('  ')).toBeNull()
  })
})

describe('monoZoom', () => {
  it('scales every monospace text by the size picked over the diff text size', () => {
    expect(monoZoom(MONO_SIZE + 2)).toBeCloseTo((MONO_SIZE + 2) / MONO_SIZE)
    expect(monoZoom(MONO_SIZE - 1)).toBeCloseTo((MONO_SIZE - 1) / MONO_SIZE)
  })

  it('leaves the sizes as they are at the default, or for a size that makes no sense', () => {
    expect(monoZoom(MONO_SIZE)).toBeNull()
    expect(monoZoom(0)).toBeNull()
    expect(monoZoom(Number.NaN)).toBeNull()
  })
})
