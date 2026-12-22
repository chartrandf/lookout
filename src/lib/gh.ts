import { Command } from '@tauri-apps/plugin-shell'
import type { CiChecks, CiState, MergeMethod } from '../types'
import { errText, logError } from './log'
import {
  type GhMergeSettings,
  type MergeOptions,
  mergeArgs,
  mergeOptionsArgs,
  parseAutoMerge,
  parseMergeOptions,
} from './merge'
import { type CheckItem, checkList, ciChecks, hasApproval, hasConflicts, rollupToCiState } from './prboard'

// Every gh failure is logged here rather than at the call sites: most of them swallow the rejection
// to keep one bad repo (or one unreachable PR) from emptying a board, which used to mean a broken
// `gh` looked exactly like a PR with no activity.
const fail = (message: string): never => {
  logError('gh', message)
  throw new Error(message)
}

const gh = async (args: string[], cwd?: string): Promise<string> => {
  const label = `gh ${args.join(' ')}`
  const out = await Command.create('gh', args, cwd ? { cwd } : undefined)
    .execute()
    // gh missing from PATH (a packaged build starts from launchd's bare PATH) or denied by the shell scope
    .catch((e) => fail(`${label} could not start: ${errText(e)}`))
  if (out.code !== 0) fail(`${label} failed: ${out.stderr.trim()}`)
  return out.stdout
}

// `gh api -i` output split into status/ETag/body. A 304 makes gh exit 1, so the caller reads the
// status line instead of the exit code.
export const parseConditional = (stdout: string): { status: number; etag: string | null; body: string } => {
  const split = stdout.search(/\r?\n\r?\n/)
  const head = split < 0 ? stdout : stdout.slice(0, split)
  const body = split < 0 ? '' : stdout.slice(split).trim()
  const status = Number(/^HTTP\/[\d.]+ (\d{3})/.exec(head)?.[1] ?? 0)
  // GitHub answers a weak W/"…" with a strong "…" on the 304: either matches, so keep what it sent
  const etag = /^etag: *(.+?)\r?$/im.exec(head)?.[1] ?? null
  return { status, etag, body }
}

// A REST GET sent with If-None-Match. null = 304, nothing changed since `etag` (a 304 costs no rate limit).
const ghConditional = async (
  path: string,
  etag: string | null,
): Promise<{ etag: string | null; body: string } | null> => {
  const args = ['api', '-i', ...(etag ? ['-H', `If-None-Match: ${etag}`] : []), path]
  const label = `gh ${args.join(' ')}`
  const out = await Command.create('gh', args)
    .execute()
    .catch((e) => fail(`${label} could not start: ${errText(e)}`))
  const res = parseConditional(out.stdout)
  if (res.status === 304) return null
  if (out.code !== 0 || res.status !== 200) fail(`${label} failed: ${out.stderr.trim()}`)
  return { etag: res.etag, body: res.body }
}

// Open PRs, most recently updated first: their number -> updated_at, behind the ETag of the last answer.
// A push, review or comment bumps a PR's updated_at, and a close drops it from the list, so a 304
// (null) means none of that happened in the repo since. CI results don't bump it.
export const fetchOpenPrPulse = async (
  repo: string,
  etag: string | null,
): Promise<{ etag: string | null; updatedAt: Map<number, string> } | null> => {
  const res = await ghConditional(`repos/${repo}/pulls?state=open&sort=updated&direction=desc&per_page=100`, etag)
  if (!res) return null
  const prs = JSON.parse(res.body) as { number: number; updated_at: string }[]
  return { etag: res.etag, updatedAt: new Map(prs.map((p) => [p.number, p.updated_at])) }
}

// owner/repo derived from the clone's git origin remote
export const repoFromPath = async (path: string): Promise<string> =>
  (await gh(['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'], path)).trim()

export const fetchLogin = async (): Promise<string> => (await gh(['api', 'user', '--jq', '.login'])).trim()

// GitHub profile name (e.g. "Francis Chartrand") — matches git commit author names, which carry no login
export const fetchName = async (): Promise<string> => (await gh(['api', 'user', '--jq', '.name // ""'])).trim()

