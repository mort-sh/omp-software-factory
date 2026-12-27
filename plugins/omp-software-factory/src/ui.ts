/**
 * What the status line, widget, tool cards and `/factory` output say. Pure and host-free:
 * rows are spans of semantic theme tokens (painted by omp against the live theme), glyphs come
 * from a lookup (the live theme's symbol preset in a UI, none elsewhere), widths come from a
 * measure (the terminal's cell width in a UI), and every row also has a plain-text form for RPC,
 * print mode and notifications.
 */
import { type BdHealth, type Bead, isRecord, needsSetup, type Tracker } from "./bd.ts";
import type { Level, Scope, SettingValue, Source } from "./config.ts";

/** One styled run: `t` is the text, `s` space-separated theme style tokens. Structurally a pi-tui `TspSpan`. */
export interface Span {
	t: string;
	s?: string;
}
export type Row = readonly Span[];

/** Glyph of a theme symbol key (`status.success`), or the theme's `ellipsis`; "" when there is none. */
export type Glyphs = (key: string) => string;
export const noGlyphs: Glyphs = key => (key === "ellipsis" ? "…" : "");

/** Cells a string takes in the terminal. Wide glyphs (`⏳`) take two; the pure default counts code points. */
export type Measure = (text: string) => number;
export const codePoints: Measure = text => [...text].length;

export function plain(row: Row): string {
	let out = "";
	for (const span of row) out += span.t;
	return out;
}

