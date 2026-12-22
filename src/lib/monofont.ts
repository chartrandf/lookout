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

// Settings > Code Settings > Size: the code of diffs, in px (11 is its size by default). A zoom on
// `.code-size` (index.css), which the diff view's code and a review comment's excerpt wear: the rest
// of the monospace text keeps its size.
export const MONO_SIZE = 11
export const MONO_SIZES = Array.from({ length: 15 }, (_, i) => 10 + i) // 10 to 24px

export const monoZoom = (size: number) =>
  Number.isFinite(size) && size > 0 && size !== MONO_SIZE ? size / MONO_SIZE : null

export const applyMonoSize = (size: number) => {
  const zoom = monoZoom(size)
  const root = document.documentElement.style
  if (zoom) root.setProperty('--mono-zoom', String(zoom))
  else root.removeProperty('--mono-zoom')
}
