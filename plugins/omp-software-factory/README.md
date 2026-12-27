<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/logos/SOLID/SOLID_MORT_2.png" alt="Mort sigil" width="140">
</p>

<h1 align="center">software factory for omp</h1>

<p align="center">
  Makes <a href="https://github.com/Dicklesworthstone/beads_rust">Beads</a> (<code>br</code>, or <code>bd</code>) the backbone of every
  <a href="https://omp.sh">omp</a> session: claim before you edit, close when done.
</p>

<p align="center">
  <img src="../../docs/images/hero.svg" alt="omp with a Factory Claim card for acme-9k2, the prompt box, and below it the software factory widget: a rounded box titled &quot;software factory · strict · 1 claimed · 4 ready · 1 blocked&quot; listing the claimed bead, three ready beads and &quot;… 1 more ready&quot;" width="809">
</p>

An omp extension that pulls work from a Beads dependency graph, requires a claim before files are touched, asks for a
close or handoff when the agent stops, and carries that state through compaction, `/branch` and resume. It does not
replace `br` or `bd`, keeps no task list of its own, and never bricks a session. It is off until you run `/factory` and pick a
level. Until `br` is installed and the project has a `.beads/` database it shows one hint to run `/factory setup` and
enforces nothing; if `br` errors or hangs, it shows one notice and stops enforcing.

| Piece | What it does |
|---|---|
| **Protocol injection** | Adds a short work protocol and the live ready queue to the agent's context, so it picks up beads without being told to. |
| **Claim gate** | Tracks which beads this session has claimed, whether the agent used `br` or `bd` in bash or the `factory_*` tools. In `strict`, blocks file edits until the session holds a claimed bead; the block message names the exact next step. |
| **Stop gate** | Asks the agent to close or hand off its beads before it stops. |
| **Status line** | Shows problems under the prompt (`no claim` in `strict`, setup required, `br error`, `sync failed`), each with a glyph from omp's symbol preset; without the TUI widget it also shows the level, claimed beads and the ready count. |
| **Widget** | On by default (`"widget": false` hides it): a rounded box, the last block below the prompt, with this session's claimed beads and the top three ready beads. It survives `/new` and `/resume`. |
| **`/factory`** | One place to manage the extension: level, settings, presets and scripts in one keyboard-driven control panel, and guided Beads setup. Tab completion everywhere. |
| **`factory_*` tools** | Let the agent claim, close, discover and plan beads, and read the queue. The tools draw their own cards in the transcript. |

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Install

