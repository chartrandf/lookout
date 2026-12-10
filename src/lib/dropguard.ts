// A file dropped outside the chat box would make the webview open it in place of the app. The guard
// stops that; with a side panel open, the drop goes to its chat box (the last one opened) instead,
// with nothing open it's ignored

type Catcher = (dt: DataTransfer) => void

const catchers: Catcher[] = []

// returns the unregister
export const catchStrayDrops = (c: Catcher) => {
  catchers.push(c)
  return () => {
    catchers.splice(catchers.indexOf(c), 1)
  }
}

const hasFiles = (e: Event) => !!(e as DragEvent).dataTransfer?.types.includes('Files')

const onField = (t: EventTarget | null) => {
  const el = t as HTMLElement | null
  return el?.tagName === 'INPUT' || el?.tagName === 'TEXTAREA' || !!el?.isContentEditable
}

export const installDropGuard = (win: EventTarget = window) => {
  win.addEventListener('dragover', (e) => {
    if (hasFiles(e)) e.preventDefault()
  })
  // runs after React's handlers: a drop the chat box took is already default-prevented
  win.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return
    const handled = e.defaultPrevented
    e.preventDefault()
    const dt = (e as DragEvent).dataTransfer
    if (!handled && dt && !onField(e.target)) catchers.at(-1)?.(dt)
  })
}
