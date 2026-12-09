<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/logos/SOLID/SOLID_MORT_2.png" alt="Mort sigil" width="140">
</p>

<h1 align="center">software factory for omp</h1>

<p align="center">
  Makes <a href="https://github.com/gastownhall/beads">Beads</a> (<code>bd</code>) the backbone of every
  <a href="https://omp.sh">omp</a> session: claim before you edit, close when done.
</p>

<p align="center">
  <img src="../../docs/images/hero.svg" alt="omp with a Factory Claim card for acme-9k2, the prompt box, the status line &quot;✓ factory: strict · ⟳ acme-9k2 · 4 ready&quot;, and below it the software factory widget listing the claimed bead, three ready beads and &quot;+1 more ready&quot;" width="809">
</p>

An omp extension that pulls work from a Beads dependency graph, requires a claim before files are touched, asks for a
close or handoff when the agent stops, and carries that state through compaction, `/branch` and resume. It does not
replace `bd`, keeps no task list of its own, and never bricks a session: if `bd` is missing, the project has no
`.beads/`, or `bd` errors or hangs, it shows one notice and stops enforcing.

| Piece | What it does |
|---|---|
| **Protocol injection** | Adds a short work protocol and the live ready queue to the agent's context, so it picks up beads without being told to. |
| **Claim gate** | Tracks which beads this session has claimed, whether the agent used `bd` in bash or the `factory_*` tools. In `strict`, blocks file edits until the session holds a claimed bead; the block message names the exact next step. |
| **Stop gate** | Asks the agent to close or hand off its beads before it stops. |
| **Status line** | Shows the level, bd health, this session's claimed beads (or `no claim` in `strict`) and the ready count, each state with a glyph from omp's symbol preset. |
| **Widget** | Optional (`"widget": true`): a themed block below the editor with this session's claimed beads and the top three ready beads. It survives `/new` and `/resume`. |
| **`/factory`** | Sets the level for a project or globally, shows a status card and runs `bd init`. |
| **`factory_*` tools** | Let the agent claim, close, discover and plan beads, and read the queue. The tools draw their own cards in the transcript. |

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Install

Requires omp 19 (`@oh-my-pi/pi-coding-agent` and `@oh-my-pi/pi-tui` `^19` are peer dependencies, see `package.json`)
and Beads (`bd`). Install Beads with `brew install beads` or `npm install -g @beads/bd`.

| Component | Tested version |
|---|---|
| omp | `19.4.9` (package source and types), `19.4.10` (installed binary) |
| `@oh-my-pi/pi-tui` | `19.4.9` |
| bd (Beads) | `1.3.4` |

```bash
omp plugin marketplace add mort-sh/omp-software-factory
omp plugin install omp-software-factory@omp-software-factory
```

> [!NOTE]
> Fully restart omp after install. `/reload-plugins` does not initialize a newly installed extension module.

For local development:

```bash
omp -e ./plugins/omp-software-factory/src/index.ts   # load the extension for one session
omp plugin link ./plugins/omp-software-factory       # or link it as a plugin
```

In a project that has no Beads database yet, run `/factory init`.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## The status line and widget

The status line is one row of text that omp draws for the extension. Nothing shows until the first bd check finishes.
omp strips colors from status text, so meaning is carried by words and glyphs. The glyphs below are the unicode preset
and come from your symbol preset; the separator is ` · `, or ` - ` in the ascii preset.

| State | Status line |
|---|---|
| Healthy. | `✓ factory: nudge · 3 ready` |
| Healthy, with claims. | `✓ factory: strict · ⟳ bd-1 · 3 ready` (three or more claims show as `bd-1 +2`). |
| `strict`, nothing claimed. | `✓ factory: strict · ▲ no claim · 3 ready` |
| Level `off`. | `⦸ factory: off` |
| `bd` not on `PATH`. | `▲ factory: no bd` |
| No Beads database. | `▲ factory: bd not initialized` |
| `bd` failing or hanging. | `✘ factory: bd error` |

The widget is off by default. With `"widget": true` it shows below the editor while the level is not `off` and `bd` is
healthy. Its header reads `software factory · <level> · N ready · M blocked`, with `M blocked` only when `M` is above
zero and `stale` appended when the data is old. Under the header, one row per bead claimed by this session
(`⟳ id P1 title claimed`), then the top three ready beads (`⏳ id P0 title`), then `+N more ready`; the `N ready` count
and `+N more ready` leave out beads this session has claimed. With nothing claimed or ready it shows a `no ready beads`
row. Long rows are cut with `…`. The widget follows theme and symbol-preset switches and stays after `/new` and
`/resume`. RPC clients get the same content as plain lines.

The left picture is the unicode preset, the right the ascii preset; the widget follows omp's symbol preset.

