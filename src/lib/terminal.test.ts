import { describe, expect, it, vi } from 'vitest'

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({ writeText: vi.fn() }))
vi.mock('@tauri-apps/plugin-shell', () => ({ Command: { create: vi.fn() } }))
vi.mock('@tauri-apps/plugin-fs', () => ({ BaseDirectory: {}, mkdir: vi.fn(), writeTextFile: vi.fn() }))
vi.mock('@tauri-apps/api/path', () => ({ appCacheDir: vi.fn(), join: vi.fn() }))

import { launchFor, terminalFor, terminalsFor } from './terminal'

const CWD = '/home/dev/my repo'
const RESUME = ['claude', '--resume', 'abc-123']
const SCRIPT = '/cache/resume/abc-123.command'

describe('terminalsFor', () => {
  it('offers the macOS terminals on a Mac, the Linux ones on Linux', () => {
    expect(terminalsFor('mac').map((t) => t.value)).toEqual(['ghostty', 'terminal', 'iterm'])
    expect(terminalsFor('linux').map((t) => t.value)).toEqual(['ghostty', 'linux'])
  })
})

describe('terminalFor', () => {
  it('keeps the stored choice when this OS offers it', () => {
    expect(terminalFor('iterm', 'mac')).toBe('iterm')
    expect(terminalFor('linux', 'linux')).toBe('linux')
  })

  it("falls back to Ghostty when the stored choice doesn't run here", () => {
    expect(terminalFor('iterm', 'linux')).toBe('ghostty')
    expect(terminalFor('linux', 'mac')).toBe('ghostty')
  })
})

describe('launchFor', () => {
  it('opens a new Ghostty window in the checkout on macOS', () => {
    expect(launchFor('ghostty', 'mac', CWD, RESUME, SCRIPT)).toEqual({
      cmd: 'open',
      args: ['-na', 'Ghostty.app', '--args', `--working-directory=${CWD}`, '-e', ...RESUME],
    })
  })

  it('runs the ghostty binary on Linux', () => {
    expect(launchFor('ghostty', 'linux', CWD, RESUME, SCRIPT)).toEqual({
      cmd: 'ghostty',
      args: [`--working-directory=${CWD}`, '-e', ...RESUME],
    })
  })

  it("runs the resume through the system's x-terminal-emulator on Linux, the path passed as an argument", () => {
    expect(launchFor('linux', 'linux', CWD, RESUME, SCRIPT)).toEqual({
      cmd: 'x-terminal-emulator',
      args: ['-e', 'sh', '-c', 'cd "$0" && exec "$@"', CWD, ...RESUME],
    })
  })

  it('hands Terminal and iTerm a .command script that cds and resumes, quoted for the shell', () => {
    const script = "#!/bin/sh\ncd '/home/dev/my repo' && exec 'claude' '--resume' 'abc-123'\n"
    expect(launchFor('terminal', 'mac', CWD, RESUME, SCRIPT)).toEqual({
      cmd: 'open',
      args: ['-a', 'Terminal', SCRIPT],
      script,
    })
    expect(launchFor('iterm', 'mac', CWD, RESUME, SCRIPT)).toEqual({
      cmd: 'open',
      args: ['-a', 'iTerm', SCRIPT],
      script,
    })
  })

  it("escapes a single quote in the checkout's path", () => {
    const l = launchFor('terminal', 'mac', "/tmp/it's", RESUME, SCRIPT)
    expect(l.script).toContain(`cd '/tmp/it'\\''s' &&`)
  })
})
