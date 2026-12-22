import {
  Fragment,
  type MouseEvent,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { type DiffLayout, getDiffFolds, getDiffLayout, setDiffFolds, setDiffLayout } from '../lib/config'
import {
  changedWords,
  type DiffFile,
  diffLines,
  type Folds,
  fileComment,
  fileHash,
  fileMatches,
  lineComment,
  parseDiff,
  restoreFolds,
  type Seg,
  type SplitCell,
  splitRows,
} from '../lib/diff'
import { fetchPrDiff } from '../lib/gh'
import { errText } from '../lib/log'
import { chord, chordLabel } from '../lib/platform'
import { BackButton } from './BackButton'
import { Icon } from './Icon'

// The find chord is per platform and lives only with this view: ⌘F on macOS, Ctrl+F on Linux.
const FIND_HINT = chordLabel('F')

// Lucide "diff": the panel header's button that opens this view
export const DiffIcon = () => (
  <svg
    width={14}
    height={14}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M12 3v14" />
    <path d="M5 10h14" />
    <path d="M5 21h14" />
  </svg>
)

export const LINE_CLASS = {
  add: 'bg-grass-600/15 text-grass-200',
  del: 'bg-red-600/15 text-red-200',
  ctx: 'text-deck-300',
} as const

// The find bar's magnifier: lucide "search"
const SearchIcon = () => (
  <svg
    width={12}
    height={12}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <circle cx="11" cy="11" r="8" />
    <path d="m21 21-4.3-4.3" />
  </svg>
)

// Marks every occurrence of the find query in one run of text: a hit line stays readable whole
const Marked = ({ text, query }: { text: string; query: string }) => {
  const q = query.trim().toLowerCase()
  if (!q) return <>{text}</>
  const lower = text.toLowerCase()
  const parts: ReactNode[] = []
  let at = 0
  for (let i = lower.indexOf(q); i !== -1; i = lower.indexOf(q, i + q.length)) {
    if (i > at) parts.push(text.slice(at, i))
    parts.push(
      <mark key={i} className="rounded-sm bg-amber-400/40 text-amber-50">
        {text.slice(i, i + q.length)}
      </mark>,
    )
    at = i + q.length
  }
  if (!parts.length) return <>{text}</>
  parts.push(text.slice(at))
  return <>{parts}</>
}

const STATUS_LABEL: Record<DiffFile['status'], string | null> = {
  added: 'added',
  deleted: 'deleted',
  renamed: 'renamed',
  modified: null,
}

const PICKED = 'bg-amber-400/20 text-amber-50'

// The words that changed against the line's pair, shaded over the line's own tint
const WORD_CLASS = { add: 'rounded-sm bg-grass-500/35', del: 'rounded-sm bg-red-500/35', ctx: '' } as const
export const SIGN = { add: '+', del: '-', ctx: ' ' } as const
export const SIGN_CLASS = { add: 'text-grass-400', del: 'text-red-400', ctx: '' } as const
// Line numbers: a darker strip over whatever tint the line has
export const GUTTER = 'border-r border-deck-700/60 shadow-[inset_0_0_0_100vmax_rgb(0_0_0/0.15)]'
// Tabs as 4 spaces, and `=>` or `!=` drawn as typed, not as a ligature
export const CODE = 'code-size font-mono text-[11px] leading-[18px] [tab-size:4] [font-variant-ligatures:none]'

const Code = ({ text, segs, kind, query }: { text: string; segs?: Seg[]; kind: keyof typeof SIGN; query: string }) =>
  segs ? (
    segs.map((s, k) =>
      s.changed ? (
        // biome-ignore lint/suspicious/noArrayIndexKey: a line's segments never reorder
        <span key={k} className={WORD_CLASS[kind]}>
          <Marked text={s.text} query={query} />
        </span>
      ) : (
        // biome-ignore lint/suspicious/noArrayIndexKey: a line's segments never reorder
        <Marked key={k} text={s.text} query={query} />
      ),
    )
  ) : (
    <Marked text={text} query={query} />
  )

// "@@ -1,4 +1,5 @@ fn name": the ranges dimmed, the enclosing function git names kept readable
const Hunk = ({ text, query }: { text: string; query: string }) => {
  const [, range = text, rest = ''] = /^(@@[^@]*@@)(.*)$/.exec(text) ?? []
  return (
    <>
      <span className="text-sky-300/50">
        <Marked text={range} query={query} />
      </span>
      <span className="text-sky-200">
        <Marked text={rest} query={query} />
      </span>
    </>
  )
}

// The lines picked to comment on, as indexes into one file's diffLines: `at` is where a Shift+click
// or a drag stretches the pick from
type Pick = { file: number; at: number; from: number; to: number }
// the comment is on the whole file: no line picked, the box goes under the file's header
const WHOLE = -1
const wholeFile = (file: number): Pick => ({ file, at: WHOLE, from: WHOLE, to: WHOLE })
type OnPick = (file: number, line: number, stretch: boolean) => void
// the mouse over a line while a pick is dragged; held: the button is still down
type OnDrag = (file: number, line: number, held: boolean) => void

// mouse down on a line number picks it (Shift: stretches the pick), the drag that follows stretches
// it like GitHub; no text selection meanwhile. A click from the keyboard picks too
const pickHandlers = (pick: (stretch: boolean) => void) => ({
  onMouseDown: (e: MouseEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    pick(e.shiftKey)
  },
  onClick: (e: MouseEvent) => {
    if (e.detail === 0) pick(e.shiftKey)
  },
})

// Under the picked lines: Enter adds the comment to the chat input behind the diff, sent from there
// The draft lives in DiffView: stretching the pick moves the box to another row, which remounts it
const CommentBox = ({
  label,
  text,
  onText,
  onAdd,
  onCancel,
}: {
  label: string
  text: string
  onText: (text: string) => void
  onAdd: (text: string) => void
  onCancel: () => void
}) => {
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => ref.current?.focus(), [])
  return (
    // sticky: in a long-lined file the box stays in view instead of scrolling with the code
    <div className="sticky left-0 flex max-w-xl flex-col gap-1.5 bg-deck-800 p-2 font-sans">
      <textarea
        ref={ref}
        rows={2}
        value={text}
        onChange={(e) => onText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            onAdd(text)
          }
        }}
        placeholder={`Comment on ${label}… Enter adds it to the chat`}
        className="w-full resize-y rounded border border-deck-600 bg-deck-900 px-2 py-1 text-xs text-deck-100 outline-none placeholder:text-deck-600 focus:border-deck-500"
      />
      <div className="flex justify-end gap-2 text-xs">
        <button
          type="button"
          onClick={onCancel}
          className="cursor-pointer rounded px-2 py-0.5 text-deck-400 hover:bg-deck-700 hover:text-deck-100"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => onAdd(text)}
          disabled={!text.trim()}
          className="cursor-pointer rounded bg-grass-600 px-2 py-0.5 text-white hover:bg-grass-500 disabled:cursor-default disabled:opacity-40"
        >
          Add to chat
        </button>
      </div>
    </div>
  )
}