<table>
<tr>
<td width="50%"><img src="../../docs/images/widget-unicode.svg" alt="The widget with the unicode symbol preset: ⟳ on the claimed bead, ⏳ on the ready beads"></td>
<td width="50%"><img src="../../docs/images/widget-ascii.svg" alt="The same widget with the ascii symbol preset: [~] on the claimed bead, [ ] on the ready beads, - separators"></td>
</tr>
<tr><td align="center">unicode symbol preset</td><td align="center">ascii symbol preset</td></tr>
</table>

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## The three levels

| Level | Injects protocol and bead state | Reminds on unclaimed edits | Blocks unclaimed edits |
|---|---|---|---|
| `off` | no | no | no |
| `nudge` (default) | yes | once per turn | no |
| `strict` | yes | n/a | yes |

In `strict`, these still work without a claim: reading and searching, `bd` commands, paths in `strict.allowPaths`, and
files outside the project directory.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Commands

| Command | Effect |
|---|---|
| `/factory` | Opens the picker: scope, then level. The level list opens on the current value. |
| `/factory <off\|nudge\|strict>` | Sets the level for this project. |
| `/factory <level> --global` | Sets the global default. |
| `/factory reset` | Drops the project override and inherits the global level. |
| `/factory status` | In the interactive TUI, opens a status card with the rows `level`, `project`, `global`, `bd` and, when bd is healthy, `claimed` and `queue`; Esc, Enter or `q` closes it. In other modes it prints the same facts as text. |
| `/factory init [--stealth] [--yes]` | Runs `bd init --skip-agents` here. `--stealth` keeps `.beads/` out of git. `--yes` skips the confirmation (required without a UI). |

<p align="center">
  <img src="../../docs/images/status-card.svg" alt="The /factory status card: level strict (project), project and global settings with their file paths, bd ready v1.3.4 with its .beads folder, claimed acme-9k2, queue &quot;4 ready · 1 blocked&quot;, and an Esc-to-close hint" width="708">
</p>

The shortcut `alt+shift+s` cycles `off → nudge → strict` for the project. Changes apply immediately; no restart is
needed.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Tools

| Tool | Effect |
|---|---|
| `factory_status` | Shows claimed beads, the ready queue and the blocked count. |
| `factory_claim` | Claims a bead by id, or the top ready bead. |
| `factory_close` | Closes a claimed bead with a reason; optionally claims the next. |
| `factory_discover` | Files a new bead linked as discovered-from the current one. |
| `factory_plan` | Creates an epic with child beads and dependencies. |

Each tool draws its own card in the transcript. A card starts with the tool's label and what was asked, for example
`Factory Claim next ready bead` or `Factory Close bd-1, then claim next`. Results show bead ids, priorities, titles and
state glyphs. Lists collapse to four beads with `+N more ready (<expand key> to expand)`. A failure shows the first
error line in the error color, and the rest when expanded. The text the model sees is unchanged.

<p align="center">
  <img src="../../docs/images/tool-cards.svg" alt="Three tool cards: Factory Claim succeeding for acme-9k2; a collapsed Factory Status with one claimed bead, four ready beads and &quot;+2 more ready (Ctrl+O to expand)&quot;; and a red Factory Claim error &quot;Claim failed: acme-3fd already claimed by alice&quot;" width="708">
</p>

Subagents do not get extension tools. They use `bd` through bash, and the hooks still observe them.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Settings

Two plain JSON files. Project values win over global values, key by key.

- Global: `<agent dir>/software-factory.json` (default `~/.omp/agent/software-factory.json`)
- Project: `<project>/.omp/software-factory.json`

```json
{
  "level": "nudge",
  "strict": {
    "allowPaths": [".beads/**", "AGENTS.md", "docs/**"],
    "gateBash": false
  },
  "inject": { "readyLimit": 7 },
  "stopGate": true,
  "shortcut": "alt+shift+s",
  "widget": false
}
```

