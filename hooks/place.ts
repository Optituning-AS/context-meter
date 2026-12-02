import type { EngineInterface } from 'claude-code'

import type { Chip, Place, Server } from '../types'

// The line Claude Code's environment block opens its list of extra folders with.
const EXTRA_LABEL = 'Additional working directories:'
// A path at the start of a list item: Unix, home or Windows.
const PATH_START = /^(\/|~|[A-Za-z]:[\\/])/

// The line only a whole environment block carries; an update to it does not.
const FULL_ENV = 'You have been invoked in the following environment'
// How an environment row opens: the whole block, or an update to it.
const ENV_HEADING = /^\s*(?:<system-reminder>\s*)?# Environment( update)?[ \t]*\n/

// What a piece of text says about the session's extra folders.
// `set`: a whole environment block, so the folders are exactly these.
// `changed`: an update that names the folders, in words not worth guessing at.
// `none`: nothing about them, as an update that only moves the working directory.
export type FolderNews = { kind: 'set'; folders: string[] } | { kind: 'changed' } | { kind: 'none' }

// Reads a section of the system prompt, which may hold the block anywhere in it.
export const foldersInPrompt = (text: string): FolderNews =>
  text.includes(FULL_ENV) ? { kind: 'set', folders: parseExtraFolders(text) } : { kind: 'none' }

// Reads a row the engine adds to the conversation. Only a row that opens with
// the environment heading counts, so a tool result quoting one is not taken for it.
export const foldersInRow = (text: string): FolderNews => {
  const heading = ENV_HEADING.exec(text)

  if (heading === null) {
    return { kind: 'none' }
  }

  if (heading[1] === undefined && text.includes(FULL_ENV)) {
    return { kind: 'set', folders: parseExtraFolders(text) }
  }

  return text.includes(EXTRA_LABEL) ? { kind: 'changed' } : { kind: 'none' }
}

// The extra folders in one line of the transcript file, when that line is an
// environment row. Every such row keeps the whole environment, an update too.
export const foldersInRecord = (line: string): string[] | null => {
  try {
    const row = JSON.parse(line) as { type?: unknown; attachment?: { type?: unknown; snapshot?: { additionalWorkingDirectories?: unknown } } }
    const snapshot = row.type === 'attachment' && row.attachment?.type === 'environment' ? row.attachment.snapshot : undefined

    if (snapshot === undefined || snapshot === null || typeof snapshot !== 'object') {
      return null
    }

    const list = snapshot.additionalWorkingDirectories

    // A session with one folder may leave the list out.
    if (list === undefined) {
      return []
    }

    return Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string') : null
  } catch {
    return null
  }
}

// The transcript file holds one JSON row per line, and an environment row holds
// `"attachment":{"type":"environment"`. awk prints only the last such row, so a
// long transcript answers with one line.
const LAST_ENV_RECORD = 'index($0, "\\"attachment\\":{\\"type\\":\\"environment\\"") { last = $0 } END { if (last != "") print last }'

// The extra folders as the transcript last recorded them, or null when there is
// no transcript, no environment row in it, or it cannot be read. This is how a
// session that was resumed, or was already open when the mod loaded, gets its
// folders: rows from before are not handed to the mod again.
export async function readRecordedFolders($: EngineInterface): Promise<string[] | null> {
  const info = await $.session.info().catch(() => undefined)
  const path = info?.transcriptPath

  if (path === undefined || path === '') {
    return null
  }

  const last = await run($, ['awk', LAST_ENV_RECORD, path])

  return last === null ? null : foldersInRecord(last.trim())
}

