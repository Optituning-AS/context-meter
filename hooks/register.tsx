import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionContextUsage, Timer } from 'claude-code'

import type { Chip, Place, Reading, Segment } from '../types'
import { icon, type IconName } from './icons'
import { foldersInPrompt, foldersInRow, readPlace, readRecordedFolders } from './place'

const reading = atom({ plugin: 'context-meter', key: 'reading' } as const, null, {
  shape: 'reading-3',
})
// True once the person closed the band in this session.
const isHidden = atom({ plugin: 'context-meter', key: 'isHidden' } as const, false)
// True while the band shows its second line. Starts as the person last left it.
const isExpanded = atom({ plugin: 'context-meter', key: 'isExpanded' } as const, false)
// Where that choice is kept across sessions.
const EXPANDED_KEY = 'isExpanded'
// Where the session runs and the repos it works in: the band's second line.
const place = atom({ plugin: 'context-meter', key: 'place' } as const, null, { shape: 'place-2' })
// Extra folders the engine's environment block names.
const extraFolders = atom({ plugin: 'context-meter', key: 'extraFolders' } as const, [] as string[])

// The Context panel's four coloured rows keep macOS's system hues, muted to sit
// quietly in a dark grey theme; the rest are grey. Greys are neutral and
// translucent so they read on a light or a dark theme.
const NAMED_COLORS: Record<string, string> = {
  Messages: '#5094e2', // soft system blue
  'MCP tools': '#eb9e47', // soft system orange
  'System tools': '#47c270', // soft system green
  'System prompt': '#e4c444', // soft system yellow
}
const PLAIN_COLOR = '#5094e2'
const USED_GREY = 'rgba(128,128,128,0.75)'
const BUFFER_GREY = 'rgba(128,128,128,0.45)'
const FREE_GREY = 'rgba(128,128,128,0.2)'

// 262100 -> "262.1k", 400000 -> "400k"
const k = (tokens: number): string => {
  if (tokens >= 1_000_000) {
    const millions = Math.round(tokens / 100_000) / 10

    return `${millions}M`
  }

  const value = Math.round(tokens / 100) / 10

  return `${Number.isInteger(value) ? value : value.toFixed(1)}k`
}

// The bar is drawn in an 800-unit-wide box and stretched to the room it gets.
// 800 is close to its usual width in pixels, so the round ends stay round.
const BAR_WIDTH = 800
const BAR_HEIGHT = 8
const BAR_GAP = 5
// The smallest share a segment is drawn at: wide enough to read as a pill.
const MIN_SHARE = 2

type Bar = Segment & { share: number }

// Whole percents that add up to 100, at least MIN_SHARE each.
const toBars = (segments: Segment[]): Bar[] => {
  const drawn = segments.filter(segment => segment.tokens > 0)
  const total = drawn.reduce((sum, segment) => sum + segment.tokens, 0) || 1
  const bars = drawn.map(segment => ({
    ...segment,
    share: Math.max(MIN_SHARE, Math.round((segment.tokens / total) * 100)),
  }))

  // The widest one takes the rounding error.
  const over = bars.reduce((sum, bar) => sum + bar.share, 0) - 100
  const widest = bars.reduce<Bar | undefined>(
    (best, bar) => (best === undefined || bar.share > best.share ? bar : best),
    undefined,
  )

  if (widest !== undefined) {
    widest.share = Math.max(MIN_SHARE, widest.share - over)
  }

  return bars
}

