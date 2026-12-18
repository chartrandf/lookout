import { homeDir, join } from '@tauri-apps/api/path'
import { exists, open, readDir, readTextFile } from '@tauri-apps/plugin-fs'
import { Command } from '@tauri-apps/plugin-shell'
import { parseChatPrompt } from './chat'
import { opencodeTranscriptLines } from './opencode'
import type { RunLine } from './runs'
import { type CaptureKind, COMMAND_RE, captureKindOf, transcriptLines } from './transcript'
import { listWorktrees } from './worktrees'

export type ReviewSession = {
  sessionId: string
  command: string | null // slash command that opened the session, when it started with one
  // What the session is about. A command naming a branch (/do-review <branch>) or a worktree gives
  // the branch; a command naming a PR (/review <pr_id>) gives the number and no branch, because the
  // run happens in whatever checkout pathForBranch picked — usually the clone, sitting on some
  // unrelated branch. Guessing a branch from that would attach the session to the wrong card.
  branch: string | null
  prNumber: number | null
  ts: string | null
  cwd: string // checkout the session ran in — the clone or one of its worktrees
  path: string // the transcript file, so a review can be read back out of it (capture.ts)
  question?: string // a chat started from a card (chat.ts): the first line it asked
}

// /Users/x/Projects/@foo/bar -> -Users-x-Projects--foo-bar (Claude Code project slug)
const projectSlug = (repoPath: string) => repoPath.replace(/[^a-zA-Z0-9]/g, '-')

const sessionDir = async (checkout: string) => join(await homeDir(), '.claude', 'projects', projectSlug(checkout))

// The transcript Claude Code writes for a session started in `checkout`
export const transcriptPath = async (checkout: string, sessionId: string) =>
  join(await sessionDir(checkout), `${sessionId}.jsonl`)

// opencode's session ids start with `ses_`; Claude's are UUIDs. Reading a session with the CLI that
// wrote it means a history bubble still replays after switching the agent in Settings.
const isOpencodeSession = (sessionId: string) => sessionId.startsWith('ses_')

// The lines a stored session shows in the terminal: Claude writes a JSONL transcript on disk, while
// opencode keeps its sessions in its own store and prints one as JSON on demand. opencode finds the
// session by id alone, so the checkout is only needed for the Claude path.
export const sessionLines = async (checkout: string, sessionId: string): Promise<RunLine[]> => {
  if (isOpencodeSession(sessionId)) {
    const out = await Command.create('opencode', ['session', 'export', sessionId]).execute()
    if (out.code !== 0) throw new Error(out.stderr?.trim() || `opencode session export exited ${out.code}`)
    return opencodeTranscriptLines(JSON.parse(out.stdout))
  }
  return transcriptLines((await readTextFile(await transcriptPath(checkout, sessionId))).split('\n'))
}

export type ListedSession = { sessionId: string; ts: string; title: string }

// The recorded opencode sessions its own CLI still knows about, with the start time and title the
// card's history shows. `session list` is per project, so the clone's path finds the sessions of its
// worktrees too; Claude ids (UUIDs) are skipped, and a card that ran none costs no process.
export const opencodeSessions = async (repoPath: string, sessionIds: string[]): Promise<ListedSession[]> => {
  const wanted = new Set(sessionIds.filter(isOpencodeSession))
  if (wanted.size === 0) return []
  const out = await Command.create('opencode', ['session', 'list', '--format', 'json', '--max-count', '1000'], {
    cwd: repoPath,
  }).execute()
  if (out.code !== 0) throw new Error(out.stderr?.trim() || `opencode session list exited ${out.code}`)
  const rows = JSON.parse(out.stdout) as unknown
  if (!Array.isArray(rows)) return []
  return (rows as { id?: unknown; created?: unknown; title?: unknown }[])
    .filter((r) => typeof r.id === 'string' && wanted.has(r.id) && typeof r.created === 'number')
    .map((r) => ({
      sessionId: r.id as string,
      ts: new Date(r.created as number).toISOString(),
      // opencode's placeholder title ("New session - <date>") names nothing: the history says
      // "started an opencode session" instead
      title: typeof r.title === 'string' && !/^new session\b/i.test(r.title.trim()) ? r.title.trim() : '',
    }))
    .sort((a, b) => a.ts.localeCompare(b.ts))
}

