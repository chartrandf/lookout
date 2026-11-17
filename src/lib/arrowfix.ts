// Typing "-" then ">" back to back (no space) in any text field becomes the arrow character
// "→". A smart dash counts as the "-" too: macOS may have silently rewritten the hyphen into
// an en/em dash before the ">" landed.

export type ArrowFix = { text: string; caret: number }

// `caret` is where the caret sits after ">" was inserted. Returns null when nothing to fix.
export const fixArrow = (text: string, caret: number): ArrowFix | null => {
  const dash = text[caret - 2]
  if (text[caret - 1] !== '>' || (dash !== '-' && dash !== '–' && dash !== '—')) return null
  // two characters become one, so the caret steps back with them
  return { text: `${text.slice(0, caret - 2)}→${text.slice(caret)}`, caret: caret - 1 }
}

// One document-level listener covers every input/textarea in the app, with no per-component
// wiring. The rewrite goes through the native value setter plus a synthetic input event so
// React's onChange (controlled fields) sees it.
export const attachArrowFix = (doc: Document): (() => void) => {
  const onInput = (e: Event) => {
    if ((e as InputEvent).isComposing) return // never rewrite mid-IME
    const el = e.target
    if (!(el instanceof HTMLInputElement) && !(el instanceof HTMLTextAreaElement)) return
    if (el.selectionStart == null || el.selectionEnd == null) return // no caret (e.g. number inputs)
    const caret = el.selectionEnd
    const fix = fixArrow(el.value, caret)
    if (!fix) return
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
    if (!setter) return
    setter.call(el, fix.text)
    el.setSelectionRange(fix.caret, fix.caret)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }
  doc.addEventListener('input', onInput)
  return () => doc.removeEventListener('input', onInput)
}
