import { expect, mock, test } from 'claude-code/testing'

import { foldersInRecord, serverName } from '../hooks/place'

const BAND = {
  plugin: 'context-meter',
  component: 'AbovePrompt',
  requestId: 'above-prompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const usage = (tokens: number) => ({
  startedAt: 0,
  rateLimits: [],
  context: { tokens, window: 400_000, percent: Math.round((tokens / 400_000) * 100) },
})

// git as two repos answer it: `hub` on a branch with changes, `todoloo` as a worktree.
const REPOS: Record<string, { top: string; gitDir: string; common: string; ref: string; dirty: boolean }> = {
  '/dev/hub': { top: '/dev/hub', gitDir: '/dev/hub/.git', common: '/dev/hub/.git', ref: 'feat/dashboard', dirty: true },
  '/dev/hub/hub-web': { top: '/dev/hub', gitDir: '/dev/hub/.git', common: '/dev/hub/.git', ref: 'feat/dashboard', dirty: true },
  '/wt/try-1': { top: '/wt/try-1', gitDir: '/dev/todoloo/.git/worktrees/try-1', common: '/dev/todoloo/.git', ref: 'try-1', dirty: false },
}

// What lsof and ps print with three listeners: hub's next server (on two addresses),
// a system service at /, and Claude itself inside hub.
const LISTENING = 'p100\nn*:3000\nn[::1]:3000\np200\nn127.0.0.1:5000\np300\nn*:9999\n'
const CWDS = 'p100\nfcwd\nn/dev/hub/hub-web\np200\nfcwd\nn/\np300\nfcwd\nn/dev/hub\n'
// Claude's own path has a space in it, as it does on a Mac.
const CLAUDE = '/Users/me/Library/Application Support/Claude/claude-code/2.1.331/x/claude.app/Contents/MacOS/claude'
const PROGRAMS = `  100 next-server (v16.3.2)\n  200 /usr/libexec/rapportd\n  300 ${CLAUDE}\n`
const COMMANDS = `  100 next-server (v16.3.2)\n  200 /usr/libexec/rapportd\n  300 ${CLAUDE} --output-format stream-json\n`

// What the engine adds when a `cd` moves the working directory.
const ENV_UPDATE = '<system-reminder>\n# Environment update\n - Primary working directory: /dev/hub/hub-web (was /dev/hub)\n</system-reminder>'

// An environment row as the transcript file keeps it: the whole environment, even on an update.
const ENV_RECORD = JSON.stringify({
  parentUuid: 'p',
  isSidechain: false,
  attachment: {
    type: 'environment',
    snapshot: { workingDirectory: '/dev/hub/hub-web', isGitRepo: true, additionalWorkingDirectories: ['/dev/hub/hub-web', '/wt/try-1'], platform: 'darwin' },
    changes: [{ field: 'workingDirectory', from: '/dev/hub' }],
  },
  type: 'attachment',
  uuid: 'u',
  rendered: [{ content: ENV_UPDATE }],
})

// `record` is the transcript's last environment row; a function gives it as it is at each read.
const fakeEngine = (
  on: Parameters<Parameters<typeof test>[1]>[1],
  root = '/dev/hub',
  withServers = false,
  record: string | null | (() => string | null) = null,
) => {
  const recordNow = () => (typeof record === 'function' ? record() : record)

  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.status', () => ({ value: undefined }))
  on('command.register', () => ({ value: { command: 'context-meter' } }))
  on('session.id', () => ({ value: 'session-a' }))
  on('session.root', () => ({ value: root }))
  // A session with a transcript on this machine, when the test gives its last environment row.
  on('session.info', () => ({ value: { transcriptPath: recordNow() === null && typeof record !== 'function' ? '' : '/t/session.jsonl', isHosted: false } }))
  on('env.get', () => ({ value: undefined }))
  // The band was left open in an earlier session.
  on('store.get', (_, e) => ({ value: e.key === 'isExpanded' ? true : undefined }))
  on('store.set', () => ({ value: undefined }))
  on('process.run', (_, e) => {
    const repo = REPOS[e.init?.cwd ?? '']
    const result = (exitCode: number, stdout = '') => ({
      value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
    })

    if (e.argv[0] === 'lsof') {
      return withServers ? result(0, e.argv.includes('cwd') ? CWDS : LISTENING) : result(1)
    }

    if (e.argv[0] === 'ps') {
      return result(0, e.argv.includes('pid=,comm=') ? PROGRAMS : COMMANDS)
    }

    // The mod asks awk for the transcript's last environment row.
    if (e.argv[0] === 'awk') {
      const now = recordNow()

      return now !== null && e.argv[2] === '/t/session.jsonl' ? result(0, now + '\n') : result(0)
    }

    if (repo === undefined) {
      return result(128)
    }

    if (e.argv[1] === 'rev-parse') {
      return result(0, [repo.top, repo.gitDir, repo.common, repo.ref].join('\n') + '\n')
    }

    return result(repo.dirty ? 1 : 0)
  })
}

