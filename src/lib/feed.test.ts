import { describe, expect, it, vi } from 'vitest'

vi.mock('./db', () => ({
  capturedReviewsForTask: vi.fn(),
  streamEventsForRef: vi.fn(),
  cardEventsForTask: vi.fn(async () => []),
}))
vi.mock('./gh', () => ({ fetchPrTimeline: vi.fn() }))
vi.mock('./log', () => ({ logError: vi.fn(), logInfo: vi.fn() }))
vi.mock('./sessions', () => ({ sessionsForBranch: vi.fn(), opencodeSessions: vi.fn(async () => []) }))
vi.mock('./alerts', () => ({ reviewFileTs: vi.fn() }))
vi.mock('./prboard', () => ({ isBot: vi.fn(), reviewFlavor: vi.fn() }))

import type { CardEvent } from '../types'
import {
  cardFeedEvents,
  commentNote,
  type FeedEvent,
  linkReports,
  mergeReports,
  streamFeedEvents,
  withAsks,
} from './feed'

describe('streamFeedEvents', () => {
  const ev = (kind: string, text: string | null, id = 1) => ({
    id,
    itemId: 'i1',
    ts: `2026-10-01T10:00:0${id}.000Z`,
    actor: 'lookout',
    kind,
    text,
    itemTitle: 'follow up on #2',
    itemStatus: 'watching' as const,
  })

  it('tells the PR history what the Stream card did, each entry opening the card', () => {
    const out = streamFeedEvents(
      [
        ev('created', null, 1),
        ev('started', 'picked from Queued', 2),
        ev('result', 'all addressed', 3),
        ev('watching', 'waiting for the author to push on #2', 4),
      ],
      'me',
    )
    expect(out.map((e) => e.text)).toEqual([
      'Stream: added “follow up on #2”',
      'Stream: agent started on “follow up on #2”',
      'Stream: result ready for review — “follow up on #2”',
      'Stream: “follow up on #2” is waiting for the author to push on #2',
    ])
    expect(out.every((e) => e.streamItemId === 'i1' && e.icon === 'workflow' && e.mine)).toBe(true)
  })

  it('keeps only the finishing status moves', () => {
    const out = streamFeedEvents([ev('status', 'queued → paused', 1), ev('status', 'needs_review → done', 2)], 'me')
    expect(out.map((e) => e.text)).toEqual(['Stream: “follow up on #2” done'])
  })
})

const me = { login: 'me' }
const session = (sessionId: string, ts: string): FeedEvent => ({
  ts,
  icon: 'dependabot',
  actor: 'you',
  text: 'started /do-review session',
  mine: true,
  avatar: me,
  sessionId,
})
const report = (ts: string, extra: Partial<FeedEvent>): FeedEvent => ({
  ts,
  icon: 'file',
  actor: 'Lookout',
  text: 'Review done',
  mine: true,
  avatar: { emoji: '👀', badge: 'me' },
  ...extra,
})

describe('linkReports', () => {
  it('quotes the exact session a captured report came from', () => {
    const [a, , r] = linkReports([
      session('s1', '2026-01-01T10:00:00Z'),
      session('s2', '2026-01-01T11:00:00Z'),
      report('2026-01-01T12:00:00Z', { body: 'x', fromSession: 's1' }),
    ])
    expect(r.replyTo).toEqual({ icon: 'dependabot', text: a.text, ts: a.ts, exact: true })
  })

  it('quotes the latest session before a report file, as a guess', () => {
    const [, b, r] = linkReports([
      session('s1', '2026-01-01T10:00:00Z'),
      session('s2', '2026-01-01T11:00:00Z'),
      report('2026-01-01T12:00:00Z', { filePath: '/r.md', text: 'Review done' }),
      session('s3', '2026-01-01T13:00:00Z'),
    ])
    expect(r.replyTo).toEqual({ icon: 'dependabot', text: b.text, ts: b.ts, exact: false })
  })

  it('quotes nothing when no session came before the report', () => {
    const [r] = linkReports([
      report('2026-01-01T09:00:00Z', { filePath: '/r.md' }),
      session('s1', '2026-01-01T10:00:00Z'),
    ])
    expect(r.replyTo).toBeUndefined()
  })

  it('leaves a captured report unquoted when its session is not on the card', () => {
    const [, r] = linkReports([
      session('s1', '2026-01-01T10:00:00Z'),
      report('2026-01-01T12:00:00Z', { body: 'x', fromSession: 'gone' }),
    ])
    expect(r.replyTo).toBeUndefined()
  })
})

