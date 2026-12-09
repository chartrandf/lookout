import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { TipProvider } from '../components/Tip'
import type { ReviewTask } from '../types'
import { Discovery } from './Discovery'

const task = (over: Partial<ReviewTask> = {}): ReviewTask => ({
  id: 'o/r#1',
  repo: 'o/r',
  repoPath: '/r',
  branch: 'topic',
  prNumber: 1,
  prTitle: 'A PR',
  prUrl: 'https://x',
  prState: 'open',
  prAuthor: 'author',
  prCreatedAt: '2026-08-01T00:00:00Z',
  isDraft: false,
  stage: 'discovered',
  reviewRequested: false,
  sessionIds: [],
  reviewFiles: [],
  followupSummary: null,
  activityCount: null,
  ciState: null,
  ciChecks: null,
  conflicts: false,
  approved: false,
  othersReview: null,
  hasNewActivity: false,
  snoozed: false,
  seen: true,
  sortOrder: null,
  doneAt: null,
  removedAt: null,
  updatedAt: '2026-08-20T00:00:00Z',
  ...over,
})

const noop = () => {}

const render = (tasks: ReviewTask[], showIgnored: boolean) =>
  renderToStaticMarkup(
    <TipProvider>
      <Discovery
        tasks={tasks}
        repos={[]}
        onReview={noop}
        onWatch={noop}
        onIgnore={noop}
        showIgnored={showIgnored}
        onToggleIgnored={noop}
        onUnignore={noop}
        onSetSeen={noop}
        onReorderRepos={noop}
      />
    </TipProvider>,
  )

describe('Discovery — ignored list', () => {
  const ignored = task({ stage: 'ignored', prTitle: 'An ignored PR' })

  it('shows the ignored PRs when nothing is left to discover', () => {
    expect(render([ignored], true)).toContain('An ignored PR')
  })

  it('keeps them hidden while the toggle is off', () => {
    const html = render([ignored], false)
    expect(html).not.toContain('An ignored PR')
    expect(html).toContain('All caught up!')
  })
})
