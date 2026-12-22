import { load, type Store } from '@tauri-apps/plugin-store'
import type { ActionButton, ButtonBoard, Config, MergeHook, MergePreference, Stage, WatchedRepo } from '../types'
import { type AgentSettings, readAgent, setAgent } from './agent'
import type { Folds } from './diff'
import { readMergeHook } from './mergehook'
import { MONO_SIZE } from './monofont'
import { LEGACY_STAGE_IDS } from './stages'
import { DEFAULT_TEMPLATES, type FlowTemplate, parseSteps } from './streamflow'
import { readWatchers, type Watcher } from './streamwatchers'
import type { TerminalApp } from './terminal'

// Default buttons reproduce the old fixed actions. /review ships with Claude Code; the follow-up
// default is a plain prompt. Placeholders: <branch_name>, <pr_id>. Users edit/add/remove these.
export const DEFAULT_REVIEW_BUTTONS: ActionButton[] = [
  {
    id: 'do-review',
    label: 'do-review',
    icon: 'play',
    prompt: '/review <pr_id>',
    conditions: [],
    advanceTo: 'reviewing', // a finished session is "Needs Review" — Reviewed means sent on GitHub
    saveReport: 'review',
  },
  {
    id: 'do-followup',
    label: 'do-followup',
    icon: 'refresh',
    prompt:
      'Fetch the review comments of PR #<pr_id> (branch <branch_name>) with gh, check the PR commits to verify whether each comment was addressed, and finish with a line: SUMMARY: X addressed | Y partial | Z pending',
    conditions: [],
    advanceTo: 'followup',
    saveReport: 'followup', // a plain prompt: without this only Haiku could tell what the run was
  },
]

export const DEFAULT_PR_BUTTONS: ActionButton[] = [
  { id: 'handle-review', label: 'handle review', icon: 'git-pull-request', prompt: '/handle-review', conditions: [] },
]

// A saved button can reference a stage id that has since been renamed (migration 012 renamed
// `inbox` to `needs_review`). The database migration can't reach the config store, so translate on
// read: an untouched button keeps matching the column it was set up for.
export const migrateButtons = (buttons: ActionButton[]): ActionButton[] =>
  buttons.map((b) => ({
    ...b,
    advanceTo: b.advanceTo ? (LEGACY_STAGE_IDS[b.advanceTo] ?? b.advanceTo) : b.advanceTo,
    conditions: b.conditions.map((c) =>
      c.field === 'stage' ? { ...c, values: c.values.map((v) => LEGACY_STAGE_IDS[v] ?? (v as Stage)) } : c,
    ),
  }))

// stored templates back to templates (a hand-edited config can't break the board); none = the defaults
const readTemplates = (v: unknown): FlowTemplate[] => {
  if (!Array.isArray(v)) return DEFAULT_TEMPLATES
  return v.flatMap((t): FlowTemplate[] => {
    const steps = parseSteps(t?.steps)
    if (typeof t?.id !== 'string' || typeof t?.name !== 'string' || !steps.length) return []
    return [{ id: t.id, name: t.name, steps, guidelines: typeof t.guidelines === 'string' ? t.guidelines : '' }]
  })
}

let store: Store | null = null

const getStore = async () => {
  if (!store) store = await load('config.json')
  return store
}

