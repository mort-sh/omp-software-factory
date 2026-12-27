# Changelog

## Unreleased

- **Breaking:** the factory now drives `br` (beads_rust) instead of `bd`. To keep using `bd`, run `/factory config tracker bd` (add `--global` for every project). In a project whose `.beads/` belongs to `bd`, the factory changes nothing and tells you to switch.
- New setting `tracker` (`br` or `bd`, default `br`). The work protocol, block messages, status line, control panel and `/factory setup` (including install options) follow it.

## 0.8.1 - 2026-12-20

- With the level `off` the factory now draws nothing: the gray `factory: off` line above the prompt is gone. Pick a level with `/factory` to bring the status line and widget back.

## 0.8.0 - 2026-12-17

- The factory draws nothing in a workspace without `.beads/` (here, above it, or at `BEADS_DIR`): no status line and no widget. Run `/factory` there to set Beads up, and the status line and widget appear. A workspace that already uses Beads shows them as before, even when `bd` is not installed yet.
- New settings `widgetReadyLimit` (default 3) and `expandShortcut` (default `alt+shift+r`): the first sets how many ready beads the widget lists before `… N more ready`, and the key shows every ready bead, then folds them again.

## 0.7.0 - 2026-12-17

- The mort-sh catalog is now called mort-mart: install with `omp plugin install omp-software-factory@mort-mart` after `omp plugin marketplace add mort-sh/mort-mart`.
- The factory is now off by default. Running `/factory` before a level is chosen opens setup at the level step, with `nudge` first, and the choice is saved to the project. `bd` is no longer installed on its own: a Beads project without `bd` gets one notice pointing to `/factory setup`, where each installer shows the global command it runs and runs only after you confirm it.
- The automatic Beads sync no longer pushes anything. It still commits `.beads/` changes, but it no longer runs `bd dolt push` or `bd dolt pull`, adds a Dolt remote, or runs `git push`. The commit waits for your own `git push`, and `/factory status` shows when one is waiting.
- Installing bd now finds Go: the factory checked for it with `go --version`, which Go rejects, so the Go installer was never offered or used.

## 0.6.3 - 2026-12-14

- In a project without Beads the factory now shows one small hint, `run /factory setup for beads software-factory`, in the status line. The widget box and the "Beads is not set up" warning at session start are gone.

## 0.6.2 - 2026-12-14

- A project that keeps bd's JSONL export in git (`export.auto`) now gets every write in the sync commit: bd's own export waits 60 seconds between writes, so the commit could miss the latest beads. The sync now runs `bd export` first.
- If omp quits in the middle of a Beads sync, the next session no longer waits five minutes for the lock and skips syncing in the meantime. It takes the lock over and syncs again.

## 0.6.1 - 2026-12-14

- A blank row now separates the widget's box from the widget above it (omp-worktrunk-extension's worktree list).

## 0.6.0 - 2026-12-14

- Beads data now syncs on its own: the main session runs `bd dolt push` (adding the Dolt remote from git `origin` when there is none, and pulling once when the remote moved on), commits changed tracked `.beads/` files as `chore(beads): sync .beads`, and pushes that commit when it is all the branch has to push. The new `sync` setting (on by default) turns it off; `/factory status` shows the last sync.
- The widget is now a rounded box like omp's own cards and stays the last block below the prompt, under widgets other extensions put there in the same session even when they never announce themselves (a status line drawn as a widget, omp-worktrunk-extension). In the TUI the factory's status row under the prompt now shows only problems (`no claim` in `strict`, `setup required`, `bd error`, the new `sync failed`), since the widget already shows the level, claims and queue.
- `bd` problems (`bd is not responding …; enforcement is paused`, a failed `bd bootstrap`, a failed `bd` install) no longer pop up as warnings; the status line's `factory: bd error` (or `setup required`) carries them. `/factory debug [on|off] [--global]`, or the new `debug` setting, brings the pop-ups back.

## 0.5.0 - 2026-12-14

- The widget below the editor is now on by default, and the `default` preset turns it on. Set `"widget": false` to hide it.
- The factory now gives `bd` up to 15 seconds per command by default (instead of 5), so integration runs on newer omp builds are less likely to report `bd timed out` during startup checks.

## 0.4.3 - 2026-12-12

- The factory repository no longer ships Claude, Codex, or Cursor setup files. Beads setup keeps agent skills in `.agents/` and does not generate editor-specific folders.

## 0.4.2 - 2026-12-12

- The widget now stays the last one below the prompt when omp-worktrunk-extension's widget is shown there too, including after re-enabling the factory extension. Its rows sit one cell in so the two widgets line up.

## 0.4.1 - 2026-12-12

- A project with a `.beads/` directory no longer shows `bd not responding · Error: no beads database found`. The missing database is now set up with `bd bootstrap` whenever the factory notices it (session start, the minute refresh, a bd command, `/factory status`), not only at session start and not only once. Sessions that notice it together share one bootstrap, a failed bootstrap is retried a minute later, and its reason is shown instead of bd's message.

## 0.4.0 - 2026-12-11

- In a project with a `.beads/` directory, bd needs no setup by hand. If bd is not installed, the factory installs it in the background (Homebrew, then npm, then Go), shows `factory: installing bd…` meanwhile and says when it is done; if every installer fails it names why and the command to run.
- bd installed outside omp's PATH (omp started from a GUI, or bd just installed) is found in the usual install directories: `~/.local/bin`, `~/go/bin`, Go and npm global bins, `/opt/homebrew/bin`, `/usr/local/bin` and linuxbrew.
- A checked-in `.beads/` whose database is missing (a fresh clone, a new machine) is restored with `bd bootstrap` instead of `bd is not responding … enforcement is paused`. When that creates a fresh database, the `issue-prefix` from `.beads/config.yaml` is applied, so issue ids keep the project's prefix.