export type GhPr = {
  number: number
  title: string
  url: string
  headRefName: string
  author: { login: string }
  createdAt: string
  isDraft: boolean
  reviewRequests: { login?: string }[]
  latestReviews: { author: { login: string }; state: string }[]
}

export const listOpenPrs = async (repo: string): Promise<GhPr[]> =>
  JSON.parse(
    await gh([
      'pr',
      'list',
      '--repo',
      repo,
      '--state',
      'open',
      '--limit',
      '100',
      '--json',
      'number,title,url,headRefName,author,createdAt,isDraft,reviewRequests,latestReviews',
    ]),
  )

// the approval rides along: a PR approved and merged between two syncs was never seen approved by
// the open-PR listing
export const fetchPrState = async (
  repo: string,
  prNumber: number,
): Promise<{ state: 'open' | 'merged' | 'closed'; approved: boolean }> => {
  const out = JSON.parse(await gh(['pr', 'view', String(prNumber), '--repo', repo, '--json', 'state,latestReviews']))
  return {
    state: out.state.toLowerCase() as 'open' | 'merged' | 'closed',
    approved: hasApproval(out.latestReviews ?? []),
  }
}

// PR numbers with a conversation comment from me (comments are not "reviews" in GitHub's model)
export const listCommentedByMe = async (repo: string, me: string): Promise<Set<number>> => {
  const out = JSON.parse(
    await gh(['search', 'prs', '--repo', repo, '--commenter', me, '--state', 'open', '--json', 'number']),
  ) as { number: number }[]
  return new Set(out.map((pr) => pr.number))
}

export type GhTimelineEvent = {
  ts: string
  kind:
    | 'commit'
    | 'comment'
    | 'review'
    | 'review_requested'
    | 'merged'
    | 'closed'
    | 'reopened'
    | 'force_pushed'
    | 'ready_for_review'
    | 'convert_to_draft'
  actor: string
  text: string
  url?: string
  // the picture GitHub sent: github.com/<login>.png has none for a bot (`some-app[bot]`) or a git name
  avatar?: string
  // a review or a conversation comment: what it said, for the history to show on click
  id?: number
  body?: string // '' when it left none
  inline?: InlineComment[] // a review's code comments; a conversation comment has none
}

// diffHunk: the diff from its hunk header down to the line commented on ('' for a file comment).
// outdated: a later push moved that line out of the diff; line is then the one it was written on.
// resolved: its thread was marked resolved
export type InlineComment = {
  body: string
  path: string
  line: number | null
  url: string
  diffHunk: string
  outdated: boolean
  resolved: boolean
}

// biome-ignore lint/suspicious/noExplicitAny: untyped REST payload
const eventAvatar = (e: any): string | undefined => e.user?.avatar_url ?? e.actor?.avatar_url ?? undefined

// biome-ignore lint/suspicious/noExplicitAny: untyped REST payload
const toEvent = (e: any): GhTimelineEvent | null => {
  switch (e.event) {
    case 'commented':
      return {
        ts: e.created_at,
        kind: 'comment',
        actor: e.user?.login ?? '',
        text: 'commented',
        url: e.html_url,
        id: e.id,
        body: e.body ?? '',
        inline: [],
      }
    case 'reviewed': {
      const state = (e.state ?? '').toLowerCase().replace('_', ' ')
      return {
        ts: e.submitted_at,
        kind: 'review',
        actor: e.user?.login ?? '',
        text: state,
        url: e.html_url,
        id: e.id,
        body: e.body ?? '',
      }
    }
    case 'review_requested':
      return {
        ts: e.created_at,
        kind: 'review_requested',
        actor: e.review_requester?.login ?? '',
        text: `asked ${e.requested_reviewer?.login ?? 'someone'} for review`,
      }
    case 'merged':
      return { ts: e.created_at, kind: 'merged', actor: e.actor?.login ?? '', text: 'merged the PR' }
    case 'closed':
      return { ts: e.created_at, kind: 'closed', actor: e.actor?.login ?? '', text: 'closed the PR' }
    case 'reopened':
      return { ts: e.created_at, kind: 'reopened', actor: e.actor?.login ?? '', text: 'reopened the PR' }
    case 'head_ref_force_pushed':
      return { ts: e.created_at, kind: 'force_pushed', actor: e.actor?.login ?? '', text: 'force-pushed' }
    case 'ready_for_review':
      return {
        ts: e.created_at,
        kind: 'ready_for_review',
        actor: e.actor?.login ?? '',
        text: 'marked ready for review',
      }
    case 'convert_to_draft':
      return { ts: e.created_at, kind: 'convert_to_draft', actor: e.actor?.login ?? '', text: 'converted to draft' }
    default:
      return null
  }
}