Requires omp 19 (`@oh-my-pi/pi-coding-agent` and `@oh-my-pi/pi-tui` `^19` are peer dependencies, see `package.json`)
and a Beads tracker: `br` ([beads_rust](https://github.com/Dicklesworthstone/beads_rust), the default) or `bd`
([Beads](https://github.com/gastownhall/beads)). Install `br` with `brew install dicklesworthstone/tap/br`, or `bd` with
`brew install beads` or `npm install -g @beads/bd`.

### `br` or `bd`

The `tracker` setting picks the command, `br` unless you say otherwise:

```text
/factory config tracker bd            # this project
/factory config tracker bd --global   # every project
```

Existing `bd` projects need this. `br` cannot read a `bd` (Dolt) database, so in such a project the factory runs
nothing, says so once, and enforces nothing until you switch. The other way round, the factory does not convert data
between the two.

With `br`, the factory claims the top ready bead with `br ready` plus `br update <id> --claim`, runs `br init` in setup
(stealth mode adds `.beads/` to `.git/info/exclude`), and leaves the JSONL export and database rebuild to `br` itself.
What this page says about `bd export`, `bd bootstrap` and Dolt applies to `bd` only.

| Component | Tested version |
|---|---|
| omp | `19.4.9` (package source and types), `19.4.10` (installed binary) |
| `@oh-my-pi/pi-tui` | `19.4.9` |
| br (beads_rust) | `0.7.6` |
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

In a project without Beads, run `/factory setup`.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## The status line and widget

The status line is one row of text that omp draws for the extension, under the prompt. Nothing shows until the first tracker
check finishes. In the interactive TUI, while the widget is shown and nothing is wrong, the row is left out: the widget
already says the level, the claims and the queue, and omp's own status line stays right under the prompt. Every
problem below (no claim in `strict`, setup required, `br` failing, a failed sync) still shows there. RPC clients and
`"widget": false` always get the row. omp strips colors from status text, so meaning is carried by words and glyphs. The
glyphs below are the unicode preset and come from your symbol preset; the separator is ` · `, or ` - ` in the ascii preset.

| State | Status line |
|---|---|
| Healthy. | `✓ factory: nudge · 3 ready` |
| Healthy, with claims. | `✓ factory: strict · ⟳ bd-1 · 3 ready` (three or more claims show as `bd-1 +2`). |
| `strict`, nothing claimed. | `✓ factory: strict · ▲ no claim · 3 ready` |
| Level `off`. | Nothing: the factory draws no status line and no widget until you pick a level with `/factory`. |
| `br` not on `PATH`, or no Beads database. | `run /factory setup for beads software-factory` (the widget is hidden). |
| `br` failing or hanging. | `✘ factory: br error` |
| `br` healthy, but the last automatic sync failed. | `▲ factory: sync failed` |

The widget is on by default (`"widget": false` hides it). It shows below the editor while the level is not `off` and `br` is
healthy; while setup is required it is hidden and the status line's one-line hint stands in for it.
It is a rounded box like omp's own cards, drawn in the warning color while the data is stale. It
stays the last block below the prompt: widgets other extensions put there in the same session (omp-worktrunk-extension's
worktree list, a status line drawn as a widget) sit above it, whether or not they announce themselves.
Its top edge reads `software factory · <level> · N claimed · N ready · M blocked`, with `M blocked` only when `M` is
above zero and `stale` appended when the data is old. Inside, one row per bead claimed by this session
(`⟳ id P1 title claimed`, in bold), then the top three ready beads (`⏳ id P0 title`), then
`… N more ready (Alt+Shift+R to expand)`; the `N ready` count and `… N more ready` leave out beads this session has
claimed. `widgetReadyLimit` sets how many ready beads show before the rest fold away, and the `expandShortcut` key
(Alt+Shift+R by default) shows every ready bead, then folds them again; the fold lasts for the session. With nothing claimed or ready it shows a
`no ready beads` row. Glyphs, ids and priorities sit in aligned columns whatever width the symbol preset's glyphs take,
and long titles are cut with `…`, never wrapped. The widget follows theme and symbol-preset switches and stays after
`/new` and `/resume`. RPC clients get the same content as plain lines.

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
| `off` (default) | no | no | no |
| `nudge` | yes | once per turn | no |
| `strict` | yes | n/a | yes |

The factory starts `off`. While no layer sets the level, `/factory` opens setup at the level step, with `nudge` first;
the choice goes to the project file, and from then on `/factory` opens the control panel.

In `strict`, these still work without a claim: reading and searching, `br` and `bd` commands, paths in `strict.allowPaths`, and
files outside the project directory.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Commands

Every argument is tab-completed, and every item says what it is: subcommands, keys, values (choices with their
meaning; for `shortcut`, `inject.readyLimit` and `strict.allowPaths` the value in effect and the default), presets,
scripts (with their commands), help topics and flags. `/factory config <key> ` offers the values first, and
`--global` once a value is typed. A mistyped word gets one error line with the closest valid
word ("did you mean …") and a pointer to `/factory help <topic>`. `/factory help` lists the commands in groups;
`/factory help <topic>` explains one (`level`, `status`, `setup`, `config`, `preset`, `script`, `run`). Every
notification starts with `factory:`.

### The control panel

`/factory` alone opens the control panel over the session in the interactive TUI. It manages everything without
leaving it and stays open after each change, which it confirms in one row above the key hints (the next key clears
it). While the project needs setup, `/factory` opens [setup](#setup) instead.

| Tab | Shows | Keys |
|---|---|---|
| Overview | The level and the layer it comes from, tracker health and version, the `.beads` folder, claims, the queue, the matching preset, scripts and both settings files. | `⏎` cycles the level |
| Settings | Every setting with the layer its value comes from (`project`, `global` or `default`) and the value; under the list, what the selected key does and its value in each layer. | `⏎` toggles a true/false, cycles a choice, opens the `strict.allowPaths` list, or edits a number or chord in place; `␣` only toggles or cycles. In the list, `⏎` on `add a glob…` or `a` adds one, `⏎` on a glob or `d` removes it. |
| Presets | The presets, `✓` on the one the settings match, and under the list what applying the selected one would change in the layer you write to (`level nudge → strict · …`), or that it matches. Opens on the matching preset. | `⏎` applies, `s` saves the current settings as a global preset (named in place), `d` deletes a user preset |
| Scripts | Each script, its layer, whether it is a check, and the result of its last run in this panel; the output tail of the selected one. A running script shows a spinner. | `⏎` runs, `x` stops a running one, `a` adds (name, then command), `c` toggles the check, `d` removes |
| Help | `/factory help` and the panel's keys; scrolls with `↑`/`↓`. | |

Everywhere: `←`/`→` (or `Tab`/`Shift+Tab`) switch tabs; `↑`/`↓` move and stop at the ends; `PgUp`/`PgDn` and
`Home`/`End` jump; `l` switches the layer changes are written to (the top row reads `writing to ◉ project ○ global`);
`u` unsets the selected setting in that layer. Removing a glob, a script or a preset, and an unset that changes the
value in effect, ask `y`/`n` first (`⏎` also says yes, `Esc` no). `Esc` and `Ctrl+C` are the same key: each leaves
an open field, question or list first, then closes the panel. A letter works only on the tab whose hint row shows it.
Text typed into the panel by mistake changes nothing: the first key no context uses (a `/`, a digit, an unlisted letter)
makes the panel ignore typing, `␣` and `⏎`, and the notice row says so, until the next arrow, `Tab`, jump or cancel key
(the first cancel only ends it). While a field is open the hint
row says that typing goes to the field; the field starts with the layer's value (or shows the inherited one dimmed),
and `Ctrl+U`, `Ctrl+W`, `Home`/`End`, `←`/`→` and `Delete` edit it as in omp's editor.

The panel fits the terminal: on a short one the list scrolls around the cursor with `… N more above`/`below` rows;
descriptions (and on a very short one the two rules) give way first, so a list keeps at least five rows where it has
them, and the frame and hint row always stay. Its height stays the same across tabs. On a narrow terminal the tabs
other than the current one shrink to `Ovw`, `Set`, `Pre` and `Scr` (`Help` stays). A script still running when the panel
closes posts its result card to the transcript when it finishes. When the project file overrides the layer you are
writing to, the panel says that the project value wins there.

<p align="center">
  <img src="../../docs/images/panel-overview.svg" alt="The control panel on the Overview tab: tabs Overview, Settings, Presets, Scripts and Help; writing to project; level strict from project, br ready v0.7.6, beads .beads, claimed acme-9k2, queue 4 ready · 1 blocked, preset strict, scripts 1 · 1 check, and both settings files; key hints at the bottom" width="708">
</p>

<p align="center">
  <img src="../../docs/images/panel-settings.svg" alt="The control panel on the Settings tab: every setting with its value and layer, the cursor on level, below it what level does and its value in each layer, and key hints" width="708">
</p>

In print, JSON and RPC modes `/factory` prints the status and the short help, and every subcommand below works as text.

### Level and status

| Command | Effect |
|---|---|
| `/factory <off\|nudge\|strict> [--global]` | Sets the level for this project, or with `--global` the global default. |
| `/factory reset` | Drops the project level and inherits the global one. |
| `/factory status` | Re-checks the tracker (so one installed mid-session is picked up), then opens the control panel on Overview. In other modes it prints the same facts as text. |
| `/factory debug [on\|off] [--global]` | Without a value, flips the `debug` setting. Off (the default), tracker problems show only in the status line (`factory: br error`, or `setup required` after a failed install); on, they also pop up as warnings with the tracker's error message. Turning it on while it is failing shows that warning at once. |

The shortcut `alt+shift+s` cycles `off → nudge → strict` for the project. Changes apply immediately; no restart is
needed.

### Setup

| Command | Effect |
|---|---|
| `/factory setup` | Guided and safe to repeat. In the TUI it is a panel with three visible steps, each with what it does and why: 1, tracker installed: when it is missing, shows how to install it, offers each installer found on this machine with the global command it runs (for `br`: `brew install dicklesworthstone/tap/br` or the beads_rust install script; for `bd`: `brew install beads`, `npm install -g @beads/bd` or `go install …`; it runs only after you pick it and confirm) and lets you check again without leaving; 2, Beads database: runs `br init` (or `bd init --skip-agents`), plain or in stealth mode (keeps `.beads/` out of git); 3, level or preset (when no layer sets the level yet, `nudge` is offered first and there is no keep option). A spinner shows while a process runs and errors show in place; initializing and installing cannot be interrupted (the hint row says so), so the database is never left half made. The summary says when stealth mode was applied. It ends with a summary and opens the control panel on `⏎`. `Esc` before the database exists cancels with nothing created (`factory: setup cancelled; nothing was created`); `Esc` at the level step finishes setup and leaves the level as it is. On a project that is already set up it says so and changes nothing. |
| `/factory setup --yes [--stealth]` | No dialogs: runs `br init` or `bd init` (`--stealth` keeps `.beads/` out of git). It never installs the tracker; without it, it prints how to install it. Needed in print, JSON and RPC modes. |

<p align="center">
  <img src="../../docs/images/panel-setup.svg" alt="The setup panel: step 1 br installed (done, br v0.7.6), step 2 Beads database (current, none in ~/code/acme), step 3 level or preset (waiting); an explanation of br init and stealth mode; the choices Initialize Beads here and Initialize in stealth mode; key hints" width="708">
</p>

Right after `bd init`, bd can hold its workspace lock for a moment; the extension waits and retries (bounded) instead of
reporting it, and if bd is still busy it says so in one line.

While setup is required, the widget is hidden and the status line shows only `run /factory setup for beads
software-factory`. At a level other than `off`, a Beads project on a machine without `br` gets one notice that points to
`/factory setup`; nothing is installed until you confirm an installer there. The agent is told once to ask you for
`/factory setup`, and the `factory_*` tools refuse with the same pointer. Nothing is gated or nudged.

### Settings

| Command | Effect |
|---|---|
| `/factory config` | In the TUI, opens the control panel on Settings. Elsewhere, lists every setting with its effective value and the layer it comes from (`project`, `global` or `default`). |
| `/factory config <key>` | Shows one setting: its value in each layer, what it accepts and what it does. |
| `/factory config <key> <value> [--global]` | Checks the value, writes it to the project file (or with `--global` the global file) and applies it at once. |
| `/factory config unset <key> [--global]` | Removes the key from that layer; the next layer shows through. |
| `/factory config add\|remove strict.allowPaths <glob> [--global]` | Adds or removes one glob. A layer without its own list starts from the list it inherits. |

Keys are case-insensitive; values keep their case. Booleans take `true` or `false` (also `on`/`off`, `yes`/`no`). `""`
is an empty value: `/factory config shortcut ""` turns the shortcut off, `/factory config strict.allowPaths ""` empties
the list. A bad value is refused with what the key accepts, for example
`factory: inject.readyLimit: expected a whole number 0-50, got "abc"`. Every change confirms in one line (about 100
characters) what changed and in which layer; when another layer decides the value in effect (a project value
masking a global change, an unset falling through) it adds `in effect: <value> (from <layer>)`. A layer without its
own value reads `inherits global` or `inherits default`, and long lists are summarised (`4 globs`). Removing `.beads/**` from `strict.allowPaths` is allowed, and the confirmation says that `strict`
then gates `.beads/` until a claim. `shortcut` takes a chord in omp's key grammar: `ctrl`, `alt` or `super` (with
`shift` if you like) plus a letter, digit, symbol or named key (`alt+shift+s`, `ctrl+pageUp`), or a function key
`f1`-`f12` on its own; anything else is refused with that rule and an example. When omp reports that something else
already holds the chord (an omp keybinding, a reserved key, another extension), the confirmation says what. A
`shortcut` change applies after omp restarts, and the confirmation says so.

### Presets

| Command | Effect |
|---|---|
| `/factory preset` | In the TUI, opens the control panel on Presets. Elsewhere, lists the presets; `*` marks each one the current settings match. |
| `/factory preset <name> [--global]` | Applies a preset to the project file (or the global file). |
| `/factory preset save <name>` | Saves the current effective values of the four preset keys as a user preset, in the global file, so every project can use it. |
| `/factory preset delete <name>` | Deletes a user preset from the global file. |

| Preset | `level` | `strict.gateBash` | `stopGate` | `widget` |
|---|---|---|---|---|
| `relaxed` | `nudge` | `false` | `false` | `false` |
| `default` | `nudge` | `false` | `true` | `true` |
| `strict` | `strict` | `true` | `true` | `true` |

Presets, built-in and user alike, set exactly these four keys; `strict.allowPaths`, `inject.readyLimit`, `shortcut` and
scripts are never touched, and a preset matches when those four keys match. Applying one names every key it changed
with its new value, first any key the project layer keeps (`factory: applied preset strict (project): level strict ·
strict.gateBash true · widget true`), and adds that the other settings were kept when the line has room; the Presets
tab previews the changes (`level nudge → strict · …`) before you apply. User presets live in the global file under
`"presets"`; the built-in presets cannot be overwritten or deleted. Names use lowercase letters, digits, `-` and `_`;
a name typed with capitals is saved lowercased, and the confirmation says so.

### Scripts

| Command | Effect |
|---|---|
| `/factory script` | In the TUI, opens the control panel on Scripts. Elsewhere, lists the scripts, the layer each comes from, and which are checks. |
| `/factory script add [--check] [--global] <name> <command…>` | Adds or replaces a script. Options go before the name; everything after the name is the command, exactly as typed (case, quotes and `--flags` included). |
| `/factory script remove <name> [--global]` | Removes a script from that layer. |
| `/factory run <name>` | Runs the script with `sh -c` from the project directory (10 minute timeout) and shows its verdict, exit status, time and the last 30 lines of its output. |

A script added with `--check` is listed to the agent as a command to run before it closes a bead, one line per check.
A project script replaces a global script of the same name.

In the TUI, `/factory run`, `/factory help` and `/factory config <key>` put their result in the transcript as a card
(a run's card takes its verdict's color and collapses to its last lines; the expand key shows more; help cards set
commands and their descriptions in two aligned columns and wrap long descriptions under themselves). These cards are
only for you: they are kept out of the model's context and never start a turn. One-line confirmations stay
notifications.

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

Each tool draws one card in the transcript: a head row with a status glyph (pending, then the result's), the tool's
label, what was asked and dim facts (`✓ Factory Close bd-1 · then claim next`), then tree rows (`├─`, `└─`) with bead
ids, priorities, titles and state glyphs. Lists collapse to four beads with `… N more ready (<expand key> to expand)`.
A failure shows the first error line in the error color, and the rest when expanded; while setup is required the card
reads `setup required · run /factory setup`. The text the model sees is unchanged.

<p align="center">
  <img src="../../docs/images/tool-cards.svg" alt="Three tool cards: Factory Claim succeeding for acme-9k2 with its title; a collapsed Factory Status with one claimed bead, four ready beads and &quot;… 2 more ready (Ctrl+O to expand)&quot;; and a red Factory Claim error &quot;Claim failed: acme-3fd already claimed by alice&quot;" width="708">
</p>

Subagents do not get extension tools. They use `br` (or `bd`) through bash, and the hooks still observe them.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Settings

Two plain JSON files. Project values win over global values, key by key (scripts: name by name).

- Global: `<agent dir>/software-factory.json` (default `~/.omp/agent/software-factory.json`)
- Project: `<project>/.omp/software-factory.json`

```json
{
  "tracker": "br",
  "level": "nudge",
  "strict": {
    "allowPaths": [".beads/**", "AGENTS.md", "docs/**"],
    "gateBash": false
  },
  "inject": { "readyLimit": 7 },
  "stopGate": true,
  "shortcut": "alt+shift+s",
  "widget": true,
  "widgetReadyLimit": 3,
  "expandShortcut": "alt+shift+r",
  "sync": true,
  "scripts": {
    "test": { "command": "bun test", "check": true }
  }
}
```

| Key | Values | Default | Meaning |
|---|---|---|---|
| `tracker` | `br`, `bd` | `br` | The Beads command to drive (see [`br` or `bd`](#br-or-bd)). |
| `level` | `off`, `nudge`, `strict` | `off` | The level. Omit it in the project file to inherit the global level. |
| `strict.allowPaths` | list of project-relative globs | `[".beads/**", "AGENTS.md", "docs/**"]` | Paths that can be edited without a claim. `docs/` and `docs` both cover the whole directory. |
| `strict.gateBash` | `true`, `false` | `false` | Also gate bash commands that look mutating. |
| `inject.readyLimit` | number | `7` | How many ready beads to show the agent. |
| `stopGate` | `true`, `false` | `true` | Ask the agent to close its beads before stopping. |
| `shortcut` | a chord, or `""` | `"alt+shift+s"` | Chord that cycles the project level. `""` disables it. Changing it needs a restart. |
| `widget` | `true`, `false` | `true` | Show claimed beads and the top ready beads below the editor (see [the widget](#the-status-line-and-widget)). |
| `widgetReadyLimit` | number, 0-50 | `3` | How many ready beads the widget lists before the rest fold into `… N more ready`. |
| `expandShortcut` | a chord, or `""` | `"alt+shift+r"` | Chord that shows every ready bead in the widget, then folds them again. `""` disables it. Changing it needs a restart. |
| `debug` | `true`, `false` | `false` | Pop up tracker problems (a failing or hanging tracker, a failed `bd bootstrap` or install) as notices. Off, only the status line shows them. `/factory debug` flips it. |
| `sync` | `true`, `false` | `true` | Commit `.beads/` changes automatically; never pushes (see [Sync](#sync)). |
| `scripts` | `{ "<name>": { "command": "…", "check": true } }` | none | Named shell commands for `/factory run`; checks are listed to the agent. A project script replaces a global one of the same name. |
| `presets` | global file only: `{ "<name>": { "level": …, "strict": { "gateBash": … }, "stopGate": …, "widget": … } }` | none | User presets (see [Presets](#presets)). |

The files must be strict JSON (no comments). A file that fails to parse is ignored with a warning and is never
overwritten.

`/factory config`, `/factory preset`, `/factory script` and the control panel write these files for you, one atomic
write per change. Keys the extension does not know are kept, a file emptied by `unset` is removed, and a file that
fails to parse is refused with a message to fix or delete it. Hand edits work too; the files are re-read at session
start and on every `/factory` change.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Sync

With `sync` on (the default), the main session commits the project's Beads changes to git in the background. It
syncs 20 seconds after the last tracker write it sees (a `factory_*` tool or a `br`/`bd` command in bash that is not a read),
when the agent stops, and at session start unless the project synced in the last 15 minutes. A sync:

1. With `export.auto` on (the project keeps a JSONL export such as `.beads/issues.jsonl` in git), runs
   `bd export -o <export.path>` first: bd's own export waits out `export.interval` (60 seconds by default) between
   writes, so the file could otherwise miss the latest ones. With it off, no JSONL is written.
2. Commits the changed git-tracked files under `.beads/` (`chore(beads): sync .beads`) with a pathspec commit: other
   staged work stays staged, and your git hooks run. It skips a detached HEAD, a merge, rebase, cherry-pick or revert in
   progress, and conflicted `.beads/` files. Ignored files are never added.

The sync never pushes: the commit waits for your next `git push`, and `/factory status` says when one is waiting.
Publishing the Dolt database (`bd dolt push`) is yours to run too, as the
[Beads sync docs](https://github.com/gastownhall/beads/blob/main/docs/core-concepts/sync-concepts.md) describe.

A Beads dir outside a git repository has nothing to commit to and is skipped. One omp process syncs a project at a
time; the others try again a little later. If omp quits in the middle of a sync, the next session start takes over its
lock and syncs again. Subagents never sync. A failure shows as `sync failed` in the status line and in
`/factory status`; with `debug` on it also pops up once. `/factory config sync false` turns it off.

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
| Status shows `run /factory setup for beads software-factory`. | `br` (or `bd`) is not on `PATH`, or the project has no `.beads/`. Run `/factory setup`; it shows how to install Beads and runs `br init` (or `bd init`). |
| Status shows `factory: br error` in a project that already used `bd`. | Its `.beads/` is a Dolt database. Run `/factory config tracker bd`. |
| Status shows `factory: br error` (or `bd error`). | The tracker is failing or hanging. Run `/factory status` to see the last error, or `/factory debug on` to have it pop up. Enforcement is paused meanwhile. |
| Nothing happens after install. | Fully restart omp. |
| Edit blocked in `strict`. | Claim a bead (`br update <id> --claim` or `factory_claim`), or press `alt+shift+s` to change level. |
| The shortcut moves the cursor a word instead of cycling the level. | An older config still sets `"shortcut": "alt+shift+f"`. Without the kitty keyboard protocol or modifyOtherKeys (for example in tmux), the terminal sends `ESC F`, which omp reads as `alt+right`. Remove the key or set `alt+shift+s`. |
| On macOS, the shortcut does nothing or types a character like `Í`. | The terminal treats Option as a key for typing accented letters, so `alt+shift+s` never reaches omp. Make Option send Alt: in kitty, add `macos_option_as_alt left` to `kitty.conf` and restart kitty; in Ghostty, `macos-option-as-alt = left`; in iTerm2, set Profiles > Keys > Left Option key to `Esc+`; in Terminal.app, tick Settings > Profiles > Keyboard > Use Option as Meta key. tmux passes Alt through as it is. omp's own Alt shortcuts need the same setting. Or pick a chord without Alt: `/factory config shortcut <chord>`, then restart omp. |
| Shortcut warning at startup. | The chord is taken. Run `/factory config shortcut <chord>` (or `""` to turn it off), then restart omp. |
| Agent is asked to close beads when stopping. | That is the stop gate. Run `/factory config stopGate false` to turn it off. |

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Limits

**Per-bead enforcement for subagents is prompt-level.** omp does not expose the assignment text to
`before_subagent_spawn`.

**A subagent passes the gate when any main session in the same process holds a claim on the same project.**

**A claim whose bead id cannot be read from the command output is adopted late.** For example with
`bd ready --claim | jq ...`, the session adopts whichever beads became in progress by the next refresh.

**Claim leases are not renewed.** A long-held claim may show as expired in the tracker.

**`gateBash` uses a conservative allowlist of read-only commands.** Anything unrecognized counts as mutating.

**The stop gate asks at most twice per prompt and never hard-blocks.**

**Bead state can lag changes made elsewhere.** It is refreshed after each observed `br` or `bd` command and every 60 seconds;
changes made in another terminal can take up to a minute to appear.

**The control panel, tool cards, transcript cards and the themed widget need the interactive TUI.** RPC and ACP clients
get text and plain lines.

**The tool cards have not been checked in Tern.** They were checked in omp's TUI (tracked as bead
`omp-software-factory-cc2`).

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Development

```bash
cd plugins/omp-software-factory
bun install          # install dev dependencies
bun test             # unit tests, plus integration tests when br or bd is installed
bun run typecheck    # tsc --noEmit
bun run screenshots  # regenerate docs/images/*.svg
```

```text
src/
  index.ts      entry point: wires the modules together, registers the shortcut
  hooks.ts      event handlers; every handler is wrapped so a failure degrades to no-op
  gate.ts       pure tool_call classification and decisions; no I/O, no host imports
  state.ts      session state, claim reconciliation and the runtime container
  bd.ts         br/bd adapter: injected exec, --json, short timeout, never throws
  config.ts     layered config: defaults <- global <- project, plain JSON, atomic writes
  protocol.ts   prompt text builders; pure, short and stable so they cache well
  ui.ts         what the status line, widget, tool cards, transcript cards and /factory messages say; pure and host-free
  panel.ts      the control panel without the terminal: what each view shows, which keys act where, cursor moves,
                scrolling and fitting the height, the line editor; pure and host-free
  render.tsx    the terminal surfaces (widget, control panel, tool cards, transcript cards): pi-tui nodes over ui.ts and panel.ts
  command.ts    /factory command: panel actions, setup, argument forms everywhere
  cli.ts        the /factory grammar: parsing, help, completion, "did you mean"; pure
  tools.ts      the factory_* tools, thin wrappers over the tracker adapter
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

Built on [beads_rust](https://github.com/Dicklesworthstone/beads_rust) by Jeffrey Emanuel, [Beads](https://github.com/gastownhall/beads) by gastownhall and [Oh My Pi](https://github.com/can1357/oh-my-pi).
Licensed under [MIT](../../LICENSE).

<p align="center">
  <a href="https://github.com/mort-sh"><img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Set/0.25x/mort-divider-horizontal-thin@0.25x.png" alt="m0rt.sh" width="150"></a>
</p>
