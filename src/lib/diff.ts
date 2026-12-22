// A PR's unified diff (`gh pr diff`), split per file. Lines are kept raw here and numbered only when a
// file is expanded (diffLines), so a big PR costs one string split until someone opens a file.

export type DiffFile = {
  path: string
  oldPath: string | null // set on a rename
  status: 'added' | 'deleted' | 'renamed' | 'modified'
  binary: boolean
  additions: number
  deletions: number
  body: string[] // from the first @@ on
}

// What the find bar counts per file: the path (old or new) matches once, and each matching line
// counts once. Hunk headers and the no-newline marker are not content, so they never match.
export type FileMatches = { path: boolean; lines: number }

export const fileMatches = (files: DiffFile[], query: string): FileMatches[] => {
  const q = query.trim().toLowerCase()
  return files.map((f) => {
    if (!q) return { path: false, lines: 0 }
    const path = `${f.oldPath ? `${f.oldPath} ` : ''}${f.path}`.toLowerCase().includes(q)
    let lines = 0
    for (const l of f.body) {
      if (l.startsWith('@@') || l.startsWith('\\')) continue
      if (l.toLowerCase().includes(q)) lines++
    }
    return { path, lines }
  })
}

export type DiffLine =
  | { kind: 'hunk'; text: string }
  | { kind: 'add' | 'del' | 'ctx'; text: string; old: number | null; new: number | null }

const unquote = (p: string) => p.replace(/^"|"$/g, '')

export const parseDiff = (text: string): DiffFile[] => {
  const files: DiffFile[] = []
  let f: DiffFile | null = null
  let inBody = false
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      // "diff --git a/x b/x": the b/ side is the path the file ends up at
      const m = /^diff --git "?a\/(.+?)"? "?b\/(.+?)"?$/.exec(line)
      f = {
        path: unquote(m?.[2] ?? line.slice(11)),
        oldPath: null,
        status: 'modified',
        binary: false,
        additions: 0,
        deletions: 0,
        body: [],
      }
      files.push(f)
      inBody = false
      continue
    }
    if (!f) continue
    if (inBody) {
      if (line.startsWith('+')) f.additions++
      else if (line.startsWith('-')) f.deletions++
      f.body.push(line)
    } else if (line.startsWith('@@')) {
      inBody = true
      f.body.push(line)
    } else if (line.startsWith('new file mode')) f.status = 'added'
    else if (line.startsWith('deleted file mode')) f.status = 'deleted'
    else if (line.startsWith('rename from ')) {
      f.status = 'renamed'
      f.oldPath = unquote(line.slice(12))
    } else if (line.startsWith('Binary files') || line === 'GIT binary patch') f.binary = true
  }
  // the diff ends with a newline: drop the empty line it leaves on the last file
  if (f?.body.at(-1) === '') f.body.pop()
  return files
}

// Numbered lines of one file, for the expanded view
export const diffLines = (body: string[]): DiffLine[] => {
  let oldN = 0
  let newN = 0
  const out: DiffLine[] = []
  for (const text of body) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(text)
    if (hunk) {
      oldN = Number(hunk[1])
      newN = Number(hunk[2])
      out.push({ kind: 'hunk', text })
    } else if (text.startsWith('\\'))
      continue // "\ No newline at end of file"
    else if (text.startsWith('+')) out.push({ kind: 'add', text: text.slice(1), old: null, new: newN++ })
    else if (text.startsWith('-')) out.push({ kind: 'del', text: text.slice(1), old: oldN++, new: null })
    else out.push({ kind: 'ctx', text: text.slice(1), old: oldN++, new: newN++ })
  }
  return out
}

// A review comment's code excerpt, as GitHub shows it over the comment: the last lines of its hunk,
// ending on the line commented on
export const hunkTail = (diffHunk: string, n: number): DiffLine[] =>
  diffHunk
    ? diffLines(diffHunk.split('\n'))
        .filter((l) => l.kind !== 'hunk')
        .slice(-n)
    : []

// i: the line's index in diffLines, so a cell picked in the split view is the same line as in unified
export type SplitCell = { kind: 'add' | 'del' | 'ctx'; text: string; n: number; i: number }
export type SplitRow =
  | { kind: 'hunk'; text: string }
  | { kind: 'pair'; left: SplitCell | null; right: SplitCell | null }

// Side-by-side rows: context on both sides; in a run of changes the i-th removed line sits next to
// the i-th added one (GitHub's pairing), and the longer side's leftovers face an empty cell.
export const splitRows = (lines: DiffLine[]): SplitRow[] => {
  const rows: SplitRow[] = []
  let dels: SplitCell[] = []
  let adds: SplitCell[] = []
  const flush = () => {
    for (let i = 0; i < Math.max(dels.length, adds.length); i++)
      rows.push({ kind: 'pair', left: dels[i] ?? null, right: adds[i] ?? null })
    dels = []
    adds = []
  }
  lines.forEach((l, i) => {
    if (l.kind === 'del') dels.push({ kind: 'del', text: l.text, n: l.old ?? 0, i })
    else if (l.kind === 'add') adds.push({ kind: 'add', text: l.text, n: l.new ?? 0, i })
    else {
      flush()
      if (l.kind === 'hunk') rows.push(l)
      else
        rows.push({
          kind: 'pair',
          left: { kind: 'ctx', text: l.text, n: l.old ?? 0, i },
          right: { kind: 'ctx', text: l.text, n: l.new ?? 0, i },
        })
    }
  })
  flush()
  return rows
}