| Key | Values | Default | Meaning |
|---|---|---|---|
| `level` | `off`, `nudge`, `strict` | `nudge` | The level. Omit it in the project file to inherit the global level. |
| `strict.allowPaths` | list of project-relative globs | `[".beads/**", "AGENTS.md", "docs/**"]` | Paths that can be edited without a claim. `docs/` and `docs` both cover the whole directory. |
| `strict.gateBash` | `true`, `false` | `false` | Also gate bash commands that look mutating. |
| `inject.readyLimit` | number | `7` | How many ready beads to show the agent. |
| `stopGate` | `true`, `false` | `true` | Ask the agent to close its beads before stopping. |
| `shortcut` | a chord, or `""` | `"alt+shift+s"` | Chord that cycles the project level. `""` disables it. Changing it needs a restart. |
| `widget` | `true`, `false` | `false` | Show claimed beads and the top three ready beads below the editor (see [the widget](#the-status-line-and-widget)). |

The files must be strict JSON (no comments). A file that fails to parse is ignored with a warning and is never
overwritten.

`/factory` only writes the `level` key. Edit the files by hand for the rest; they are re-read at session start and on
every `/factory` change.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Subagents

A subagent may edit when its parent session holds a claim, or after it claims a bead itself. When you delegate, give
each subagent exactly one bead id.

Embedded-mode `bd` is single-writer. For heavy parallel fan-out, initialize Beads in server mode: `bd init --server`.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Status shows `factory: no bd`. | `bd` is not on `PATH`. Install Beads (`brew install beads` or `npm install -g @beads/bd`). |
| Status shows `factory: bd not initialized`. | The project has no `.beads/`. Run `/factory init`. |
| Status shows `factory: bd error`. | `bd` is failing or hanging. Run `/factory status` to see the last error. Enforcement is paused meanwhile. |
| Nothing happens after install. | Fully restart omp. |
| Edit blocked in `strict`. | Claim a bead (`bd update <id> --claim` or `factory_claim`), or press `alt+shift+s` to change level. |
| The shortcut moves the cursor a word instead of cycling the level. | An older config still sets `"shortcut": "alt+shift+f"`. Without the kitty keyboard protocol or modifyOtherKeys (for example in tmux), the terminal sends `ESC F`, which omp reads as `alt+right`. Remove the key or set `alt+shift+s`. |
| Shortcut warning at startup. | The chord is taken. Set `"shortcut"` to another chord, or `""`. |
| Agent is asked to close beads when stopping. | That is the stop gate. Set `"stopGate": false` to turn it off. |

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Limits

**Per-bead enforcement for subagents is prompt-level.** omp does not expose the assignment text to
`before_subagent_spawn`.

**A subagent passes the gate when any main session in the same process holds a claim on the same project.**

**A claim whose bead id cannot be read from the command output is adopted late.** For example with
`bd ready --claim | jq ...`, the session adopts whichever beads became in progress by the next refresh.

**Claim leases are not renewed.** A long-held claim may show as expired in `bd`.

**`gateBash` uses a conservative allowlist of read-only commands.** Anything unrecognized counts as mutating.

**The stop gate asks at most twice per prompt and never hard-blocks.**

**Bead state can lag changes made elsewhere.** It is refreshed after each observed `bd` command and every 60 seconds;
changes made in another terminal can take up to a minute to appear.

**Tool cards, the status card and the themed widget need the interactive TUI.** RPC and ACP clients get text and plain
lines.

**The tool cards were checked by painting them, not in a live transcript.** They were painted on pi-tui's terminal
backend; they were not seen in a live omp transcript, in Tern or over RPC (tracked as bead `omp-software-factory-cc2`).

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Development

```bash
cd plugins/omp-software-factory
bun install          # install dev dependencies
bun test             # unit tests, plus integration tests when bd is installed
bun run typecheck    # tsc --noEmit
bun run screenshots  # regenerate docs/images/*.svg
```

```text
src/
  index.ts      entry point: wires the modules together, registers the shortcut
  hooks.ts      event handlers; every handler is wrapped so a failure degrades to no-op
  gate.ts       pure tool_call classification and decisions; no I/O, no host imports
  state.ts      session state, claim reconciliation and the runtime container
  bd.ts         bd adapter: injected exec, --json, short timeout, never throws
  config.ts     layered config: defaults <- global <- project, plain JSON, atomic writes
  protocol.ts   prompt text builders; pure, short and stable so they cache well
  ui.ts         what the status line, widget, status card and tool cards say; pure and host-free
  render.tsx    the terminal surfaces (widget, status card, tool cards): pi-tui nodes over the content in ui.ts
  command.ts    /factory command: picker in a UI, argument forms everywhere
  tools.ts      the factory_* tools, thin wrappers over the bd adapter
test/           bun:test suites; render.test.ts paints nodes on pi-tui's terminal backend at four widths
scripts/        screenshots.ts, the generator for docs/images/*.svg
```

The pictures in this README are not hand-drawn. `scripts/screenshots.ts` paints the real nodes of `src/render.tsx` on
pi-tui's terminal backend with omp's built-in dark theme and the unicode preset, and converts the terminal's cells to
SVG. The script itself draws only the window frame, the prompt box and the box omp paints around a tool card. Two runs
give identical files, and a test fails when a committed picture is stale. How `⟳` and `⏳` look depends on the viewer's
fonts.

Contributor and agent guidelines are in [AGENTS.md](../../AGENTS.md); what was verified against omp and bd before
building is in [docs/VERIFIED.md](../../docs/VERIFIED.md), and the omp integration and TUI audit is in
[docs/AUDIT.md](../../docs/AUDIT.md).

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Attribution

Built on [Beads](https://github.com/gastownhall/beads) by gastownhall and [Oh My Pi](https://github.com/can1357/oh-my-pi).
Licensed under [MIT](../../LICENSE).

<p align="center">
  <a href="https://github.com/mort-sh"><img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Set/0.25x/mort-divider-horizontal-thin@0.25x.png" alt="m0rt.sh" width="150"></a>
</p>
