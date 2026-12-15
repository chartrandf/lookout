import { appCacheDir, join } from '@tauri-apps/api/path'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { BaseDirectory, mkdir, writeTextFile } from '@tauri-apps/plugin-fs'
import { Command } from '@tauri-apps/plugin-shell'
import { resumeArgs } from './agent'
import { type Platform, platform } from './platform'

// Settings → "Terminal for sessions": where a session resumes outside Lookout (⌘+click on its bubble,
// the ⋯ menu's Resume). macOS has no default terminal to ask for, so each app has its own launch.
export type TerminalApp = 'ghostty' | 'terminal' | 'iterm' | 'linux'

export const TERMINALS: { value: TerminalApp; label: string; platforms: Platform[] }[] = [
  { value: 'ghostty', label: 'Ghostty', platforms: ['mac', 'linux'] },
  { value: 'terminal', label: 'Terminal', platforms: ['mac'] },
  { value: 'iterm', label: 'iTerm', platforms: ['mac'] },
  { value: 'linux', label: 'Terminal', platforms: ['linux'] }, // x-terminal-emulator: Debian's system default
]

export const terminalsFor = (p: Platform) => TERMINALS.filter((t) => t.platforms.includes(p))

// the stored choice when it runs on this OS (a synced config can come from the other one), else Ghostty
export const terminalFor = (app: TerminalApp, p: Platform): TerminalApp =>
  terminalsFor(p).some((t) => t.value === app) ? app : 'ghostty'

let preferred: TerminalApp = 'ghostty'
export const setTerminal = (app: TerminalApp) => {
  preferred = app
}

export const terminalLabel = () => TERMINALS.find((t) => t.value === terminalFor(preferred, platform()))?.label

const shQuote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`

// What to run. Terminal and iTerm take no command line to run: they open a .command script instead,
// which needs no Apple Events permission (the hardened runtime would refuse an AppleScript).
export type Launch = { cmd: string; args: string[]; script?: string }

export const launchFor = (app: TerminalApp, p: Platform, cwd: string, resume: string[], scriptPath: string): Launch => {
  if (app === 'ghostty' && p === 'mac')
    return { cmd: 'open', args: ['-na', 'Ghostty.app', '--args', `--working-directory=${cwd}`, '-e', ...resume] }
  if (app === 'ghostty') return { cmd: 'ghostty', args: [`--working-directory=${cwd}`, '-e', ...resume] }
  if (app === 'linux')
    return { cmd: 'x-terminal-emulator', args: ['-e', 'sh', '-c', 'cd "$0" && exec "$@"', cwd, ...resume] }
  return {
    cmd: 'open',
    args: ['-a', app === 'iterm' ? 'iTerm' : 'Terminal', scriptPath],
    script: `#!/bin/sh\ncd ${shQuote(cwd)} && exec ${resume.map(shQuote).join(' ')}\n`,
  }
}

// New terminal window in the repo, resuming the agent's session, in the terminal picked in Settings.
// Returns true if it launched; false = it didn't (the resume command is copied to the clipboard instead).
export const resumeInTerminal = async (repoPath: string, sessionId: string): Promise<boolean> => {
  const resume = resumeArgs(sessionId)
  const p = platform()
  const scriptPath = await join(await appCacheDir(), 'resume', `${sessionId}.command`)
  const launch = launchFor(terminalFor(preferred, p), p, repoPath, resume, scriptPath)
  try {
    if (launch.script) {
      await mkdir('resume', { baseDir: BaseDirectory.AppCache, recursive: true })
      await writeTextFile(scriptPath, launch.script, { mode: 0o755 })
    }
    const out = await Command.create(launch.cmd, launch.args).execute()
    if (out.code === 0) return true
  } catch {
    // not installed or not allowed: the clipboard fallback below
  }
  await writeText(`cd ${repoPath} && ${resume.join(' ')}`)
  return false
}