const TS_RE = /"timestamp":"([^"]+)"/

// A chat's opening line, when this transcript line is one (chat.ts)
const chatOpening = (line: string) => {
  if (!line.includes('About PR #')) return null
  try {
    const content = JSON.parse(line)?.message?.content
    const text =
      typeof content === 'string'
        ? content
        : Array.isArray(content)
          ? (content.find((b: { type?: string }) => b?.type === 'text')?.text ?? '')
          : ''
    return parseChatPrompt(text)
  } catch {
    return null
  }
}
export const captureKind = (s: ReviewSession): CaptureKind | null => captureKindOf(s.command)

// Cache: session files are append-only; once a file's first turn is parsed the result never changes.
const cache = new Map<string, ReviewSession | null>()

const HEAD_LINES = 20 // the opening command lives in the first turn; the rest of a transcript is noise
const CHUNK = 64 * 1024
const HEAD_BYTES = 1024 * 1024 // stop even if a session's first lines are enormous

// Only the head of a session file is ever wanted, but `readTextFileLines` releases its Rust-side
// file handle only when its iterator reaches EOF — abandoning it early (the whole point here) left
// the descriptor open for the life of the webview. A few hundred sessions on disk then exhausted
// the 256-descriptor soft limit macOS gives a launchd-started app, and from that point every `gh`
// subprocess failed to spawn with "Too many open files", which reads on a card as a PR with no
// activity. Read through a handle this closes itself instead.
const readHeadLines = async (filePath: string): Promise<string[]> => {
  const file = await open(filePath, { read: true })
  try {
    const decoder = new TextDecoder()
    const buf = new Uint8Array(CHUNK)
    let text = ''
    let eof = false
    while (text.length < HEAD_BYTES) {
      const n = await file.read(buf)
      if (n === null) {
        eof = true
        break
      }
      text += decoder.decode(buf.subarray(0, n), { stream: true })
      if (text.split('\n').length - 1 >= HEAD_LINES) break
    }
    const lines = text.split('\n')
    if (!eof) lines.pop() // cut short by the read cap, so the last piece isn't a whole line
    return lines.slice(0, HEAD_LINES)
  } finally {
    await file.close()
  }
}

// `worktreeBranch` is set for a worktree checkout: a worktree is dedicated to one branch, so every
// session in it belongs to that branch whatever command opened it. The clone hosts sessions for many
// branches over time, so there the branch can only come from the command's own argument.
const scanFile = async (
  filePath: string,
  sessionId: string,
  cwd: string,
  worktreeBranch: string | null,
): Promise<ReviewSession | null> => {
  if (cache.has(filePath)) return cache.get(filePath) ?? null
  let command: string | null = null
  let arg: string | null = null
  let chat: ReturnType<typeof chatOpening> = null
  let ts: string | null = null
  for (const line of await readHeadLines(filePath)) {
    ts ??= line.match(TS_RE)?.[1] ?? null
    if (command || chat) continue // the first command or chat opening is what opened the session
    const m = line.match(COMMAND_RE)
    if (m) {
      command = m[1]
      arg = (m[2] ?? '').trim() || null
    } else chat = chatOpening(line)
  }
  // a chat names its PR and branch itself: that wins over the checkout it ran in
  if (chat) {
    const session: ReviewSession = { ...chat, sessionId, command: null, ts, cwd, path: filePath }
    cache.set(filePath, session)
    return session
  }
  // An all-digit argument is a PR id, anything else is a branch name — which covers both
  // `/do-review <branch>` and `/review <pr_id>` without either having to know about the other.
  const prNumber = arg && /^\d+$/.test(arg) ? Number(arg) : null
  const branch = (prNumber === null ? arg : null) ?? worktreeBranch
  const result = branch || prNumber !== null ? { sessionId, command, branch, prNumber, ts, cwd, path: filePath } : null
  cache.set(filePath, result)
  return result
}

