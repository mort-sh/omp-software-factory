<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/logos/SOLID/SOLID_MORT_2.png" alt="Mort sigil" width="140">
</p>

<h1 align="center">software factory for omp</h1>

<p align="center">
  Makes <a href="https://github.com/Dicklesworthstone/beads_rust">Beads</a> (<code>br</code>, or <code>bd</code>) the backbone of every
  <a href="https://omp.sh">omp</a> session: claim before you edit, close when done.
</p>

<p align="center">
  <img src="docs/images/hero.svg" alt="omp with a Factory Claim card for acme-9k2, the prompt box, and below it the software factory widget: a rounded box titled &quot;software factory · strict · 1 claimed · 4 ready · 1 blocked&quot; listing the claimed bead, three ready beads and &quot;… 1 more ready&quot;" width="809">
</p>

An omp extension that pulls work from a Beads dependency graph, requires a claim before files are touched, asks for a
close or handoff when the agent stops, and carries that state through compaction, `/branch` and resume. It does not
replace `br` or `bd`, keeps no task list of its own, and never bricks a session. In a workspace with no `.beads/` it draws nothing
until you run `/factory`, which sets Beads up; until `br` is installed and the project has a `.beads/` database it shows one
hint to run `/factory setup` and enforces nothing; if `br` errors or hangs, it shows one notice and stops enforcing.

| Piece | What it does |
|---|---|
| **Protocol injection** | Adds a short work protocol and the live ready queue to the agent's context, so it picks up beads without being told to. |
| **Claim gate** | Tracks which beads this session has claimed, whether the agent used `br` or `bd` in bash or the `factory_*` tools. In `strict`, blocks file edits until the session holds a claimed bead; the block message names the exact next step. |
| **Stop gate** | Asks the agent to close or hand off its beads before it stops. |
| **Status line** | Shows problems under the prompt (`no claim` in `strict`, setup required, `br error`, `sync failed`), each with a glyph from omp's symbol preset; without the TUI widget it also shows the level, claimed beads and the ready count. |
| **Widget** | On by default (`"widget": false` hides it): a rounded box, the last block below the prompt, with this session's claimed beads and the top three ready beads. It survives `/new` and `/resume`. |
| **`/factory`** | One place to manage the extension: level, settings, presets and scripts in one control panel, and guided Beads setup (`/factory setup`). |
| **`factory_*` tools** | Let the agent claim, close, discover and plan beads, and read the queue. The tools draw their own cards in the transcript. |

> [!NOTE]
> Details, settings and limits are in the [full documentation](plugins/omp-software-factory/README.md).

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Install

```bash
omp plugin marketplace add mort-sh/omp-software-factory
omp plugin install omp-software-factory@omp-software-factory
```

> [!NOTE]
> Fully restart omp after install. `/reload-plugins` does not initialize a newly installed extension module.

Then run `/factory status`.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Documentation

- [plugins/omp-software-factory/README.md](plugins/omp-software-factory/README.md): requirements, levels, commands,
  tools, settings, subagents, troubleshooting and limits.
- [docs/VERIFIED.md](docs/VERIFIED.md): what was verified against omp and bd before building.
- [docs/AUDIT.md](docs/AUDIT.md): the omp integration and TUI audit.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Attribution

Built on [beads_rust](https://github.com/Dicklesworthstone/beads_rust) by Jeffrey Emanuel, [Beads](https://github.com/gastownhall/beads) by gastownhall and [Oh My Pi](https://github.com/can1357/oh-my-pi).
Licensed under [MIT](LICENSE).

<p align="center">
  <a href="https://github.com/mort-sh"><img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Set/0.25x/mort-divider-horizontal-thin@0.25x.png" alt="m0rt.sh" width="150"></a>
</p>