describe('mergeReports', () => {
  const push = (ts: string): FeedEvent => ({
    ts,
    icon: 'git-commit',
    actor: 'bob',
    text: 'pushed',
    mine: false,
    avatar: { login: 'bob' },
  })

  it('adds a report missing from the feed, in time order, quoting its session', () => {
    const s = session('s1', '2026-01-01T10:00:00Z')
    const out = mergeReports([s, push('2026-01-01T12:00:00Z')], [report('2026-01-01T11:00:00Z', { filePath: '/r.md' })])
    expect(out.map((e) => e.ts)).toEqual(['2026-01-01T10:00:00Z', '2026-01-01T11:00:00Z', '2026-01-01T12:00:00Z'])
    expect(out[1].replyTo).toEqual({ icon: 'dependabot', text: s.text, ts: s.ts, exact: false })
  })

  it('replaces the reports already on the feed instead of doubling them', () => {
    const old = report('2026-01-01T11:00:00Z', { filePath: '/r.md' })
    const out = mergeReports([push('2026-01-01T10:00:00Z'), old], [old, report('2026-01-01T12:00:00Z', { body: 'x' })])
    expect(out.filter((e) => e.actor === 'Lookout')).toHaveLength(2)
    expect(out).toHaveLength(3)
  })

  it('drops a report that is gone from the store', () => {
    const out = mergeReports([push('2026-01-01T10:00:00Z'), report('2026-01-01T11:00:00Z', { body: 'x' })], [])
    expect(out.map((e) => e.actor)).toEqual(['bob'])
  })
})

describe('buildFeed', () => {
  it('shows a chat session as the question it asked', async () => {
    const { sessionsForBranch } = await import('./sessions')
    const { fetchPrTimeline } = await import('./gh')
    const { capturedReviewsForTask } = await import('./db')
    vi.mocked(fetchPrTimeline).mockResolvedValue([])
    vi.mocked(capturedReviewsForTask).mockResolvedValue([])
    vi.mocked(sessionsForBranch).mockResolvedValue([
      {
        sessionId: 'c1',
        command: null,
        branch: 'b',
        prNumber: 1,
        ts: '2026-01-01T10:00:00Z',
        cwd: '/r',
        path: '/p',
        question: 'still needed?',
      },
    ])
    const { buildFeed } = await import('./feed')
    const task = { id: 'a/b#1', repo: 'a/b', prNumber: 1, branch: 'b', repoPath: '/r', reviewFiles: [] }
    const { feed } = await buildFeed(task as never, 'me')
    expect(feed).toMatchObject([
      { icon: 'comment-discussion', text: 'chat: still needed?', sessionId: 'c1', mine: true },
    ])
  })

  it('shows a recorded opencode session the transcript scan cannot read', async () => {
    const { sessionsForBranch, opencodeSessions } = await import('./sessions')
    const { fetchPrTimeline } = await import('./gh')
    const { capturedReviewsForTask } = await import('./db')
    vi.mocked(fetchPrTimeline).mockResolvedValue([])
    vi.mocked(capturedReviewsForTask).mockResolvedValue([])
    vi.mocked(sessionsForBranch).mockResolvedValue([])
    vi.mocked(opencodeSessions).mockImplementation(async (_, ids) =>
      ids.includes('ses_1')
        ? [{ sessionId: 'ses_1', ts: '2026-01-01T10:00:00.000Z', title: 'PR #4 review comment status' }]
        : [],
    )
    const { buildFeed } = await import('./feed')
    const task = {
      id: 'a/b#1',
      repo: 'a/b',
      prNumber: 1,
      branch: 'b',
      repoPath: '/r',
      reviewFiles: [],
      sessionIds: ['ses_1'],
    }
    const { feed } = await buildFeed(task as never, 'me')
    expect(feed).toMatchObject([
      { icon: 'dependabot', text: 'started PR #4 review comment status', sessionId: 'ses_1', mine: true },
    ])
    expect(opencodeSessions).toHaveBeenCalledWith('/r', ['ses_1'])
  })

  it('leaves out a recorded session the transcript scan already found', async () => {
    const { sessionsForBranch, opencodeSessions } = await import('./sessions')
    const { fetchPrTimeline } = await import('./gh')
    const { capturedReviewsForTask } = await import('./db')
    vi.mocked(fetchPrTimeline).mockResolvedValue([])
    vi.mocked(capturedReviewsForTask).mockResolvedValue([])
    vi.mocked(sessionsForBranch).mockResolvedValue([
      {
        sessionId: 'ses_1',
        command: 'do-review',
        branch: 'b',
        prNumber: 1,
        ts: '2026-01-01T10:00:00Z',
        cwd: '/r',
        path: '/p',
      },
    ])
    vi.mocked(opencodeSessions).mockResolvedValue([])
    const { buildFeed } = await import('./feed')
    const task = {
      id: 'a/b#1',
      repo: 'a/b',
      prNumber: 1,
      branch: 'b',
      repoPath: '/r',
      reviewFiles: [],
      sessionIds: ['ses_1'],
    }
    const { feed } = await buildFeed(task as never, 'me')
    expect(feed.filter((e) => e.sessionId === 'ses_1')).toHaveLength(1)
    expect(feed[0]).toMatchObject({ text: 'started /do-review session' })
    expect(opencodeSessions).toHaveBeenCalledWith('/r', [])
  })
})