const scanCheckout = async (cwd: string, worktreeBranch: string | null): Promise<ReviewSession[]> => {
  const sessions: ReviewSession[] = []
  const dir = await sessionDir(cwd)
  if (!(await exists(dir))) return sessions
  const entries = await readDir(dir)
  for (const entry of entries) {
    if (!entry.isFile || !entry.name.endsWith('.jsonl')) continue
    const sessionId = entry.name.replace(/\.jsonl$/, '')
    try {
      const session = await scanFile(await join(dir, entry.name), sessionId, cwd, worktreeBranch)
      if (session) sessions.push(session)
    } catch {
      // unreadable session file: skip
    }
  }
  return sessions
}

// Sessions across every checkout of the repo: work moved into a worktree is still this repo's work.
// Sorted oldest first — callers resume `sessionIds.at(-1)` as "the session I was just in".
const scanRepo = async (repoPath: string): Promise<ReviewSession[]> => {
  const sessions: ReviewSession[] = []
  for (const w of await listWorktrees(repoPath))
    sessions.push(...(await scanCheckout(w.path, w.path === repoPath ? null : w.branch)))
  return sessions.sort((a, b) => (a.ts ?? '').localeCompare(b.ts ?? ''))
}

// Map branch -> session ids for a repo. A session placed only by PR number has no branch and stays
// out: these ids are what `hasSession` reads (sync.ts), and that moves a card to Reviewing — too
// much to hang on a guess about which card a session belonged to. A chat stays out too: asking about
// a PR is not reviewing it (it shows in the card's history through sessionsForBranch).
export const scanRepoSessions = async (repoPath: string): Promise<Map<string, string[]>> => {
  const byBranch = new Map<string, string[]>()
  for (const s of await scanRepo(repoPath)) {
    if (!s.branch || s.question !== undefined) continue
    const ids = byBranch.get(s.branch) ?? []
    ids.push(s.sessionId)
    byBranch.set(s.branch, ids)
  }
  return byBranch
}

// A chat names its PR as well (chat.ts): it only shows on that PR, even when another one shares the
// branch name. A session placed only by PR number (`/merge-when-green 576` in the clone) shows on
// that PR: the history only lists it, unlike scanRepoSessions it moves no card.
export const sessionsForBranch = async (repoPath: string, branch: string, prNumber: number): Promise<ReviewSession[]> =>
  (await scanRepo(repoPath)).filter((s) =>
    s.prNumber === prNumber ? !s.branch || s.branch === branch : s.branch === branch && s.question === undefined,
  )

// The sessions something can be read back out of (capture.ts), across every checkout of the repo.
export const scanRepoReviewSessions = async (repoPath: string): Promise<ReviewSession[]> =>
  (await scanRepo(repoPath)).filter((s) => captureKind(s) !== null)

// A chat started from a card (chat.ts) rather than a command session
export const isChatSession = async (repoPath: string, sessionId: string): Promise<boolean> =>
  (await scanRepo(repoPath)).some((s) => s.sessionId === sessionId && s.question !== undefined)

// Which checkout a session can be resumed from: `claude --resume` only sees the sessions of the
// directory it runs in, so resuming a worktree session from the clone would fail to find it.
export const sessionCwd = async (repoPath: string, sessionId: string): Promise<string> => {
  for (const w of await listWorktrees(repoPath)) {
    if (await exists(await join(await sessionDir(w.path), `${sessionId}.jsonl`))) return w.path
  }
  return repoPath
}
