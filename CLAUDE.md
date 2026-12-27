# Project Instructions for AI Agents

This file provides instructions and context for AI coding agents working on this project.

<!-- BEGIN BEADS INTEGRATION v:1 profile:minimal hash:1105d646 -->
## Beads Issue Tracker

This project uses **bd (beads)** for issue tracking. Run `bd prime` to see full workflow context and commands.

### Quick Reference

```bash
bd ready              # Find available work
bd show <id>          # View issue details
bd update <id> --claim  # Claim work
bd close <id>         # Complete work
```

### Rules

- Use `bd` for ALL task tracking — do NOT use TodoWrite, TaskCreate, or markdown TODO lists
- Run `bd prime` for detailed command reference and session close protocol
- Use `bd remember` for persistent knowledge — do NOT use MEMORY.md files

**Architecture in one line:** issues live in a local Dolt DB; sync uses `refs/dolt/data` on your git remote; `.beads/issues.jsonl` is a passive export. See https://github.com/gastownhall/beads/blob/main/docs/core-concepts/sync-concepts.md for details and anti-patterns.

## Agent Context Profiles

The managed Beads block is task-tracking guidance, not permission to override repository, user, or orchestrator instructions.

- **Conservative (default)**: Use `bd` for task tracking. Do not run git commits, git pushes, or Dolt remote sync unless explicitly asked. At handoff, report changed files, validation, and suggested next commands.
- **Minimal**: Keep tool instruction files as pointers to `bd prime`; use the same conservative git policy unless active instructions say otherwise.
- **Team-maintainer**: Only when the repository explicitly opts in, agents may close beads, run quality gates, commit, and push as part of session close. A current "do not commit" or "do not push" instruction still wins.

## Session Completion

This protocol applies when ending a Beads implementation workflow. It is subordinate to explicit user, repository, and orchestrator instructions.

1. **File issues for remaining work** - Create beads for anything that needs follow-up
2. **Run quality gates** (if code changed) - Tests, linters, builds
3. **Update issue status** - Close finished work, update in-progress items
4. **Handle git/sync by active profile**:
   ```bash
   # Conservative/minimal/default: report status and proposed commands; wait for approval.
   git status

   # Team-maintainer opt-in only, unless current instructions forbid it:
   git pull --rebase
   git push
   git status
   ```
5. **Hand off** - Summarize changes, validation, issue status, and any blocked sync/commit/push step

**Critical rules:**
- Explicit user or orchestrator instructions override this Beads block.
- Do not commit or push without clear authority from the active profile or the current user request.
- If a required sync or push is blocked, stop and report the exact command and error.
<!-- END BEADS INTEGRATION -->


## Build & Test

```bash
cd plugins/omp-software-factory
bun install
bun run verify      # typecheck + bun test: unit tests, plus integration tests when br or bd is installed
bun run screenshots # regenerate docs/images/*.svg; rerun after changing src/ui.ts, src/panel.ts or src/render.tsx
                    # (test/screenshots.test.ts fails on stale pictures)
```

From the repository root, `make ci` runs every CI job on the last commit, and `git push` runs most of them first
(CONTRIBUTING.md, "Checks"). `bun scripts/release.ts check` runs the release gate alone (the checks in
`.config/release.json`: `bun run verify` and the tests of the shared scripts). `bun scripts/omp-integration.ts`
installs the plugin into a throwaway omp home and drives real omp sessions with it (`.config/omp-integration.json`
says what to check; it needs `br` on PATH); `--docker` does it with the newest omp in a container, as
`make ci` does and as GitHub does before a release.

## GitHub Actions

GitHub Actions minutes are limited, so GitHub runs the heavy checks only for a release. Yours run on this machine.

- Run `make ci` before you push. The pre-push hook (`make setup` turns it on) runs the checks too; never skip it.
- Merge with `make ship PR=<number>`, only when asked to. It checks the pull request here first.
- Never add a workflow that starts on a push, a pull request or a schedule. Add new checks to `make ci`.
- Start a hosted run only to cut a release.

## Commits, pull requests and releases

`CONTRIBUTING.md` holds the conventions shared by the four mort-sh omp extensions: one-line Conventional Commits with
no trailers, squash-merged pull requests with Conventional titles, and a line under `## Unreleased` in
`plugins/omp-software-factory/CHANGELOG.md` for every user-visible change. `scripts/release.ts`, `.github/workflows/ci.yml`
and the `.github` templates are identical in all four repositories.

```bash
bun scripts/release.ts prepare minor --dry-run   # preview: version, files, notes
bun scripts/release.ts prepare minor             # or patch, major, X.Y.Z: opens the release pull request
```

The release pull request moves the `## Unreleased` notes under `## X.Y.Z - <date>` and sets the version in
`plugins/omp-software-factory/package.json` and `.omp-plugin/marketplace.json`. Merging it makes CI tag `vX.Y.Z`, publish
the GitHub release and start [mort-mart](https://github.com/mort-sh/mort-mart)'s sync, which pins the tag (catalog
`sha` and `version`, the `plugins/omp-software-factory` submodule, README row and pictures; it also runs daily). Never
tag, bump the version or move mort-mart's pin by hand.

## Architecture Overview

An Oh My Pi plugin marketplace with one extension, `plugins/omp-software-factory`, that makes Beads (`br` from beads_rust by default, or `bd`) the backbone
of omp sessions: it injects a work protocol, gates file edits on a claimed bead, asks for a close or handoff at stop, and
exposes `/factory` and the `factory_*` tools. `src/index.ts` only wires modules together.

```text
src/
  index.ts      entry point
  hooks.ts      event handlers
  gate.ts       pure tool_call classification and decisions
  state.ts      session state and claim reconciliation
  bd.ts         br/bd adapter (injected exec, --json, never throws)
  config.ts     layered JSON config (defaults <- global <- project)
  protocol.ts   prompt text builders
  ui.ts         what the status line, widget, tool cards, transcript cards and /factory messages say (pure)
  panel.ts      the control panel without the terminal: views, keys per context, scrolling, fitting, line editor (pure)
  render.tsx    terminal surfaces (widget, control panel, tool cards, transcript cards): pi-tui nodes over ui.ts and panel.ts
  command.ts    /factory command (panel actions, setup flow, argument forms)
  cli.ts        /factory grammar: parsing, help, completion, "did you mean" (pure)
  tools.ts      factory_* tools
```

## Conventions & Patterns

- Tabs for indentation; TypeScript with `.ts` import specifiers.
- Pure modules (`gate.ts`, `protocol.ts`, `ui.ts`, `cli.ts`, `panel.ts`) do no I/O and import nothing from the host at runtime; `render.tsx` is the only module that imports pi-tui at runtime.
- Every hook is wrapped so a failure degrades to a no-op; the extension must never brick a session.
- `br` and `bd` are reached only through the adapter in `bd.ts`, which never throws and uses short timeouts.