/** Text from user data (bead titles, commands): one line, collapsed whitespace. */
export function oneLine(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

export function sep(glyphs: Glyphs): string {
	return glyphs("sep.dot") || " · ";
}

/** `text` padded with spaces to `width` cells. */
export function padCells(text: string, width: number, measure: Measure): string {
	const gap = width - measure(text);
	return gap > 0 ? text + " ".repeat(gap) : text;
}

/** A path as people read it: relative inside `cwd` (when given), `~/…` under the home directory. */
export function displayPath(file: string, cwd: string, home: string): string {
	if (cwd && file === cwd) return ".";
	if (cwd && file.startsWith(`${cwd}/`)) return file.slice(cwd.length + 1);
	if (home && (file === home || file.startsWith(`${home}/`))) return `~${file.slice(home.length)}`;
	return file;
}

/** `glyph ` in `style`, or nothing when the preset has no glyph for `key`. */
export function mark(glyphs: Glyphs, key: string, style: string): Span[] {
	const glyph = glyphs(key);
	return glyph ? [{ t: glyph, s: style }, { t: " " }] : [];
}

/** The one state for "no bd on PATH" and "no Beads database here", and what fixes it. */
export const SETUP_REQUIRED = "setup required";
export const SETUP_HINT = "run /factory setup";
/** The status line's only content while setup is required: no widget, no notice, just this hint. */
export const SETUP_STATUS = "run /factory setup for beads software-factory";

/** Glyph and style of a status: success, warning, error, info, running, pending, disabled. */
export const TONE_MARK: Readonly<Record<string, readonly [key: string, style: string]>> = {
	success: ["status.success", "success"],
	info: ["status.info", "accent"],
	warning: ["status.warning", "warning"],
	error: ["status.error", "error"],
	running: ["status.running", "warning"],
	pending: ["status.pending", "muted"],
	disabled: ["status.disabled", "dim"],
};

export function toneMark(glyphs: Glyphs, tone: string): Span[] {
	const [key, style] = TONE_MARK[tone] ?? TONE_MARK.info!;
	return mark(glyphs, key, style);
}

/** Tone marks for a column: every glyph padded to the widest of `tones`, so wide glyphs (⏳) keep the column straight. */
export function toneColumn(glyphs: Glyphs, tones: readonly string[], measure: Measure): (tone: string) => Span[] {
	const glyphOf = (tone: string) => glyphs((TONE_MARK[tone] ?? TONE_MARK.info!)[0]);
	const width = Math.max(0, ...tones.map(tone => measure(glyphOf(tone))));
	return tone => {
		const [key, style] = TONE_MARK[tone] ?? TONE_MARK.info!;
		const glyph = glyphs(key);
		return width > 0 ? [{ t: padCells(glyph, width, measure), s: style }, { t: " " }] : [];
	};
}

function claimSummary(claimed: readonly string[]): string {
	return claimed.length <= 2 ? claimed.join(", ") : `${claimed[0]} +${claimed.length - 1}`;
}

// ---------------------------------------------------------------------------
// Status line
// ---------------------------------------------------------------------------

/**
 * omp strips styling from status text, so meaning rides on words and glyphs:
 * level, this session's claims (or, in strict mode, that edits are blocked), ready count;
 * a failed Beads sync (`syncFailed`) once bd itself is healthy.
 */
export function statusText(
	level: Level,
	health: BdHealth,
	claimed: readonly string[],
	readyCount: number,
	glyphs: Glyphs = noGlyphs,
	syncFailed = false,
	tracker: Tracker = "br",
): string {
	const tag = (key: string, text: string) => {
		const glyph = glyphs(key);
		return glyph ? `${glyph} ${text}` : text;
	};
	if (level === "off") return tag("status.disabled", "factory: off");
	if (needsSetup(health)) return SETUP_STATUS;
	if (health === "error") return tag("status.error", `factory: ${tracker} error`);
	if (health === "installing") return tag("status.running", `factory: installing ${tracker}…`);
	if (syncFailed) return tag("status.warning", "factory: sync failed");
	const parts = [tag("status.success", `factory: ${level}`)];
	if (claimed.length > 0) parts.push(tag("status.running", claimSummary(claimed)));
	else if (level === "strict") parts.push(tag("status.warning", "no claim"));
	parts.push(`${readyCount} ready`);
	return parts.join(sep(glyphs));
}

// ---------------------------------------------------------------------------
// Widget
// ---------------------------------------------------------------------------

/** Ready beads the widget lists when the view sets no limit (the `widgetReadyLimit` default). */
export const WIDGET_READY_LIMIT = 3;
/** Widest bead id column; longer ids push their own row only. */
const ID_COLUMN_MAX = 20;

export interface WidgetView {
	level: Level;
	/** This session's claims, with the bead when the snapshot knows it. */
	claimed: readonly { id: string; bead?: Bead }[];
	ready: readonly Bead[];
	blockedCount: number;
	stale: boolean;
	/** Ready beads listed before the rest fold into "N more ready"; {@link WIDGET_READY_LIMIT} when unset. */
	readyLimit?: number;
	/** The user unfolded the list: every ready bead shows. */
	expanded?: boolean;
	/** The chord that folds and unfolds the list, named in the fold row; omitted when none is bound. */
	expandKey?: string;
}

export interface WidgetContent {
	header: Row;
	rows: Row[];
	/** The box's border tone when the data is stale. */
	tone?: "warning";
}

/** One bead row: a fixed-width glyph column, the id column, the priority, the title. */
function beadRow(glyph: Span[], id: string, idWidth: number, bead: Bead | undefined, claimed: boolean, measure: Measure): Span[] {
	const title = bead?.title ? oneLine(bead.title) : "";
	return [
		...glyph,
		{ t: padCells(id, idWidth, measure), s: claimed ? "accent strong" : "accent" },
		{ t: ` ${bead ? `P${bead.priority}` : "  "}`, s: "muted" },
		...(title ? [{ t: ` ${title}`, s: claimed ? "strong" : "text" }] : []),
		...(claimed ? [{ t: " claimed", s: "dim" }] : []),
	];
}

/**
 * Header facts, then this session's claimed beads (running glyph, bold) above the top ready
 * beads (pending glyph), every column aligned whatever width the preset's glyphs take.
 */
export function widgetContent(view: WidgetView, glyphs: Glyphs = noGlyphs, measure: Measure = codePoints): WidgetContent {
	const dot = sep(glyphs);
	const title: Span = { t: "software factory", s: "accent strong" };
	const claimedIds = new Set(view.claimed.map(c => c.id));
	const ready = view.ready.filter(b => !claimedIds.has(b.id));
	const limit = Math.max(0, view.readyLimit ?? WIDGET_READY_LIMIT);
	const shown = view.expanded ? ready : ready.slice(0, limit);
	const facts: string[] = [view.level];
	if (view.claimed.length > 0) facts.push(`${view.claimed.length} claimed`);
	facts.push(`${ready.length} ready`);
	if (view.blockedCount > 0) facts.push(`${view.blockedCount} blocked`);
	const header: Span[] = [title, { t: `${dot}${facts.join(dot)}`, s: "dim" }, ...(view.stale ? [{ t: `${dot}stale`, s: "warning" }] : [])];

	const running = glyphs("status.running");
	const pending = glyphs("status.pending");
	const glyphWidth = Math.max(measure(running), measure(pending));
	const column = (glyph: string, style: string): Span[] => (glyphWidth > 0 ? [{ t: padCells(glyph, glyphWidth, measure), s: style }, { t: " " }] : []);
	const ids = [...view.claimed.map(c => c.id), ...shown.map(b => b.id)];
	const idWidth = Math.min(ID_COLUMN_MAX, Math.max(0, ...ids.map(id => measure(id))));

	const rows: Row[] = [];
	for (const { id, bead } of view.claimed) rows.push(beadRow(column(running, "warning"), id, idWidth, bead, true, measure));
	for (const bead of shown) rows.push(beadRow(column(pending, "muted"), bead.id, idWidth, bead, false, measure));
	const key = view.expandKey;
	if (ready.length > shown.length) {
		rows.push([{ t: `${glyphs("ellipsis") || "…"} ${ready.length - shown.length} more ready${key ? ` (${key} to expand)` : ""}`, s: "dim" }]);
	} else if (view.expanded && key && ready.length > limit) {
		rows.push([{ t: `(${key} to collapse)`, s: "dim" }]);
	}
	if (rows.length === 0) rows.push([...mark(glyphs, "status.info", "muted"), { t: "no ready beads", s: "dim" }]);
	return view.stale ? { header, rows, tone: "warning" } : { header, rows };
}

/** The widget as plain lines (RPC clients draw string widgets only). */
export function widgetLines(view: WidgetView, glyphs: Glyphs = noGlyphs): string[] {
	const { header, rows } = widgetContent(view, glyphs);
	return [plain(header), ...rows.map(plain)];
}

// ---------------------------------------------------------------------------
// /factory status as text (modes without the panel)
// ---------------------------------------------------------------------------

/** What the automatic Beads sync (the `.beads/` commit) last did, for `/factory status`. */
export type SyncSummary =
	| { state: "off"; why: string }
	| { state: "no-git" }
	| { state: "never" }
	| { state: "running" }
	| { state: "ok"; agoMs: number; commitWaiting?: boolean }
	| { state: "failed"; reason: string };

/** `45s` → `just now`, then minutes, hours and days. */
export function agoText(ms: number): string {
	const minutes = Math.floor(ms / 60_000);
	if (minutes < 1) return "just now";
	if (minutes < 60) return `${minutes}m ago`;
	const hours = Math.floor(minutes / 60);
	return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}

export function syncText(sync: SyncSummary): string {
	switch (sync.state) {
		case "off":
			return `off (${sync.why})`;
		case "no-git":
			return "nothing to commit to (not a git repository)";
		case "never":
			return "never synced";
		case "running":
			return "syncing…";
		case "ok":
			return `last synced ${agoText(sync.agoMs)}${sync.commitWaiting ? " · .beads commit waits for your git push" : ""}`;
		case "failed":
			return `failed: ${sync.reason}`;
	}
}

export interface ReportInput {
	level: Level;
	/** Which layer the effective level comes from. */
	source: Source;
	project: { path: string; level?: Level };
	global: { path: string; level?: Level };
	health: BdHealth;
	tracker: Tracker;
	version?: string;
	beadsDir?: string;
	lastError?: string;
	claimed: readonly string[];
	readyCount: number;
	blockedCount: number;
	stale: boolean;
	sync?: SyncSummary;
}

/** Plain-text report for notifications, RPC and print mode. */
export function statusReport(input: ReportInput): string {
	const bd = needsSetup(input.health)
		? `${SETUP_REQUIRED} · ${SETUP_HINT}`
		: `${input.health}${input.version ? ` v${input.version}` : ""}${input.beadsDir ? ` · ${input.beadsDir}` : ""}${input.lastError ? ` · ${input.lastError}` : ""}`;
	const lines = [
		`factory: level ${input.level} (from ${input.source})`,
		`  project  ${input.project.level ?? "inherits global"} · ${input.project.path}`,
		`  global   ${input.global.level ?? "inherits default"} · ${input.global.path}`,
		`  ${input.tracker}       ${bd}`,
	];
	if (input.health === "ready") {
		const claimed = input.claimed.length > 0 ? `claimed ${input.claimed.join(", ")}` : "none claimed";
		lines.push(`  queue    ${claimed} · ${input.readyCount} ready · ${input.blockedCount} blocked${input.stale ? " · stale" : ""}`);
	}
	if (input.sync) lines.push(`  sync     ${syncText(input.sync)}`);
	return lines.join("\n");
}

// ---------------------------------------------------------------------------
// /factory output: cards in the TUI transcript, the same rows as plain text elsewhere
// ---------------------------------------------------------------------------

export function installHint(tracker: Tracker): string {
	return tracker === "br"
		? "Install br with `brew install dicklesworthstone/tap/br` or the script at github.com/Dicklesworthstone/beads_rust"
		: "Install Beads with `brew install beads` or `npm install -g @beads/bd`";
}

export function installOffer(tracker: Tracker): string {
	return `factory: this project uses Beads but ${tracker} is not installed. Run /factory setup to install it; nothing installs until you confirm.`;
}

/** The tracker-error popup. Only with `debug` on; otherwise the status line's error carries it. */
export function bdErrorNotice(lastError: string | undefined, tracker: Tracker = "br"): string {
	return `factory: ${tracker} is not responding (${lastError ?? "unknown error"}); enforcement is paused.`;
}

/** A setting's value as the user would type it. */
export function formatValue(value: SettingValue | undefined): string {
	if (value === undefined) return "(unset)";
	if (Array.isArray(value)) return value.length > 0 ? value.join(", ") : "(none)";
	return value === "" ? '"" (off)' : String(value);
}

/** A value short enough for a one-line confirmation: lists of more than two globs become a count. */
export function briefValue(value: SettingValue | undefined): string {
	if (Array.isArray(value) && value.length > 2) return `${value.length} globs`;
	return formatValue(value);
}

/** What one layer holds for a key: its value, or which layer it inherits from. */
export function layerValue(value: SettingValue | undefined, inheritsFrom: "global" | "default"): string {
	return value === undefined ? `inherits ${inheritsFrom}` : formatValue(value);
}

/** Pad every cell but the last of each row to its column's widest cell. */
function alignColumns(rows: readonly (readonly Span[])[], measure: Measure = codePoints): Span[][] {
	const widths: number[] = [];
	for (const row of rows) for (const [i, span] of row.entries()) if (i < row.length - 1) widths[i] = Math.max(widths[i] ?? 0, measure(span.t));
	return rows.map(row => row.map((span, i) => (i < row.length - 1 ? { ...span, t: `${padCells(span.t, widths[i] ?? 0, measure)}  ` } : span)));
}

/**
 * One block of a result card: a row cut to the width, prose that wraps, or two aligned columns whose right column
 * wraps under itself (a hanging indent).
 */
export type CardRow = Row | { readonly prose: Row } | { readonly kv: readonly (readonly [key: Row, value: Row])[] };

/** A result card: a head row, its rows, and a tone for the frame. */
export interface OutputCard {
	head: Row;
	rows: CardRow[];
	tone?: "success" | "warning" | "error";
}

/** A plain row (not a prose or two-column block). */
export function isRow(row: CardRow): row is Row {
	return Array.isArray(row);
}

function cardRowText(row: CardRow): string {
	if (isRow(row)) return plain(row).trimEnd();
	if ("prose" in row) return plain(row.prose).trimEnd();
	const width = Math.max(0, ...row.kv.map(([key]) => plain(key).length));
	return row.kv.map(([key, value]) => `  ${plain(key).padEnd(width)}  ${plain(value)}`.trimEnd()).join("\n");
}

/** The plain text of a card: `factory: <head>`, then its rows. */
export function cardText(card: OutputCard): string {
	return [`factory: ${plain(card.head)}`, ...card.rows.map(cardRowText)].join("\n");
}

/** One effective setting and the layer it comes from. */
export interface SettingRow {
	key: string;
	value: SettingValue;
	source: Source;
}

export function configCard(rows: readonly SettingRow[], scriptCount: number): OutputCard {
	return {
		head: [{ t: "settings" }, { t: " · effective value and the layer it comes from", s: "dim" }],
		rows: [
			...alignColumns(rows.map(r => [{ t: r.key, s: "muted" }, { t: formatValue(r.value), s: "strong" }, { t: r.source, s: "dim" }])),
			[{ t: `scripts: ${scriptCount}`, s: "muted" }, { t: " · /factory script lists them", s: "dim" }],
			[{ t: "change one: /factory config <key> <value> [--global]", s: "dim" }],
		],
	};
}

export function configText(rows: readonly SettingRow[], scriptCount: number): string {
	return cardText(configCard(rows, scriptCount));
}

export interface SettingDetail extends SettingRow {
	project: SettingValue | undefined;
	global: SettingValue | undefined;
	fallback: SettingValue;
	accepts: string;
	summary: string;
}

export function settingText(d: SettingDetail): string {
	return [
		`factory: ${d.key} = ${formatValue(d.value)} (from ${d.source})`,
		`  project: ${layerValue(d.project, d.global === undefined ? "default" : "global")} · global: ${layerValue(d.global, "default")} · default: ${formatValue(d.fallback)}`,
		`  ${d.summary}; accepts ${d.accepts}`,
	].join("\n");
}

export interface ChangeReport {
	/** What was done, e.g. `set level to strict`. */
	what: string;
	scope: Scope;
	/** The resulting effective value of every key touched. */
	effects: readonly SettingRow[];
	/** Some touched key only applies after omp restarts. */
	restart?: boolean;
}

/**
 * Confirmation for a mutation: what changed and where; and, when another layer decides the value in effect (a project
 * value masks a global change, an unset falls through), which value applies now.
 */
export function changeText(change: ChangeReport): string {
	const tail = change.restart ? " · restart omp to apply" : "";
	const [only] = change.effects;
	const effect = change.effects.length === 1 && only && only.source !== change.scope ? ` · in effect: ${briefValue(only.value)} (from ${only.source})` : "";
	return `factory: ${change.what} (${change.scope})${effect}${tail}`;
}

/** Notifications and the panel's notice row stay on one line of about this many characters. */
export const NOTICE_BUDGET = 100;

/**
 * `items` joined with `, ` while the result fits `budget` characters, the rest counted: `level nudge → strict +2 more`.
 * The first item is always kept.
 */
export function summarizeList(items: readonly string[], budget: number): string {
	let out = "";
	for (const [i, item] of items.entries()) {
		const next = i === 0 ? item : `${out}, ${item}`;
		const rest = items.length - i - 1;
		const tail = rest > 0 ? ` +${rest} more` : "";
		if (i > 0 && next.length + tail.length > budget) return `${out} +${items.length - i} more`;
		out = next;
	}
	return out;
}

/** What holds a chord, as the host's `getShortcutConflict` reports it. */
export interface ShortcutConflictInfo {
	kind: "reserved" | "keybinding" | "extension";
	keybindings?: readonly string[];
}

/** One clause for a confirmation: why `chord` will not reach the factory. */
export function shortcutConflictText(chord: string, conflict: ShortcutConflictInfo): string {
	if (conflict.kind === "reserved") return `${chord} is reserved by omp and will not be bound`;
	if (conflict.kind === "keybinding") return `${chord} is bound to ${(conflict.keybindings ?? []).join(", ") || "an omp action"}; pick another`;
	return `${chord} is also claimed by another extension`;
}

export interface PresetRow {
	name: string;
	builtin: boolean;
	summary: string;
	/** Every value the preset sets is in effect. */
	current: boolean;
}

export function presetsCard(rows: readonly PresetRow[], glyphs: Glyphs = noGlyphs): OutputCard {
	const current = glyphs("status.success") || "*";
	return {
		head: [{ t: "presets" }, { t: ` · ${current} matches the current settings`, s: "dim" }],
		rows: [
			...alignColumns(
				rows.map(r => [
					{ t: r.current ? current : " ".repeat(codePoints(current)), s: "success" },
					{ t: r.name, s: r.current ? "accent strong" : "accent" },
					{ t: r.builtin ? "built-in" : "user", s: "dim" },
					{ t: r.summary, s: "muted" },
				]),
			),
			...(rows.some(r => r.current) ? [] : [[{ t: "The current settings match no preset.", s: "muted" }]]),
			[{ t: "apply: /factory preset <name> [--global] · save: /factory preset save <name>", s: "dim" }],
		],
	};
}

export function presetsText(rows: readonly PresetRow[]): string {
	return cardText(presetsCard(rows));
}

export interface ScriptRow {
	name: string;
	command: string;
	check: boolean;
	source: Scope;
}

export function scriptsCard(rows: readonly ScriptRow[]): OutputCard {
	if (rows.length === 0) {
		return { head: [{ t: "scripts" }], rows: [[{ t: "No scripts yet. Add one: /factory script add [--check] <name> <command…>", s: "muted" }]] };
	}
	return {
		head: [{ t: "scripts" }, { t: " · checks are listed to the agent before it closes a bead", s: "dim" }],
		rows: [
			...alignColumns(rows.map(r => [{ t: r.name, s: "accent" }, { t: r.check ? "check" : "", s: "success" }, { t: r.source, s: "dim" }, { t: oneLine(r.command) }])),
			[{ t: "run one: /factory run <name>", s: "dim" }],
		],
	};
}

export function scriptsText(rows: readonly ScriptRow[]): string {
	return cardText(scriptsCard(rows));
}

export interface ScriptRun {
	name: string;
	command: string;
	code: number;
	killed: boolean;
	/** Stopped on request (the panel's stop key), not by the timeout. */
	stopped?: boolean;
	/** stdout then stderr. */
	output: string;
	ms: number;
	timeoutMs: number;
	/** The command could not be started. */
	error?: string;
}

/** Output lines a run card shows collapsed, and at most expanded (the end, where the verdict usually is). */
export const RUN_COLLAPSED_LINES = 8;
export const RUN_OUTPUT_LINES = 30;

export function seconds(ms: number): string {
	return ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms / 60_000)}m`;
}

export function runOk(run: ScriptRun): boolean {
	return !run.error && !run.killed && run.code === 0;
}

/** The verdict of a run in a few words: `passed · exit 0 · 1.5s`. */
export function runVerdict(run: ScriptRun): { text: string; meta: string } {
	if (run.error) return { text: "could not start", meta: run.error };
	if (run.stopped) return { text: "stopped", meta: `after ${seconds(run.ms)}` };
	if (run.killed) return { text: "timed out", meta: `stopped after ${seconds(run.timeoutMs)}` };
	return { text: runOk(run) ? "passed" : "failed", meta: `exit ${run.code} · ${seconds(run.ms)}` };
}

/** The last lines of a run's output. */
export function outputTail(run: ScriptRun, limit: number): { lines: string[]; hidden: number } {
	const output = run.output.trimEnd();
	const lines = output.trim() ? output.split("\n") : [];
	const hidden = Math.max(0, lines.length - limit);
	return { lines: lines.slice(hidden), hidden };
}

export function runCard(run: ScriptRun, options: { expanded: boolean; glyphs?: Glyphs; expandKey?: string }): OutputCard {
	const glyphs = options.glyphs ?? noGlyphs;
	const ok = runOk(run);
	const verdict = runVerdict(run);
	const { lines, hidden } = outputTail(run, options.expanded ? RUN_OUTPUT_LINES : RUN_COLLAPSED_LINES);
	const more: Row[] = hidden > 0 ? [[{ t: `${glyphs("ellipsis") || "…"} ${hidden} earlier lines${options.expanded || !options.expandKey ? "" : ` (${options.expandKey} for more)`}`, s: "dim" }]] : [];
	return {
		head: [...toneMark(glyphs, ok ? "success" : "error"), { t: `script ${run.name} ${verdict.text}`, s: ok ? "strong" : "error strong" }, { t: ` · ${verdict.meta}`, s: "dim" }],
		rows: [[{ t: `$ ${oneLine(run.command)}`, s: "muted" }], ...more, ...lines.map(line => [{ t: line }] as Row)],
		tone: ok ? "success" : "error",
	};
}

export function scriptRunText(run: ScriptRun): { text: string; ok: boolean } {
	return { text: cardText(runCard(run, { expanded: true })), ok: runOk(run) };
}

/**
 * Help text as card rows. `name  description` lines (two or more spaces between) become two aligned columns whose
 * descriptions wrap under themselves; consecutive ones share one column. Other lines are prose that wraps.
 */
export function helpCard(title: string, text: string): OutputCard {
	const rows: CardRow[] = [];
	let pairs: (readonly [Row, Row])[] | undefined;
	for (const line of text.split("\n")) {
		const match = /^\s*(\S.*?)\s{2,}(\S.*)$/.exec(line);
		if (!match) {
			pairs = undefined;
			rows.push({ prose: [{ t: line.trim(), s: line.startsWith(" ") ? "muted" : "text" }] });
			continue;
		}
		const [, name = "", description = ""] = match;
		if (!pairs) {
			pairs = [];
			rows.push({ kv: pairs });
		}
		pairs.push([[{ t: name, s: name.startsWith("/") ? "accent" : "muted" }], [{ t: description, s: description.startsWith("/") ? "text" : "muted" }]]);
	}
	return { head: [{ t: title }], rows };
}

export interface SetupReport {
	tracker: Tracker;
	version?: string;
	beadsDir?: string;
	stealth: boolean;
	level: Level;
	source: Source;
	/** The preset picked during setup, if any. */
	preset?: string;
	/** Setup ended without a level choice: the level stays what it was. */
	kept?: boolean;
}

export function setupDoneText(r: SetupReport): string {
	return [
		`factory: setup complete · ${r.tracker}${r.version ? ` v${r.version}` : ""} · ${r.beadsDir ?? ".beads"}${r.stealth ? " (stealth)" : ""}`,
		`  level ${r.level} (from ${r.source})${r.kept ? ", left as is" : ""}${r.preset ? ` · preset ${r.preset}` : ""}`,
		"  Next: ask the agent for work; it files and claims beads itself. /factory status shows the queue, /factory the panel.",
	].join("\n");
}

export const SETUP_CANCELLED = "factory: setup cancelled; nothing was created. Run /factory setup to start again.";

export function alreadySetUpText(r: Omit<SetupReport, "stealth" | "preset">, problem: string | undefined): string {
	return [
		`factory: this project is already set up · ${r.tracker}${r.version ? ` v${r.version}` : ""} · ${r.beadsDir ?? ".beads"} · level ${r.level} (from ${r.source})`,
		problem ? `  but ${r.tracker} is not responding: ${problem}. /factory status re-checks.` : "  Nothing to do. Change the level with /factory <off|nudge|strict> or /factory preset <name>.",
	].join("\n");
}

/** What a `/factory` result card in the transcript is made from; persisted with the session. */
export type OutputDetails =
	| { kind: "run"; run: ScriptRun }
	| { kind: "text"; title: string; text: string };

/**
 * The card for persisted `details`, or undefined when they are not a shape this version knows
 * (the host then shows the message's plain text).
 */
export function outputCardOf(details: unknown, options: { expanded: boolean; glyphs?: Glyphs; expandKey?: string }): OutputCard | undefined {
	if (!isRecord(details)) return undefined;
	if (details.kind === "text" && typeof details.title === "string" && typeof details.text === "string") return helpCard(details.title, details.text);
	const run = details.run;
	if (details.kind !== "run" || !isRecord(run)) return undefined;
	if (typeof run.name !== "string" || typeof run.command !== "string" || typeof run.output !== "string" || typeof run.code !== "number") return undefined;
	return runCard(
		{
			name: run.name,
			command: run.command,
			code: run.code,
			killed: run.killed === true,
			output: run.output,
			ms: typeof run.ms === "number" ? run.ms : 0,
			timeoutMs: typeof run.timeoutMs === "number" ? run.timeoutMs : 0,
			...(typeof run.error === "string" ? { error: run.error } : {}),
			...(run.stopped === true ? { stopped: true } : {}),
		},
		options,
	);
}

// ---------------------------------------------------------------------------
// Tool cards
// ---------------------------------------------------------------------------

export type FactoryToolName = "factory_status" | "factory_claim" | "factory_close" | "factory_discover" | "factory_plan";

export const TOOL_LABELS: Record<FactoryToolName, string> = {
	factory_status: "Factory Status",
	factory_claim: "Factory Claim",
	factory_close: "Factory Close",
	factory_discover: "Factory Discover",
	factory_plan: "Factory Plan",
};

/** Collapsed cards list at most this many beads. */
export const CARD_COLLAPSED_LIMIT = 4;

function str(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? oneLine(value) : undefined;
}

/** A bead from tool `details`: older sessions, thrown tools and aborted calls can hold anything. */
function beadOf(value: unknown): Bead | undefined {
	if (!isRecord(value) || typeof value.id !== "string") return undefined;
	return {
		id: value.id,
		title: typeof value.title === "string" ? value.title : "",
		status: typeof value.status === "string" ? value.status : "",
		priority: typeof value.priority === "number" ? value.priority : 2,
		type: typeof value.type === "string" ? value.type : "task",
	};
}

function beads(value: unknown): Bead[] {
	return Array.isArray(value) ? value.map(beadOf).filter((b): b is Bead => b !== undefined) : [];
}

export interface ToolResultLike {
	content?: readonly { type: string; text?: string }[];
	details?: unknown;
	isError?: boolean;
}

export interface CardOptions {
	expanded: boolean;
	glyphs?: Glyphs;
	/** Terminal cells a string takes, for aligned columns (wide glyphs). */
	measure?: Measure;
	/** Label of the key that expands tool output (`Ctrl+O`). */
	expandKey?: string;
}

/** What a call asked for, as the head shows it: the primary argument, or a muted default. */
function primaryArg(tool: FactoryToolName, args: unknown): Span | undefined {
	const a = isRecord(args) ? args : {};
	switch (tool) {
		case "factory_claim":
			return str(a.id) ? { t: str(a.id) as string, s: "accent" } : { t: "next ready bead", s: "muted" };
		case "factory_close": {
			const id = str(a.id);
			return id ? { t: id, s: "accent" } : { t: "claimed bead", s: "muted" };
		}
		case "factory_discover":
		case "factory_plan": {
			const title = str(a.title);
			return title ? { t: title } : undefined;
		}
		case "factory_status":
			return undefined;
	}
}

function callMeta(tool: FactoryToolName, args: unknown): string | undefined {
	const a = isRecord(args) ? args : {};
	if (tool === "factory_close" && a.claimNext === true) return "then claim next";
	if (tool === "factory_plan" && Array.isArray(a.children)) return `${a.children.length} ${a.children.length === 1 ? "child" : "children"}`;
	return undefined;
}

/** The house head row: status glyph, tool title, primary argument, dim meta. */
function headRow(tool: FactoryToolName, state: "pending" | "success" | "error", primary: Span | readonly Span[] | undefined, meta: string | undefined, glyphs: Glyphs): Row {
	const dot = sep(glyphs);
	const args = primary === undefined ? [] : Array.isArray(primary) ? primary : [primary as Span];
	return [
		...toneMark(glyphs, state),
		{ t: TOOL_LABELS[tool], s: "toolTitle strong" },
		...(args.length > 0 ? [{ t: " " }, ...args] : []),
		...(meta ? [{ t: `${dot}${meta}`, s: "dim" }] : []),
	];
}

/** The card while the call streams or runs. `args` may be partial. */
export function toolCallRow(tool: FactoryToolName, args: unknown, glyphs: Glyphs = noGlyphs): Row {
	return headRow(tool, "pending", primaryArg(tool, args), callMeta(tool, args), glyphs);
}

/** Frameless tree rows under a head: `├─` for each row, `└─` for the last. */
function tree(rows: readonly Row[], glyphs: Glyphs): Row[] {
	return rows.map((row, i) => {
		const glyph = glyphs(i === rows.length - 1 ? "tree.last" : "tree.branch");
		return glyph ? [{ t: `${glyph} `, s: "dim" }, ...row] : row;
	});
}

function moreRow(hidden: number, noun: string, options: CardOptions): Row {
	const ellipsis = (options.glyphs ?? noGlyphs)("ellipsis") || "…";
	return [{ t: `${ellipsis} ${hidden} more ${noun}`, s: "dim" }, ...(options.expandKey ? [{ t: ` (${options.expandKey} to expand)`, s: "dim" }] : [])];
}

function beadLine(bead: Bead, glyphs: Glyphs, glyphKey?: string, style = "muted"): Span[] {
	return [
		...(glyphKey ? mark(glyphs, glyphKey, style) : []),
		{ t: bead.id, s: "accent" },
		{ t: ` P${bead.priority}`, s: "muted" },
		...(bead.title ? [{ t: ` ${oneLine(bead.title)}` }] : []),
	];
}

function beadList(list: readonly Bead[], options: CardOptions, noun: string, glyphKey?: string): Row[] {
	const glyphs = options.glyphs ?? noGlyphs;
	const shown = options.expanded ? list : list.slice(0, CARD_COLLAPSED_LIMIT);
	const rows: Row[] = shown.map(b => beadLine(b, glyphs, glyphKey));
	if (shown.length < list.length) rows.push(moreRow(list.length - shown.length, noun, options));
	return rows;
}

function resultText(result: ToolResultLike): string {
	let out = "";
	for (const part of result.content ?? []) if (part.type === "text" && typeof part.text === "string") out += part.text;
	return out.trim();
}

/**
 * The whole card once the result is in (call and result merged): the head with the final status
 * glyph, then tree rows read from `details`. The LLM-facing `content` is never rewritten.
 */
export function toolResultRows(tool: FactoryToolName, result: ToolResultLike, options: CardOptions, args?: unknown): Row[] {
	const glyphs = options.glyphs ?? noGlyphs;
	const d = isRecord(result.details) ? result.details : {};
	const text = resultText(result);
	if (result.isError) {
		const head = headRow(tool, "error", primaryArg(tool, args), undefined, glyphs);
		if (d.setupRequired === true) return [head, ...tree([[{ t: SETUP_REQUIRED, s: "warning" }, { t: `${sep(glyphs)}${SETUP_HINT}`, s: "muted" }]], glyphs)];
		const [first = "failed", ...rest] = text.split("\n");
		const body: Row[] = [[{ t: oneLine(first), s: "error" }]];
		if (options.expanded) for (const line of rest) if (line.trim()) body.push([{ t: oneLine(line), s: "dim" }]);
		return [head, ...tree(body, glyphs)];
	}
	const dot = sep(glyphs);
	switch (tool) {
		case "factory_status": {
			if (!Array.isArray(d.ready)) break;
			const claimed = Array.isArray(d.claimed) ? d.claimed.filter((id): id is string => typeof id === "string") : [];
			const ready = beads(d.ready).filter(b => !claimed.includes(b.id));
			const facts = [typeof d.level === "string" ? d.level : "factory", `${claimed.length} claimed`, `${ready.length} ready`];
			if (typeof d.blockedCount === "number") facts.push(`${d.blockedCount} blocked`);
			if (d.stale === true) facts.push("stale");
			// The widget's columns: glyphs padded to the widest, ids padded, then priority and title.
			const measure = options.measure ?? codePoints;
			const column = toneColumn(glyphs, ["running", "pending"], measure);
			const shown = options.expanded ? ready : ready.slice(0, CARD_COLLAPSED_LIMIT);
			const idWidth = Math.max(0, ...[...claimed, ...shown.map(b => b.id)].map(id => measure(id)));
			const body: Row[] = claimed.map(id => beadRow(column("running"), id, idWidth, undefined, true, measure));
			body.push(...shown.map(b => beadRow(column("pending"), b.id, idWidth, b, false, measure)));
			if (shown.length < ready.length) body.push(moreRow(ready.length - shown.length, "ready", options));
			if (body.length === 0) body.push([{ t: "no ready beads", s: "muted" }]);
			return [headRow(tool, "success", undefined, facts.join(dot), glyphs), ...tree(body, glyphs)];
		}
		case "factory_claim": {
			const bead = beadOf(d.bead);
			if (!bead) break;
			return [headRow(tool, "success", { t: bead.id, s: "accent" }, `P${bead.priority}`, glyphs), ...tree([[{ t: oneLine(bead.title) || "claimed", s: bead.title ? "text" : "dim" }]], glyphs)];
		}
		case "factory_close": {
			const closed = str(d.closed);
			if (!closed) break;
			const next = beadOf(d.next);
			const head = headRow(tool, "success", { t: closed, s: "accent" }, "closed", glyphs);
			return next ? [head, ...tree([[{ t: "next ", s: "dim" }, ...beadLine(next, glyphs, "status.running", "warning")]], glyphs)] : [head];
		}
		case "factory_discover": {
			const bead = beadOf(d.bead);
			if (!bead) break;
			const from = str(d.from);
			return [headRow(tool, "success", { t: bead.id, s: "accent" }, from ? `from ${from}` : undefined, glyphs), ...tree([[{ t: `P${bead.priority}`, s: "muted" }, { t: ` ${oneLine(bead.title)}` }]], glyphs)];
		}
		case "factory_plan": {
			const epic = beadOf(d.epic);
			if (!epic) break;
			const children = beads(d.children);
			const problems = Array.isArray(d.problems) ? d.problems.filter((p): p is string => typeof p === "string") : [];
			const body = beadList(children, options, "children");
			if (problems.length > 0) {
				const warn = mark(glyphs, "status.warning", "warning");
				if (options.expanded) for (const p of problems) body.push([...warn, { t: oneLine(p), s: "warning" }]);
				else body.push([...warn, { t: `${problems.length} ${problems.length === 1 ? "problem" : "problems"}`, s: "warning" }, ...(options.expandKey ? [{ t: ` (${options.expandKey} to expand)`, s: "dim" }] : [])]);
			}
			const title: Span[] = epic.title ? [{ t: ` ${oneLine(epic.title)}` }] : [];
			const head = headRow(tool, "success", [{ t: epic.id, s: "accent" }, ...title], `${children.length} ${children.length === 1 ? "child" : "children"}`, glyphs);
			return [head, ...tree(body, glyphs)];
		}
	}
	// Unknown details (an older session, a thrown tool): fall back to the text the model saw.
	const head = headRow(tool, "success", primaryArg(tool, args), undefined, glyphs);
	const first = text.split("\n")[0];
	return first ? [head, ...tree([[{ t: oneLine(first), s: "muted" }]], glyphs)] : [head];
}