test('a transcript row gives the folders only when it is an environment row', () => {
  expect(foldersInRecord(ENV_RECORD)).toEqual(['/dev/hub/hub-web', '/wt/try-1'])
  expect(foldersInRecord(JSON.stringify({ type: 'attachment', attachment: { type: 'environment', snapshot: { workingDirectory: '/dev/hub' } } }))).toEqual([])
  expect(foldersInRecord(JSON.stringify({ type: 'user', message: { content: ENV_RECORD } }))).toBe(null)
  expect(foldersInRecord(JSON.stringify({ type: 'attachment', attachment: { type: 'model' } }))).toBe(null)
  expect(foldersInRecord(ENV_RECORD.slice(0, 80))).toBe(null)
  expect(foldersInRecord('')).toBe(null)
})

test('the second line shows the environment and each repo with its branch', async ($, on) => {
  fakeEngine(on)
  on('session.usage', () => ({ value: usage(100_000) }))

  await $.session.start({ cwd: '/dev/hub', surface: 'desktop', isInteractive: true })

  const desktop = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await desktop.find({ type: 'Text', text: 'Local' }))?.text).toBe('Local')
  expect((await desktop.find({ type: 'Text', text: 'hub' }))?.text).toBe('hub')
  expect((await desktop.find({ type: 'Text', text: 'feat/dashboard' }))?.text).toBe('feat/dashboard')
  expect(await desktop.find({ type: 'Svg' })).not.toBe(undefined)
  await desktop.unmount()

  const terminal = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await terminal.find({ type: 'Text', text: /Local/ }))?.text).toBe('⌂ Local   hub ⎇ feat/dashboard ●')
  await terminal.unmount()
})

