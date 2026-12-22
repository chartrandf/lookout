import { describe, expect, it } from 'vitest'
import {
  changedWords,
  diffLines,
  fileComment,
  fileHash,
  fileMatches,
  hunkTail,
  LARGE_FILE_LINES,
  lineComment,
  MANY_FILES,
  parseDiff,
  restoreFolds,
  splitRows,
  startsOpen,
  wordDiff,
} from './diff'

const DIFF = `diff --git a/src/app.ts b/src/app.ts
index 1111111..2222222 100644
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,3 +1,4 @@
 const a = 1
-const b = 2
+const b = 3
+const c = 4
 export { a }
diff --git a/README.md b/README.md
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/README.md
@@ -0,0 +1 @@
+# Hello
\\ No newline at end of file
diff --git a/old.ts b/new.ts
similarity index 100%
rename from old.ts
rename to new.ts
diff --git a/logo.png b/logo.png
deleted file mode 100644
index 4444444..0000000
Binary files a/logo.png and /dev/null differ
`

describe('parseDiff', () => {
  const files = parseDiff(DIFF)

  it('splits the diff per file, with the path it ends up at', () => {
    expect(files.map((f) => f.path)).toEqual(['src/app.ts', 'README.md', 'new.ts', 'logo.png'])
  })

  it('counts what each file adds and removes', () => {
    expect(files[0]).toEqual(expect.objectContaining({ status: 'modified', additions: 2, deletions: 1 }))
  })

  it('tells added, renamed and deleted files apart', () => {
    expect(files[1].status).toBe('added')
    expect(files[2]).toEqual(expect.objectContaining({ status: 'renamed', oldPath: 'old.ts', body: [] }))
    expect(files[3]).toEqual(expect.objectContaining({ status: 'deleted', binary: true }))
  })

  it('keeps the body from the first hunk on, without the trailing empty line', () => {
    expect(files[0].body[0]).toBe('@@ -1,3 +1,4 @@')
    expect(files[0].body.at(-1)).toBe(' export { a }')
  })

  it('reads nothing out of an empty diff', () => {
    expect(parseDiff('')).toEqual([])
  })
})

describe('diffLines', () => {
  it('numbers both sides from the hunk header', () => {
    const lines = diffLines(parseDiff(DIFF)[0].body)
    expect(lines).toEqual([
      { kind: 'hunk', text: '@@ -1,3 +1,4 @@' },
      { kind: 'ctx', text: 'const a = 1', old: 1, new: 1 },
      { kind: 'del', text: 'const b = 2', old: 2, new: null },
      { kind: 'add', text: 'const b = 3', old: null, new: 2 },
      { kind: 'add', text: 'const c = 4', old: null, new: 3 },
      { kind: 'ctx', text: 'export { a }', old: 3, new: 4 },
    ])
  })

  it('leaves out the no-newline marker', () => {
    expect(diffLines(parseDiff(DIFF)[1].body).map((l) => l.kind)).toEqual(['hunk', 'add'])
  })
})

describe('fileMatches', () => {
  const files = parseDiff(DIFF)

  it('counts a matching path once and each matching line', () => {
    expect(fileMatches(files, 'app.ts')[0]).toEqual({ path: true, lines: 0 })
    expect(fileMatches(files, 'const')[0]).toEqual({ path: false, lines: 4 })
  })

  it('ignores case, so a query finds what it should', () => {
    expect(fileMatches(files, 'HELLO')[1]).toEqual({ path: false, lines: 1 })
  })

  it('skips hunk headers: their @@ is not content', () => {
    expect(fileMatches(files, '@@')[0]).toEqual({ path: false, lines: 0 })
  })

  it('matches a rename by either side of the path', () => {
    expect(fileMatches(files, 'old.ts')[2]).toEqual({ path: true, lines: 0 })
    expect(fileMatches(files, 'new.ts')[2]).toEqual({ path: true, lines: 0 })
  })

  it('finds nothing for a blank query', () => {
    expect(fileMatches(files, '  ').every((m) => !m.path && m.lines === 0)).toBe(true)
  })
})

describe('startsOpen', () => {
  const file = parseDiff(DIFF)[0]

  it('opens a small file of a small PR', () => {
    expect(startsOpen(file, 4)).toBe(true)
  })

  it('folds a large file until clicked', () => {
    expect(startsOpen({ ...file, body: Array(LARGE_FILE_LINES + 1).fill(' x') }, 4)).toBe(false)
  })

  it('folds everything in a PR with many files', () => {
    expect(startsOpen(file, MANY_FILES + 1)).toBe(false)
  })

  it('folds a binary file', () => {
    expect(startsOpen({ ...file, binary: true }, 4)).toBe(false)
  })
})

describe('splitRows', () => {
  const ctx = (text: string, o: number, n: number, i: number) => ({
    kind: 'pair',
    left: { kind: 'ctx', text, n: o, i },
    right: { kind: 'ctx', text, n, i },
  })

  it('pairs a removed line with the line that replaced it, and leaves the extra add facing nothing', () => {
    expect(splitRows(diffLines(parseDiff(DIFF)[0].body))).toEqual([
      { kind: 'hunk', text: '@@ -1,3 +1,4 @@' },
      ctx('const a = 1', 1, 1, 1),
      {
        kind: 'pair',
        left: { kind: 'del', text: 'const b = 2', n: 2, i: 2 },
        right: { kind: 'add', text: 'const b = 3', n: 2, i: 3 },
      },
      { kind: 'pair', left: null, right: { kind: 'add', text: 'const c = 4', n: 3, i: 4 } },
      ctx('export { a }', 3, 4, 5),
    ])
  })

  it('leaves an empty right side on a pure removal', () => {
    const rows = splitRows(diffLines(['@@ -1,2 +1,0 @@', '-a', '-b']))
    expect(rows.slice(1)).toEqual([
      { kind: 'pair', left: { kind: 'del', text: 'a', n: 1, i: 1 }, right: null },
      { kind: 'pair', left: { kind: 'del', text: 'b', n: 2, i: 2 }, right: null },
    ])
  })
})