// review id -> its inline comments. The timeline's `reviewed` event carries only the verdict and body,
// and the timeline leaves the code comments out: they come from the PR's review comments
// (pulls/<n>/comments), each naming the review it was posted in.
export const reviewInlineComments = (
  // biome-ignore lint/suspicious/noExplicitAny: untyped REST payload
  comments: any[],
  resolved: Set<number> = new Set(),
): Map<number, InlineComment[]> => {
  const byReview = new Map<number, InlineComment[]>()
  for (const c of comments)
    if (c.pull_request_review_id)
      byReview.set(c.pull_request_review_id, [
        ...(byReview.get(c.pull_request_review_id) ?? []),
        {
          body: c.body ?? '',
          path: c.path ?? '',
          // a later push moved the line out of the diff: GitHub clears `line`, the original stays
          line: c.line ?? c.original_line ?? null,
          url: c.html_url,
          diffHunk: c.diff_hunk ?? '',
          outdated: c.line === null,
          resolved: resolved.has(c.id),
        },
      ])
  return byReview
}

// A timeline commit carries only the git author (name, email); `commitAvatars` (sha -> avatar_url,
// from the PR's commit list) is what knows the GitHub account behind it.
export const toTimelineEvent = (
  // biome-ignore lint/suspicious/noExplicitAny: untyped REST payload
  e: any,
  commitAvatars: Map<string, string> = new Map(),
  reviewInline: Map<number, InlineComment[]> = new Map(),
): GhTimelineEvent | null => {
  if (e.event === 'committed') {
    const avatar = commitAvatars.get(e.sha)
    return {
      ts: e.author?.date,
      kind: 'commit',
      actor: e.author?.name ?? '',
      text: (e.message ?? '').split('\n')[0],
      url: e.html_url,
      ...(avatar ? { avatar } : {}),
    }
  }
  const out = toEvent(e)
  if (!out) return null
  const avatar = eventAvatar(e)
  const inline = out.kind === 'review' ? (reviewInline.get(e.id) ?? []) : out.inline
  return { ...out, ...(avatar ? { avatar } : {}), ...(inline ? { inline } : {}) }
}

// REST review comments don't say whether their thread was resolved; GraphQL's review threads do.
// The ids of the comments in a resolved thread.
// biome-ignore lint/suspicious/noExplicitAny: untyped GraphQL payload
export const resolvedCommentIds = (out: any): Set<number> => {
  type Thread = { isResolved: boolean; comments: { nodes: { databaseId: number }[] } }
  const threads: Thread[] = out?.data?.repository?.pullRequest?.reviewThreads?.nodes ?? []
  return new Set(threads.filter((t) => t.isResolved).flatMap((t) => t.comments.nodes.map((c) => c.databaseId)))
}

const fetchResolvedComments = async (repo: string, prNumber: number): Promise<Set<number>> => {
  const [owner, name] = repo.split('/')
  const query = `query($owner: String!, $name: String!, $n: Int!) { repository(owner: $owner, name: $name) {
    pullRequest(number: $n) { reviewThreads(first: 100) { nodes { isResolved comments(first: 100) { nodes { databaseId } } } } } } }`
  const out = await gh([
    'api',
    'graphql',
    '-f',
    `query=${query}`,
    '-f',
    `owner=${owner}`,
    '-f',
    `name=${name}`,
    '-F',
    `n=${prNumber}`,
  ])
  return resolvedCommentIds(JSON.parse(out))
}