type BodyProps = {
  body: string[]
  query: string
  file: number
  pick: Pick | null // set on the picked file only, so the others' memo holds
  onPick: OnPick
  onDrag: OnDrag
  box: ReactNode
}

const picked = (pick: Pick | null, i: number) => !!pick && i >= pick.from && i <= pick.to

// One file's lines, numbered only once it's open: a folded file costs its header alone
const FileBody = memo(({ body, query, file, pick, onPick, onDrag, box }: BodyProps) => {
  const lines = useMemo(() => diffLines(body), [body])
  const words = useMemo(() => changedWords(lines), [lines])
  return (
    <div className={`overflow-x-auto ${CODE}`}>
      <div className="min-w-max">
        {lines.map((l, i) =>
          l.kind === 'hunk' ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: a file's lines never reorder
            <div key={i} className="bg-sky-900/30 px-2">
              <Hunk text={l.text} query={query} />
            </div>
          ) : (
            // biome-ignore lint/suspicious/noArrayIndexKey: a file's lines never reorder
            <Fragment key={i}>
              {/* biome-ignore lint/a11y/noStaticElementInteractions: the drag stretching a pick */}
              <div
                onMouseEnter={(e) => onDrag(file, i, e.buttons === 1)}
                className={`flex hover:brightness-125 ${picked(pick, i) ? PICKED : LINE_CLASS[l.kind]}`}
              >
                <button
                  type="button"
                  {...pickHandlers((stretch) => onPick(file, i, stretch))}
                  title="Comment on this line (drag or Shift+click: a range)"
                  className={`flex shrink-0 cursor-pointer select-none text-deck-600 hover:text-deck-200 ${GUTTER}`}
                >
                  <span className="w-10 pr-1 text-right">{l.old ?? ''}</span>
                  <span className="w-10 pr-1 text-right">{l.new ?? ''}</span>
                </button>
                <span className={`w-4 shrink-0 select-none text-center ${SIGN_CLASS[l.kind]}`}>{SIGN[l.kind]}</span>
                <span className="whitespace-pre pr-4">
                  <Code text={l.text} segs={words.get(i)} kind={l.kind} query={query} />
                </span>
              </div>
              {i === pick?.to && box}
            </Fragment>
          ),
        )}
      </div>
    </div>
  )
})