export const getConfig = async (): Promise<Config> => {
  const s = await getStore()
  // the agent calls read the CLI from agent.ts, not from here: every config read keeps it current
  const agent = readAgent(await s.get<unknown>('agent'))
  setAgent(agent)
  return {
    githubUser: (await s.get<string>('githubUser')) ?? '',
    githubName: (await s.get<string>('githubName')) ?? '',
    repos: (await s.get<WatchedRepo[]>('repos')) ?? [],
    reviewButtons: migrateButtons((await s.get<ActionButton[]>('reviewButtons')) ?? DEFAULT_REVIEW_BUTTONS),
    prButtons: migrateButtons((await s.get<ActionButton[]>('prButtons')) ?? DEFAULT_PR_BUTTONS),
    // off until switched on: a merge runs nothing more than it used to
    reviewMergeHook: readMergeHook(await s.get<unknown>('reviewMergeHook')),
    prMergeHook: readMergeHook(await s.get<unknown>('prMergeHook')),
    animations: (await s.get<boolean>('animations')) ?? true,
    // on by default: the failures worth catching (a gh call, a claude spawn) are intermittent, so a
    // switch you have to flip first would never be on when one happens. Rotated at 2 MB.
    logging: (await s.get<boolean>('logging')) ?? true,
    // on by default: this exists for people who never knew a review could be missing from a card, so
    // a switch they have to find first would leave the flow broken for exactly them.
    captureReviews: (await s.get<boolean>('captureReviews')) ?? true,
    openInBrowser: (await s.get<boolean>('openInBrowser')) ?? false,
    terminal: (await s.get<TerminalApp>('terminal')) ?? 'ghostty',
    // on by default: lanes grouped by repo priority, as set in the watched-repo order
    prsGroupByRepo: (await s.get<boolean>('prsGroupByRepo')) ?? true,
    notifications: (await s.get<boolean>('notifications')) ?? true,
    mergeMethod: (await s.get<MergePreference>('mergeMethod')) ?? 'merge',
    // on by default: the board is for work agents pick up; a card still waits for me before anything leaves
    // off by default: a beta under development, switched on in Settings
    streamEnabled: (await s.get<boolean>('streamEnabled')) ?? false,
    streamAutoRun: (await s.get<boolean>('streamAutoRun')) ?? true,
    // blank by default: the agent's permission mode judges each call; rules hold a card before it starts
    streamHoldRules: (await s.get<string>('streamHoldRules')) ?? '',
    // the shipped flows until I save my own; a stored list is read as is (steps re-validated)
    streamTemplates: readTemplates(await s.get<unknown>('streamTemplates')),
    streamWatchers: readWatchers(await s.get<unknown>('streamWatchers')),
    agent,
  }
}

// The diff view's layout, as last picked there. Kept out of Config: remembered, not a setting.
export type DiffLayout = 'unified' | 'split'

export const getDiffLayout = async (): Promise<DiffLayout> =>
  (await (await getStore()).get<DiffLayout>('diffLayout')) === 'split' ? 'split' : 'unified'

export const setDiffLayout = async (layout: DiffLayout) => {
  const s = await getStore()
  await s.set('diffLayout', layout)
}

// Settings > Monospace font: a font name, blank = the default. Kept out of Config: applied once at
// start and on save, nothing else reads it
export const getMonoFont = async () => (await (await getStore()).get<string>('monoFont')) ?? ''

export const setMonoFont = async (name: string) => {
  const s = await getStore()
  await s.set('monoFont', name.trim())
}

// Settings > Coding font size: px of the diff text (monofont.ts MONO_SIZE when never set)
export const getMonoSize = async () => (await (await getStore()).get<number>('monoSize')) ?? MONO_SIZE

export const setMonoSize = async (size: number) => {
  const s = await getStore()
  await s.set('monoSize', size)
}

// Files folded by hand in a PR's diff, per `repo#number` (diff.ts Folds): state, not a setting
export const getDiffFolds = async (pr: string): Promise<Folds> =>
  (await (await getStore()).get<Record<string, Folds>>('diffFolds'))?.[pr] ?? {}

// a PR with no fold left is dropped, not stored empty. Writes queue up: each reads what the last
// one wrote, so two quick toggles can't land out of order and lose one
let foldWrite = Promise.resolve()
export const setDiffFolds = (pr: string, folds: Folds) =>
  (foldWrite = foldWrite
    .catch(() => {})
    .then(async () => {
      const s = await getStore()
      const { [pr]: _, ...rest } = (await s.get<Record<string, Folds>>('diffFolds')) ?? {}
      await s.set('diffFolds', Object.keys(folds).length ? { ...rest, [pr]: folds } : rest)
    }))

// Stream notification digest bookkeeping (streamdigest.ts): when I was last on the board, and when a
// digest last went out. Kept out of Config — state, not a setting.
export const getStreamMarks = async (): Promise<{ seenAt: string | null; notifiedAt: string | null }> => {
  const s = await getStore()
  return {
    seenAt: (await s.get<string>('streamSeenAt')) ?? null,
    notifiedAt: (await s.get<string>('streamNotifiedAt')) ?? null,
  }
}