export const fetchPrTimeline = async (repo: string, prNumber: number): Promise<GhTimelineEvent[]> => {
  const [raw, commits, reviewComments, resolved] = await Promise.all([
    gh(['api', `repos/${repo}/issues/${prNumber}/timeline?per_page=100`]).then(JSON.parse),
    // pictures only: a failure here costs commit avatars, never the timeline
    gh(['api', `repos/${repo}/pulls/${prNumber}/commits?per_page=100`])
      .then(JSON.parse)
      .catch(() => []),
    // what each review said in the code: a failure costs those, never the timeline
    gh(['api', `repos/${repo}/pulls/${prNumber}/comments?per_page=100`])
      .then(JSON.parse)
      .catch(() => []),
    // which of them were resolved: a failure shows them all open
    fetchResolvedComments(repo, prNumber).catch(() => new Set<number>()),
  ])
  const commitAvatars = new Map<string, string>(
    // biome-ignore lint/suspicious/noExplicitAny: untyped REST payload
    (commits as any[]).filter((c) => c.author?.avatar_url).map((c) => [c.sha, c.author.avatar_url]),
  )
  const reviewInline = reviewInlineComments(reviewComments, resolved)
  return (raw as unknown[])
    .map((e) => toTimelineEvent(e, commitAvatars, reviewInline))
    .filter((e): e is GhTimelineEvent => e !== null && Boolean(e.ts))
}

export const approvePr = async (repo: string, prNumber: number) => {
  await gh(['pr', 'review', String(prNumber), '--repo', repo, '--approve'])
}

// Repo settings barely move: one `gh repo view` per repo per launch, on the first panel opened for it.
// A failed read isn't kept, so the next open tries again.
const mergeOptionsCache = new Map<string, Promise<MergeOptions>>()

export const fetchMergeOptions = (repo: string): Promise<MergeOptions> => {
  const cached = mergeOptionsCache.get(repo)
  if (cached) return cached
  const fresh = gh(mergeOptionsArgs(repo)).then((out) => parseMergeOptions(JSON.parse(out) as GhMergeSettings))
  mergeOptionsCache.set(repo, fresh)
  fresh.catch(() => mergeOptionsCache.delete(repo))
  return fresh
}

// auto-merge already enabled on the PR (here or on GitHub): its strategy, or null
export const fetchAutoMerge = async (repo: string, prNumber: number): Promise<MergeMethod | null> =>
  parseAutoMerge(JSON.parse(await gh(['pr', 'view', String(prNumber), '--repo', repo, '--json', 'autoMergeRequest'])))

// branch deletion is left to the repo's "automatically delete head branches" setting
export const mergePr = async (repo: string, prNumber: number, method: MergeMethod, auto = false) => {
  await gh(mergeArgs(repo, prNumber, method, auto))
}

export type GhReview = { author: { login?: string; is_bot?: boolean } | null; state: string; submittedAt: string }
export type GhComment = { author: { login?: string } | null; createdAt: string }
// authoredDate survives a rebase (committedDate doesn't), so it's what tells real new work from a replay
export type GhCommit = {
  authoredDate: string
  committedDate: string
  messageHeadline: string
  authors: { login?: string; name?: string }[]
}

// Everything said and pushed on a PR, plus the CI verdict — one gh call feeding both the card's
// activity badge and the alert rules.
export type PrExchange = {
  count: number // comments + reviews that aren't mine (my own actions are not "new" to me)
  ciState: CiState
  ciChecks: CiChecks
  conflicts: boolean // GitHub can't merge it as is: its CI usually hasn't run either
  reviews: GhReview[]
  comments: GhComment[]
  commits: GhCommit[]
}

export const fetchPrExchange = async (repo: string, prNumber: number, me: string): Promise<PrExchange> => {
  const out = JSON.parse(
    await gh([
      'pr',
      'view',
      String(prNumber),
      '--repo',
      repo,
      '--json',
      'comments,reviews,commits,statusCheckRollup,mergeable',
    ]),
  )
  const notMine = (list?: { author?: { login?: string } }[]) =>
    (list ?? []).filter((c) => c.author?.login !== me).length
  return {
    count: notMine(out.comments) + notMine(out.reviews),
    ciState: rollupToCiState(out.statusCheckRollup ?? []),
    ciChecks: ciChecks(out.statusCheckRollup ?? []),
    conflicts: hasConflicts(out.mergeable),
    reviews: out.reviews ?? [],
    comments: out.comments ?? [],
    commits: out.commits ?? [],
  }
}

// The PR's whole unified diff, read only when the panel's Diff view is opened
export const fetchPrDiff = (repo: string, prNumber: number): Promise<string> =>
  gh(['pr', 'diff', String(prNumber), '--repo', repo, '--color', 'never'])