const Cell = ({
  cell,
  segs,
  query,
  pick,
  onPick,
  onDrag,
}: {
  cell: SplitCell | null
  segs?: Seg[]
  query: string
  pick: Pick | null
  onPick: (line: number, stretch: boolean) => void
  onDrag: (line: number, held: boolean) => void
}) => {
  const tone = !cell ? 'bg-deck-800/60' : picked(pick, cell.i) ? PICKED : LINE_CLASS[cell.kind]
  return (
    <>
      {cell ? (
        <button
          type="button"
          {...pickHandlers((stretch) => onPick(cell.i, stretch))}
          onMouseEnter={(e) => onDrag(cell.i, e.buttons === 1)}
          title="Comment on this line (drag or Shift+click: a range)"
          className={`cursor-pointer select-none pr-1 text-right text-deck-600 hover:text-deck-200 ${tone} ${GUTTER}`}
        >
          {cell.n}
        </button>
      ) : (
        <span className={tone} />
      )}
      {/* split halves wrap instead of scrolling: two scrollbars per file would drift apart */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the drag stretching a pick */}
      <span
        onMouseEnter={(e) => cell && onDrag(cell.i, e.buttons === 1)}
        className={`whitespace-pre-wrap break-all pr-2 ${tone}`}
      >
        {cell && (
          <>
            <span className={`select-none ${SIGN_CLASS[cell.kind]}`}>{SIGN[cell.kind]}</span>
            <Code text={cell.text} segs={segs} kind={cell.kind} query={query} />
          </>
        )}
      </span>
    </>
  )
}

// Side by side: removed lines left, their replacements right
const SplitBody = memo(({ body, query, file, pick, onPick, onDrag, box }: BodyProps) => {
  const lines = useMemo(() => diffLines(body), [body])
  const rows = useMemo(() => splitRows(lines), [lines])
  const words = useMemo(() => changedWords(lines), [lines])
  // the comment box goes under the last row holding a picked line, on either side
  let boxAt = -1
  rows.forEach((r, i) => {
    if (r.kind === 'pair' && [r.left, r.right].some((c) => c && picked(pick, c.i))) boxAt = i
  })
  const pickLine = (line: number, stretch: boolean) => onPick(file, line, stretch)
  const dragLine = (line: number, held: boolean) => onDrag(file, line, held)
  return (
    <div className={`grid grid-cols-[2.5rem_minmax(0,1fr)_2.5rem_minmax(0,1fr)] ${CODE}`}>
      {rows.map((r, i) =>
        r.kind === 'hunk' ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: a file's rows never reorder
          <div key={i} className="col-span-4 bg-sky-900/30 px-2">
            <Hunk text={r.text} query={query} />
          </div>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: a file's rows never reorder
          <div key={i} className="contents">
            <Cell
              cell={r.left}
              segs={r.left ? words.get(r.left.i) : undefined}
              query={query}
              pick={pick}
              onPick={pickLine}
              onDrag={dragLine}
            />
            <Cell
              cell={r.right}
              segs={r.right ? words.get(r.right.i) : undefined}
              query={query}
              pick={pick}
              onPick={pickLine}
              onDrag={dragLine}
            />
            {i === boxAt && <div className="col-span-4">{box}</div>}
          </div>
        ),
      )}
    </div>
  )
})