const COMPLETE = { answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as const
// The same environment row for a session with one folder.
const ENV_RECORD_ALONE = JSON.stringify({
  type: 'attachment',
  attachment: { type: 'environment', snapshot: { workingDirectory: '/dev/hub', isGitRepo: true, platform: 'darwin' } },
})

test('the folders the app added show at the first tool call; two in one repo show once, a worktree by its repo', async ($, on) => {
  const clock = mock.clock(on)
  // The transcript is empty until the first prompt writes the environment row.
  let record: string | null = null
  fakeEngine(on, '/dev/hub', false, () => record)
  on('session.usage', () => ({ value: usage(100_000) }))
  on('tool.call', () => ({ result: {} }))

  await $.session.start({ cwd: '/dev/hub', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  // Before the first prompt the band knows the session's own folder only.
  expect((await ui.find({ type: 'Text', text: /Local/ }))?.text).toBe('⌂ Local   hub ⎇ feat/dashboard ●')

  // A subagent's tool call does not ask.
  record = ENV_RECORD
  await $.tool.call({ tool: 'Read', file_path: '/dev/hub/a', agentId: 'agent-1' } as never)
  await clock.advance(1000)
  expect((await ui.find({ type: 'Text', text: /Local/ }))?.text).toBe('⌂ Local   hub ⎇ feat/dashboard ●')

  // The main conversation's first tool call does.
  await $.tool.call({ tool: 'Read', file_path: '/dev/hub/a' } as never)
  await clock.advance(1000)
  expect((await ui.find({ type: 'Text', text: /Local/ }))?.text).toBe('⌂ Local   hub ⎇ feat/dashboard ●   todoloo ⑂ try-1')
  await ui.unmount()
})

test('a change to the folders mid-session shows at the end of the turn, not a subagent\'s', async ($, on) => {
  const clock = mock.clock(on)
  let record: string | null = ENV_RECORD
  fakeEngine(on, '/dev/hub', false, () => record)
  on('session.usage', () => ({ value: usage(100_000) }))
  on('turn.complete', () => ({ text: '' }))

  await $.session.start({ cwd: '/dev/hub', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /Local/ }))?.text).toBe('⌂ Local   hub ⎇ feat/dashboard ●   todoloo ⑂ try-1')

  // The folders were removed: a subagent's turn ending leaves the band as it was.
  record = ENV_RECORD_ALONE
  await $.turn.complete({ ...COMPLETE, agentId: 'agent-1' })
  await clock.advance(1000)
  expect((await ui.find({ type: 'Text', text: /Local/ }))?.text).toBe('⌂ Local   hub ⎇ feat/dashboard ●   todoloo ⑂ try-1')

  // The main conversation's turn ending reads them again.
  await $.turn.complete(COMPLETE)
  await clock.advance(1000)
  expect((await ui.find({ type: 'Text', text: /Local/ }))?.text).toBe('⌂ Local   hub ⎇ feat/dashboard ●')
  await ui.unmount()
})

test('a session that was already open gets its folders back from the transcript', async ($, on) => {
  fakeEngine(on, '/dev/hub', false, ENV_RECORD)
  on('session.usage', () => ({ value: usage(100_000) }))

  // No row lands: the environment block was added before the mod loaded.
  await $.session.start({ cwd: '/dev/hub', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /Local/ }))?.text).toBe('⌂ Local   hub ⎇ feat/dashboard ●   todoloo ⑂ try-1')
  await ui.unmount()
})

test('the meter follows the turn at each tool call, not only at its end', async ($, on) => {
  const clock = mock.clock(on)
  fakeEngine(on)
  let tokens = 100_000
  on('session.usage', () => ({ value: usage(tokens) }))
  on('tool.call', () => ({ result: {} }))

  await $.session.start({ cwd: '/dev/hub', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /% used/ }))?.text).toBe('25% used')

  // A tool runs mid-turn.
  tokens = 200_000
  await $.tool.call({ tool: 'Read', file_path: '/dev/hub/a' } as never)
  await clock.advance(300)

  expect((await ui.find({ type: 'Text', text: /% used/ }))?.text).toBe('50% used')
  await ui.unmount()
})

test('a server is named from its command line', () => {
  // What ps prints on a Mac: the program, then the whole command line.
  expect(serverName('next-server (v16.3.2)', 'next-server (v16.3.2)')).toBe('next')
  expect(serverName('node', 'node /Users/me/dev/todoloo/node_modules/.bin/expo start --web --port 8081')).toBe('expo')
  expect(serverName('node', 'node /Users/me/dev/todoloo/node_modules/.bin/vite')).toBe('vite')
  expect(serverName('/opt/homebrew/bin/postgres', '/opt/homebrew/bin/postgres -D /x')).toBe('postgres')
  // A path with a space is one program, not two words.
  expect(serverName(CLAUDE, `${CLAUDE} --output-format stream-json`)).toBe('claude')
})

test('servers running in the session repos show with their ports, others do not', async ($, on) => {
  fakeEngine(on, '/dev/hub', true)
  on('session.usage', () => ({ value: usage(100_000) }))

  await $.session.start({ cwd: '/dev/hub', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /Local/ }))?.text).toBe(
    '\u2302 Local   hub \u2387 feat/dashboard \u25cf   \u25b8 next :3000',
  )
  await ui.unmount()

  const desktop = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const link = await desktop.find({ type: 'Link' })
  expect(link?.props.href).toBe('http://localhost:3000')
  expect(link?.props.label).toBe(':3000')
  await desktop.unmount()
})
