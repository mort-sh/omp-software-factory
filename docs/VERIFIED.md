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

Rechecked in source for the TUI pass:

- The parser (`extensibility/plugins/marketplace/fetcher.ts:124`, `parseMarketplaceCatalog`) asserts only `name`, `owner.name`, `plugins[]` and each entry's `name`/`source`, then keeps extra fields (`:221`). `$schema` is therefore ignored, and the value we ship (`https://anthropic.com/claude-code/marketplace.schema.json`) is the one omp's own `docs/marketplace.md` uses in its example catalog. Kept as is.
- The catalog is read from `.omp-plugin/marketplace.json`, then `.claude-plugin/marketplace.json` (`fetcher.ts:231`).
- The extension entry comes from `package.json` `omp` (or legacy `pi`) `extensions` (`extensibility/plugins/loader.ts:207`; `PluginManifest.extensions` in `extensibility/plugins/types.ts:40`).
- A marketplace install runs `bun install --production --ignore-scripts` only when `package.json` declares `dependencies` (`extensibility/plugins/marketplace/cache.ts:63`, `:77`). `peerDependencies` are never installed, so declaring the host packages there costs nothing; at load time every `@oh-my-pi/*` import is remapped to the copy inside omp (`extensibility/plugins/legacy-pi-compat.ts:880`, `PI_PACKAGE_NAMES`).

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
- **Default shortcut.** `alt+f` (the first plan) is word-forward in the editor (`config/keybindings/tui-keybindings.ts:26`). Its replacement, `alt+shift+f`, turned out to be unreachable in many terminals, so the default is now `alt+shift+s`. Evidence, checked on 2026-12-09:
  - Shortcuts are matched by exact key-event id. `registerShortcut` stores the chord; `canonicalKeyId` orders modifiers `ctrl+alt+shift+super` (`config/keybindings/key-id.ts:165`); the editor binds each id once (`modes/controllers/input-controller.ts:3947`) and looks up `key.id` after the app's own action chords (`input-controller.ts:850`, `:868`). `getShortcutConflict` (`extensibility/extensions/runner.ts:1618`) reports nothing for `alt+shift+f` or `alt+shift+s`: neither is reserved or in the default keymap.
  - How the key arrives decides everything. omp probes the kitty keyboard protocol with `CSI ? u` (`pi-tui/driver/process/terminal-input.ts:460`), turns it on when the terminal answers (`:1061`), and otherwise asks for xterm modifyOtherKeys level 2 (`CSI > 4;2 m`, `:1083`). Kitty (`CSI 102;4u`, `CSI 70;4u`) and modifyOtherKeys (`CSI 27;4;70~`) both decode to `alt+shift+f`. A terminal that speaks neither sends Alt+Shift+F as `ESC F`, and without the kitty protocol pi-tui decodes `ESC F` as `alt+right` and `ESC B` as `alt+left`, the legacy word-motion aliases (`pi-tui/driver/input/keys.ts:114-115`). Every other `ESC <uppercase letter>` decodes to `alt+shift+<letter>`.
  - Reproduced with omp 19.4.10 in tmux 3.5a (120×40, `omp --no-extensions -e src/index.ts`, scratch bd project). With `alt+shift+f` bound: `send-keys M-F` and the literal `ESC F` left the level unchanged, with tmux `extended-keys` off (the default) and on; `CSI 70;4u`, `CSI 102;4u` and `CSI 27;4;70~` each cycled it. With `alt+shift+s`: `send-keys M-S`, `ESC S`, `CSI 115;4u` and `CSI 27;4;83~` each cycled it. `test/config.test.ts` checks that the default decodes to itself from the legacy, CSI-u and modifyOtherKeys bytes and that omp's default keymap does not bind it.
- `omp -p` waits on stdin when it is a pipe; scripts should pass `< /dev/null`.
- Command handlers run without the 30 s handler budget: `session/agent-session.ts:11261` awaits `command.handler(args, ctx)` directly, so `/factory status` may await an overlay for as long as it is open.
- Managed timers (`ctx.setInterval`) are cleared only when the session is torn down (`extensibility/extensions/runner.ts:561`, `:571`), not on `/new` or `/resume`. We reset our "interval started" flag on `session_shutdown`.