const FileBlock = ({
  file,
  index,
  open,
  layout,
  query,
  pick,
  onPick,
  onDrag,
  box,
  onToggle,
  onPickFile,
  anchor,
}: {
  file: DiffFile
  index: number
  open: boolean
  layout: DiffLayout
  query: string
  pick: Pick | null
  onPick: OnPick
  onDrag: OnDrag
  box: ReactNode
  onToggle: () => void
  onPickFile: () => void
  anchor: (el: HTMLDivElement | null) => void
}) => {
  const status = STATUS_LABEL[file.status]
  const body = { body: file.body, query, file: index, pick, onPick, onDrag, box }
  return (
    // shrink-0: overflow-hidden drops a flex item's min height, so files squeezed to fit instead of scrolling
    <div ref={anchor} className="shrink-0 overflow-hidden rounded-md border border-deck-700">
      {/* the caret and the counts fold the file, its name opens a comment on it */}
      <div className="flex w-full items-center bg-deck-800 text-xs hover:bg-deck-700">
        <button
          type="button"
          onClick={onToggle}
          aria-label={open ? 'Fold the file' : 'Unfold the file'}
          className="flex cursor-pointer items-center self-stretch py-1.5 pr-2 pl-3 text-deck-500 hover:text-deck-200"
        >
          <Icon name="chevron-down" className={`transition-transform ${open ? '' : '-rotate-90'}`} />
        </button>
        <button
          type="button"
          onClick={onPickFile}
          title="Comment on this file"
          className="min-w-0 cursor-pointer truncate py-1.5 text-left font-mono text-deck-200 hover:text-white hover:underline"
        >
          {file.oldPath ? (
            <>
              <Marked text={file.oldPath} query={query} /> → <Marked text={file.path} query={query} />
            </>
          ) : (
            <Marked text={file.path} query={query} />
          )}
        </button>
        <button
          type="button"
          onClick={onToggle}
          tabIndex={-1}
          className="flex flex-1 cursor-pointer items-center justify-end gap-2 self-stretch py-1.5 pr-3 pl-2"
        >
          {status && <span className="shrink-0 text-deck-500">{status}</span>}
          <span className="shrink-0 font-mono text-grass-300">+{file.additions}</span>
          <span className="shrink-0 font-mono text-red-300">-{file.deletions}</span>
        </button>
      </div>
      {pick?.to === WHOLE && box}
      {open &&
        (file.binary ? (
          <p className="px-3 py-2 text-xs text-deck-500">Binary file not shown</p>
        ) : file.body.length ? (
          layout === 'split' ? (
            <SplitBody {...body} />
          ) : (
            <FileBody {...body} />
          )
        ) : (
          <p className="px-3 py-2 text-xs text-deck-500">No content change</p>
        ))}
    </div>
  )
}

