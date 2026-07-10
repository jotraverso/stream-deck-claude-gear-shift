# Claude Gearshift — Stream Deck plugin for Claude Code

Switch the **model** and **reasoning effort** of the *active* Claude Code conversation in VSCode from your Stream Deck, with the current values rendered live on the keys — plus a **usage key** showing how much of your rate limit remains and the countdown to the next reset.

![macOS only](https://img.shields.io/badge/platform-macOS-lightgrey)

## How it works

Claude Code only applies `model` from `settings.json` at session startup — the only way to change an **already-running** conversation is the in-session `/model` and `/effort` commands. So the plugin uses two channels:

| Direction | Mechanism |
|---|---|
| **Read** (show current model/effort/usage on keys) | A statusline hook script, auto-installed into every `~/.claude*` config directory found (see below), tees the statusline JSON Claude Code pipes on every refresh to `~/.claude/gearshift/state-<install>.json` (one file per install, so multiple logged-in accounts never clobber each other). The plugin watches those files. |
| **Write** (change model/effort) | AppleScript keystroke injection: activates VSCode, focuses the Claude Code panel (⌘⎋), types `/model <x>` or `/effort <x>`, presses ⏎. |

The hook preserves any statusline you already had (it chains the original command) and renders a default `⚙ <model> · <effort>` line if you had none. Your original `settings.json` is backed up once as `settings.json.pre-gearshift`. The hook is installed with `refreshInterval: 2` — a Gearshift choice, not a Claude Code default (Claude Code alone only refreshes the statusline on conversation activity); the periodic re-run keeps event-driven data current during idle periods (though rate limits only refresh on the session's own API responses — see Caveats). To change the cadence, edit `REFRESH_SECONDS` in `src/lib/installer.ts` and redeploy — the installer updates every install's `settings.json` on plugin start.

### Multiple accounts / installs

The plugin treats each Claude Code **config directory** as one account, and discovers every `~/.claude*` directory that looks like one (it must contain `settings.json`, `.claude.json`, `.credentials.json`, or a `projects/` folder). `~/.claude` is named **stable**; any other `~/.claude-<name>` (e.g. a custom `CLAUDE_CONFIG_DIR=~/.claude-work`) is named **<name>**. Config directories outside your home folder, or not starting with `.claude`, are not discovered. Most people have a single install — then the account dropdown on the Usage Limit key simply offers *Auto* and that one account. If you switch accounts with `/login` inside one install, the keys show whichever account is logged in at the moment; they can't track both separately.

## Actions

- **Model** — shows the current model (from `model.display_name`). Press to cycle through a configurable list, ordered least → most capable (default: Haiku → Sonnet → Opus → Fable 5; drop the fable line if your account lacks Mythos-tier access), or configure it to switch to one specific model (the key dims when that model is not active).
- **Effort** — shows the current effort level, color-coded. Press to cycle `low → medium → high → xhigh → max`, or pin it to one specific level.
- **Usage Limit** — shows the remaining share of a Claude Code rate-limit window as a big percentage (green → amber ≤25% → red ≤10%), the time left until the window resets (`2h 14m`), and a progress bar. Press the key to peek at the other window (5h ⇄ 7d) for a few seconds. The countdown ticks on its own every 30 s.

  **Data source:** the plugin runs `claude "/usage" -p` in the background every 60 s (per account, via `CLAUDE_CONFIG_DIR`) and parses the result. This gives **fresh, account-wide** usage that does *not* depend on any open session — it works even if you only ever use the VSCode panel. The call consumes no tokens and adds no usage. If the CLI can't be queried for an account (not logged in to the CLI, binary not found), that key falls back to the statusline `rate_limits` (which only updates while a terminal session is active).

### Configuring the Usage Limit key

Drag **Usage Limit** onto a key and open its settings:

| Setting | Options | Notes |
|---|---|---|
| **Account** | *Auto (latest activity)* / one entry per discovered Claude install, listed by account email | *Auto* follows whichever install refreshed most recently. Pinning an account adds a tag to the key label (e.g. `5H · INSIDERS`) so two keys side by side stay tellable apart. See [Multiple accounts / installs](#multiple-accounts--installs) for how installs are discovered. |
| **Limit window** | 5-hour session limit (default) / 7-day limit | Whichever you pick, a key press temporarily peeks at the other. |
| **Percentage** | Remaining % (default) / Used % | The progress bar always shows the remaining fraction. |

The key shows **no data** until that install's statusline fires at least once (start or continue a conversation there). Past the reset time with no newer data, the key assumes the window already refreshed and shows 100% remaining with no countdown.

Repeated presses step through the list on-key; the `/model` / `/effort` command is injected once, ~0.9 s after the last press. While the send is in flight the key shows the target value in yellow with pending dots; the key re-syncs whenever the statusline reports a change. Injections are serialized so rapid presses can't interleave keystrokes.

Both actions accept model values in any form `/model` accepts: aliases (`sonnet`), full ids (`claude-fable-5`), and bracket syntax (`opus[1m]`).

## Setup

```bash
npm install
npm run build
npx streamdeck link com.redk.claude-gearshift.sdPlugin   # once
# restart the Stream Deck app the first time so it discovers the plugin
```

Then:

1. Drag **Claude Gearshift → Model / Effort / Usage Limit** onto keys in the Stream Deck app.
2. First key press: macOS will ask to grant **Accessibility** permission to *Elgato Stream Deck* (System Settings → Privacy & Security → Accessibility). Required for keystroke injection.
3. Run `claude` in a terminal at least once — the statusline (and therefore the state the keys read) only renders in terminal sessions, not in the VSCode panel. While a terminal session is open it refreshes every ~2 s.

## Caveats

- **The statusline hook only fires in terminal `claude` sessions** — the VSCode panel doesn't render a statusline, so conversations held only there don't refresh the state files.
- **Usage Limit data** comes from the `claude "/usage" -p` CLI poll (see the action above), so it stays fresh account-wide without an open session. It only requires that the account is logged in to the `claude` CLI. Accounts not logged in to the CLI fall back to the statusline, whose usage numbers are only as fresh as that terminal session's last API response.
- **⌘⎋ toggles focus** in the Claude Code extension. If the Claude panel *already* has keyboard focus, the focus step moves focus away and the injected text lands elsewhere. If you keep focus in the Claude panel while working, disable *Focus panel* in the action settings.
- Keystrokes go to the frontmost VSCode window; with several windows the active conversation is whichever panel gets focus there.
- With multiple concurrent Claude sessions, the Model/Effort keys follow the most recently **active** install — idle statusline re-runs don't count, so two open sessions don't fight over the keys. Sessions within the *same* install still overwrite each other (last writer wins per state file). Usage Limit keys can pin a specific account instead.
- macOS only (AppleScript). Windows would need a SendKeys-based injector.

## Development

```bash
npm run watch        # rebuild on change
npm run restart      # restart the plugin in Stream Deck
npm run validate     # manifest validation
npm run typecheck
```

Plugin logs: `com.redk.claude-gearshift.sdPlugin/logs/`.

To uninstall the statusline hook: restore `settings.json.pre-gearshift` over `settings.json` (or delete the `statusLine` key) in `~/.claude` / `~/.claude-insiders`, and remove `~/.claude/gearshift/`.
