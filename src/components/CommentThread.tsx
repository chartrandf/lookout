import { ChevronRightIcon, CommentIcon, LinkExternalIcon } from '@primer/octicons-react'
import { useEffect, useRef } from 'react'
import { hunkTail } from '../lib/diff'
import type { FeedEvent } from '../lib/feed'
import type { InlineComment } from '../lib/gh'
import { messageTime } from '../lib/time'
import { CODE, GUTTER, LINE_CLASS, SIGN, SIGN_CLASS } from './DiffView'
import { Markdown } from './Markdown'

type Comment = NonNullable<FeedEvent['comment']>
// links open through the app browser; ⌘+click in the system one
type OnLink = (url: string, external: boolean) => void

// where a code comment sits: "contactActions.ts · L324", the full path on hover
const fileName = (c: InlineComment) => c.path.split('/').at(-1) ?? c.path
const where = (c: InlineComment) => (c.line !== null ? `${fileName(c)} · L${c.line}` : fileName(c))

// a comment as plain running text, for its two-line summary: markdown marks and line breaks dropped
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
    .join(' ')

// at: -1 is the review's own body, else the index of its code comment
export type ThreadAt = number

// Under a review's bubble, indented like a reply: one small card per thing it said, the body first,
// then each code comment as a small copy of GitHub's: its file and line on top (with the "see more"
// chevron), the last lines of code it sits on, then two lines of its text. A card opens the whole
// review, scrolled to it.
export const CommentSummary = ({ comment, onOpen }: { comment: Comment; onOpen: (at: ThreadAt) => void }) => {
  const rows = [
    ...(comment.body.trim() ? [{ at: -1, code: null, text: preview(comment.body) }] : []),
    ...comment.inline.map((c, i) => ({ at: i, code: c, text: preview(c.body) })),
  ]
  const more = <ChevronRightIcon size={12} className="shrink-0 self-center text-deck-600 group-hover:text-deck-300" />
  return (
    <div className="mt-2 ml-5 flex w-[calc(100%-1.25rem)] flex-col gap-3">
      {rows.map((r) => (
        <button
          key={r.at}
          type="button"
          onClick={() => onOpen(r.at)}
          className="group flex w-full cursor-pointer flex-col overflow-hidden rounded-xl border border-deck-700 bg-deck-800/60 text-left text-xs transition-colors hover:border-deck-600 hover:bg-deck-800"
        >
          {r.code && (
            <>
              {/* a lighter header band, like a file's header in the diff */}
              <span className="flex w-full items-center gap-2 border-b border-deck-700 bg-deck-700/50 px-3 py-0.5 group-hover:bg-deck-700/70">
                <span
                  title={r.code.path}
                  className="min-w-0 flex-1 truncate font-mono text-[11px] leading-4 text-deck-400"
                >
                  {where(r.code)}
                </span>
                {r.code.outdated && <span className="shrink-0 text-[10px] text-amber-300/80">Outdated</span>}
                {more}
              </span>
              <Excerpt diffHunk={r.code.diffHunk} n={EXCERPT_LINES} clip />
            </>
          )}
          <span className="flex w-full items-start gap-2 px-3 py-1.5">
            {!r.code && <CommentIcon size={12} className="mt-[5px] shrink-0 text-deck-500" />}
            <span className="line-clamp-2 min-w-0 flex-1 text-[14px] leading-[21px] text-deck-300">{r.text}</span>
            {!r.code && more}
          </span>
        </button>
      ))}
    </div>
  )
}

// a card in the history shows less code than the full view: the commented line and what leads to it
const EXCERPT_LINES = 3

const PROSE =
  'prose prose-sm prose-invert max-w-none prose-a:text-grass-300 prose-code:text-grass-300 prose-code:before:content-none prose-code:after:content-none prose-pre:bg-deck-800 prose-p:my-2'

// the code a comment sits on, as GitHub shows it over the comment. clip: cut long lines instead of
// scrolling them, for a card that is itself a button
const Excerpt = ({ diffHunk, n = 4, clip = false }: { diffHunk: string; n?: number; clip?: boolean }) => {
  const lines = hunkTail(diffHunk, n)
  if (!lines.length) return null
  return (
    <div className={`${clip ? 'overflow-hidden' : 'overflow-x-auto'} border-b border-deck-700 ${CODE}`}>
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

const GitHubLink = ({ url, onLink }: { url?: string; onLink: OnLink }) =>
  url ? (
    <button
      type="button"
      onClick={(ev) => onLink(url, ev.metaKey)}
      title="Open on GitHub"
      className="shrink-0 cursor-pointer text-deck-500 hover:text-deck-200"
    >
      <LinkExternalIcon size={14} />
    </button>
  ) : null

// A review read in full, over the PR panel: its body, then each code comment under its file, line and
// the code it sits on — GitHub's conversation view. Opens scrolled to the line picked in the summary.
export const CommentView = ({ event, at, onLink }: { event: FeedEvent; at: ThreadAt; onLink: OnLink }) => {
  const comment = event.comment as Comment
  const refs = useRef(new Map<ThreadAt, HTMLDivElement>())
  useEffect(() => {
    refs.current.get(at)?.scrollIntoView({ block: 'start' })
  }, [at])
  const keep = (k: ThreadAt) => (el: HTMLDivElement | null) => {
    if (el) refs.current.set(k, el)
    else refs.current.delete(k)
  }
  return (
    <div className="flex-1 space-y-3 overflow-auto p-4">
      <div ref={keep(-1)} className="flex items-center gap-2 text-sm text-deck-300">
        <span className="font-semibold text-deck-100">{event.actor}</span>
        <span>{event.text.replace(/^review: /, '')}</span>
        <span className="text-xs text-deck-500">{messageTime(event.ts)}</span>
        <span className="flex-1" />
        <GitHubLink url={event.url} onLink={onLink} />
      </div>
      {comment.body.trim() && <Markdown text={comment.body} onLink={onLink} className={PROSE} />}
      {comment.inline.map((c, i) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: a fetched snapshot, never reordered
          key={i}
          ref={keep(i)}
          className="scroll-mt-4 overflow-hidden rounded-lg border border-deck-700 bg-deck-900"
        >
          <div className="flex items-center gap-2 border-b border-deck-700 bg-deck-800 px-3 py-1.5">
            <span className="min-w-0 truncate font-mono text-xs text-deck-200" title={c.path}>
              {c.path}
            </span>
            {c.line !== null && <span className="shrink-0 text-xs text-deck-500">Line {c.line}</span>}
            <span className="flex-1" />
            {c.outdated && (
              <span className="shrink-0 rounded-full border border-amber-600/70 px-2 text-[11px] text-amber-300">
                Outdated
              </span>
            )}
            <GitHubLink url={c.url} onLink={onLink} />
          </div>
          <Excerpt diffHunk={c.diffHunk} />
          <Markdown text={c.body} onLink={onLink} className={`${PROSE} px-3 py-1`} />
        </div>
      ))}
    </div>
  )
}
