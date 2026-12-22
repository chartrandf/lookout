import { agentBin, askAgent } from './agent'
import { errText, logWarn } from './log'

// A review's verdict says little about the work it hands back: "approved" can still list three nits,
// "commented" can be one question. The fast model reads each comment's text and counts the changes
// it asks for, so the history can show that number beside the verdict.
const MAX_BODY = 2 * 1024 // the asks of a comment are in its first lines; a pasted log is not one

const PROMPT = `Below are comments from a GitHub pull request review, each under its id.
For each one, count the distinct changes it asks the author to make: fixes, nits, renames, missing tests, suggestions. A list of 3 nits is 3. A question that implies a change is 1. Praise, thanks, an approval or "LGTM" alone is 0.
Answer with JSON only, no prose: {"<id>": <count>, ...}

`

// the model's answer -> count per id; anything that isn't a whole count for an id asked about is dropped
export const parseAsks = (text: string, ids: number[]): Map<number, number> => {
  const out = new Map<number, number>()
  let v: unknown
  try {
    v = JSON.parse(text.replace(/^[\s\S]*?(\{[\s\S]*\})[\s\S]*$/, '$1'))
  } catch {
    return out
  }
  if (!v || typeof v !== 'object') return out
  for (const id of ids) {
    const n = (v as Record<string, unknown>)[String(id)]
    if (typeof n === 'number' && Number.isInteger(n) && n >= 0) out.set(id, n)
  }
  return out
}

// A comment's text barely changes once posted: count it once per app run. Failures aren't kept, so a
// missing CLI or a rate limit costs this look and is retried on the next.
const known = new Map<string, number>() // `${id}\n${body}` -> count; an edited comment is asked again
const key = (c: { id: number; body: string }) => `${c.id}\n${c.body}`

// comment id -> how many changes it asks for. A comment missing from the answer is unknown.
export const countAsks = async (comments: { id: number; body: string }[]): Promise<Map<number, number>> => {
  const out = new Map<number, number>()
  const ask: { id: number; body: string }[] = []
  for (const c of comments) {
    const n = c.body.trim() ? known.get(key(c)) : 0
    if (n === undefined) ask.push(c)
    else out.set(c.id, n)
  }
  if (!ask.length) return out
  const prompt = `${PROMPT}${ask.map((c) => `<comment id="${c.id}">\n${c.body.slice(0, MAX_BODY)}\n</comment>`).join('\n\n')}`
  try {
    const res = await askAgent(prompt)
    if (res.code !== 0) {
      logWarn('asks', `${agentBin()} exited ${res.code}: ${res.stderr.trim()}`)
      return out
    }
    const counts = parseAsks(
      res.stdout,
      ask.map((c) => c.id),
    )
    for (const c of ask) {
      const n = counts.get(c.id)
      if (n === undefined) continue
      known.set(key(c), n)
      out.set(c.id, n)
    }
  } catch (e) {
    logWarn('asks', errText(e))
  }
  return out
}
