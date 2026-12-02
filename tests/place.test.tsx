import { expect, mock, test } from 'claude-code/testing'

import { foldersInPrompt, foldersInRecord, foldersInRow, parseExtraFolders, serverName } from '../hooks/place'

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

// The environment block as Claude Code 2.1.332 words it, for a session the app
// gave two extra folders: one inside hub, and a todoloo worktree.
const ENV_BLOCK = [
  '# Environment',
  'You have been invoked in the following environment: ',
  ' - Primary working directory: /dev/hub',
  ' - Is a git repository: true',
  ' - Additional working directories:',
  '  - /dev/hub/hub-web',
  '  - /wt/try-1',
  ' - Platform: darwin',
  ' - Shell: zsh',
].join('\n')
// The same block for a session with one folder.
const ENV_BLOCK_ALONE = ENV_BLOCK.replace(' - Additional working directories:\n  - /dev/hub/hub-web\n  - /wt/try-1\n', '')
// What the engine adds when a `cd` moves the working directory.
const ENV_UPDATE = '<system-reminder>\n# Environment update\n - Primary working directory: /dev/hub/hub-web (was /dev/hub)\n</system-reminder>'
const asRow = (text: string): string => `<system-reminder>\n${text}\n</system-reminder>`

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

const appendEnv = (text: string, uuid: string) =>
  ({
    message: { type: 'attachment', name: 'environment', content: [{ type: 'text', text }] },
    door: 'attachment',
    origin: { kind: 'engine' },
    uuid,
  }) as never

const fakeEngine = (on: Parameters<Parameters<typeof test>[1]>[1], root = '/dev/hub', withServers = false, record: string | null = null) => {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.status', () => ({ value: undefined }))
  on('command.register', () => ({ value: { command: 'context-meter' } }))
  on('session.id', () => ({ value: 'session-a' }))
  on('session.root', () => ({ value: root }))
  // A session with a transcript on this machine, when the test gives its last environment row.
  on('session.info', () => ({ value: { transcriptPath: record === null ? '' : '/t/session.jsonl', isHosted: false } }))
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
      return record !== null && e.argv[2] === '/t/session.jsonl' ? result(0, record + '\n') : result(2)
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

test('the extra folders are read from the environment block, in any list form', () => {
  const listed = 'Primary working directory: /dev/hub\nAdditional working directories:\n  - /dev/todoloo\n  - "/Users/me/My Repo"\nPlatform: darwin'
  const plain = 'Additional working directories:\n/a\n/b\n\nPlatform: darwin'
  const inline = 'Additional working directories: /a, /b'

  expect(parseExtraFolders(listed)).toEqual(['/dev/todoloo', '/Users/me/My Repo'])
  expect(parseExtraFolders(plain)).toEqual(['/a', '/b'])
  expect(parseExtraFolders(inline)).toEqual(['/a', '/b'])
  expect(parseExtraFolders('Primary working directory: /dev/hub')).toEqual([])
  expect(parseExtraFolders(ENV_BLOCK)).toEqual(['/dev/hub/hub-web', '/wt/try-1'])
})

test('only a whole environment block settles the folders, an update leaves them', () => {
  expect(foldersInRow(asRow(ENV_BLOCK))).toEqual({ kind: 'set', folders: ['/dev/hub/hub-web', '/wt/try-1'] })
  expect(foldersInRow(ENV_BLOCK)).toEqual({ kind: 'set', folders: ['/dev/hub/hub-web', '/wt/try-1'] })
  // A session with one folder: the block says so by leaving the list out.
  expect(foldersInRow(asRow(ENV_BLOCK_ALONE))).toEqual({ kind: 'set', folders: [] })
  // A `cd` names the working directory only.
  expect(foldersInRow(ENV_UPDATE)).toEqual({ kind: 'none' })
  // An update that names the folders is read from the transcript, not from its wording.
  expect(foldersInRow('# Environment update\n - Additional working directories: /a, /b (was /a)\n')).toEqual({ kind: 'changed' })
  // A tool result that quotes a block is not the session's own.
  expect(foldersInRow('cat transcript.jsonl\n' + asRow(ENV_BLOCK))).toEqual({ kind: 'none' })

  expect(foldersInPrompt('You are Claude Code.\n\n' + ENV_BLOCK)).toEqual({ kind: 'set', folders: ['/dev/hub/hub-web', '/wt/try-1'] })
  expect(foldersInPrompt('Summarize the conversation.')).toEqual({ kind: 'none' })
})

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

test('two folders in one repo show once, and a worktree is named after its repo', async ($, on) => {
  const clock = mock.clock(on)
  fakeEngine(on)
  on('session.usage', () => ({ value: usage(100_000) }))
  // The app added two folders: one inside hub, and a todoloo worktree.
  // The first prompt carries the environment block; the second (a summary, say) does not.
  let composes = 0
  on('prompt.compose', () => {
    composes += 1

    return {
      sections:
        composes === 1
          ? [{ id: 'env', scope: 'session', text: ENV_BLOCK }]
          : [{ id: 'intro', scope: 'shared', text: 'Summarize the conversation.' }],
    }
  })

  await $.session.start({ cwd: '/dev/hub', surface: 'terminal', isInteractive: true })
  const compose = { model: 'm', promptModel: 'm', surfaces: ['terminal'], tools: [], outputStyle: null, traits: [] } as const
  await $.prompt.compose(compose)
  await clock.advance(1000)
  // A prompt without the environment block leaves the folders as they were.
  await $.prompt.compose(compose)
  await clock.advance(1000)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /Local/ }))?.text).toBe(
    '⌂ Local   hub ⎇ feat/dashboard ●   todoloo ⑂ try-1',
  )
  await ui.unmount()
})

