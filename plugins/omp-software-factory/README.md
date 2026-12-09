# omp-software-factory

An [Oh My Pi](https://github.com/can1357/oh-my-pi) extension that makes [Beads](https://github.com/gastownhall/beads) (`bd`) the backbone of every session. Work is pulled from a dependency graph, claimed before it is touched, closed when done, and survives compaction and restarts.

## What it does

- Injects a short work protocol and the live ready queue into the agent's context, so it picks up beads without being told to.
- Tracks which beads this session has claimed, whether the agent used `bd` in bash or the `factory_*` tools.
- In `strict`, blocks file edits until the session holds a claimed bead. The block message names the exact next step.
- Asks the agent to close or hand off its beads before it stops.
- Carries bead state through compaction, `/branch`, and resume.
- Shows the level, claimed bead and ready count in the status line.
- Never bricks a session: if `bd` is missing, the project has no `.beads/`, or `bd` errors or hangs, it shows one notice and stops enforcing.

## Requirements

| Component | Tested version |
| --- | --- |
| omp | 19.4.9 |
| bd (Beads) | 1.3.4 |

Install Beads with `brew install beads` or `npm install -g @beads/bd`.

## Install

```bash
omp plugin marketplace add mort-sh/omp-software-factory
omp plugin install omp-software-factory@omp-software-factory
```

Then **fully restart omp**. `/reload-plugins` does not initialize a newly installed extension module.

For local development:

```bash
omp -e ./plugins/omp-software-factory/src/index.ts
# or
omp plugin link ./plugins/omp-software-factory
```

In a project that has no Beads database yet, run `/factory init`.

## The three levels

| Level | Injects protocol and bead state | Reminds on unclaimed edits | Blocks unclaimed edits |
| --- | --- | --- | --- |
| `off` | no | no | no |
| `nudge` (default) | yes | once per turn | no |
| `strict` | yes | n/a | yes |

In `strict`, these still work without a claim: reading and searching, `bd` commands, paths in `strict.allowPaths`, and files outside the project directory.

## Commands

| Command | Effect |
| --- | --- |
| `/factory` | Open the picker: scope, then level |
| `/factory <off\|nudge\|strict>` | Set the level for this project |
| `/factory <level> --global` | Set the global default |
| `/factory reset` | Drop the project override and inherit the global level |
| `/factory status` | Show both layers, the effective level and bd health |
| `/factory init [--stealth] [--yes]` | Run `bd init --skip-agents` here. `--stealth` keeps `.beads/` out of git. `--yes` skips the confirmation (required without a UI) |

The shortcut `alt+shift+f` cycles `off → nudge → strict` for the project. Changes apply immediately; no restart needed.

## Tools the agent gets

| Tool | Does |
| --- | --- |
| `factory_status` | Claimed beads, ready queue, blocked count |
| `factory_claim` | Claim a bead by id, or the top ready bead |
| `factory_close` | Close a claimed bead with a reason; optionally claim the next |
| `factory_discover` | File a new bead linked as discovered-from the current one |
| `factory_plan` | Create an epic with child beads and dependencies |

Subagents do not get extension tools. They use `bd` through bash, and the hooks still observe them.

## Configuration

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
  "shortcut": "alt+shift+f",
  "widget": false
}
```

| Key | Meaning |
| --- | --- |
| `level` | `off`, `nudge` or `strict`. Omit it in the project file to inherit the global level |
| `strict.allowPaths` | Globs (project-relative) that can be edited without a claim. `docs/` and `docs` both cover the whole directory |
| `strict.gateBash` | Also gate bash commands that look mutating |
| `inject.readyLimit` | How many ready beads to show the agent |
| `stopGate` | Ask the agent to close its beads before stopping |
| `shortcut` | Chord that cycles the project level. `""` disables it. Changing it needs a restart |
| `widget` | Show the top 3 ready beads below the editor |

The files must be strict JSON (no comments). A file that fails to parse is ignored with a warning and is never overwritten.

`/factory` only writes the `level` key. Edit the files by hand for the rest; they are re-read at session start and on every `/factory` change.

## Subagents

A subagent may edit when its parent session holds a claim, or after it claims a bead itself. When you delegate, give each subagent exactly one bead id.

Embedded-mode `bd` is single-writer. For heavy parallel fan-out, initialize Beads in server mode: `bd init --server`.

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| Status shows `factory: no bd` | `bd` is not on PATH, the project has no `.beads/`, or `bd` is failing. Run `/factory status` to see which |
| Nothing happens after install | Fully restart omp |
| Edit blocked in `strict` | Claim a bead (`bd update <id> --claim` or `factory_claim`), or press `alt+shift+f` to change level |
| Shortcut warning at startup | The chord is taken. Set `"shortcut"` to another chord, or `""` |
| Agent is asked to close beads when stopping | That is the stop gate. Set `"stopGate": false` to turn it off |

## Limits

- Per-bead enforcement for subagents is prompt-level: omp does not expose the assignment text to `before_subagent_spawn`.
- A subagent passes the gate when any main session in the same process holds a claim on the same project.
- When a claim's bead id cannot be read from the command output (for example `bd ready --claim | jq ...`), the session adopts whichever beads became in progress by the next refresh.
- Claim leases are not renewed. A long-held claim may show as expired in `bd`.
- `gateBash` uses a conservative allowlist of read-only commands; anything unrecognized counts as mutating.
- The stop gate asks at most twice per prompt and never hard-blocks.
- Bead state is refreshed after each observed `bd` command and every 60 seconds; changes made in another terminal can take up to a minute to appear.

## Development

```bash
cd plugins/omp-software-factory
bun install
bun test          # unit tests, plus integration tests when bd is installed
bun run typecheck
```

## License

MIT