// The extra folders named in an environment block, in order.
// The list follows the label, one folder per line (maybe bulleted or quoted),
// or on the label's own line, comma-separated.
export const parseExtraFolders = (text: string): string[] => {
  const at = text.indexOf(EXTRA_LABEL)

  if (at < 0) {
    return []
  }

  const clean = (item: string): string =>
    item
      .trim()
      .replace(/^[-*•]\s*/, '')
      .replace(/^["'`]|["'`]$/g, '')
      .trim()

  const lines = text.slice(at + EXTRA_LABEL.length).split('\n')
  const sameLine = lines[0]?.trim() ?? ''

  if (sameLine !== '') {
    return sameLine.split(',').map(clean).filter(item => PATH_START.test(item))
  }

  const found: string[] = []
  for (const line of lines.slice(1)) {
    const item = clean(line)

    if (!PATH_START.test(item)) {
      break
    }

    found.push(item)
  }

  return found
}

const base = (path: string): string => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? path

// Runs git in a folder; null when git is missing, refused, or the folder isn't a repo.
async function git($: EngineInterface, cwd: string, args: string[]): Promise<{ code: number; out: string } | null> {
  try {
    const { exitCode, stdout } = await $.process.run(['git', ...args], { cwd })

    return { code: exitCode, out: stdout.trim() }
  } catch {
    return null
  }
}

// What one folder is: a repo (with its branch) or a plain folder.
async function chipFor($: EngineInterface, folder: string): Promise<Chip & { key: string }> {
  const plain = { key: folder, name: base(folder), kind: 'folder' as const, branch: null, isWorktree: false, isDetached: false, isDirty: false }
  const paths = await git($, folder, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir', '--abbrev-ref', 'HEAD'])

  if (paths === null || paths.code !== 0) {
    return plain
  }

  const [top, gitDir, commonDir, ref] = paths.out.split('\n')

  if (top === undefined || commonDir === undefined) {
    return plain
  }

  // A worktree keeps its own git dir apart from the main checkout's.
  const isWorktree = gitDir !== undefined && gitDir !== commonDir
  // The repo's name is the main checkout's folder, so a worktree reads as its repo.
  const name = /[\\/]\.git$/.test(commonDir) ? base(commonDir.replace(/[\\/]\.git$/, '')) : base(top)
  const isDetached = ref === undefined || ref === 'HEAD'
  const short = isDetached ? await git($, folder, ['rev-parse', '--short', 'HEAD']) : null
  // Uncommitted changes to tracked files; exit 1 means some.
  const diff = await git($, folder, ['diff', '--quiet', 'HEAD', '--'])

  return {
    key: top,
    name,
    kind: 'repo',
    branch: isDetached ? (short?.code === 0 ? short.out : null) : (ref ?? null),
    isWorktree,
    isDetached,
    isDirty: diff?.code === 1,
  }
}

// Programs that listen on a port but aren't a project's server: Claude itself, Android's bridge.
const NOT_SERVERS = new Set(['claude', 'adb'])
// Runtimes whose script names the server better than they do (`node .bin/vite` is vite).
const RUNTIMES = new Set(['node', 'bun', 'deno', 'python', 'python3', 'ruby', 'php'])

// A short name for a server from its program (`ps -o comm`, a path that may hold
// spaces) and its arguments (`ps -o args`): `next-server (v16)` -> next,
// `node /x/node_modules/.bin/expo start` -> expo, a .app's binary -> its own name.
export const serverName = (program: string, args: string): string => {
  const exe = base(program.trim()).replace(/\s*\(.*\)$/, '')

  if (!RUNTIMES.has(exe)) {
    return exe === 'next-server' ? 'next' : exe
  }

  // The arguments after the program itself: the first that isn't a flag is the script.
  const rest = args.startsWith(program) ? args.slice(program.length) : args.replace(/^\S+/, '')
  const script = rest.trim().split(/\s+/).find(word => word !== '' && !word.startsWith('-'))

  return script === undefined ? exe : base(script).replace(/\.(c|m)?(j|t)s$|\.py$/, '')
}

// The ports in an lsof address list: `*:3000`, `127.0.0.1:3000`, `[::1]:3000`.
const portOf = (address: string): number | null => {
  const port = Number(address.slice(address.lastIndexOf(':') + 1))

  return Number.isInteger(port) && port > 0 ? port : null
}

const inside = (path: string, folder: string): boolean => path === folder || path.startsWith(folder.replace(/\/+$/, '') + '/')

// Servers listening on a TCP port whose process runs inside one of `folders`.
// Uses lsof and ps (macOS and most Linux); none where they are missing.
async function readServers($: EngineInterface, folders: readonly string[]): Promise<Server[]> {
  const listening = await run($, ['lsof', '-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn'])

  if (listening === null) {
    return []
  }

  // lsof -F prints one field per line: p<pid> starts a process, n<address> a socket.
  const ports = new Map<string, Set<number>>()
  let pid = ''
  for (const line of listening.split('\n')) {
    if (line.startsWith('p')) {
      pid = line.slice(1)
    } else if (line.startsWith('n') && pid !== '') {
      const port = portOf(line.slice(1))

      if (port !== null) {
        ports.set(pid, (ports.get(pid) ?? new Set()).add(port))
      }
    }
  }

  if (ports.size === 0) {
    return []
  }

  const pids = [...ports.keys()].join(',')
  const cwds = await run($, ['lsof', '-a', '-d', 'cwd', '-p', pids, '-Fpn'])
  const programs = await run($, ['ps', '-o', 'pid=,comm=', '-p', pids])
  const commands = await run($, ['ps', '-o', 'pid=,args=', '-p', pids])

  if (cwds === null || programs === null || commands === null) {
    return []
  }

  // `ps` prints the pid, then the rest of the line is the field, spaces and all.
  const byPid = (text: string): Map<string, string> =>
    new Map(
      text
        .split('\n')
        .map(line => /^\s*(\d+)\s(.*)$/.exec(line))
        .filter((match): match is RegExpExecArray => match !== null)
        .map(match => [match[1] ?? '', (match[2] ?? '').trim()]),
    )
  const programOf = byPid(programs)
  const argsOf = byPid(commands)

  const cwdOf = new Map<string, string>()
  pid = ''
  for (const line of cwds.split('\n')) {
    if (line.startsWith('p')) {
      pid = line.slice(1)
    } else if (line.startsWith('n') && pid !== '') {
      cwdOf.set(pid, line.slice(1))
    }
  }

  const servers: Server[] = []
  for (const [id, program] of programOf) {
    const cwd = cwdOf.get(id)

    if (cwd === undefined || !folders.some(folder => inside(cwd, folder))) {
      continue
    }

    const name = serverName(program, argsOf.get(id) ?? program)

    if (NOT_SERVERS.has(name)) {
      continue
    }

    servers.push({ name, ports: [...(ports.get(id) ?? [])].sort((a, b) => a - b), folder: base(cwd) })
  }

  return servers.sort((a, b) => (a.ports[0] ?? 0) - (b.ports[0] ?? 0))
}

// Runs a command; its output, or null when it is missing, refused or fails.
async function run($: EngineInterface, argv: string[]): Promise<string | null> {
  try {
    const { exitCode, stdout } = await $.process.run(argv)

    return exitCode === 0 ? stdout : null
  } catch {
    return null
  }
}

// Where the session runs, and the repos and folders it works in.
export async function readPlace($: EngineInterface, extra: readonly string[]): Promise<Place> {
  const info = await $.session.info().catch(() => undefined)
  const remote = await $.env.get('CLAUDE_CODE_REMOTE')
  const ssh = await $.env.get('SSH_CONNECTION')

  let env: Place['env'] = 'local'
  let host: string | null = null

  if (info?.isHosted === true || remote === 'true') {
    env = 'cloud'
  } else if (ssh !== undefined && ssh !== '') {
    env = 'remote'
    try {
      const { stdout } = await $.process.run(['hostname', '-s'])
      host = stdout.trim() || null
    } catch {
      host = null
    }
  }

  const root = await $.session.root()
  const folders = [...new Set([root, ...extra])]
  const chips = await Promise.all(folders.map(folder => chipFor($, folder)))

  // Two folders in one checkout show once.
  const seen = new Set<string>()
  const unique = chips.filter(chip => (seen.has(chip.key) ? false : (seen.add(chip.key), true)))

  // Servers count when they run in a session folder or anywhere in one of its repos.
  const servers = await readServers($, [...folders, ...unique.filter(chip => chip.kind === 'repo').map(chip => chip.key)])

  return { env, host, chips: unique.map(({ key: _key, ...chip }) => chip), servers }
}