## 9. TUI surfaces in 19.4.9

omp 19 replaced the component API of `@oh-my-pi/pi-tui` with a reactive node tree. Paths starting with `pi-tui/` are inside `@oh-my-pi/pi-tui/src`; the rest are inside `@oh-my-pi/pi-coding-agent/src`.

- **What renderers return.** `ExtensionRender = JSXNode | ExtensionRows` (`extensibility/extensions/render-types.ts:33`). Nodes are lowercase JSX tags (TSP kinds such as `col`, `rule`, `text`, `kv`, `card`) from a `.tsx` file with `/** @jsxImportSource @oh-my-pi/pi-tui */`; `ExtensionRows` (`render-types.ts:18`) is the `{ render(width) }` escape hatch. Importing the old component API throws `PiTuiImportError` (`extensibility/plugins/legacy-pi-compat.ts:907`).
- **Theme.** `ExtensionTheme extends Theme` (`render-types.ts:39`); `Theme` has `fg`, `bg`, `style(tokens, text)` and `symbols: SymbolSet` (`pi-tui/theme/contract.ts:73`, `:88`). Glyphs come from `theme.symbols.symbol("status.success")`; there is no `theme.status.*` or `theme.sep.*`. The active theme is the signal `currentTheme()` (`pi-tui/theme/runtime.ts:22`), so reading it inside a node accessor repaints on a theme or symbol-preset switch. Span tokens (`accent`, `muted`, `dim`, `success`, `warning`, `error`, `strong`, `path`, `toolTitle`, ...) are resolved against the live theme at paint time.
- **Glyph forms.** With conservative emoji support, emoji-capable one-cell slots take a text fallback: unicode `status.success` is `✓`, not the `✔` in the preset table (`pi-tui/theme/symbols.ts:24`, `:36`). Tests therefore read glyphs from a `ThemeSymbols` instead of hard-coding them.
- **Width.** `text` nodes with `wrap="none" truncate="end"` are cut to the width with `…` by the terminal painter; `kv` wraps long values onto continuation rows. Width helpers are `visibleWidth` and `truncate` in `pi-tui/text/width.ts:92`, `:202` (no `truncateToWidth`).
- **Widgets.** `setWidget(key, content: readonly string[] | ExtensionUiFactory | undefined, options)` (`extensibility/extensions/types.ts:514`, `ExtensionWidgetContent` at `render-types.ts:67`). A factory receives `(ui: ExtensionUiHost, theme)` (`render-types.ts:48`, `:64`); the host wraps it once per `setWidget` call (`modes/controllers/extension-ui-controller.ts:501`). `/new` and `/resume` call `clearHookWidgets()` (`extension-ui-controller.ts:432`, `:470`, `:1729`) and the session then emits `session_switch` (`session/agent-session.ts:14148`). We install the widget once, feed it through a signal, and install it again on `session_start` and `session_switch`.
- **Status text.** `setStatus` (`types.ts:505`) stores plain strings (`modes/interactive/status-line.ts:425`). Whether their colors survive depends on where omp draws them: the standalone status line keeps foreground SGR in its per-status rows (`ui/status/status-line.tsx:300-307`, `term.ansi` from `sanitizeHookStatusText`) and in its optional `status` segment (`ui/styles/status/status-line.ts:132`); the composer-attached layout strips them (`ui/status/composer-facts.tsx:188`, `:390`, `sanitizeStatusText` at `modes/view-model/chrome/shared.ts:8`, which calls `Bun.stripANSI` in `pi-utils/src/sanitize-text.ts:37`), and so does Tern (`ui/status/segments.ts:177`). The row painter writes the text as is (`ui/styles/status/status-line.ts:243-247`). We send plain text and carry meaning in words and theme glyphs, which read the same in every layout.
- **Overlays.** `custom(factory, { overlay: true })` (`types.ts:530`) mounts the factory's root node with keyboard focus; keys reach its `onKey` as `KeyEvent` ids (`escape`, `enter`, `q`). In a plain terminal the overlay has no frame and sits at the bottom, full width (`modes/controllers/extension-ui-blocks.tsx:13`), so the view draws its own `card`. RPC and ACP do not support `custom`; `ctx.mode` is `"tui" | "rpc" | "json" | "print"` and is the right gate for terminal-only UI.
- **Dialogs.** `ExtensionUIDialogOptions.initialIndex` sets the initial cursor of `select` (`types.ts:268`).
- **Tool cards.** `renderCall(args, options, theme)` / `renderResult(result, options, theme, args)` return an `ExtensionRender` (`types.ts:1329`, `:1336`); `execute` is `(toolCallId, params, signal, onUpdate, ctx)` (`types.ts:1309`). The wrapper forwards both hooks (`extensibility/extensions/wrapper.ts:102`, `:108`) but not `mergeCallAndResult`, so the call row is drawn above the result (`ui/tools/legacy.ts:112`). In a plain terminal both are painted inside one padded, status-tinted box (`ui/styles/tools/legacy.ts:17`); Tern draws node bodies natively and ignores rows objects. The expand key is the `app.tools.expand` binding (`config/keybindings/app-keybindings.ts:140`); `getKeybindings` and `formatKeyHint` are root exports (`index.ts:21`).
- **Testing.** `createTestTerminal` (`pi-tui/testing/terminal.ts:169`) paints a node on the real terminal backend at a chosen width; `test/render.test.ts` uses it at 120, 80, 40 and 20 columns.
- **README pictures.** `scripts/screenshots.ts` paints the same nodes with `createTestTerminal` and reads the painted rows back as cells with `cellRow` (`pi-tui/testing/cells.ts:213`: grapheme, `#rrggbb` or palette colors, attributes; a wide glyph's second cell is `""`). It is deterministic because built-in themes never read the user's files (`loadThemeJsonSync` returns built-ins first, `pi-tui/theme/loader.ts`), the keymap outside omp is the in-memory default (`config/keybindings/keybindings.ts:210`), and the key-hint platform can be pinned (`setKeyHintPlatform`, `pi-tui/theme/keys.ts:56`). The tool-card box it adds by hand copies omp's: a blank row above and below, one column of padding, the `toolSuccessBg` / `toolErrorBg` tint (`ui/styles/tools/default.ts:32-45`, `ui/styles/tools/legacy.ts:17-26`).

## 10. Where the omp-tui skills (written for 18.12.2) disagree with 19.4.9

| Skill says | 19.4.9 |
| --- | --- |
| Widgets and custom views are `Component` classes from `@oh-my-pi/pi-tui` (`Text`, `Box`, `SelectList`, `truncateToWidth`) | That API is gone; return nodes or a rows object (section 9) |
| Glyphs via `theme.status.*`, `theme.sep.*`, `theme.boxSharp.*` | `theme.symbols.symbol(key)`, `theme.symbols.box` / `.sharp` |
| `setStatus` keeps 7-bit SGR colors | Only in the standalone status line; the composer-attached layout and Tern strip them |
| `overlayOptions` (anchor, width, maxHeight, margin) | Removed; `{ overlay, fullscreen, mouse, onHandle, signal }` only (`types.ts:313-324`) |
| `tui.requestRender()` to repaint a widget | Nodes repaint from signals; `ui.requestRender()` only for rows objects |
| `matchesKey(data, ...)` for keys | `KeyEvent.id` in `onKey` |
| `omp-tui-preview/scripts/preview.ts` renders a component | Fails to load: it imports `@oh-my-pi/pi-tui/src/utils.ts`, which 19.4.9 no longer has |
| `lint-widget.ts` rule TP006: `theme.symbols` does not exist | It is the 19.4.9 glyph API; the two uses carry `omp-lint-ignore TP006` |
| `setFooter` / `setHeader` are no-ops | Still true (`extension-ui-controller.ts:346-347`) |

## Tested versions

| Component | Version |
| --- | --- |
| omp | 19.4.9 (package source and types); 19.4.10 (installed binary, TUI smoke) |
| `@oh-my-pi/pi-tui` | 19.4.9 |
| bd | 1.3.4 |
| bun (tests) | 1.3.14, 1.4.4 |
