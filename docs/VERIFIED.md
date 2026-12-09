# Verified facts (Phase 0)

Checked on 2026-12-09 against **omp 19.4.9** (`@oh-my-pi/pi-coding-agent` source and types) and **bd 1.3.4** (Homebrew). Paths below are inside `@oh-my-pi/pi-coding-agent/src`.

## 1. `before_agent_start` return shape

`BeforeAgentStartEventResult` (`extensibility/extensions/types.ts`):

```ts
{ message?: CustomMessagePayload; systemPrompt?: string[] }
```

- `message` appends one custom message. `CustomMessagePayload` is a string or `{ customType, content, display, details, ... }`.
- `systemPrompt` is a full replacement (`string[]`), chained across extensions.
- The event carries `reason: "prompt" | "revive"`.

**Design:** we return `message` only, with `display: false` and `details.protocol` set to the level, and never touch `systemPrompt`. Only one message can be returned per handler, so the static protocol and the state block are joined into one.

## 2. UI signatures

- `select(title, options: (string | { label, description? })[], dialogOptions?) => Promise<string | undefined>`: returns the **label**, not an index. `undefined` on cancel.
- `setStatus(key: string, text: string | undefined): void`
- `setWidget(key: string, content: readonly string[] | factory | undefined, options?: { placement?: "aboveEditor" | "belowEditor" }): void`
- `confirm(title, message) => Promise<boolean>`, `notify(message, type?)`.

## 3. File-mutating tools and their path keys

Built-in names come from `tools/builtin-names.ts`. Event input is normalized by `extensibility/tool-event-input.ts`.

| Tool | Target key in `event.input` |
| --- | --- |
| `write` | `path` (may arrive as `[path#TAG]`; unwrapped) |
| `edit` | `path` and/or `paths` (derived from hashline headers by the host); in patch mode the targets are `*** Add/Update/Delete File:` headers inside `input` |
| `ast_edit` | `paths` (files, directories or globs) |
| `apply_patch` | Not a separate built-in. It is the `edit` tool's patch mode; we still match the name and parse patch headers |

**Design changes:** a mutating call whose targets cannot be read is gated (treated as unknown targets). Targets outside the project directory are not gated. The hashline unwrap is reimplemented locally (same regex as `unwrapHashlineHeaderPath`) so the gate has no host imports and stays unit-testable.

`toolCommandCallName` only recognizes omp *tool commands*, so it returns `undefined` for `bd`. We tokenize the bash command ourselves to find `bd` invocations.

## 4. `before_subagent_spawn` payload

`{ agent, invocationKind, modelRole?, patterns, spawnKey?, parentToolCallId?, itemIndex? }`. **No assignment text.** Per-bead subagent enforcement is therefore prompt-level only; v1 attaches a `note`.

## 5. Agent directory

`getAgentDir()` is exported from the package root (re-exported from `@oh-my-pi/pi-utils`) and honors profiles. We call it through the injected `pi.pi.getAgentDir()` so the extension has no runtime import of the host, and fall back to `PI_CODING_AGENT_DIR`, then `~/.omp/agent`.

## 6. `marketplace.json` schema

From `docs/marketplace.md`: required `name`, `owner.name`, `plugins[]`. Each plugin needs `name` and `source`; `version`, `description`, `category`, `license`, `keywords` are optional. `metadata.pluginRoot` is where bare-name sources resolve; a source starting with `./` resolves from the repo root. Install version resolution tries the catalog `version` first, then `package.json`. Install id is `<plugin>@<catalog name>`.

## 7. `bd` details

- **`bd ready --json`**: array of `{ id, title, status, priority, issue_type, owner, created_at, dependency_count, dependent_count, ... }`. Empty queue is `[]`. Warnings go to stderr.
- **`bd list --status in_progress --json`**: same shape plus `assignee`, `started_at`, `lease_expires_at`.
- **`bd show <id> --json`**: array with one bead (adds `revision`, `dependencies[]`).
- **`bd blocked --json`**: array with `blocked_by[]`.
- **`bd create ... --json`**: a single object (not an array).
- **`bd update <id> --claim --json`**: array with the claimed bead. Idempotent for the same actor. If another actor holds it: exit 1 and `{"error": "...", "failed": [{ "id", "error": "... already claimed by <actor>" }]}`.
- **`bd ready --claim --json`**: array with the claimed bead, or `[]` when nothing is ready.
- **Actor**: `--actor <name>` or `$BEADS_ACTOR`; default is git `user.name`, then `$USER`. The extension does not set it.
- **`discovered-from`** at create time: `bd create "T" --deps discovered-from:<id>`.
- **Close reason**: `bd close <id> --reason "..."` (`-r`). Not positional.
- **Release a claim**: `bd update <id> --status open --assignee ""`.
- **IDs** use the project prefix (`smoke-1wm`), with hierarchical children (`smoke-1wm.1`), not always `bd-`.
- **Init**: `bd init --skip-agents --quiet --non-interactive [--stealth]`. `BEADS_DIR` selects the database directory.
- **Leases**: a claim carries a 5 minute `lease_expires_at` and `heartbeat_at`. v1 does not manage leases.

## 8. Other host facts that shaped the code

- `tool_call` handlers are fail-closed: ours is synchronous, reads only cached state and returns `undefined` on any error.
- `session_stop` result: `{ continue?, additionalContext?, decision?: "block", reason? }`. We use only the advisory form.
- `session.compacting` result: `{ context?: string[], prompt?, preserveData? }`.
- Custom entries appear in `getBranch()` as `{ type: "custom", customType, data }`; custom messages as `{ type: "custom_message", customType, details }`.
- `alt+f` (the planned default shortcut) is bound to word-forward in the editor. The default is `alt+shift+f` instead.
- `omp -p` waits on stdin when it is a pipe; scripts should pass `< /dev/null`.

## Tested versions

| Component | Version |
| --- | --- |
| omp | 19.4.9 |
| bd | 1.3.4 |
| bun (tests) | 1.3.14 |
