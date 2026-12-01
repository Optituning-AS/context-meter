import { expect, mock, test } from 'claude-code/testing'

import { parseExtraFolders, serverName } from '../hooks/place'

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

const fakeEngine = (on: Parameters<Parameters<typeof test>[1]>[1], root = '/dev/hub', withServers = false) => {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.status', () => ({ value: undefined }))
  on('command.register', () => ({ value: { command: 'context-meter' } }))
  on('session.id', () => ({ value: 'session-a' }))
  on('session.root', () => ({ value: root }))
  on('session.info', () => ({ value: { transcriptPath: '', isHosted: false } }))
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
          ? [{ id: 'env', scope: 'session', text: 'Primary working directory: /dev/hub\nAdditional working directories:\n  - /dev/hub/hub-web\n  - /wt/try-1' }]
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
