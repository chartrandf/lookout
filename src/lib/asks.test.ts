import { beforeEach, describe, expect, it, vi } from 'vitest'

const execute = vi.fn()
vi.mock('@tauri-apps/plugin-shell', () => ({
  Command: { create: vi.fn(() => ({ execute })) },
}))
vi.mock('./log', () => ({ errText: String, logWarn: vi.fn() }))

import { Command } from '@tauri-apps/plugin-shell'
import { countAsks, parseAsks } from './asks'

describe('parseAsks', () => {
  it('reads a count per comment id', () => {
    expect(parseAsks('{"1": 3, "2": 0}', [1, 2])).toEqual(
      new Map([
        [1, 3],
        [2, 0],
      ]),
    )
  })

  it('reads the answer inside a code fence', () => {
    expect(parseAsks('```json\n{"7": 1}\n```', [7])).toEqual(new Map([[7, 1]]))
  })

  it('keeps only whole, non-negative counts for the ids asked about', () => {
    expect(parseAsks('{"1": -1, "2": "two", "3": 1.5, "9": 4}', [1, 2, 3])).toEqual(new Map())
  })

  it('knows nothing when the answer is not JSON', () => {
    expect(parseAsks('the first asks for 2 changes', [1])).toEqual(new Map())
  })
})

describe('countAsks', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    execute.mockResolvedValue({ code: 0, stdout: '{"101": 2, "102": 0}', stderr: '' })
  })

  it('asks the fast model with no tools, once for every comment, each under its id', async () => {
    const out = await countAsks([
      { id: 101, body: '- rename foo\n- drop the log' },
      { id: 102, body: 'LGTM' },
    ])
    expect(out).toEqual(
      new Map([
        [101, 2],
        [102, 0],
      ]),
    )
    expect(Command.create).toHaveBeenCalledTimes(1)
    const args = vi.mocked(Command.create).mock.calls[0][1] as string[]
    expect(args).toEqual(expect.arrayContaining(['--model', 'haiku', '--tools', '', '--no-session-persistence']))
    const prompt = args[args.indexOf('-p') + 1]
    expect(prompt).toContain('- rename foo')
    expect(prompt).toContain('101')
  })

  it('counts an empty body as asking nothing, without asking', async () => {
    expect(await countAsks([{ id: 201, body: '  \n' }])).toEqual(new Map([[201, 0]]))
    expect(Command.create).not.toHaveBeenCalled()
  })

  it('asks once per comment text: a second look is free', async () => {
    execute.mockResolvedValue({ code: 0, stdout: '{"301": 1}', stderr: '' })
    await countAsks([{ id: 301, body: 'please add a test' }])
    expect(await countAsks([{ id: 301, body: 'please add a test' }])).toEqual(new Map([[301, 1]]))
    expect(Command.create).toHaveBeenCalledTimes(1)
  })

  it('knows nothing when the model fails, and asks again next time', async () => {
    execute.mockResolvedValue({ code: 1, stdout: '', stderr: 'rate limited' })
    expect(await countAsks([{ id: 401, body: 'fix the typo' }])).toEqual(new Map())
    execute.mockRejectedValue(new Error('claude not found'))
    expect(await countAsks([{ id: 401, body: 'fix the typo' }])).toEqual(new Map())
    expect(Command.create).toHaveBeenCalledTimes(2)
  })
})
