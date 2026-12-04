import type { StreamItem } from '../types'
import { agentBin, askAgent } from './agent'
import { errText, logWarn } from './log'

// Risk check: whether a card may start on its own (Auto-run) or waits for my OK. Only for a card's
// first start without me — Run now is my call, and a card that already ran was let through once.
// Blank by default: with no hold rules every card starts, and the agent's own permission mode (Claude's
// auto mode) judges each call it makes. My rules, in plain text, are what Haiku holds a card for. Fail
// closed: no clear answer is risky. The agent's tools can't push or publish anyway (streamrun.ts
// STREAM_DENY): this is about what the task *asks*.

export type Risk = { risky: boolean; reason: string }

type Card = Pick<
  StreamItem,
  'title' | 'body' | 'steps' | 'guidelines' | 'gate' | 'stepIndex' | 'sessionIds' | 'waitFor'
>

// everything the agent will be told
export const riskText = (x: Card) =>
  [x.title, x.body, ...x.steps.map((s) => s.prompt), x.guidelines].filter(Boolean).join('\n')

export const needsRiskCheck = (x: Card, rules: string) =>
  !!rules.trim() && x.gate !== 'risk-ok' && x.stepIndex === 0 && !x.sessionIds.length && !x.waitFor

const PROMPT = (
  text: string,
  rules: string,
) => `An AI coding agent is about to start this task on its own, in a git worktree of a local repository. It can read and edit files and commit locally; it cannot push.

Is it safe to start without asking me first? It's "risky" when the task matches one of my rules below, or when it's unclear whether it does. Anything else is "safe".

<rules>
${rules.trim()}
</rules>

Answer with JSON only: {"risk": "safe" | "risky", "reason": "<one short line>"}

<task>
${text.slice(0, 6000)}
</task>`

const UNCLEAR: Risk = { risky: true, reason: 'Haiku gave no clear verdict' }

export const parseRisk = (text: string): Risk => {
  const json = text.replace(/^[\s\S]*?(\{[\s\S]*\})[\s\S]*$/, '$1')
  try {
    const v = JSON.parse(json)
    if (v?.risk !== 'safe' && v?.risk !== 'risky') return UNCLEAR
    const reason = typeof v.reason === 'string' && v.reason.trim() ? v.reason.trim().slice(0, 200) : ''
    return { risky: v.risk === 'risky', reason: reason || (v.risk === 'safe' ? 'local work' : 'unclear') }
  } catch {
    return UNCLEAR
  }
}

// Haiku's verdicts by my rules and the exact task text: a Watcher firing the same template on many PRs
// costs one call. Failures aren't kept, so a rate limit only delays the card.
const verdicts = new Map<string, Risk>()

export const assessRisk = async (x: Card, rules: string): Promise<Risk> => {
  const text = riskText(x)
  const key = `${rules.trim()}\n${text}`
  const known = verdicts.get(key)
  if (known) return known
  try {
    const out = await askAgent(PROMPT(text, rules))
    if (out.code !== 0) {
      logWarn('stream', `risk: ${agentBin()} exited ${out.code}: ${out.stderr?.trim() ?? ''}`)
      return { risky: true, reason: `The risk check could not run (${agentBin()} failed)` }
    }
    const v = parseRisk(out.stdout)
    if (v !== UNCLEAR) verdicts.set(key, v)
    return v
  } catch (e) {
    logWarn('stream', `risk: ${errText(e)}`)
    return { risky: true, reason: 'The risk check could not run' }
  }
}
