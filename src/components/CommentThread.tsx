import { CommentIcon } from '@primer/octicons-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { hunkTail } from '../lib/diff'
import type { FeedEvent } from '../lib/feed'
import type { InlineComment } from '../lib/gh'
import { CODE, GUTTER, LINE_CLASS, SIGN, SIGN_CLASS } from './DiffView'

type Comment = NonNullable<FeedEvent['comment']>

// where a code comment sits: "contactActions.ts · L324", the full path on hover
const fileName = (c: InlineComment) => c.path.split('/').at(-1) ?? c.path
const where = (c: InlineComment) => (c.line !== null ? `${fileName(c)} · L${c.line}` : fileName(c))

// a comment as plain text: markdown marks dropped, one line per line of text. Folded, the lines run
// together (normal white space); opened, each keeps its own line
const preview = (md: string) =>
  md
    .split('\n')
    .map((l) =>
      l
        .replace(/^\s*(#+|[-*>]|\d+\.)\s+/, '')
        .replace(/[`*_]/g, '')
        .trim(),
    )
    .filter(Boolean)
    .join('\n')

// Under a review's bubble, indented like a reply: one small card per thing it said, the body first,
// then each code comment as a small copy of GitHub's: its file and line on top, the last lines of
// code it sits on, then two lines of its text. A resolved thread shows only its header. A click opens
// the card in place, its whole text shown; ⌘+click opens that comment on GitHub.
export const CommentSummary = ({
  comment,
  url,
  onLink,
}: {
  comment: Comment
  url?: string // the review's own link, for its body
  onLink: (url: string, external: boolean) => void
}) => {
  const [open, setOpen] = useState<Set<number>>(new Set()) // -1 = the body, else a code comment's index
  const rows = [
    ...(comment.body.trim() ? [{ at: -1, code: null, url, text: preview(comment.body) }] : []),
    ...comment.inline.map((c, i) => ({ at: i, code: c, url: c.url, text: preview(c.body) })),
  ]
  const toggle = (at: number) =>
    setOpen((o) => {
      const next = new Set(o)
      if (!next.delete(at)) next.add(at)
      return next
    })
  return (
    <div className="mt-2 ml-5 flex w-[calc(100%-1.25rem)] flex-col gap-3">
      {rows.map((r) => {
        const opened = open.has(r.at)
        // a resolved thread folds down to its header until opened
        const folded = !!r.code?.resolved && !opened
        return (
          <button
            key={r.at}
            type="button"
            onClick={(ev) => (ev.metaKey && r.url ? onLink(r.url, true) : toggle(r.at))}
            title={`${opened ? 'Fold' : 'Read'} the whole comment (⌘+click: open on GitHub)`}
            className={`group flex w-full cursor-pointer flex-col overflow-hidden rounded-xl border border-deck-700 text-left text-xs transition-colors hover:border-deck-600 hover:bg-deck-800 ${CARD_BG}`}
          >
            {r.code && (
              <>
                {/* a lighter header band, like a file's header in the diff */}
                <span
                  className={`flex w-full items-center gap-2 bg-deck-700/50 px-3 py-1 group-hover:bg-deck-700/70 ${
                    folded ? '' : 'border-b border-deck-700'
                  }`}
                >
                  <span
                    title={r.code.path}
                    className="min-w-0 flex-1 truncate font-mono text-[11px] leading-4 text-deck-400"
                  >
                    {where(r.code)}
                  </span>
                  {r.code.outdated && <span className="shrink-0 text-[10px] text-amber-300/80">Outdated</span>}
                  {r.code.resolved && <span className="shrink-0 text-[10px] text-grass-300/80">Resolved</span>}
                </span>
                {!folded && <Excerpt diffHunk={r.code.diffHunk} />}
              </>
            )}
            {!folded && (
              <span className="flex w-full items-start gap-2 px-3 py-1.5">
                {!r.code && <CommentIcon size={12} className="mt-[5px] shrink-0 text-deck-500" />}
                <ClampedText text={r.text} open={opened} />
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}

// The card's own colour, solid: the "…" over its text has to hide the text under it. The look of
// deck-800 at 60% over the chat's deck-950
const CARD_BG = 'bg-[color-mix(in_srgb,var(--color-deck-800)_60%,var(--color-deck-950))]'

// Two lines of a comment; open, all of it. When the text runs past two lines, a "…" over the end of
// the second says there's more, bold while the card is hovered (a line clamp's own ellipsis can't be
// styled, so it isn't used)
const ClampedText = ({ text, open }: { text: string; open: boolean }) => {
  const ref = useRef<HTMLSpanElement>(null)
  const [cut, setCut] = useState(false)
  // biome-ignore lint/correctness/useExhaustiveDependencies: new text means a new measure
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || open) {
      setCut(false)
      return
    }
    const measure = () => setCut(el.scrollHeight > el.clientHeight + 1)
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [open, text])
  return (
    <span className="relative min-w-0 flex-1 text-[14px] leading-[21px] text-deck-300">
      {/* folded: two lines tall (2 × 21px), cut without the clamp's own ellipsis */}
      <span ref={ref} className={`block ${open ? 'whitespace-pre-line' : 'max-h-[42px] overflow-hidden'}`}>
        {text}
      </span>
      {cut && (
        <span
          aria-hidden
          className="absolute right-0 bottom-0 bg-linear-to-r from-transparent to-[color-mix(in_srgb,var(--color-deck-800)_60%,var(--color-deck-950))] to-40% pl-6 group-hover:to-deck-800 group-hover:font-bold group-hover:text-deck-100"
        >
          …
        </span>
      )}
    </span>
  )
}

// the code a comment sits on, as GitHub shows it over the comment: the commented line and the two
// leading to it. A long line scrolls sideways
const EXCERPT_LINES = 3

const Excerpt = ({ diffHunk }: { diffHunk: string }) => {
  const lines = hunkTail(diffHunk, EXCERPT_LINES)
  if (!lines.length) return null
  return (
    <div className={`overflow-x-auto border-b border-deck-700 ${CODE}`}>
      <div className="min-w-max">
        {lines.map((l, i) =>
          l.kind === 'hunk' ? null : (
            // biome-ignore lint/suspicious/noArrayIndexKey: a fixed excerpt
            <div key={i} className={`flex ${LINE_CLASS[l.kind]}`}>
              <span className={`w-12 shrink-0 select-none pr-1 text-right text-deck-600 ${GUTTER}`}>
                {l.new ?? l.old}
              </span>
              <span className={`w-4 shrink-0 select-none text-center ${SIGN_CLASS[l.kind]}`}>{SIGN[l.kind]}</span>
              <span className="whitespace-pre pr-4">{l.text}</span>
            </div>
          ),
        )}
      </div>
    </div>
  )
}
