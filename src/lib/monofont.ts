// Settings > Monospace font: the font behind every `font-mono` text (file names, diffs, logs).
// Tailwind reads it from --font-mono; blank keeps its default stack

export const monoFontStack = (name: string) => {
  const fonts = name
    .split(',')
    .map((f) => f.trim().replace(/^["']|["']$/g, ''))
    .filter(Boolean)
  return fonts.length
    ? `${fonts.map((f) => `"${f}"`).join(', ')}, ui-monospace, SFMono-Regular, Menlo, monospace`
    : null
}

export const applyMonoFont = (name: string) => {
  const stack = monoFontStack(name)
  const root = document.documentElement.style
  if (stack) root.setProperty('--font-mono', stack)
  else root.removeProperty('--font-mono')
}