test('the folders the app added show once the environment row lands, and a cd keeps them', async ($, on) => {
  const clock = mock.clock(on)
  fakeEngine(on)
  on('session.usage', () => ({ value: usage(100_000) }))
  // Any system prompt composed here is a subagent's: a block of its own, with one folder.
  on('prompt.compose', () => ({ sections: [{ id: 'env', scope: 'session', text: ENV_BLOCK_ALONE }] }))

  await $.session.start({ cwd: '/dev/hub', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  // Before the first prompt the band knows the session's own folder only.
  expect((await ui.find({ type: 'Text', text: /Local/ }))?.text).toBe('⌂ Local   hub ⎇ feat/dashboard ●')

  // The first prompt: the engine adds the environment block as a row of its own.
  await $.session.append(appendEnv(asRow(ENV_BLOCK), 'row-env'))
  await clock.advance(1000)
  expect((await ui.find({ type: 'Text', text: /Local/ }))?.text).toBe('⌂ Local   hub ⎇ feat/dashboard ●   todoloo ⑂ try-1')

  // A `cd` adds an update that names no folders: they stay.
  await $.session.append(appendEnv(ENV_UPDATE, 'row-cd'))
  await clock.advance(1000)
  expect((await ui.find({ type: 'Text', text: /Local/ }))?.text).toBe('⌂ Local   hub ⎇ feat/dashboard ●   todoloo ⑂ try-1')

  // A system prompt with a block of its own (a subagent's, with one folder) does not clear them.
  await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: ['terminal'], tools: [], outputStyle: null, traits: [] })
  await clock.advance(1000)
  expect((await ui.find({ type: 'Text', text: /Local/ }))?.text).toBe('⌂ Local   hub ⎇ feat/dashboard ●   todoloo ⑂ try-1')

  // A subagent's block is about its own loop, and a tool result quoting one is not the engine's.
  await $.session.append({ ...(appendEnv(asRow(ENV_BLOCK_ALONE), 'row-agent') as object), agentId: 'agent-1' } as never)
  await $.session.append({
    message: { type: 'user', role: 'user', content: [{ type: 'text', text: asRow(ENV_BLOCK_ALONE) }] },
    door: 'tool-result',
    origin: { kind: 'tool', tool: 'Bash' },
    uuid: 'row-tool',
  } as never)
  await clock.advance(1000)
  expect((await ui.find({ type: 'Text', text: /Local/ }))?.text).toBe('⌂ Local   hub ⎇ feat/dashboard ●   todoloo ⑂ try-1')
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

test('the meter follows the turn as rows land, not only at its end', async ($, on) => {
  const clock = mock.clock(on)
  fakeEngine(on)
  let tokens = 100_000
  on('session.usage', () => ({ value: usage(tokens) }))

  await $.session.start({ cwd: '/dev/hub', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /% used/ }))?.text).toBe('25% used')

  // A tool result lands mid-turn.
  tokens = 200_000
  await $.session.append({
    message: { type: 'user', role: 'user', content: [{ type: 'text', text: 'tool output' }] },
    door: 'tool-result',
    origin: { kind: 'tool' },
    uuid: 'row-1',
  } as never)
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
