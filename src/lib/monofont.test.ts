import { describe, expect, it } from 'vitest'
import { monoFontStack } from './monofont'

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