// Every check of the PR's head commit, for the card panel's checks box
export const fetchChecks = async (repo: string, prNumber: number): Promise<CheckItem[]> =>
  checkList(
    JSON.parse(await gh(['pr', 'view', String(prNumber), '--repo', repo, '--json', 'statusCheckRollup']))
      .statusCheckRollup ?? [],
  )

// A PR authored by me, as returned by `gh pr list --author @me` (raw shape before classification)
export type GhMyPr = {
  number: number
  title: string
  url: string
  headRefName: string
  createdAt: string
  isDraft: boolean
  state: string // OPEN | CLOSED | MERGED
  mergedAt?: string | null
  closedAt?: string | null
  latestReviews: { author: { login: string; is_bot?: boolean } | null; state: string }[]
  reviewRequests: { login?: string }[] // reviewers with a pending (re-)review request
  statusCheckRollup: { conclusion?: string; status?: string; state?: string }[]
  mergeable?: string // MERGEABLE | CONFLICTING | UNKNOWN
}

// gh's --json flattens every review and comment author to {login}, dropping GitHub's Bot type: a Cursor
// review arrives as "cursor", which isBot can't tell from a person (the REST timeline the feed reads
// says "cursor[bot]", so the two disagreed on every verdict). GraphQL still carries the type, so ask it
// about the authors on these PRs — one call per repo, all PRs aliased into it. login -> is a bot.
export const fetchAuthorKinds = async (repo: string, prNumbers: number[]): Promise<Map<string, boolean>> => {
  const kinds = new Map<string, boolean>()
  if (!prNumbers.length) return kinds
  const [owner, name] = repo.split('/')
  const nodes = 'nodes { author { __typename login } }'
  const prs = prNumbers
    .map((n) => `p${n}: pullRequest(number: ${n}) { reviews(last: 100) { ${nodes} } comments(last: 100) { ${nodes} } }`)
    .join(' ')
  const query = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${prs} } }`
  const out = JSON.parse(
    await gh(['api', 'graphql', '-f', `query=${query}`, '-f', `owner=${owner}`, '-f', `name=${name}`]),
  )
  type Node = { author: { __typename: string; login: string } | null }
  type Pr = { reviews?: { nodes: Node[] }; comments?: { nodes: Node[] } } | null
  for (const pr of Object.values((out.data?.repository ?? {}) as Record<string, Pr>)) {
    for (const n of [...(pr?.reviews?.nodes ?? []), ...(pr?.comments?.nodes ?? [])]) {
      if (n.author) kinds.set(n.author.login, n.author.__typename === 'Bot')
    }
  }
  return kinds
}

const MY_PR_FIELDS =
  'number,title,url,headRefName,createdAt,isDraft,state,mergedAt,closedAt,latestReviews,reviewRequests,statusCheckRollup,mergeable'

const listMyPrsIn = async (repo: string, me: string, state: string, limit: number): Promise<GhMyPr[]> =>
  JSON.parse(
    await gh([
      'pr',
      'list',
      '--repo',
      repo,
      '--author',
      me,
      '--state',
      state,
      '--limit',
      String(limit),
      '--json',
      MY_PR_FIELDS,
    ]),
  )

// One of my PRs, in the list call's shape: what a snooze takes as its baseline (see snoozeMyPr)
export const fetchMyPr = async (repo: string, prNumber: number): Promise<GhMyPr> =>
  JSON.parse(await gh(['pr', 'view', String(prNumber), '--repo', repo, '--json', MY_PR_FIELDS]))

// Open and recently-closed PRs, asked for separately on purpose. A single `--state all --limit 50`
// is newest-first, so in a busy repo merge history fills the window and pushes long-lived open PRs
// out of it entirely — TinxHQ/wazo-mobile#1651 had been open since May and never reached the board.
// Closed/merged ones only feed the Done column, which keeps just the current day, so 30 is plenty.
export const listMyPrs = async (repo: string, me: string): Promise<GhMyPr[]> => {
  const [open, closed] = await Promise.all([listMyPrsIn(repo, me, 'open', 100), listMyPrsIn(repo, me, 'closed', 30)])
  return [...open, ...closed]
}