describe('buildFeed summary', () => {
  const gh = (kind: string, ts: string) => ({ ts, kind, actor: 'octo-dev', text: kind })

  it('takes the draft flag from the latest draft toggle', async () => {
    const { fetchPrTimeline } = await import('./gh')
    vi.mocked(fetchPrTimeline).mockResolvedValue([
      gh('convert_to_draft', '2026-01-01T10:00:00Z'),
      gh('ready_for_review', '2026-01-02T10:00:00Z'),
    ] as never)
    const { buildFeed } = await import('./feed')
    const task = { id: 'a/b#1', repo: 'a/b', prNumber: 1, branch: 'b', repoPath: null, reviewFiles: [] }
    const { summary } = await buildFeed(task as never, 'me')
    expect(summary.isDraft).toBe(false)
  })

  it('knows nothing of the draft flag when the timeline never toggled it', async () => {
    const { fetchPrTimeline } = await import('./gh')
    vi.mocked(fetchPrTimeline).mockResolvedValue([gh('merged', '2026-01-01T10:00:00Z')] as never)
    const { buildFeed } = await import('./feed')
    const task = { id: 'a/b#1', repo: 'a/b', prNumber: 1, branch: 'b', repoPath: null, reviewFiles: [] }
    const { summary } = await buildFeed(task as never, 'me')
    expect(summary).toMatchObject({ prState: 'merged', isDraft: null })
  })
})

describe('reportEvents', () => {
  const captured = (kind: 'review' | 'followup', body: string | null) => ({
    id: 's1',
    kind,
    taskId: 'a/b#1',
    branch: 'b',
    source: 'sync' as const,
    sessionId: 's1',
    filePath: null,
    body,
    createdAt: '2026-01-01T10:00:00Z',
  })

  it('keeps a follow-up result on its own bubble', async () => {
    const { capturedReviewsForTask } = await import('./db')
    vi.mocked(capturedReviewsForTask).mockResolvedValue([
      captured('followup', 'done\nSUMMARY: 2 addressed, 0 partial, 1 pending'),
      captured('review', 'SUMMARY: 2 addressed, 0 partial, 1 pending'),
    ])
    const { reportEvents } = await import('./feed')
    const [followup, review] = await reportEvents({ id: 'a/b#1', reviewFiles: [] } as never, 'me')
    expect(followup.followup).toEqual({ addressed: 2, partial: 0, pending: 1 })
    expect(review.followup).toBeUndefined()
  })

  it('leaves a follow-up with no summary line without counts', async () => {
    const { capturedReviewsForTask } = await import('./db')
    vi.mocked(capturedReviewsForTask).mockResolvedValue([captured('followup', 'nothing to report')])
    const { reportEvents } = await import('./feed')
    const [followup] = await reportEvents({ id: 'a/b#1', reviewFiles: [] } as never, 'me')
    expect(followup.followup).toBeUndefined()
  })
})

describe('cardFeedEvents', () => {
  const ev = (extra: Partial<CardEvent>): CardEvent => ({
    id: 1,
    taskId: 'a/b#1',
    ts: '2026-10-01T10:00:00.000Z',
    kind: 'merge_prompt',
    text: '/clean feat-x',
    sessionId: null,
    status: 'running',
    output: null,
    ...extra,
  })

  it('shows a prompt sent on merge as its session, resumable from the history', () => {
    const [e] = cardFeedEvents([ev({ sessionId: 's1', status: 'ok' })], 'me')
    expect(e).toMatchObject({
      text: 'After merge hook: /clean feat-x … OK',
      icon: 'webhook',
      sessionId: 's1',
      mine: true,
    })
    expect(e.cardEventId).toBe(1)
  })

  it('says when a merge action failed, with what went wrong', () => {
    const [e] = cardFeedEvents([ev({ status: 'failed', output: 'no local clone' })], 'me')
    expect(e.text).toBe('After merge hook: /clean feat-x … failed')
    expect(e.body).toContain('no local clone')
  })

  it('says where a merge action stands after its prompt', () => {
    const text = (status: CardEvent['status']) => cardFeedEvents([ev({ status })], 'me')[0].text
    expect(text('running')).toBe('After merge hook: /clean feat-x …')
    expect(text('attention')).toBe('After merge hook: /clean feat-x … needs a look')
  })

  it('tags a merge action with where it stands', () => {
    const outcome = (status: CardEvent['status']) => cardFeedEvents([ev({ status })], 'me')[0].outcome
    expect(outcome('running')).toBe('running')
    expect(outcome('ok')).toBe('ok')
    expect(outcome('attention')).toBe('attention')
    expect(outcome('failed')).toBe('failed')
  })
})