const svgBar = (bars: Bar[]): string => {
  const unit = BAR_WIDTH / 100
  const radius = BAR_HEIGHT / 2
  let x = 0

  // Each segment is a pill of its own: a rect with fully rounded ends.
  const pills = bars.map((bar, index) => {
    const isLast = index === bars.length - 1
    const width = Math.max(BAR_HEIGHT, bar.share * unit - (isLast ? 0 : BAR_GAP))
    const pill = `<rect x="${x}" y="0" width="${width}" height="${BAR_HEIGHT}" rx="${radius}" ry="${radius}" fill="${bar.color}"/>`
    x += bar.share * unit

    return pill
  })

  // Wider than any band, so the surface scales it down to the room there is.
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="${BAR_HEIGHT}" viewBox="0 0 ${BAR_WIDTH} ${BAR_HEIGHT}" preserveAspectRatio="none">`,
    pills.join(''),
    '</svg>',
  ].join('')
}

// The terminal's bar: one heavy line character per cell, never under 20 cells
// (room for every category to get one).
const TEXT_BAR_GLYPH = '\u2501'
const TEXT_BAR_MIN = 20
// The toggle: down to open the second line, up to close it. On the desktop a
// Button holds only text, so a blank Button is laid over the Hugeicons chevron
// and takes the click; the terminal draws disclosure triangles.
const OPEN_GLYPH = '\u25be'
const SHUT_GLYPH = '\u25b4'
// Two figure spaces: about the chevron's width, drawn as nothing.
const TOGGLE_ROOM = '\u2007\u2007'

// A terminal has no see-through colours, so the greys are solid there.
const TEXT_COLORS: Record<string, string> = {
  [USED_GREY]: '#8a8a8a',
  [BUFFER_GREY]: '#5c5c5c',
  [FREE_GREY]: '#3a3a3a',
}

type Run = { color: string; cells: number }

// Shares turned into whole cells that add up to `width`, at least 1 each.
const toRuns = (bars: Bar[], width: number): Run[] => {
  const runs = bars.map(bar => ({
    color: TEXT_COLORS[bar.color] ?? bar.color,
    cells: Math.max(1, Math.round((bar.share / 100) * width)),
  }))

  // The widest one takes the rounding error.
  const over = runs.reduce((sum, run) => sum + run.cells, 0) - width
  const widest = runs.reduce<Run | undefined>(
    (best, run) => (best === undefined || run.cells > best.cells ? run : best),
    undefined,
  )

  if (widest !== undefined) {
    widest.cells = Math.max(1, widest.cells - over)
  }

  return runs
}

const toReading = (context: SessionContextUsage): Reading | null => {
  const breakdown = context.breakdown

  // No breakdown: one plain segment from the status line's figures, if any.
  if (breakdown === undefined) {
    if (context.tokens === undefined) {
      return null
    }

    return {
      used: context.tokens,
      max: context.window,
      percent: context.percent ?? Math.round((context.tokens / context.window) * 100),
      segments: [
        { name: 'Used', tokens: context.tokens, color: PLAIN_COLOR },
        { name: 'Free space', tokens: Math.max(0, context.window - context.tokens), color: FREE_GREY },
      ],
    }
  }

  // Largest first, as the Context panel lists them.
  const used = breakdown.categories
    .filter(row => row.kind === 'used' && row.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens)
  const buffer = breakdown.categories.filter(row => row.kind === 'buffer' && row.tokens > 0)
  const free = breakdown.categories.filter(row => row.kind === 'free' && row.tokens > 0)

  const segments: Segment[] = [
    ...used.map(row => ({
      name: row.name,
      tokens: row.tokens,
      color: NAMED_COLORS[row.name] ?? USED_GREY,
    })),
    // Free comes before the buffer: the gap you see is what is left before
    // auto-compact, and the buffer is the reserve at the far end.
    ...free.map(row => ({ name: row.name, tokens: row.tokens, color: FREE_GREY })),
    ...buffer.map(row => ({ name: row.name, tokens: row.tokens, color: BUFFER_GREY })),
  ]

  return {
    used: breakdown.totalTokens,
    max: breakdown.rawMaxTokens,
    percent: breakdown.percentage,
    segments,
  }
}

const refresh = async ($: EngineInterface): Promise<void> => {
  // A failed reading keeps the old band; it must never break a turn.
  try {
    // "summary" estimates locally; "full" would send a request per tool.
    const { context } = await $.session.usage({ breakdown: 'summary' })
    const next = toReading(context)

    // Right after a compaction there is no reading yet: keep the last one.
    if (next !== null) {
      await update($, reading, () => next)
    }
  } catch {
    return
  }
}

// The second line: where the session runs, and each repo with its branch.
const ICON_SIZE = 13
// Neutral grey, close to the dim text in a dark theme and readable in a light one.
const ICON_GREY = '#9a9a9a'
// Uncommitted changes: a small dot in the bar's muted orange.
const DIRTY_COLOR = '#eb9e47'
const DIRTY_GLYPH = '\u25cf'
// How many repos the desktop shows before the rest fold into "+N". They wrap
// onto another line when the band is too narrow for them, so none is cut short.
const MAX_CHIPS = 6
// A running server's icon: the bar's muted green, as a quiet "live" light.
const SERVER_COLOR = '#47c270'
const MAX_SERVERS = 3

const ENV_ICONS = { local: 'local', remote: 'remote', cloud: 'cloud' } as const
const envLabel = (where: Place): string =>
  where.env === 'cloud' ? 'Cloud' : where.env === 'remote' ? (where.host ?? 'Remote') : 'Local'
const branchIcon = (chip: Chip): IconName => (chip.isDetached ? 'detached' : chip.isWorktree ? 'worktree' : 'branch')
const branchAlt = (chip: Chip): string =>
  chip.isDetached ? 'Detached at commit' : chip.isWorktree ? 'Worktree branch' : 'Branch'

// The terminal's second line, in plain symbols, cut to the columns there are.
const TEXT_ENV = { local: '\u2302', remote: '\u21c4', cloud: '\u2601' } as const
const placeLine = (where: Place, columns: number): string => {
  const parts = [
    ...where.chips.map(chip => {
      const mark = chip.isDetached ? '@' : chip.isWorktree ? '\u2442' : '\u2387'
      const branch = chip.branch === null ? '' : ` ${mark} ${chip.branch}`

      return `${chip.name}${branch}${chip.isDirty ? ` ${DIRTY_GLYPH}` : ''}`
    }),
    ...where.servers.map(server => `\u25b8 ${server.name} ${server.ports.map(port => `:${port}`).join(' ')}`),
  ]
  let line = `${TEXT_ENV[where.env]} ${envLabel(where)}`

  for (const [index, part] of parts.entries()) {
    const rest = parts.length - index - 1
    const tail = rest > 0 ? `   +${rest}` : ''

    if (line.length + 3 + part.length + tail.length > columns && index > 0) {
      return `${line}   +${parts.length - index}`
    }

    line = `${line}   ${part}`
  }

  return line
}

// Live updates. Every row the conversation keeps (a reply, a tool result) asks
// for a new reading; one waits this long so a burst of rows makes one reading.
const METER_WAIT_MS = 250
// After a tool that may switch a branch, or at the end of a turn, the repos are read again.
const PLACE_WAIT_MS = 600
const PLACE_TOOLS = new Set(['Bash', 'EnterWorktree', 'ExitWorktree'])

// Servers start and stop on their own, so the line is also read on a slow beat.
const SERVER_POLL_MS = 10_000
let isPolling = false

let meterTimer: Timer | undefined
let placeTimer: Timer | undefined

const scheduleMeter = ($: EngineInterface): void => {
  if (meterTimer !== undefined) {
    return
  }

  meterTimer = $.clock.after(METER_WAIT_MS, () => {
    meterTimer = undefined
    void refresh($)
  })
}

const refreshPlace = async ($: EngineInterface): Promise<void> => {
  // Like the meter, a failed read keeps the old line.
  try {
    const next = await readPlace($, await read($, extraFolders))
    const before = await read($, place)

    // Only a change redraws the band.
    if (JSON.stringify(before) === JSON.stringify(next)) {
      return
    }

    await update($, place, () => next)
  } catch {
    return
  }
}

const schedulePlace = ($: EngineInterface): void => {
  if (placeTimer !== undefined) {
    return
  }

  placeTimer = $.clock.after(PLACE_WAIT_MS, () => {
    placeTimer = undefined
    void refreshPlace($)
  })
}

// True once this process learned the session's extra folders, from a row or the transcript.
let knowsFolders = false
// True once the transcript was asked a second time, at the end of the first turn.
let hasAskedAgain = false

// Keeps the extra folders; a change reads the repos again.
const keepFolders = async ($: EngineInterface, found: readonly string[]): Promise<void> => {
  knowsFolders = true
  const before = await read($, extraFolders)

  if (found.join('\n') !== before.join('\n')) {
    await update($, extraFolders, () => [...found])
    schedulePlace($)
  }
}

// Takes the extra folders from the transcript, when it holds them.
const loadFolders = async ($: EngineInterface): Promise<void> => {
  // Never fatal: without them the band shows the session's own folder.
  try {
    const found = await readRecordedFolders($)

    if (found !== null) {
      await keepFolders($, found)
    }
  } catch {
    return
  }
}

// The text of a row's blocks, joined.
const textOf = (content: readonly unknown[]): string =>
  content
    .map(block => (typeof block === 'object' && block !== null && 'text' in block && typeof block.text === 'string' ? block.text : ''))
    .join('\n')

const COMMAND = 'context-meter'
const TOGGLE_KEY = 'toggle:'

// The Button needs a closure; the work is done by the `ui.press` hook.
const noop = (): void => {}

export const register: Register = on => {
  // The chevron's key names the session it was drawn for, so a press only
  // ever opens or closes the band of that session. The choice is kept for
  // the next session too.
  on('ui.press', async ($, e, next) => {
    const isOurs = e.plugin === $.plugin.name && e.element === TOGGLE_KEY + (await $.session.id())

    if (isOurs) {
      const open = await update($, isExpanded, value => !value)

      try {
        await $.store.set(EXPANDED_KEY, open)
      } catch {
        return next(e)
      }
    }

    return next(e)
  })

  // /context-meter shows the band again, or hides it.
  on('command.run', { command: COMMAND }, async $ => {
    const hidden = await update($, isHidden, value => !value)

    return { text: hidden ? 'Context meter hidden for this session.' : 'Context meter shown.' }
  })

  on('session.start', async ($, e, next) => {
    const started = await next(e)

    // Clears the line the status-line version of this mod pinned.
    $.ui.status(undefined)

    try {
      const kept = await $.store.get(EXPANDED_KEY)
      await update($, isExpanded, () => kept === true)
    } catch {
      // Starts closed.
    }

    await refresh($)
    // A session that was resumed, or was open when the mod loaded, has its
    // folders in the transcript already.
    knowsFolders = false
    hasAskedAgain = false
    await loadFolders($)
    await refreshPlace($)

    // Never fatal: without the beat, the line still updates after tools and turns.
    if (!isPolling) {
      try {
        $.clock.every(SERVER_POLL_MS, () => {
          void refreshPlace($)
        })
        isPolling = true
      } catch {
        isPolling = false
      }
    }

    // Last, and never fatal: the band must not depend on the command.
    try {
      await $.command.register({
        name: COMMAND,
        description: 'Show or hide the context meter band in this session',
      })
    } catch {
      return started
    }

    return started
  })

  // Fires after each turn, when the fill moved.
  on('session.measure', async ($, e, next) => {
    if (e.changed.includes('context')) {
      await refresh($)
    }

    return next(e)
  })

  // Mid-turn: each reply, tool result or prompt the main conversation keeps
  // moves the meter, so the band follows the turn as it runs.
  on('session.append', async ($, e, next) => {
    const kept = await next(e)

    // Never fatal: a missed reading is made at the next row or the turn's end.
    try {
      if (e.agentId === undefined) {
        scheduleMeter($)
      }
    } catch {
      return kept
    }

    // The engine tells the model about the session's folders in a row of its
    // own, at the first prompt and again when they change.
    try {
      if (e.agentId === undefined && e.message.type === 'attachment') {
        const news = foldersInRow(textOf(e.message.content))

        if (news.kind === 'set') {
          await keepFolders($, news.folders)
        } else if (news.kind === 'changed') {
          // The stored row holds the whole list; a moment lets it reach the file.
          $.clock.after(PLACE_WAIT_MS, () => {
            void loadFolders($)
          })
        }
      }
    } catch {
      return kept
    }

    return kept
  })

  // A tool that may switch a branch or a worktree reads the repos again.
  on('tool.call', async ($, e, next) => {
    const done = await next(e)

    try {
      if (PLACE_TOOLS.has(e.tool)) {
        schedulePlace($)
      }
    } catch {
      return done
    }

    return done
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)

    try {
      // If no row said what the folders are, the transcript is asked once more
      // now that the first turn has written to it.
      if (!knowsFolders && !hasAskedAgain) {
        hasAskedAgain = true
        await loadFolders($)
      }

      schedulePlace($)
    } catch {
      return done
    }

    return done
  })

  // A system prompt may carry the environment block too: a compaction's does.
  // It is not always the main conversation's (a subagent's has its own), so it
  // only fills in folders nothing else has told us yet, and never clears them.
  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)

    try {
      if (knowsFolders) {
        return composed
      }

      const news = composed.sections.map(section => foldersInPrompt(section.text)).find(found => found.kind === 'set')

      if (news?.kind === 'set' && news.folders.length > 0 && (await read($, extraFolders)).length === 0) {
        // Not `keepFolders`: a row or the transcript may still say otherwise.
        await update($, extraFolders, () => [...news.folders])
        schedulePlace($)
      }
    } catch {
      return composed
    }

    return composed
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const now = await read($, reading)

    if (e.props.hasSurvey || now === null || (await read($, isHidden))) {
      return next(e)
    }

    const toggleKey = TOGGLE_KEY + (await $.session.id())
    const open = await read($, isExpanded)
    // The second line, while the band is open and there is something to show.
    const where = open ? await read($, place) : null
    const chevron = open ? SHUT_GLYPH : OPEN_GLYPH
    const toggleLabel = open ? 'Hide details' : 'Show details'

    // Desktop: a thin rounded SVG bar. Other surfaces have no Svg element.
    if (e.surface === 'desktop') {
      const { Box, Button, Link, Svg, Text } = $.ui.resolve(e)
      const bars = toBars(now.segments)

      const meter = (
        <Box flexDirection="row" alignItems="center" gap="md" paddingX="xs" width="100%">
          <Box flexShrink={0}>
            <Text size="caption" weight="medium" tabular>
              {now.percent}% used
            </Text>
          </Box>

          {/* Asks for the whole row and shrinks to what the fixed parts leave. */}
          <Box width="100%" flexGrow={1} flexShrink={1} minWidth={0}>
            <Svg
              source={svgBar(bars)}
              alt={`${now.percent}% of the context window used`}
              height={BAR_HEIGHT}
            />
          </Box>

          <Box flexShrink={0}>
            <Text size="caption" dimColor tabular>
              {k(now.used)} / {k(now.max)}
            </Text>
          </Box>

          {/* The icon sizes the toggle; the Button floats over it in a layer of
              its own, drawn after the icon so it is on top and takes every click
              (the desktop draws floating layers over what is in the row). */}
          <Box key="toggle" flexShrink={0} position="relative" alignItems="center" justifyContent="center">
            <Svg source={icon(open ? 'shut' : 'open', ICON_GREY)} alt={toggleLabel} width={ICON_SIZE} height={ICON_SIZE} />
            <Box position="absolute" top={0} left={0} right={0} bottom={0} alignItems="center" justifyContent="center">
              <Button key={toggleKey} plain dimColor label={toggleLabel} onPress={noop}>
                {TOGGLE_ROOM}
              </Button>
            </Box>
          </Box>
        </Box>
      )

      if (where === null) {
        return meter
      }

      const glyph = (name: IconName, alt: string, color = ICON_GREY) => (
        <Svg source={icon(name, color)} alt={alt} width={ICON_SIZE} height={ICON_SIZE} />
      )
      const shown = where.chips.slice(0, MAX_CHIPS)
      const more = where.chips.length - shown.length

      return (
        <Box flexDirection="column" gap="xs" width="100%">
          {meter}
          {/* What does not fit moves to a line below, whole. A repo is only cut
              short when it alone is wider than the band. */}
          <Box flexDirection="row" flexWrap="wrap" alignItems="center" columnGap="lg" rowGap="xs" paddingX="xs" width="100%">
            <Box flexDirection="row" alignItems="center" gap="xs" flexShrink={0}>
              {glyph(ENV_ICONS[where.env], 'Environment')}
              <Text size="caption" dimColor>
                {envLabel(where)}
              </Text>
            </Box>
            {shown.map(chip => (
              <Box flexDirection="row" alignItems="center" gap="xs" flexShrink={1} minWidth={0}>
                {glyph(chip.kind === 'repo' ? 'repo' : 'folder', chip.kind === 'repo' ? 'Repository' : 'Folder')}
                <Text size="caption" wrap="truncate">
                  {chip.name}
                </Text>
                {chip.branch === null ? null : glyph(branchIcon(chip), branchAlt(chip))}
                {chip.branch === null ? null : (
                  <Text size="caption" dimColor tabular={chip.isDetached} wrap="truncate">
                    {chip.branch}
                  </Text>
                )}
                {chip.isDirty ? (
                  <Text size="caption" color={DIRTY_COLOR}>
                    {DIRTY_GLYPH}
                  </Text>
                ) : null}
              </Box>
            ))}
            {more > 0 ? (
              <Text size="caption" dimColor>
                +{more}
              </Text>
            ) : null}
            {/* Servers sit at the right end while they fit beside the repos, and
                move together to a line of their own when they do not. Each port
                opens in the browser. */}
            {where.servers.length > 0 ? <Box flexGrow={1} /> : null}
            {where.servers.length > 0 ? (
              <Box flexDirection="row" flexWrap="wrap" alignItems="center" columnGap="lg" rowGap="xs" flexShrink={1} minWidth={0}>
                {where.servers.slice(0, MAX_SERVERS).map(server => (
                  <Box flexDirection="row" alignItems="center" gap="xs" flexShrink={0}>
                    {glyph('server', `${server.name} is running`, SERVER_COLOR)}
                    <Text size="caption" dimColor>
                      {server.name}
                    </Text>
                    {server.ports.map(port => (
                      <Link href={`http://localhost:${port}`} label={`:${port}`} />
                    ))}
                  </Box>
                ))}
              </Box>
            ) : null}
          </Box>
        </Box>
      )
    }

    // Everywhere else (the terminal): the same line, the bar made of
    // coloured line characters sized to the columns there are.
    const { Box, Button, Text } = $.ui.resolve(e)
    const left = `${now.percent}% used`
    const right = `${k(now.used)} / ${k(now.max)}`
    // Two gaps around the bar, and a gap and one cell for the close mark.
    const room = e.props.bodyColumns - left.length - right.length - 4
    const runs = toRuns(toBars(now.segments), Math.max(TEXT_BAR_MIN, room))

    const meterRow = (
      <Box flexDirection="row" gap={1}>
        <Text>{left}</Text>
        <Text>
          {runs.map(run => (
            <Text color={run.color}>{TEXT_BAR_GLYPH.repeat(run.cells)}</Text>
          ))}
        </Text>
        <Text dimColor>{right}</Text>
        <Button key={toggleKey} plain dimColor label={chevron} onPress={noop} />
      </Box>
    )

    if (where === null) {
      return meterRow
    }

    return (
      <Box flexDirection="column">
        {meterRow}
        <Text dimColor wrap="truncate">
          {placeLine(where, e.props.bodyColumns)}
        </Text>
      </Box>
    )
  })
}