describe('restoreFolds', () => {
  const files = parseDiff(DIFF)

  it('keeps a file folded by hand folded while it is unchanged', () => {
    const r = restoreFolds(files, { 'src/app.ts': fileHash(files[0]) })
    expect(r.open.has(0)).toBe(false)
    expect(r.folds).toEqual({ 'src/app.ts': fileHash(files[0]) })
  })

  it('opens a folded file that changed since, and forgets its fold', () => {
    const r = restoreFolds(files, { 'src/app.ts': 'stale' })
    expect(r.open.has(0)).toBe(true)
    expect(r.folds).toEqual({})
  })

  it('opens what nobody folded the usual way, and forgets folds of files gone from the PR', () => {
    const r = restoreFolds(files, { 'gone.ts': 'x' })
    expect([...r.open]).toEqual(files.flatMap((f, i) => (startsOpen(f, files.length) ? [i] : [])))
    expect(r.folds).toEqual({})
  })

  it('fingerprints a file by its content', () => {
    expect(fileHash(files[0])).toBe(fileHash({ ...files[0] }))
    expect(fileHash(files[0])).not.toBe(fileHash({ ...files[0], body: [...files[0].body, '+more'] }))
  })
})

describe('fileComment', () => {
  it('points at the file, then the comment', () => {
    expect(fileComment('src/app.ts', ' split this file ')).toBe('PR diff, `src/app.ts`:\nsplit this file')
  })
})

describe('lineComment', () => {
  const lines = diffLines(parseDiff(DIFF)[0].body)

  it('points at the new file lines and quotes them, then the comment', () => {
    expect(lineComment('src/app.ts', lines.slice(2, 5), ' rename b ')).toBe(
      'PR diff, `src/app.ts:2-3`:\n```diff\n-const b = 2\n+const b = 3\n+const c = 4\n```\nrename b',
    )
  })

  it('points at the old file for removed lines only', () => {
    expect(lineComment('src/app.ts', lines.slice(2, 3), 'why?')).toBe(
      'PR diff, `src/app.ts:2` (removed, old file):\n```diff\n-const b = 2\n```\nwhy?',
    )
  })

  it('fences the quote longer than any backtick run in it, so a quoted fence does not close it', () => {
    const md = diffLines(['@@ -1 +1 @@', '+```ts'])
    expect(lineComment('notes.md', md, 'ok')).toBe('PR diff, `notes.md:1`:\n````diff\n+```ts\n````\nok')
  })

  it('leaves hunk headers out of the quote', () => {
    expect(lineComment('src/app.ts', lines.slice(0, 2), 'ok')).toBe(
      'PR diff, `src/app.ts:1`:\n```diff\n const a = 1\n```\nok',
    )
  })
})

describe('wordDiff', () => {
  it('marks only the words that changed on each side', () => {
    expect(wordDiff('const limit = 10;', 'const limit = 20;')).toEqual([
      [
        { text: 'const limit = ', changed: false },
        { text: '10', changed: true },
        { text: ';', changed: false },
      ],
      [
        { text: 'const limit = ', changed: false },
        { text: '20', changed: true },
        { text: ';', changed: false },
      ],
    ])
  })

  it('keeps a space between two changed words in the change', () => {
    expect(wordDiff('x = old name', 'x = new title')?.[1]).toEqual([
      { text: 'x = ', changed: false },
      { text: 'new title', changed: true },
    ])
  })

  it('marks an added word on the new side only', () => {
    expect(wordDiff('if (ready)', 'if (ready && open)')).toEqual([
      [{ text: 'if (ready)', changed: false }],
      [
        { text: 'if (ready', changed: false },
        { text: ' && open', changed: true },
        { text: ')', changed: false },
      ],
    ])
  })

  it('gives up on lines with nothing but spaces in common: the whole line changed', () => {
    expect(wordDiff('alpha beta', 'gamma delta')).toBeNull()
  })
})

describe('changedWords', () => {
  it('pairs the n-th removed line of a run with the n-th added one, by diffLines index', () => {
    const lines = diffLines(['@@ -1,3 +1,2 @@', ' keep', '-let a = 1', '-let b = 2', '+let a = 3'])
    const words = changedWords(lines)
    expect([...words.keys()]).toEqual([2, 4])
    expect(words.get(2)?.find((s) => s.changed)?.text).toBe('1')
    expect(words.get(4)?.find((s) => s.changed)?.text).toBe('3')
  })
})

describe('hunkTail', () => {
  // a review comment's diff_hunk runs from the hunk header down to the line commented on
  const hunk = ['@@ -10,5 +10,6 @@ fn run()', ' a', ' b', '-c', '+C', '+D', ' e'].join('\n')

  it('keeps the last lines, ending on the commented one, numbered as in the file', () =>
    expect(hunkTail(hunk, 3)).toEqual([
      { kind: 'add', text: 'C', old: null, new: 12 },
      { kind: 'add', text: 'D', old: null, new: 13 },
      { kind: 'ctx', text: 'e', old: 13, new: 14 },
    ]))

  it('never shows the hunk header', () => expect(hunkTail(hunk, 50)).toHaveLength(6))

  it('shows nothing for a file comment, which has no hunk', () => expect(hunkTail('', 4)).toEqual([]))
})