describe('mergeReports with merge actions', () => {
  it('keeps one bubble for a session a merge action started, even when the scan finds it too', () => {
    const scanned = session('s1', '2026-01-01T10:00:01Z')
    const [hook] = cardFeedEvents(
      [
        {
          id: 1,
          taskId: 'a/b#1',
          ts: '2026-01-01T10:00:00Z',
          kind: 'merge_prompt',
          text: '/clean',
          sessionId: 's1',
          status: 'ok',
          output: null,
        },
      ],
      'me',
    )
    const out = mergeReports([scanned], [hook])
    expect(out).toHaveLength(1)
    expect(out[0].cardEventId).toBe(1)
  })
})

describe('comments on the history', () => {
  const inline = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      body: `nit ${i}`,
      path: 'a.ts',
      line: i,
      url: `https://x/#r${i}`,
      diffHunk: '',
      outdated: false,
      resolved: false,
    }))
  const said = (text: string, c: Partial<NonNullable<FeedEvent['comment']>>): FeedEvent => ({
    ts: '2026-01-01T10:00:00Z',
    icon: 'code-review',
    actor: 'bob',
    text,
    mine: false,
    avatar: { login: 'bob' },
    comment: { id: 1, body: '', inline: [], ...c },
  })

  it('keeps the timeline review text plain, and what it said on the event', async () => {
    const { sessionsForBranch } = await import('./sessions')
    const { fetchPrTimeline } = await import('./gh')
    const { capturedReviewsForTask } = await import('./db')
    vi.mocked(sessionsForBranch).mockResolvedValue([])
    vi.mocked(capturedReviewsForTask).mockResolvedValue([])
    vi.mocked(fetchPrTimeline).mockResolvedValue([
      {
        ts: '2026-01-01T10:00:00Z',
        kind: 'review',
        actor: 'bob',
        text: 'approved',
        id: 9,
        body: 'one nit',
        inline: inline(2),
      },
      { ts: '2026-01-01T11:00:00Z', kind: 'comment', actor: 'bob', text: 'commented', id: 10, body: 'hm', inline: [] },
    ])
    const { buildFeed } = await import('./feed')
    const task = { id: 'a/b#1', repo: 'a/b', prNumber: 1, branch: 'b', reviewFiles: [] }
    const { feed } = await buildFeed(task as never, 'me')
    expect(feed).toMatchObject([
      { icon: 'check-circle-fill', text: 'review: approved', comment: { id: 9, body: 'one nit', inline: inline(2) } },
      { text: 'commented', comment: { id: 10, body: 'hm', inline: [] } },
    ])
  })

  // a review's body usually sums up its code comments ("three findings…"): counted once, not twice
  it('counts the code comments, or the body when it asks for more', () => {
    expect(commentNote(said('review: commented', { inline: inline(3), asks: 3 }))).toEqual({ changes: 3 })
    expect(commentNote(said('review: changes requested', { inline: inline(2), asks: 3 }))).toEqual({ changes: 3 })
    expect(commentNote(said('review: commented', { inline: inline(2), asks: 0 }))).toEqual({ changes: 2 })
  })

  it('counts a single change too', () =>
    expect(commentNote(said('commented', { body: 'rename it', asks: 1 }))).toEqual({ changes: 1 }))

  it('reads an approval that asks for nothing as ready to merge', () =>
    expect(commentNote(said('review: approved', { body: 'LGTM', asks: 0 }))).toBe('ready'))

  it('adds nothing before the body was read, unless inline comments already ask for changes', () => {
    expect(commentNote(said('review: approved', { body: 'LGTM' }))).toBeNull()
    expect(commentNote(said('review: commented', { body: 'see below', inline: inline(2) }))).toEqual({ changes: 2 })
  })

  it('adds nothing to a comment asking for nothing', () =>
    expect(commentNote(said('review: commented', { body: 'thanks', asks: 0 }))).toBeNull())

  it('adds nothing to what is not a GitHub comment', () =>
    expect(commentNote({ ...said('pushed', {}), comment: undefined })).toBeNull())

  it('puts each body count on its comment, leaving the rest as they are', () => {
    const feed = [said('review: approved', { id: 1 }), said('commented', { id: 2 }), said('commented', { id: 3 })]
    const out = withAsks(
      feed,
      new Map([
        [1, 2],
        [3, 0],
      ]),
    )
    expect(out.map((e) => e.comment?.asks)).toEqual([2, undefined, 0])
    expect(out[1]).toBe(feed[1])
  })
})