## 0.3.0 - 2026-12-10

- `/factory` alone opens a control panel over the session (interactive TUI) with five tabs: Overview (level and the layer it comes from, bd health, claims, queue, preset, scripts, settings files), Settings, Presets, Scripts and Help. It stays open after each change and confirms it in one row. `/factory status`, `/factory config`, `/factory preset` and `/factory script` open the matching tab; with arguments they work as commands, as they do in every other mode.
- The panel is keyboard-first and safe: `⏎` edits, applies or runs; `␣` only toggles a true/false or cycles a choice; `l` switches between writing the project and the global file; `u` unsets; removing a glob, script or preset, and an unset that changes the value in effect, ask `y`/`n` first. A letter acts only where the hint row shows it, and text typed into the panel by mistake changes nothing. `Esc` and `Ctrl+C` leave an open field, question or list first, then close. The edit field takes `Ctrl+U`, `Ctrl+W`, `Home`/`End`, arrows and `Delete`.
- The panel fits the terminal: the list scrolls around the cursor with `… N more` rows, descriptions give way on a short terminal, the height stays the same across tabs, tabs shrink to short names on a narrow one, and the hint row always shows the keys that work, as omp's keybindings name them.
- Settings per layer: `/factory config <key> [<value>] [--global]` shows or sets one, `/factory config unset <key>` falls back to the next layer, `/factory config add|remove strict.allowPaths <glob>` edits the list one glob at a time. Bad values are refused with what the key accepts; each change is confirmed in one line, with the value in effect when another layer decides it.
- `shortcut` takes only a chord in omp's key grammar (`ctrl`, `alt` or `super` plus a key, or `f1`-`f12`); a chord that something else in omp already holds is saved with a warning naming what holds it.
- Presets: `relaxed`, `default` and `strict`, plus your own saved with `/factory preset save <name>` (global file, every project). A preset sets exactly `level`, `strict.gateBash`, `stopGate` and `widget`; applying one names each changed key with its new value, and the Presets tab previews the changes first.
- Scripts: `/factory script add [--check] [--global] <name> <command…>`, `/factory script remove <name>` and `/factory run <name>`, which runs it from the project directory and shows its verdict, exit status, time and output. Checks are listed to the agent as commands to run before closing a bead. In the panel a run shows a spinner, can be stopped with `x`, and posts its result card if the panel was closed meanwhile.
- `/factory setup` replaces `/factory init`: a guided panel that finds `bd` (with install commands, and an installer it runs only after you pick Install), runs `bd init` (optionally in stealth mode), and lets you pick a level or preset. Cancelling before the database exists creates nothing. `/factory setup --yes [--stealth]` does it without questions.
- A project without `bd` or without a Beads database shows one state everywhere, `factory: setup required · run /factory setup`, replacing `no bd` and `bd not initialized`; enforcement is off until setup. A busy bd workspace right after `bd init` is waited out instead of reported.
- `/factory run`, `/factory help` and `/factory config <key>` show their result in the TUI as a card in the transcript, kept out of the model's context; help cards set commands and descriptions in aligned columns.
- Completion covers every argument and says what each item is (values with their meaning, current and default values, script commands, help topics, flags). A mistyped word gets one error line with "did you mean …" and a pointer to `/factory help <topic>`. Notifications start with `factory:` and stay on one line.
- The widget's header counts claimed beads, claimed beads are bold, and glyphs, ids and priorities line up with every symbol preset. Tool cards are one card per call: a head row with the status glyph, tool, argument and facts, then tree rows.
- The `/factory status` card is gone; the panel's Overview tab replaces it.

## 0.2.0 - 2026-12-10

- The default shortcut that cycles the project level is now `alt+shift+s`. The old default, `alt+shift+f`, never fired in terminals that speak neither the kitty keyboard protocol nor modifyOtherKeys (tmux, for one), where omp reads it as Alt+Right. A `shortcut` set in `software-factory.json` is unaffected.
- Status line: every state pairs a theme glyph with words. bd problems now read `no bd`, `bd not initialized` or `bd error` instead of one `no bd`, and strict mode without a claim shows `no claim`.
- Widget (`"widget": true`): a live, themed block below the editor with a titled rule (level, ready and blocked counts), this session's claimed beads, the top three ready beads with id, priority and title, a `+N more ready` row, and an explicit `no ready beads` row. It follows theme and symbol-preset switches and stays after `/new` and `/resume` (before, it disappeared until the queue changed). RPC clients get it as plain lines.
- `/factory status` opens a status card in the interactive TUI (Esc, Enter or q closes it). Other modes keep the text report.
- The `/factory` level picker opens with the cursor on the current value.
- `factory_status`, `factory_claim`, `factory_close`, `factory_discover` and `factory_plan` draw their own cards in the transcript: bead ids, priorities, titles and state glyphs; long lists collapse to four beads until expanded; failures show the error in the error style.
- `package.json` declares `@oh-my-pi/pi-coding-agent` and `@oh-my-pi/pi-tui` `^19` as peer dependencies.

## 0.1.0 - 2026-12-09

Initial release.

- Three enforcement levels (`off`, `nudge`, `strict`) with global and per-project config.
- `/factory` command with picker, argument forms, `status`, `reset` and `init`.
- Context injection of the work protocol and live bead state.
- Edit gate with `allowPaths`, optional bash gating, and claim tracking across bash and tools.
- Tools: `factory_status`, `factory_claim`, `factory_close`, `factory_discover`, `factory_plan`.
- Advisory stop gate, compaction carry-over, subagent support.
- Degrades to inert when `bd` is missing, uninitialized, failing or hanging.
