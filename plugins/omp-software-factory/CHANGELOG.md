# Changelog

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