export const setStreamSeenAt = async (at: string) => {
  const s = await getStore()
  await s.set('streamSeenAt', at)
}

export const setStreamNotifiedAt = async (at: string) => {
  const s = await getStore()
  await s.set('streamNotifiedAt', at)
}

export const setStreamWatchers = async (watchers: Watcher[]) => {
  const s = await getStore()
  await s.set('streamWatchers', watchers)
}

// when each watcher last ran (watcher id → ISO time): state, not a setting
// a watcher's last run: when, how many cards it made, and what went wrong if it did
export type WatcherRun = { at: string; made: number; error?: string }

export const getWatcherRuns = async (): Promise<Record<string, WatcherRun>> => {
  const s = await getStore()
  const raw = (await s.get<Record<string, unknown>>('streamWatcherRuns')) ?? {}
  // an older build stored the bare time
  return Object.fromEntries(
    Object.entries(raw).map(([id, v]) => [id, typeof v === 'string' ? { at: v, made: 0 } : (v as WatcherRun)]),
  )
}

export const setWatcherRun = async (id: string, run: WatcherRun) => {
  const s = await getStore()
  await s.set('streamWatcherRuns', { ...(await getWatcherRuns()), [id]: run })
}

export const setStreamTemplates = async (templates: FlowTemplate[]) => {
  const s = await getStore()
  await s.set('streamTemplates', templates)
}

export const setStreamEnabled = async (streamEnabled: boolean) => {
  const s = await getStore()
  await s.set('streamEnabled', streamEnabled)
}

export const setStreamAutoRun = async (streamAutoRun: boolean) => {
  const s = await getStore()
  await s.set('streamAutoRun', streamAutoRun)
}

export const setStreamHoldRules = async (streamHoldRules: string) => {
  const s = await getStore()
  await s.set('streamHoldRules', streamHoldRules)
}

export const setOpenInBrowser = async (openInBrowser: boolean) => {
  const s = await getStore()
  await s.set('openInBrowser', openInBrowser)
}

export const setTerminalApp = async (terminal: TerminalApp) => {
  const s = await getStore()
  await s.set('terminal', terminal)
}

export const setPrsGroupByRepo = async (prsGroupByRepo: boolean) => {
  const s = await getStore()
  await s.set('prsGroupByRepo', prsGroupByRepo)
}

export const setMergeMethod = async (mergeMethod: MergePreference) => {
  const s = await getStore()
  await s.set('mergeMethod', mergeMethod)
}

export const setNotifications = async (notifications: boolean) => {
  const s = await getStore()
  await s.set('notifications', notifications)
}

export const setCaptureReviews = async (captureReviews: boolean) => {
  const s = await getStore()
  await s.set('captureReviews', captureReviews)
}

export const setLogging = async (logging: boolean) => {
  const s = await getStore()
  await s.set('logging', logging)
}

export const setAgentSettings = async (agent: AgentSettings) => {
  const s = await getStore()
  await s.set('agent', agent)
}

export const setAnimations = async (animations: boolean) => {
  const s = await getStore()
  await s.set('animations', animations)
}

export const setReviewButtons = async (buttons: ActionButton[]) => {
  const s = await getStore()
  await s.set('reviewButtons', buttons)
}

export const setPrButtons = async (buttons: ActionButton[]) => {
  const s = await getStore()
  await s.set('prButtons', buttons)
}

export const setMergeHook = async (board: ButtonBoard, hook: MergeHook) => {
  const s = await getStore()
  await s.set(board === 'review' ? 'reviewMergeHook' : 'prMergeHook', hook)
}

export const setGithubUser = async (githubUser: string) => {
  const s = await getStore()
  await s.set('githubUser', githubUser)
}

export const setGithubName = async (githubName: string) => {
  const s = await getStore()
  await s.set('githubName', githubName)
}

export const setRepos = async (repos: WatchedRepo[]) => {
  const s = await getStore()
  await s.set('repos', repos)
}
