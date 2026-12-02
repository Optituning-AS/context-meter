# context-meter

A Claude Code mod that shows how full your context window is, in a thin band above the prompt.

It shows three things on one line:

- The percent of the context window used.
- A bar with one pill per category (messages, MCP tools, system tools, system prompt and so on). The last pill is the auto-compact buffer.
- Used tokens out of the window size, for example `211.3k / 400k`.

Click the chevron at the right end to open a second line, and again to close it. The band remembers which way you left it for your next session. The second line shows where the session runs and what it works in:

- The environment: Local, Cloud, or the machine's name over SSH.
- Each repository with its branch. A worktree shows its own branch with a fork icon, and a detached checkout shows its commit. An orange dot means uncommitted changes.
- Folders that are not repositories show by name. Two folders in one repository show once.
- Dev servers running from those repositories, with their ports. On desktop each port is a link that opens the server in your browser. Servers are found with `lsof` and `ps`, so they show on macOS and most Linux machines.

On desktop, when the repositories and servers do not fit on one line, they wrap onto another line so no name is cut short. The servers move down first, together. The terminal keeps one line and folds what does not fit into `+N`.

Extra folders (added with `--add-dir`, or by the app when a session has several folders, as a saved environment with several repositories does) are read from the environment note Claude Code adds to the conversation, so they appear once the first prompt has been sent. A session that is resumed gets them back from its transcript. Folders added later with `/add-dir` may not show until a later prompt, or at all. If the session's folder is a plain folder that holds several repositories, it shows as one folder with no branches.

The band updates live: after every reply, tool result and prompt, not only at the end of a turn. It reads the same figures as the built-in Context panel.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install context-meter --marketplace Optituning-AS/context-meter
```

Answer `y` to add the marketplace, then pick the user scope with Enter.

From a shell:

```
claude plugin install context-meter --marketplace Optituning-AS/context-meter
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `Optituning-AS/context-meter`, then Add plugin.

## Hiding the band

Run `/context-meter` to hide the band in that session, and again to bring it back. Other sessions keep theirs.

## Updating

### Automatic updates (recommended)

Auto-update is off by default for this marketplace. Turn it on once and new versions arrive by themselves.

In a Claude Code terminal session: run `/plugin`, open the Marketplaces tab, pick `context-meter`, and turn on auto-update.

Or add `"autoUpdate": true` to the marketplace in `~/.claude/settings.json` (this works for the desktop app too):

```json
{
  "extraKnownMarketplaces": {
    "context-meter": {
      "source": { "source": "github", "repo": "Optituning-AS/context-meter" },
      "autoUpdate": true
    }
  }
}
```

Merge this into the file's existing `extraKnownMarketplaces` block if it has one.

Claude Code checks for updates a few minutes after your first message in a session. When it says the plugin was updated, run `/reload-plugins`, or the new version loads the next time you open Claude Code.

### Updating by hand

From a shell:

```
claude plugin marketplace update context-meter
claude plugin update context-meter@context-meter
```

Then restart Claude Code, or run `/reload-plugins` in an open session.

## Notes

- The desktop app draws the bar as rounded pills. The terminal draws it as a coloured line.
- If you set an auto-compact window for your model, the band measures against that window.

## License

MIT. See [LICENSE](LICENSE).

The icons are from the [Hugeicons](https://hugeicons.com) free set, under the MIT License. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