// A changed line cut into what it shares with its pair and what changed, for the word highlight
export type Seg = { text: string; changed: boolean }

// past this many words a side, the word-by-word table costs more than the highlight is worth
const MAX_TOKENS = 300

// The words that changed between a removed line and its replacement: [old side, new side], or null
// when the two share nothing but spaces (the whole line changed, nothing to single out)
export const wordDiff = (a: string, b: string): [Seg[], Seg[]] | null => {
  const ta = a.match(/\w+|\s+|[^\w\s]/g) ?? []
  const tb = b.match(/\w+|\s+|[^\w\s]/g) ?? []
  if (ta.length > MAX_TOKENS || tb.length > MAX_TOKENS) return null
  // lcs[i][j]: longest common run of ta[i..] and tb[j..]
  const lcs = Array.from({ length: ta.length + 1 }, () => new Uint16Array(tb.length + 1))
  for (let i = ta.length - 1; i >= 0; i--)
    for (let j = tb.length - 1; j >= 0; j--)
      lcs[i][j] = ta[i] === tb[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
  const sa: Seg[] = []
  const sb: Seg[] = []
  let shared = false
  let i = 0
  let j = 0
  while (i < ta.length || j < tb.length) {
    if (i < ta.length && j < tb.length && ta[i] === tb[j]) {
      if (ta[i].trim()) shared = true
      sa.push({ text: ta[i++], changed: false })
      sb.push({ text: tb[j++], changed: false })
    } else if (j >= tb.length || (i < ta.length && lcs[i + 1][j] >= lcs[i][j + 1]))
      sa.push({ text: ta[i++], changed: true })
    else sb.push({ text: tb[j++], changed: true })
  }
  return shared ? [merge(sa), merge(sb)] : null
}

// Joins neighbours alike; a space kept between two changes joins them, so "new title" reads as one
const merge = (segs: Seg[]) => {
  const out: Seg[] = []
  segs.forEach((s, k) => {
    const changed = s.changed || (!s.text.trim() && !!segs[k - 1]?.changed && !!segs[k + 1]?.changed)
    const last = out.at(-1)
    if (last && last.changed === changed) last.text += s.text
    else out.push({ text: s.text, changed })
  })
  return out
}

// Each changed line's words, by its diffLines index: paired the way the split view pairs them
export const changedWords = (lines: DiffLine[]) => {
  const words = new Map<number, Seg[]>()
  for (const r of splitRows(lines)) {
    if (r.kind !== 'pair' || r.left?.kind !== 'del' || r.right?.kind !== 'add') continue
    const segs = wordDiff(r.left.text, r.right.text)
    if (!segs) continue
    words.set(r.left.i, segs[0])
    words.set(r.right.i, segs[1])
  }
  return words
}

// Past this many lines a file stays folded until clicked, like GitHub's "Load diff"
export const LARGE_FILE_LINES = 300
// …and past this many files, every file starts folded
export const MANY_FILES = 30

export const startsOpen = (f: DiffFile, fileCount: number) =>
  fileCount <= MANY_FILES && !f.binary && f.body.length <= LARGE_FILE_LINES

// A file's content fingerprint (FNV-1a): a fold is remembered against it
export const fileHash = (f: DiffFile) => {
  let h = 0x811c9dc5
  for (const line of f.body) {
    for (let i = 0; i < line.length; i++) h = Math.imul(h ^ line.charCodeAt(i), 0x01000193)
    h = Math.imul(h ^ 10, 0x01000193)
  }
  return (h >>> 0).toString(16)
}

// path → fileHash of the files folded by hand
export type Folds = Record<string, string>

// A file folded by hand stays folded next time, unless it changed since: then it opens, to be seen.
// The rest open as startsOpen says. Returns the folds still standing: a changed or gone file's is dropped.
export const restoreFolds = (files: DiffFile[], folds: Folds): { open: Set<number>; folds: Folds } => {
  const open = new Set<number>()
  const kept: Folds = {}
  files.forEach((f, i) => {
    const hash = fileHash(f)
    if (folds[f.path] === hash) kept[f.path] = hash
    else if (folds[f.path] !== undefined || startsOpen(f, files.length)) open.add(i)
  })
  return { open, folds: kept }
}

type CodeLine = Exclude<DiffLine, { kind: 'hunk' }>

const span = (ns: number[]) => (ns[0] === ns.at(-1) ? `${ns[0]}` : `${ns[0]}-${ns.at(-1)}`)

// A comment on a whole file of the diff, for the chat input
export const fileComment = (path: string, text: string) => `PR diff, \`${path}\`:\n${text.trim()}`

// A comment on picked diff lines, for the chat input: where they are (the new file's numbers, or the
// old file's when only removed lines are picked) and the lines themselves, so the agent finds them
export const lineComment = (path: string, lines: DiffLine[], text: string) => {
  const code = lines.filter((l): l is CodeLine => l.kind !== 'hunk')
  const added = code.flatMap((l) => (l.new === null ? [] : [l.new]))
  const where = added.length
    ? `\`${path}:${span(added)}\``
    : `\`${path}:${span(code.flatMap((l) => (l.old === null ? [] : [l.old])))}\` (removed, old file)`
  const quote = code.map((l) => `${l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' '}${l.text}`).join('\n')
  // longer than any backtick run in the quote: a quoted ``` line must not close the fence
  const fence = '`'.repeat(Math.max(3, ...(quote.match(/`+/g) ?? []).map((m) => m.length + 1)))
  return `PR diff, ${where}:\n${fence}diff\n${quote}\n${fence}\n${text.trim()}`
}
