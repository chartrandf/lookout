import { useEffect, useState } from 'react'

type Props = {
  rules: string // what Auto-run holds a card for before it starts; blank: nothing is held
  onSave: (rules: string) => void
}

// Settings → Stream hold rules: plain text Haiku checks a card against before Auto-run starts it
// (streamrisk.ts). Blank by default: the agent's own permission mode judges each call instead.
export const StreamHoldRules = ({ rules, onSave }: Props) => {
  const [draft, setDraft] = useState(rules)
  useEffect(() => setDraft(rules), [rules])

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-end justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold text-deck-200">Stream hold rules</h3>
          <p className="mt-0.5 text-xs text-deck-500">
            Blank: Auto-run starts every card, and the agent's own permission mode (Claude's auto mode) judges each
            call. Write rules in plain text and Haiku holds a card matching one for your OK before it starts. Push,
            merge, PR create and comments stay blocked either way.
          </p>
        </div>
        {draft.trim() !== rules.trim() && (
          <button
            type="button"
            onClick={() => onSave(draft.trim())}
            className="shrink-0 cursor-pointer rounded-md bg-grass-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-grass-500"
          >
            Save rules
          </button>
        )}
      </div>
      <textarea
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        rows={3}
        aria-label="Hold rules"
        placeholder="e.g. hold anything that touches Notion or Jira, or deletes data"
        className="w-full rounded-md border border-deck-700 bg-deck-800/80 px-2.5 py-1.5 text-sm text-deck-100 placeholder:text-deck-500 focus:border-deck-500 focus:outline-none"
      />
    </div>
  )
}
