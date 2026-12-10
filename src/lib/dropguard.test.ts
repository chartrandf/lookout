import { describe, expect, it, vi } from 'vitest'
import { catchStrayDrops, installDropGuard } from './dropguard'

const drag = (type: 'dragover' | 'drop', types: string[], handled = false) => {
  const e = new Event(type, { cancelable: true })
  Object.defineProperty(e, 'dataTransfer', { value: { types } })
  if (handled) e.preventDefault()
  return e as DragEvent
}

const setup = () => {
  const win = new EventTarget()
  installDropGuard(win)
  return win
}

describe('installDropGuard', () => {
  it('keeps the webview from opening a file dropped anywhere', () => {
    const win = setup()
    const over = drag('dragover', ['Files'])
    const drop = drag('drop', ['Files'])
    win.dispatchEvent(over)
    win.dispatchEvent(drop)
    expect(over.defaultPrevented).toBe(true)
    expect(drop.defaultPrevented).toBe(true)
  })

  it('leaves a card drag alone', () => {
    const win = setup()
    const drop = drag('drop', ['text/plain'])
    win.dispatchEvent(drop)
    expect(drop.defaultPrevented).toBe(false)
  })

  it('hands a stray file drop to the last chat box opened, back to the one before once it closes', () => {
    const win = setup()
    const panel = vi.fn()
    const report = vi.fn()
    const offPanel = catchStrayDrops(panel)
    const offReport = catchStrayDrops(report)
    const first = drag('drop', ['Files'])
    win.dispatchEvent(first)
    expect(report).toHaveBeenCalledWith(first.dataTransfer)
    expect(panel).not.toHaveBeenCalled()
    offReport()
    win.dispatchEvent(drag('drop', ['Files']))
    expect(panel).toHaveBeenCalledOnce()
    offPanel()
  })

  it('does not hand over a drop the chat box itself took', () => {
    const win = setup()
    const panel = vi.fn()
    const off = catchStrayDrops(panel)
    win.dispatchEvent(drag('drop', ['Files'], true))
    expect(panel).not.toHaveBeenCalled()
    off()
  })
})