// The PR's file changes, over the panel. Fetched when opened, never by the sync or the panel itself.
// A comment on picked lines goes to the panel's chat input (onComment), behind the diff.
export const DiffView = ({
  repo,
  prNumber,
  onBack,
  onComment,
}: {
  repo: string
  prNumber: number
  onBack: () => void
  onComment: (text: string) => void
}) => {
  const [files, setFiles] = useState<DiffFile[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<Set<number>>(new Set())
  const prKey = `${repo}#${prNumber}`
  const folds = useRef<Folds>({}) // the files folded by hand, kept across openings of this PR's diff
  const [pick, setPick] = useState<Pick | null>(null)
  const pickRef = useRef(pick)
  pickRef.current = pick
  // Esc drops the pick only while its box shows: not in a folded file, nor one find filtered out
  const pickInViewRef = useRef(false)
  const [draft, setDraft] = useState('')
  const [commented, setCommented] = useState(0) // comments added to the chat input since opened
  const [layout, setLayout] = useState<DiffLayout>('unified')
  // the find bar: a query over paths and content, and which matching file is in view
  const [findOpen, setFindOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [at, setAt] = useState(0)
  const findRef = useRef<HTMLInputElement>(null)
  const anchors = useRef<(HTMLDivElement | null)[]>([])

  useEffect(() => {
    getDiffLayout()
      .then(setLayout)
      .catch(() => {}) // the store unreadable: stay unified
  }, [])

  // the last pick is what the next diff opens with
  const pickLayout = (l: DiffLayout) => {
    setLayout(l)
    setDiffLayout(l).catch(() => {})
  }

  useEffect(() => {
    let live = true
    setFiles(null)
    setError(null)
    setPick(null)
    setDraft('')
    const key = `${repo}#${prNumber}`
    Promise.all([fetchPrDiff(repo, prNumber), getDiffFolds(key).catch((): Folds => ({}))]) // unreadable: no folds
      .then(([text, saved]) => {
        if (!live) return
        const parsed = parseDiff(text)
        const restored = restoreFolds(parsed, saved)
        folds.current = restored.folds
        setFiles(parsed)
        setOpen(restored.open)
        // a changed or gone file's fold was dropped: store what still stands
        if (Object.keys(restored.folds).length !== Object.keys(saved).length)
          setDiffFolds(key, restored.folds).catch(() => {})
      })
      .catch((e) => live && setError(errText(e)))
    return () => {
      live = false
    }
  }, [repo, prNumber])

  // a fold by hand is remembered against the file's content, an unfold forgets it
  const toggle = (i: number) => {
    const f = files?.[i]
    if (!f) return
    const { [f.path]: _, ...rest } = folds.current
    folds.current = open.has(i) ? { ...rest, [f.path]: fileHash(f) } : rest
    setDiffFolds(prKey, folds.current).catch(() => {})
    setOpen((s) => {
      const next = new Set(s)
      if (!next.delete(i)) next.add(i)
      return next
    })
  }

  // click picks a line, Shift+click stretches the pick within the same file and keeps the draft
  const pickLine = useCallback<OnPick>((file, line, stretch) => {
    const p = pickRef.current
    if (stretch && p?.file === file && p.at !== WHOLE)
      return setPick({ ...p, from: Math.min(p.at, line), to: Math.max(p.at, line) })
    setPick({ file, at: line, from: line, to: line })
    setDraft('')
  }, [])

  // a pick dragged from a mouse down stretches within its file; its comment box waits for the
  // mouse up, else it would push the lines below away from the pointer
  const dragFile = useRef<number | null>(null)
  const [dragging, setDragging] = useState(false)
  const endDrag = useCallback(() => {
    dragFile.current = null
    setDragging(false)
  }, [])
  const startPick = useCallback<OnPick>(
    (file, line, stretch) => {
      dragFile.current = file
      setDragging(true)
      pickLine(file, line, stretch)
    },
    [pickLine],
  )
  // held false: the button came up outside the window, where no mouseup reached it
  const dragLine = useCallback<OnDrag>(
    (file, line, held) => {
      if (dragFile.current === null) return
      if (!held) return endDrag()
      if (dragFile.current === file) pickLine(file, line, true)
    },
    [pickLine, endDrag],
  )
  useEffect(() => {
    window.addEventListener('mouseup', endDrag)
    return () => window.removeEventListener('mouseup', endDrag)
  }, [endDrag])

  const dropPick = () => {
    setPick(null)
    setDraft('')
  }

  const pickFile = (file: number) => {
    setPick(wholeFile(file))
    setDraft('')
  }

  const addComment = (text: string) => {
    const f = pick && files?.[pick.file]
    if (!pick || !f || !text.trim()) return
    onComment(
      pick.to === WHOLE
        ? fileComment(f.path, text)
        : lineComment(f.path, diffLines(f.body).slice(pick.from, pick.to + 1), text),
    )
    setCommented((n) => n + 1)
    dropPick()
  }

  const closeFind = useCallback(() => {
    setFindOpen(false)
    setQuery('')
    setAt(0)
  }, [])

  const openFind = useCallback(() => {
    setFindOpen(true)
    findRef.current?.focus()
    findRef.current?.select()
  }, [])

  // ⌘F on macOS, Ctrl+F on Linux: this listener is mounted and removed with the diff, so the
  // chord never opens find anywhere else in the app. Esc drops the line pick, then closes the bar,
  // before it closes the diff.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (chord(e, 'f')) {
        if (!files?.length) return
        e.preventDefault()
        openFind()
        return
      }
      if (e.key === 'Escape' && (pickInViewRef.current || findOpen)) {
        e.preventDefault()
        e.stopPropagation()
        if (pickInViewRef.current) {
          setPick(null)
          setDraft('')
        } else closeFind()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [files, findOpen, openFind, closeFind])

  // the input mounts with the bar, so focus it after the render that opens it
  useEffect(() => {
    if (!findOpen) return
    findRef.current?.focus()
    findRef.current?.select()
  }, [findOpen])

  const q = query.trim()
  const searching = q.length > 0
  const matches = useMemo(() => (files ? fileMatches(files, query) : []), [files, query])
  const hits = matches.reduce((n, m) => n + m.lines + (m.path ? 1 : 0), 0)

  // searching narrows the list to the files that match, by path or by any line
  const shown = useMemo(() => {
    const all = (files ?? []).map((_, i) => i)
    return searching ? all.filter((i) => matches[i].path || matches[i].lines > 0) : all
  }, [files, matches, searching])
  pickInViewRef.current = !!pick && (pick.to === WHOLE || open.has(pick.file)) && shown.includes(pick.file)

  const cursor = shown.length ? Math.min(at, shown.length - 1) : 0
  const step = (d: number) => {
    if (shown.length) setAt((n) => (Math.min(n, shown.length - 1) + d + shown.length) % shown.length)
  }

  // bring the file in view when stepping, or when a new query leaves the previous pick out of range
  useEffect(() => {
    if (!searching || !shown.length) return
    anchors.current[shown[cursor]]?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }, [searching, shown, cursor])

  // a matching file opens itself, the way a browser's find shows what it hit; a click can still fold it
  useEffect(() => {
    if (!searching || !shown.length) return
    setOpen((s) => {
      const next = new Set(s)
      for (const i of shown) next.add(i)
      return next.size === s.size ? s : next
    })
  }, [searching, shown])

  const added = files?.reduce((n, f) => n + f.additions, 0) ?? 0
  const removed = files?.reduce((n, f) => n + f.deletions, 0) ?? 0

  return (
    <div className="absolute inset-0 z-30 flex flex-col bg-deck-900">
      <div className="flex items-center gap-2 border-b border-deck-800 px-4 py-2.5">
        <BackButton onClick={onBack} title="Back to the PR panel" />
        <p className="min-w-0 flex-1 truncate font-mono text-xs text-deck-400">
          {repo}#{prNumber} diff
        </p>
        {commented > 0 && (
          <p className="shrink-0 text-xs text-amber-200">
            {commented} comment{commented === 1 ? '' : 's'} in the chat
          </p>
        )}
        {files && (
          <p className="shrink-0 text-xs text-deck-400">
            {files.length} file{files.length === 1 ? '' : 's'} <span className="text-grass-300">+{added}</span>{' '}
            <span className="text-red-300">-{removed}</span>
          </p>
        )}
        {files?.length ? (
          findOpen ? (
            <search className="flex shrink-0 items-center gap-1.5 rounded-md border border-deck-600 bg-deck-800 py-0.5 pl-2 pr-1">
              <span className="text-deck-500">
                <SearchIcon />
              </span>
              <input
                ref={findRef}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value)
                  setAt(0)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    step(e.shiftKey ? -1 : 1)
                  }
                }}
                placeholder="Find in diff"
                aria-label="Search file paths and diff content"
                spellCheck={false}
                autoComplete="off"
                className="w-36 bg-transparent font-mono text-xs text-deck-100 outline-none placeholder:text-deck-600"
              />
              {searching && (
                <span className="shrink-0 whitespace-nowrap font-mono text-[11px] tabular-nums text-deck-500">
                  {shown.length ? cursor + 1 : 0}/{shown.length}
                  <span className="text-deck-600"> · </span>
                  {hits} hit{hits === 1 ? '' : 's'}
                </span>
              )}
              <span className="h-3.5 w-px shrink-0 bg-deck-700" />
              <button
                type="button"
                onClick={() => step(-1)}
                disabled={shown.length < 2}
                title="Previous file (Shift+Enter)"
                aria-label="Previous matching file"
                className="cursor-pointer rounded px-1 text-xs text-deck-400 hover:bg-deck-700 hover:text-deck-100 disabled:cursor-default disabled:opacity-40"
              >
                ↑
              </button>
              <button
                type="button"
                onClick={() => step(1)}
                disabled={shown.length < 2}
                title="Next file (Enter)"
                aria-label="Next matching file"
                className="cursor-pointer rounded px-1 text-xs text-deck-400 hover:bg-deck-700 hover:text-deck-100 disabled:cursor-default disabled:opacity-40"
              >
                ↓
              </button>
              <button
                type="button"
                onClick={closeFind}
                title="Close (Esc)"
                aria-label="Close search"
                className="cursor-pointer rounded px-1 text-xs text-deck-400 hover:bg-deck-700 hover:text-deck-100"
              >
                ✕
              </button>
            </search>
          ) : (
            <button
              type="button"
              onClick={openFind}
              title={FIND_HINT ? `Find in diff (${FIND_HINT})` : 'Find in diff'}
              aria-label="Find in diff"
              className="shrink-0 cursor-pointer rounded border border-transparent p-1 text-deck-400 hover:border-deck-600 hover:bg-deck-800 hover:text-deck-100"
            >
              <SearchIcon />
            </button>
          )
        ) : null}
        <div className="flex shrink-0 overflow-hidden rounded border border-deck-600 text-xs">
          {(['unified', 'split'] as const).map((l) => (
            <button
              key={l}
              type="button"
              onClick={() => pickLayout(l)}
              aria-pressed={layout === l}
              className={`cursor-pointer px-2 py-0.5 capitalize ${
                layout === l ? 'bg-deck-700 text-deck-100' : 'text-deck-400 hover:bg-deck-800 hover:text-deck-200'
              }`}
            >
              {l}
            </button>
          ))}
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto p-4">
        {error ? (
          <p className="m-auto text-sm text-red-300">Could not load the diff: {error}</p>
        ) : !files ? (
          <p className="m-auto flex items-center gap-2 text-deck-500">
            <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-deck-500 border-t-transparent" />
            Loading diff…
          </p>
        ) : !files.length ? (
          <p className="m-auto text-deck-500">No file changes</p>
        ) : !shown.length ? (
          <p className="m-auto text-sm text-deck-500">No file matches “{q}”</p>
        ) : (
          shown.map((i) => (
            <FileBlock
              key={files[i].path}
              file={files[i]}
              index={i}
              open={open.has(i)}
              layout={layout}
              query={q}
              pick={pick?.file === i ? pick : null}
              onPick={startPick}
              onDrag={dragLine}
              box={
                !dragging &&
                pick?.file === i && (
                  <CommentBox
                    label={
                      pick.to === WHOLE
                        ? 'this file'
                        : pick.from === pick.to
                          ? 'this line'
                          : `${pick.to - pick.from + 1} lines`
                    }
                    text={draft}
                    onText={setDraft}
                    onAdd={addComment}
                    onCancel={dropPick}
                  />
                )
              }
              onToggle={() => toggle(i)}
              onPickFile={() => pickFile(i)}
              anchor={(el) => {
                anchors.current[i] = el
              }}
            />
          ))
        )}
      </div>
    </div>
  )
}
