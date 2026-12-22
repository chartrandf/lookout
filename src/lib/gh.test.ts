import { describe, expect, it, vi } from 'vitest'

vi.mock('@tauri-apps/plugin-shell', () => ({ Command: { create: vi.fn() } }))

import { parseConditional, resolvedCommentIds, reviewInlineComments, toTimelineEvent } from './gh'

describe('toTimelineEvent', () => {
  it('keeps the avatar GitHub sent, which is the only one that works for a bot', () => {
    const e = toTimelineEvent({
      event: 'commented',
      created_at: '2026-01-03T10:00:00Z',
      user: { login: 'some-app[bot]', avatar_url: 'https://avatars.githubusercontent.com/in/1001?v=4' },
      html_url: 'https://github.com/owner/repo/pull/1#c',
    })
    expect(e?.avatar).toBe('https://avatars.githubusercontent.com/in/1001?v=4')
  })

  it('takes the actor avatar for events that carry an actor, not a user', () => {
    const e = toTimelineEvent({
      event: 'head_ref_force_pushed',
      created_at: '2026-01-03T10:00:00Z',
      actor: { login: 'octo-dev', avatar_url: 'https://avatars.githubusercontent.com/u/2002?v=4' },
    })
    expect(e?.avatar).toBe('https://avatars.githubusercontent.com/u/2002?v=4')
  })

  // the timeline's commit only has the git author name; the PR commit list knows the account
  it('finds a commit author avatar through its sha', () => {
    const e = toTimelineEvent(
      {
        event: 'committed',
        sha: 'abc',
        author: { name: 'Ada Example', date: '2026-01-02T10:00:00Z' },
        message: 'fix',
      },
      new Map([['abc', 'https://avatars.githubusercontent.com/u/2002?v=4']]),
    )
    expect(e?.actor).toBe('Ada Example')
    expect(e?.avatar).toBe('https://avatars.githubusercontent.com/u/2002?v=4')
  })

  it('reads a draft toggled either way', () => {
    const at = { created_at: '2026-01-03T10:00:00Z', actor: { login: 'octo-dev' } }
    expect(toTimelineEvent({ event: 'ready_for_review', ...at })?.kind).toBe('ready_for_review')
    expect(toTimelineEvent({ event: 'convert_to_draft', ...at })?.kind).toBe('convert_to_draft')
  })

  it('leaves the avatar out when GitHub sent none', () => {
    const e = toTimelineEvent({
      event: 'committed',
      sha: 'zzz',
      author: { name: 'Someone', date: '2026-01-02T00:00:00Z' },
    })
    expect(e?.avatar).toBeUndefined()
  })
})

describe('review inline comments', () => {
  // the PR's review comments (pulls/<n>/comments): each names the review it was posted in
  const comment = (review: number, n: number) => ({
    pull_request_review_id: review,
    body: `nit ${n}`,
    path: 'src/app.ts',
    line: n,
    original_line: n,
    diff_hunk: '@@ -1,2 +1,2 @@\n-a\n+b',
    html_url: `https://github.com/owner/repo/pull/1#discussion_r${n}`,
  })
  it('gathers inline comments per review', () => {
    const out = reviewInlineComments([comment(10, 1), comment(11, 3), comment(10, 2)])
    const url = (n: number) => `https://github.com/owner/repo/pull/1#discussion_r${n}`
    const hunk = '@@ -1,2 +1,2 @@\n-a\n+b'
    expect(out.get(10)).toEqual([
      { body: 'nit 1', path: 'src/app.ts', line: 1, url: url(1), diffHunk: hunk, outdated: false, resolved: false },
      { body: 'nit 2', path: 'src/app.ts', line: 2, url: url(2), diffHunk: hunk, outdated: false, resolved: false },
    ])
    expect(out.get(11)).toHaveLength(1)
  })

  it('marks a comment of a resolved thread resolved', () => {
    const out = reviewInlineComments(
      [
        { ...comment(10, 1), id: 501 },
        { ...comment(10, 2), id: 502 },
      ],
      new Set([502]),
    )
    expect(out.get(10)?.map((c) => c.resolved)).toEqual([false, true])
  })

  it('marks a comment outdated once its line left the diff, keeping the line it was written on', () => {
    const out = reviewInlineComments([{ ...comment(10, 1), line: null, original_line: 7 }])
    expect(out.get(10)?.[0]).toMatchObject({ line: 7, outdated: true })
  })

  it('puts the inline comments and the body on the review', () => {
    const inline = reviewInlineComments([comment(10, 1)])
    const e = toTimelineEvent(
      { event: 'reviewed', id: 10, state: 'approved', body: 'LGTM', submitted_at: '2026-01-03T10:00:00Z' },
      new Map(),
      inline,
    )
    expect(e).toMatchObject({ kind: 'review', text: 'approved', id: 10, body: 'LGTM', inline: inline.get(10) })
  })

  it('leaves a review with no inline comment an empty list', () => {
    const e = toTimelineEvent({ event: 'reviewed', id: 12, state: 'approved', submitted_at: '2026-01-03T10:00:00Z' })
    expect(e).toMatchObject({ id: 12, body: '', inline: [] })
  })

  it('keeps what a conversation comment said', () => {
    const e = toTimelineEvent({ event: 'commented', id: 5, body: 'please rename', created_at: '2026-01-03T10:00:00Z' })
    expect(e).toMatchObject({ kind: 'comment', id: 5, body: 'please rename', inline: [] })
  })
})

describe('resolvedCommentIds', () => {
  // GraphQL reviewThreads: a thread is resolved as a whole, every comment in it with it
  const threads = (...t: [boolean, number[]][]) => ({
    data: {
      repository: {
        pullRequest: {
          reviewThreads: {
            nodes: t.map(([isResolved, ids]) => ({
              isResolved,
              comments: { nodes: ids.map((databaseId) => ({ databaseId })) },
            })),
          },
        },
      },
    },
  })

  it('names every comment of a resolved thread', () =>
    expect(resolvedCommentIds(threads([true, [1, 2]], [false, [3]]))).toEqual(new Set([1, 2])))

  it('knows none on an answer without threads', () => expect(resolvedCommentIds({})).toEqual(new Set()))
})

describe('parseConditional', () => {
  it('reads the status, the ETag and the body of a 200', () => {
    const r = parseConditional('HTTP/2.0 200 OK\r\nEtag: W/"abc"\r\nX-Other: 1\r\n\r\n[{"number":1}]\n')
    expect(r).toEqual({ status: 200, etag: 'W/"abc"', body: '[{"number":1}]' })
  })

  it('reads a 304, which carries no body', () => {
    const r = parseConditional('HTTP/2.0 304 Not Modified\nEtag: "abc"\n')
    expect(r.status).toBe(304)
    expect(r.body).toBe('')
  })

  it('reports no status on output that is not an HTTP answer', () => {
    expect(parseConditional('').status).toBe(0)
  })
})
