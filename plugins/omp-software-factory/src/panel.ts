/**
 * The `/factory` control panel without the terminal: what each tab and the setup view show, which keys act where,
 * how the cursor moves and the list scrolls, how the panel fits its height, and the inline line editor.
 * Pure and host-free like ui.ts: rows are spans of theme tokens, glyphs and cell widths come from the caller.
 * render.tsx wires these to signals and pi-tui nodes; what an action does to the project lives behind
 * {@link PanelActions} (command.ts).
 */
import { type BdHealth, installCommand, type Tracker } from "./bd.ts";
import type { Level, Scope, Setting, SettingKey, SettingValue, Source } from "./config.ts";
import {
	codePoints,
	formatValue,
	type Glyphs,
	layerValue,
	type Measure,
	mark,
	noGlyphs,
	outputTail,
	padCells,
	type PresetRow,
	type Row,
	runOk,
	runVerdict,
	type ScriptRow,
	type ScriptRun,
	SETUP_HINT,
	SETUP_REQUIRED,
	type SettingDetail,
	type Span,
	type SyncSummary,
	sep,
	syncText,
	toneColumn,
	toneMark,
} from "./ui.ts";

export type PanelTab = "overview" | "settings" | "presets" | "scripts" | "help";

/** The tabs, with the short forms the strip shrinks to on a narrow terminal (the active tab keeps its label). */
export const PANEL_TABS: readonly { id: PanelTab; label: string; short: string; tiny?: string }[] = [
	{ id: "overview", label: "Overview", short: "Ovw" },
	{ id: "settings", label: "Settings", short: "Set" },
	{ id: "presets", label: "Presets", short: "Pre" },
	{ id: "scripts", label: "Scripts", short: "Scr" },
	// `?` only when the strip would not be one row even with every other short form.
	{ id: "help", label: "Help", short: "Help", tiny: "?" },
];

/**
 * The tab labels for a strip `width` cells wide: full labels when they fit, else the tabs farthest from the active
 * one shrink to their short form first, and to a tiny form (`?` for Help) only if that is still too wide (as the host's settings pages do; the `tabs` tag itself does not shrink).
 * `fits` says whether the strip is one row.
 */
export function tabLabels(active: PanelTab, width: number, measure: Measure = codePoints): { labels: { id: PanelTab; label: string }[]; fits: boolean } {
	const labels = PANEL_TABS.map(t => t.label);
	// ` label ` per tab, two cells between tabs.
	const total = () => labels.reduce((n, label) => n + measure(label) + 2, 0) + 2 * (labels.length - 1);
	const at = PANEL_TABS.findIndex(t => t.id === active);
	const order = PANEL_TABS.map((_, i) => i)
		.filter(i => i !== at)
		.sort((a, b) => Math.abs(b - at) - Math.abs(a - at));
	// Tiers: full labels, then short forms (farthest from the active tab first), then the tiny forms.
	for (const tier of ["short", "tiny"] as const) {
		for (const i of order) {
			if (total() <= width) break;
			labels[i] = PANEL_TABS[i]![tier] ?? labels[i]!;
		}
	}
	return { labels: PANEL_TABS.map((t, i) => ({ id: t.id, label: labels[i] ?? t.label })), fits: total() <= width };
}

export interface SettingInfo extends SettingDetail {
	key: SettingKey;
	kind: Setting["kind"];
	choices: readonly string[];
	restart: boolean;
}

/** A snapshot of everything the panel shows; taken again after every action. */
export interface PanelData {
	level: Level;
	levelSource: Source;
	health: BdHealth;
	tracker: Tracker;
	version?: string;
	beadsDir?: string;
	lastError?: string;
	claimed: readonly string[];
	readyCount: number;
	blockedCount: number;
	stale: boolean;
	/** The automatic Beads sync; absent where there is none to report. */
	sync?: SyncSummary;
	settings: readonly SettingInfo[];
	presets: readonly PresetRow[];
	scripts: readonly ScriptRow[];
	projectPath: string;
	globalPath: string;
	cwd: string;
}

/** The outcome of an action: one line in the panel's notice row (and a notification outside the panel). */
export interface Notice {
	text: string;
	tone: "success" | "info" | "warning" | "error";
}

/** What the panel can do to the project. Synchronous actions write config; async ones run processes. */
export interface PanelActions {
	data(): PanelData;
	setSetting(key: SettingKey, value: SettingValue, scope: Scope): Notice;
	/** Parse `text` the way `/factory config <key> <text>` does, then set it; an invalid value is an error notice. */
	setSettingText(key: SettingKey, text: string, scope: Scope): Notice;
	unsetSetting(key: SettingKey, scope: Scope): Notice;
	editList(key: SettingKey, item: string, scope: Scope, op: "add" | "remove"): Notice;
	applyPreset(name: string, scope: Scope): Notice;
	/** What applying the preset to `scope` would change in effect (`level nudge → strict`); empty when nothing. */
	previewPreset(name: string, scope: Scope): string[];
	savePreset(name: string): Notice;
	deletePreset(name: string): Notice;
	addScript(name: string, command: string, scope: Scope): Notice;
	removeScript(name: string, scope: Scope): Notice;
	toggleCheck(name: string): Notice;
	/** Run a script; aborting `signal` stops it. */
	runScript(name: string, signal?: AbortSignal): Promise<ScriptRun>;
	/** Probe bd again. */
	checkBinary(): Promise<Notice>;
	/** Installers that exist on this machine, by label. */
	installers(): Promise<string[]>;
	install(label: string): Promise<Notice>;
	initDatabase(stealth: boolean): Promise<Notice>;
	/** A level name or `preset <name>`; anything else keeps the level. */
	chooseLevel(choice: string): Notice;
	finishSetup(stealth: boolean, preset: string | undefined): Notice;
}

/** A panel line: its spans, and how the painter fits it to the width. */
export interface PanelLine {
	row: Row;
	/** `end` (default) cuts the row with an ellipsis; `wrap` wraps prose by word. */
	fit?: "end" | "wrap";
	/** Dropped first when the terminal is too short for the whole view (descriptions, spacing). */
	optional?: boolean;
}

const line = (row: Row, fit?: PanelLine["fit"], optional?: boolean): PanelLine => ({ row, ...(fit ? { fit } : {}), ...(optional ? { optional } : {}) });
const blank: PanelLine = { row: [{ t: " " }], optional: true };

/** Keys as the hint row and help show them (`formatKeyHint` output of the bound keys). */
export interface PanelKeys {
	up: string;
	down: string;
	confirm: string;
	/** The first bound cancel key (`⎋`). */
	cancel: string;
	/** Every bound cancel key (`⎋/⌃C`): they all do the same thing. */
	cancelAll: string;
	left: string;
	right: string;
	space: string;
}

/** No-break space: the painter wraps prose at spaces, and a hint pair must never be split from its key. */
const NBSP = "\u00a0";

/**
 * House hint row: keys dim, labels muted, groups joined by a dim dot. Each pair is one unbreakable word (and the dot
 * sticks to the pair before it), so a narrow panel wraps between pairs, never inside one. A pair with no key is a
 * plain remark (`typing goes to the field`).
 */
export function hintRow(pairs: readonly (readonly [keys: string, label: string])[], glyphs: Glyphs): Row {
	const dot = sep(glyphs).replace(/^ /, NBSP);
	const out: Span[] = [];
	for (const [i, [keys, label]] of pairs.entries()) {
		if (i > 0) out.push({ t: dot, s: "dim" });
		if (keys) out.push({ t: keys.replaceAll(" ", NBSP), s: "dim" });
		out.push({ t: `${keys ? NBSP : ""}${label.replaceAll(" ", NBSP)}`, s: "muted" });
	}
	return out;
}

/** The selection cursor (`nav.cursor`, accent) or blanks as wide, so rows stay aligned. */
function cursor(selected: boolean, glyphs: Glyphs, measure: Measure): Span[] {
	const glyph = glyphs("nav.cursor") || ">";
	return selected ? [{ t: glyph, s: "accent strong" }, { t: " " }] : [{ t: " ".repeat(measure(glyph) + 1) }];
}

/** The style of a layer word: what the user set stands out, what is inherited from the defaults recedes. */
const layerStyle = (source: Source): string => (source === "default" ? "dim" : "accent");

/**
 * `writing to ◉ project ○ global`: the layer edits go to, switched with one key. On a very short terminal it goes
 * after the spacing below it (the hint row still names `l layer`).
 */
function layerLine(scope: Scope, glyphs: Glyphs): PanelLine {
	const radio = (on: boolean): Span[] => mark(glyphs, on ? "radio.selected" : "radio.unselected", on ? "accent" : "dim");
	return line(
		[
			{ t: "writing to ", s: "muted" },
			...radio(scope === "project"),
			{ t: "project", s: scope === "project" ? "strong" : "muted" },
			{ t: "  " },
			...radio(scope === "global"),
			{ t: "global", s: scope === "global" ? "strong" : "muted" },
		],
		undefined,
		true,
	);
}

const LABEL_WIDTH = 9;

function fact(label: string, value: Span[], selected: boolean | undefined, glyphs: Glyphs, measure: Measure): Row {
	return [...(selected === undefined ? [] : cursor(selected, glyphs, measure)), { t: padCells(label, LABEL_WIDTH, measure), s: "muted" }, ...value];
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * Change texts (`level nudge → strict`) in the symbol preset: the preset's right arrow where it has one, `->` in
 * presets that spell keys out (ascii).
 */
function withArrows(text: string, glyphs: Glyphs): string {
	const right = glyphs("key.right");
	const arrow = [...right].length === 1 ? right : "->";
	return arrow === "→" ? text : text.replaceAll(" → ", ` ${arrow} `);
}

// ---------------------------------------------------------------------------
// Views: a fixed head, a body that scrolls around the cursor, a foot
// ---------------------------------------------------------------------------

/** One screen of the panel. Only `body` scrolls; `cursor` is the body row kept in view (none: free scrolling). */
export interface PanelView {
	head: PanelLine[];
	body: PanelLine[];
	cursor?: number;
	foot: PanelLine[];
}

/** Number of selectable rows (the panel clamps its cursors with this). */
export function selectableCount(tab: PanelTab, data: PanelData): number {
	switch (tab) {
		case "overview":
			return 1;
		case "settings":
			return data.settings.length;
		case "presets":
			return data.presets.length;
		case "scripts":
			return data.scripts.length;
		case "help":
			return 0;
	}
}

/** The overview: level (the one row ⏎ changes), bd, claims, queue, preset, scripts, files. */
export function overviewView(data: PanelData, scope: Scope, glyphs: Glyphs = noGlyphs, measure: Measure = codePoints): PanelView {
	const dot = sep(glyphs);
	const preset = data.presets.find(p => p.current);
	const ready = data.health === "ready";
	const bd: Span[] = (() => {
		if (ready) return [...toneMark(glyphs, "success"), { t: "ready" }, ...(data.version ? [{ t: ` v${data.version}`, s: "muted" }] : [])];
		if (data.health === "error") return [...toneMark(glyphs, "error"), { t: "not responding", s: "error" }, ...(data.lastError ? [{ t: `${dot}${data.lastError}`, s: "muted" }] : [])];
		if (data.health === "installing") return [...toneMark(glyphs, "running"), { t: `installing ${data.tracker}…`, s: "warning" }];
		return [...toneMark(glyphs, "warning"), { t: SETUP_REQUIRED, s: "warning" }, { t: `${dot}${SETUP_HINT}`, s: "muted" }];
	})();
	const checks = data.scripts.filter(s => s.check).length;
	const levelMark = data.level === "off" ? toneMark(glyphs, "disabled") : toneMark(glyphs, "success");
	// Queue facts only mean something once bd answers.
	const queue: Span[] = ready
		? [{ t: `${data.readyCount} ready${dot}${data.blockedCount} blocked` }, ...(data.stale ? [{ t: `${dot}stale`, s: "warning" }] : [])]
		: [{ t: "after setup", s: "dim" }];
	const scripts: Span[] = data.scripts.length === 0 ? [{ t: "none", s: "dim" }] : [{ t: `${data.scripts.length}${dot}${plural(checks, "check")}` }];
	const sync: Span[] | undefined = (() => {
		const state = data.sync;
		if (!state) return undefined;
		if (state.state === "failed") return [...toneMark(glyphs, "error"), { t: "failed", s: "error" }, { t: `${dot}${state.reason}`, s: "muted" }];
		if (state.state === "ok") return [...toneMark(glyphs, "success"), { t: syncText(state) }];
		if (state.state === "running") return [...toneMark(glyphs, "running"), { t: syncText(state) }];
		return [{ t: syncText(state), s: "dim" }];
	})();
	return {
		head: [layerLine(scope, glyphs), blank],
		body: [
			line(fact("level", [...levelMark, { t: data.level, s: "strong" }, { t: " from ", s: "dim" }, { t: data.levelSource, s: layerStyle(data.levelSource) }], true, glyphs, measure)),
			line(fact(data.tracker, bd, false, glyphs, measure)),
			...(data.beadsDir ? [line(fact("beads", [{ t: data.beadsDir, s: "dim" }], false, glyphs, measure))] : []),
			line(fact("claimed", data.claimed.length > 0 ? [...toneMark(glyphs, "running"), { t: data.claimed.join(", "), s: "accent" }] : [{ t: "none", s: "dim" }], false, glyphs, measure)),
			line(fact("queue", queue, false, glyphs, measure)),
			...(sync ? [line(fact("sync", sync, false, glyphs, measure))] : []),
			line(fact("preset", preset ? [{ t: preset.name, s: "accent" }] : [{ t: "none matches", s: "dim" }], false, glyphs, measure)),
			line(fact("scripts", scripts, false, glyphs, measure)),
			line(fact("project", [{ t: data.projectPath, s: "dim" }], false, glyphs, measure)),
			line(fact("global", [{ t: data.globalPath, s: "dim" }], false, glyphs, measure)),
		],
		cursor: 0,
		foot: [],
	};
}

/**
 * Settings: one row per key (the layer its value comes from, then the value last, so a narrow terminal cuts only the
 * value, with `…`, never the layer), then the selected key's detail.
 */
export function settingsView(data: PanelData, selected: number, scope: Scope, glyphs: Glyphs = noGlyphs, measure: Measure = codePoints): PanelView {
	const keyWidth = Math.max(...data.settings.map(s => measure(s.key)));
	const sourceWidth = Math.max(...data.settings.map(s => measure(s.source)));
	const stick = sep(glyphs).replace(/^ /, NBSP);
	const rows = data.settings.map((s, i) =>
		line([
			...cursor(i === selected, glyphs, measure),
			{ t: padCells(s.key, keyWidth, measure), s: i === selected ? "strong" : "text" },
			{ t: "  " },
			{ t: padCells(s.source, sourceWidth, measure), s: layerStyle(s.source) },
			{ t: "  " },
			{ t: formatValue(s.value), s: "text" },
		]),
	);
	const current = data.settings[selected];
	const foot: PanelLine[] = current
		? [
			blank,
			line([{ t: current.summary, s: "muted" }, { t: `; accepts ${current.accepts}`, s: "dim" }], "wrap", true),
			line(
				[
					{ t: "project ", s: "dim" },
					{ t: layerValue(current.project, current.global === undefined ? "default" : "global"), s: scope === "project" ? "text" : "muted" },
					{ t: `${stick}global `, s: "dim" },
					{ t: layerValue(current.global, "default"), s: scope === "global" ? "text" : "muted" },
					{ t: `${stick}default `, s: "dim" },
					{ t: formatValue(current.fallback), s: "muted" },
				],
				"wrap",
				true,
			),
			...(scope === "global" && current.project !== undefined
				? [line([...toneMark(glyphs, "warning"), { t: "The project value wins here; switch the layer to change it.", s: "warning" }], "wrap")]
				: []),
			...(current.restart ? [line([...toneMark(glyphs, "info"), { t: "Takes effect after omp restarts.", s: "muted" }], "wrap", true)] : []),
		]
		: [];
	return { head: [layerLine(scope, glyphs), blank], body: rows, cursor: selected, foot };
}

/** The value list `scope` edits: its own, or the list it inherits (an edit copies that into the layer). */
export function listItemsOf(info: SettingInfo, scope: Scope): readonly string[] {
	const own = scope === "project" ? info.project : info.global;
	const value = own ?? (scope === "project" && info.global !== undefined ? info.global : info.fallback);
	return Array.isArray(value) ? (value as readonly string[]) : [];
}

/** A list setting opened for editing: its globs, then "add a glob…" (the last row). */
export function listView(info: SettingInfo, selected: number, scope: Scope, glyphs: Glyphs = noGlyphs, measure: Measure = codePoints): PanelView {
	const items = listItemsOf(info, scope);
	const own = (scope === "project" ? info.project : info.global) !== undefined;
	return {
		head: [
			layerLine(scope, glyphs),
			line([{ t: info.key, s: "strong" }, { t: own ? ` in ${scope}` : ` inherited by ${scope}; an edit copies it into ${scope}`, s: "muted" }], "wrap"),
			blank,
		],
		body: [
			...items.map((item, i) => line([...cursor(i === selected, glyphs, measure), { t: item, s: i === selected ? "strong" : "text" }])),
			line([...cursor(selected === items.length, glyphs, measure), { t: "add a glob…", s: selected === items.length ? "accent strong" : "accent" }]),
		],
		cursor: selected,
		foot: items.length === 0 ? [line([{ t: "The list is empty: strict gates every path in the project.", s: "muted" }], "wrap", true)] : [],
	};
}

/**
 * Presets: the one in effect marked, built-in or user, what each sets; under the list, what applying the selected one
 * to the target layer would change.
 */
export function presetsView(data: PanelData, selected: number, scope: Scope, preview: readonly string[], glyphs: Glyphs = noGlyphs, measure: Measure = codePoints): PanelView {
	const current = glyphs("status.success") || "*";
	const markWidth = measure(current);
	const nameWidth = Math.max(0, ...data.presets.map(p => measure(p.name)));
	const rows = data.presets.map((p, i) =>
		line([
			...cursor(i === selected, glyphs, measure),
			{ t: p.current ? current : " ".repeat(markWidth), s: "success" },
			{ t: " " },
			{ t: padCells(p.name, nameWidth, measure), s: i === selected ? "accent strong" : "accent" },
			{ t: "  " },
			{ t: padCells(p.builtin ? "built-in" : "user", 8, measure), s: "dim" },
			{ t: "  " },
			{ t: p.summary, s: "muted" },
		]),
	);
	const chosen = data.presets[selected];
	const foot: PanelLine[] = chosen
		? [
			blank,
			preview.length === 0
				? line([...mark(glyphs, "status.success", "success"), { t: `${chosen.name} matches the current settings`, s: "muted" }], "wrap", true)
				: line([{ t: `applying ${chosen.name} to ${scope}: `, s: "muted" }, { t: withArrows(preview.join(sep(glyphs)), glyphs), s: "text" }], "wrap", true),
		]
		: [];
	return { head: [layerLine(scope, glyphs), blank], body: rows, cursor: selected, foot };
}

/** The last run of a script in this panel, or that one is running. */
export type RunState = { running: true } | { running: false; run: ScriptRun };

/** Output lines shown under the scripts list for the selected script's last run. */
const PANEL_OUTPUT_LINES = 6;

/** Scripts: name, check, layer, result, command; the selected one's last output below. `spinner` is the running frame. */
export function scriptsView(
	data: PanelData,
	selected: number,
	scope: Scope,
	runs: Readonly<Record<string, RunState>>,
	spinner: string,
	glyphs: Glyphs = noGlyphs,
	measure: Measure = codePoints,
): PanelView {
	if (data.scripts.length === 0) return { head: [layerLine(scope, glyphs), blank], body: [], foot: [line([{ t: "No scripts yet. Press a to add one.", s: "muted" }], "wrap")] };
	const nameWidth = Math.max(...data.scripts.map(s => measure(s.name)));
	const rows = data.scripts.map((s, i) => {
		const state = runs[s.name];
		const result: Span[] =
			state === undefined
				? []
				: state.running
					? [{ t: `${spinner} `, s: "warning" }, { t: "running", s: "warning" }]
					: [...toneMark(glyphs, runOk(state.run) ? "success" : "error"), { t: runVerdict(state.run).text, s: runOk(state.run) ? "success" : "error" }];
		return line([
			...cursor(i === selected, glyphs, measure),
			{ t: padCells(s.name, nameWidth, measure), s: i === selected ? "accent strong" : "accent" },
			{ t: "  " },
			{ t: s.check ? "check" : "     ", s: "success" },
			{ t: "  " },
			{ t: padCells(s.source, 7, measure), s: layerStyle(s.source) },
			{ t: "  " },
			...result,
			...(result.length > 0 ? [{ t: "  " }] : []),
			{ t: s.command.replace(/\s+/g, " ").trim(), s: "muted" },
		]);
	});
	const current = data.scripts[selected];
	const state = current ? runs[current.name] : undefined;
	const foot: PanelLine[] = [];
	if (current && state && !state.running) {
		const verdict = runVerdict(state.run);
		const { lines, hidden } = outputTail(state.run, PANEL_OUTPUT_LINES);
		foot.push(blank, line([...toneMark(glyphs, runOk(state.run) ? "success" : "error"), { t: `${current.name} ${verdict.text}`, s: "strong" }, { t: `${sep(glyphs)}${verdict.meta}`, s: "dim" }]));
		if (hidden > 0) foot.push(line([{ t: `${glyphs("ellipsis") || "…"} ${hidden} earlier lines`, s: "dim" }], undefined, true));
		for (const text of lines) foot.push(line([{ t: text, s: "muted" }], undefined, true));
	}
	return { head: [layerLine(scope, glyphs), blank], body: rows, cursor: selected, foot };
}

/** Help: the command groups and every panel key. Scrolls freely (no cursor). */
export function helpView(overview: string, keys: PanelKeys, glyphs: Glyphs = noGlyphs): PanelView {
	const dot = sep(glyphs);
	const key = (k: string, label: string): Span[] => [{ t: k, s: "accent" }, { t: ` ${label}`, s: "muted" }];
	const group = (spans: Span[][]): PanelLine => line(spans.flatMap((s, i) => (i === 0 ? s : [{ t: dot, s: "dim" }, ...s])), "wrap");
	return {
		head: [],
		body: [
			...overview.split("\n").map(text => line([{ t: text, s: text.startsWith("  ") ? "text" : "muted" }], "wrap")),
			line([{ t: " " }]),
			line([{ t: "In this panel", s: "strong" }]),
			group([key(`${keys.left}/${keys.right}`, "switch tabs"), key(`${keys.up}/${keys.down}`, "move"), key("PgUp/PgDn Home/End", "jump")]),
			group([key(keys.confirm, "change, apply or run"), key(keys.space, "toggle a true/false or cycle a choice")]),
			group([key("l", "switch the layer (project/global)"), key("u", "unset in that layer")]),
			group([key("s", "save a preset"), key("a", "add a script or glob"), key("c", "toggle a check"), key("d", "delete"), key("x", "stop a running script")]),
			group([key(keys.cancelAll, "leave the field, question or list first, then close")]),
			line([{ t: "Removing or unsetting asks y/n first. Keys not shown in the hint row do nothing.", s: "muted" }], "wrap"),
		],
		foot: [],
	};
}

// ---------------------------------------------------------------------------
// Keys: one table per context drives both what a key does and the hint row
// ---------------------------------------------------------------------------

/** A key press as the panel understands it; printable keys are `letter:<lowercase char>`. */
export type PanelKey =
	| "confirm"
	| "cancel"
	| "space"
	| "up"
	| "down"
	| "pageUp"
	| "pageDown"
	| "home"
	| "end"
	| "left"
	| "right"
	| "tab"
	| "shiftTab"
	| `letter:${string}`;

export type Move = number | "home" | "end" | "pageUp" | "pageDown";

export type PanelAction =
	| { do: "close" }
	| { do: "back" }
	| { do: "move"; to: Move }
	| { do: "tab"; by: 1 | -1 }
	| { do: "layer" }
	| { do: "cycleLevel" }
	| { do: "change" }
	| { do: "toggle" }
	| { do: "unset" }
	| { do: "apply" }
	| { do: "savePreset" }
	| { do: "deletePreset" }
	| { do: "run" }
	| { do: "stop" }
	| { do: "addScript" }
	| { do: "check" }
	| { do: "removeScript" }
	| { do: "listEnter" }
	| { do: "addGlob" }
	| { do: "removeGlob" }
	| { do: "select" };

/** Keys that do one thing, and the hint the row shows for it (none: the key works but is not advertised). */
export interface Binding {
	keys: readonly PanelKey[];
	action: PanelAction;
	hint?: readonly [key: string, label: string];
}

/** What the selected row is, as far as keys care. */
export interface RowFacts {
	kind?: Setting["kind"];
	/** The list view's "add a glob…" row. */
	addRow?: boolean;
	builtin?: boolean;
	running?: boolean;
}

export interface HubContext {
	tab: PanelTab;
	listOpen: boolean;
	/** The selected row; undefined when the tab has none (no scripts yet). */
	row: RowFacts | undefined;
}

const MOVES: readonly Binding[] = [
	{ keys: ["up"], action: { do: "move", to: -1 } },
	{ keys: ["down"], action: { do: "move", to: 1 } },
	{ keys: ["pageUp"], action: { do: "move", to: "pageUp" } },
	{ keys: ["pageDown"], action: { do: "move", to: "pageDown" } },
	{ keys: ["home"], action: { do: "move", to: "home" } },
	{ keys: ["end"], action: { do: "move", to: "end" } },
];

/** The keys of the hub in one context. Letters act only here, on the tab whose hint row shows them. */
export function hubBindings(ctx: HubContext, keys: PanelKeys): Binding[] {
	const move = `${keys.up}/${keys.down}`;
	const moves = (label = "move"): Binding[] => [{ ...MOVES[0]!, hint: [move, label] }, ...MOVES.slice(1)];
	const tabs: Binding[] = [
		{ keys: ["left", "shiftTab"], action: { do: "tab", by: -1 }, hint: [`${keys.left}/${keys.right}`, "tabs"] },
		{ keys: ["right", "tab"], action: { do: "tab", by: 1 } },
	];
	const layer: Binding = { keys: ["letter:l"], action: { do: "layer" }, hint: ["l", "layer"] };
	const unset: Binding = { keys: ["letter:u"], action: { do: "unset" }, hint: ["u", "unset"] };
	const close: Binding = { keys: ["cancel"], action: { do: "close" }, hint: [keys.cancel, "close"] };
	const row = ctx.row;
	if (ctx.listOpen) {
		return [
			...moves(),
			{ keys: ["confirm"], action: { do: "listEnter" }, hint: [keys.confirm, row?.addRow ? "add" : "remove"] },
			{ keys: ["letter:a"], action: { do: "addGlob" }, hint: ["a", "add"] },
			...(row && !row.addRow ? [{ keys: ["letter:d"], action: { do: "removeGlob" }, hint: ["d", "remove"] } as Binding] : []),
			unset,
			layer,
			{ keys: ["cancel"], action: { do: "back" }, hint: [keys.cancel, "back"] },
		];
	}
	switch (ctx.tab) {
		case "overview":
			return [{ keys: ["confirm", "space"], action: { do: "cycleLevel" }, hint: [keys.confirm, "cycle level"] }, unset, layer, ...tabs, close];
		case "settings": {
			const kind = row?.kind;
			const toggles = kind === "boolean" || kind === "enum";
			const label = kind === "boolean" ? "toggle" : kind === "enum" ? "cycle" : kind === "list" ? "open" : "edit";
			return [
				...moves(),
				{ keys: ["confirm"], action: { do: "change" }, hint: [toggles ? `${keys.confirm}/${keys.space}` : keys.confirm, label] },
				...(toggles ? [{ keys: ["space"], action: { do: "toggle" } } as Binding] : []),
				unset,
				layer,
				...tabs,
				close,
			];
		}
		case "presets":
			return [
				...moves(),
				{ keys: ["confirm"], action: { do: "apply" }, hint: [keys.confirm, "apply"] },
				{ keys: ["letter:s"], action: { do: "savePreset" }, hint: ["s", "save"] },
				...(row && !row.builtin ? [{ keys: ["letter:d"], action: { do: "deletePreset" }, hint: ["d", "delete"] } as Binding] : []),
				layer,
				...tabs,
				close,
			];
		case "scripts":
			return [
				...(row ? moves() : []),
				...(row?.running ? [{ keys: ["letter:x"], action: { do: "stop" }, hint: ["x", "stop"] } as Binding] : []),
				...(row && !row.running ? [{ keys: ["confirm"], action: { do: "run" }, hint: [keys.confirm, "run"] } as Binding] : []),
				{ keys: ["letter:a"], action: { do: "addScript" }, hint: ["a", "add"] },
				...(row ? [{ keys: ["letter:c"], action: { do: "check" }, hint: ["c", "check"] } as Binding] : []),
				...(row && !row.running ? [{ keys: ["letter:d"], action: { do: "removeScript" }, hint: ["d", "remove"] } as Binding] : []),
				layer,
				...tabs,
				close,
			];
		case "help":
			return [...moves("scroll"), ...tabs, close];
	}
}

/** The keys of the setup view. While a process runs nothing interrupts it (bd's database must not be left half made). */
export function setupBindings(busy: string | undefined, keys: PanelKeys): Binding[] {
	if (busy) return [{ keys: [], action: { do: "select" }, hint: ["", `${busy}; this cannot be interrupted`] }];
	return [
		{ ...MOVES[0]!, hint: [`${keys.up}/${keys.down}`, "move"] },
		...MOVES.slice(1),
		{ keys: ["confirm"], action: { do: "select" }, hint: [keys.confirm, "select"] },
		{ keys: ["cancel"], action: { do: "close" }, hint: [keys.cancel, "close"] },
	];
}

const NAVIGATION: ReadonlySet<PanelKey> = new Set<PanelKey>(["up", "down", "pageUp", "pageDown", "home", "end", "left", "right", "tab", "shiftTab"]);

/** Shown in the notice row while typed text is being ignored. */
export const TYPING_IGNORED = "typing is ignored here; use the keys below (an arrow key resumes)";

/**
 * The typing guard. A printable key the context does not bind (`/`, a digit, an unlisted letter) means text is being
 * typed into the panel by mistake: from then on printable keys, Space and Enter do nothing, so the rest of a slash
 * command cannot toggle, edit or switch anything. A navigation key ends that and acts; the first cancel key only ends
 * it. Returns the new state and what, if anything, to do.
 */
export function guardTyping(ignoring: boolean, key: PanelKey, action: PanelAction | undefined): { ignoring: boolean; action: PanelAction | undefined } {
	if (key === "cancel") return { ignoring: false, action: ignoring ? undefined : action };
	if (NAVIGATION.has(key)) return { ignoring: false, action };
	if (ignoring) return { ignoring: true, action: undefined };
	if (key.startsWith("letter:") && action === undefined) return { ignoring: true, action: undefined };
	return { ignoring: false, action };
}

/** What `key` does in a context, if anything: keys a table does not list (stray typing included) do nothing. */
export function route(bindings: readonly Binding[], key: PanelKey): PanelAction | undefined {
	return bindings.find(b => b.keys.includes(key))?.action;
}

export function hintPairs(bindings: readonly Binding[]): (readonly [string, string])[] {
	return bindings.flatMap(b => (b.hint ? [b.hint] : []));
}

/** Hints while a text field has the keys: everything typed goes into it. */
export function editHints(keys: PanelKeys): (readonly [string, string])[] {
	return [
		[keys.confirm, "save"],
		[keys.cancelAll, "cancel"],
		["", "typing goes to the field"],
	];
}

export function confirmHints(keys: PanelKeys): (readonly [string, string])[] {
	return [
		[`y/${keys.confirm}`, "yes"],
		[`n/${keys.cancel}`, "no"],
	];
}

/** Whether unsetting `info` in `scope` changes the value in effect (only then it asks first). */
export function unsetChangesEffect(info: SettingDetail, scope: Scope): boolean {
	const same = (a: SettingValue | undefined, b: SettingValue | undefined) => JSON.stringify(a) === JSON.stringify(b);
	if (scope === "project") return info.project !== undefined && !same(info.project, info.global ?? info.fallback);
	return info.project === undefined && info.global !== undefined && !same(info.global, info.fallback);
}

// ---------------------------------------------------------------------------
// Cursor, scrolling and fitting the terminal
// ---------------------------------------------------------------------------

/** The cursor after `move` in a list of `count` rows: clamped at both ends, `page` rows per page. */
export function moveIndex(index: number, count: number, move: Move, page: number): number {
	if (count <= 0) return 0;
	const last = count - 1;
	const target = move === "home" ? 0 : move === "end" ? last : move === "pageUp" ? index - Math.max(1, page) : move === "pageDown" ? index + Math.max(1, page) : index + move;
	return Math.min(last, Math.max(0, target));
}

/** The slice of a body on screen: rows `[start, end)`, and how many are hidden above and below (each needs a marker row). */
export interface ScrollWindow {
	start: number;
	end: number;
	above: number;
	below: number;
}

/**
 * Which body rows fit `rows` terminal rows, keeping `cursor` in view and the window still where it can be (`top` is
 * the previous first row). A `… N more` marker takes a row wherever rows are hidden. Without a cursor the window
 * scrolls freely and never past the end.
 */
export function scrollWindow(heights: readonly number[], rows: number, cursor: number | undefined, top: number): ScrollWindow {
	const count = heights.length;
	const total = heights.reduce((a, b) => a + b, 0);
	if (total <= rows || count === 0) return { start: 0, end: count, above: 0, below: 0 };
	const fit = (start: number): number => {
		const span = (room: number) => {
			let end = start;
			let used = 0;
			while (end < count && used + (heights[end] ?? 1) <= room) used += heights[end++] ?? 1;
			// Always show at least one row, even one taller than the room.
			return Math.max(end, Math.min(count, start + 1));
		};
		// Markers need room of their own; with fewer than three rows the window just shows rows.
		const marks = rows >= 3;
		const room = Math.max(1, rows - (marks && start > 0 ? 1 : 0));
		const end = span(room);
		return marks && end < count ? span(Math.max(1, room - 1)) : end;
	};
	let lastTop = 0;
	while (lastTop < count - 1 && fit(lastTop) < count) lastTop++;
	let start = Math.min(Math.max(0, top), lastTop);
	if (cursor !== undefined) {
		if (cursor < start) start = cursor;
		while (start < cursor && fit(start) <= cursor) start++;
		start = Math.min(start, lastTop);
	}
	const end = fit(start);
	return rows >= 3 ? { start, end, above: start, below: count - end } : { start, end, above: 0, below: 0 };
}

/** A scroll marker: `… 3 more above`. */
export function moreLine(count: number, where: "above" | "below", glyphs: Glyphs): PanelLine {
	return line([{ t: `${glyphs("ellipsis") || "…"} ${count} more ${where}`, s: "dim" }]);
}

/**
 * `view` fitted to `rows` content rows (`undefined`: no limit): optional lines go first (spacing, then the foot's and
 * the head's descriptions) while the body would get fewer than `minBody` rows; the body scrolls around the cursor,
 * with markers; blank rows at the end keep the panel's height. Returns the lines and the window's first row (the next call's `top`).
 */
export function fitView(
	view: PanelView,
	rows: number | undefined,
	top: number,
	heightOf: (line: PanelLine) => number,
	glyphs: Glyphs = noGlyphs,
	minBody = 5,
): { lines: PanelLine[]; top: number } {
	const sum = (lines: readonly PanelLine[]) => lines.reduce((n, l) => n + heightOf(l), 0);
	const heights = view.body.map(heightOf);
	const bodyNeed = heights.reduce((a, b) => a + b, 0);
	if (rows === undefined) return { lines: [...view.head, ...view.body, ...view.foot], top: 0 };
	let head = view.head;
	let foot = view.foot;
	// A list longer than `minBody` rows also needs its `… more` markers (up to two) beside those rows.
	const want = bodyNeed <= minBody ? bodyNeed : minBody + 2;
	// Spacing goes first (foot, then head), then descriptions from the end of the foot, then the head's lines.
	const isSpace = (l: PanelLine) => l.optional === true && l.row.every(span => span.t.trim() === "");
	const drop = (lines: PanelLine[], which: (l: PanelLine) => boolean): PanelLine[] => {
		const at = lines.map(which).lastIndexOf(true);
		return at < 0 ? lines : [...lines.slice(0, at), ...lines.slice(at + 1)];
	};
	const steps: (() => boolean)[] = [
		() => foot !== (foot = drop(foot, isSpace)),
		() => head !== (head = drop(head, isSpace)),
		() => foot !== (foot = drop(foot, l => l.optional === true)),
		() => head !== (head = drop(head, l => l.optional === true)),
	];
	while (sum(head) + sum(foot) + want > rows && steps.some(step => step())) {
		// one line dropped per round
	}
	const bodyRows = Math.max(1, rows - sum(head) - sum(foot));
	const window = scrollWindow(heights, bodyRows, view.cursor, top);
	const body: PanelLine[] = [
		...(window.above > 0 ? [moreLine(window.above, "above", glyphs)] : []),
		...view.body.slice(window.start, window.end),
		...(window.below > 0 ? [moreLine(window.below, "below", glyphs)] : []),
	];
	// The padding that keeps the panel's height goes last, so the view reads top-down without gaps.
	const pad = Math.max(0, bodyRows - sum(body));
	return { lines: [...head, ...body, ...foot, ...Array.from({ length: pad }, () => ({ row: [{ t: " " }] }))], top: window.start };
}

// ---------------------------------------------------------------------------
// Setup view
// ---------------------------------------------------------------------------

export type SetupStep = "binary" | "database" | "level" | "done";

export interface SetupState {
	step: SetupStep;
	options: readonly string[];
	selected: number;
	stealth: boolean;
	/** A process is running (label), e.g. `initializing Beads`. */
	busy?: string;
	/** The last failure, shown in place with what to do next. */
	error?: string;
	/** The summary once setup is done. */
	done?: string;
}

/** The step setup is on, from bd's health and whether the level was chosen. */
export function setupStep(health: BdHealth, levelChosen: boolean): SetupStep {
	if (health === "no-binary") return "binary";
	if (health === "no-database") return "database";
	return levelChosen ? "done" : "level";
}

export const CHECK_AGAIN = "Check again";
export const INIT = "Initialize Beads here";
export const INIT_STEALTH = "Initialize in stealth mode";
export const OPEN_PANEL = "Open the control panel";
export const CLOSE = "Close";

/** The options a step offers. */
export function setupOptions(step: SetupStep, data: PanelData, installers: readonly string[]): string[] {
	switch (step) {
		case "binary":
			return [CHECK_AGAIN, ...installers];
		case "database":
			return [INIT, INIT_STEALTH];
		case "level": {
			const presets = data.presets.map(p => `preset ${p.name}`);
			// Never chosen: the factory is off by default, and setup is where it gets turned on.
			if (data.levelSource === "default") return ["nudge", "strict", "off", ...presets];
			return [`keep ${data.level}`, "off", "nudge", "strict", ...presets];
		}
		case "done":
			return [OPEN_PANEL, CLOSE];
	}
}

const LEVEL_HELP: Readonly<Record<string, string>> = {
	off: "inert apart from /factory",
	nudge: "inject bead state, remind on unclaimed edits, never block",
	strict: "block file edits until a bead is claimed",
};

/** Steps with their state, the current step's explanation and failure, then its options (the body) or what runs. */
export function setupView(state: SetupState, data: PanelData, spinner: string, glyphs: Glyphs = noGlyphs, measure: Measure = codePoints): PanelView {
	const order: SetupStep[] = ["binary", "database", "level"];
	const at = order.indexOf(state.step);
	const tracker = data.tracker;
	const titles: Record<string, string> = { binary: `${tracker} installed`, database: "Beads database", level: "level or preset" };
	const facts: Record<string, string> = {
		binary: state.step === "binary" ? "not found on PATH" : `${tracker}${data.version ? ` v${data.version}` : ""}`,
		database: at > 1 || state.step === "done" ? `${data.beadsDir ?? ".beads"}${state.stealth ? " (stealth)" : ""}` : at === 1 ? `none in ${data.cwd}` : `waits for ${tracker}`,
		level: state.step === "done" ? `${data.level} from ${data.levelSource}` : `${data.level} now`,
	};
	const titleWidth = Math.max(...order.map(s => measure(titles[s] ?? "")));
	const stepMark = toneColumn(glyphs, ["success", "error", "running", "warning", "pending"], measure);
	const steps = order.map((step, i) => {
		const tone = state.step === "done" || i < at ? "success" : i === at ? (state.error ? "error" : state.busy ? "running" : "warning") : "pending";
		return line([
			...stepMark(tone),
			{ t: `${i + 1}  `, s: "dim" },
			{ t: padCells(titles[step] ?? step, titleWidth, measure), s: i === at ? "strong" : tone === "success" ? "text" : "muted" },
			{ t: "  " },
			{ t: facts[step] ?? "", s: "dim" },
		]);
	});
	const installable = state.options.some(o => o.startsWith("Install "));
	const manual = tracker === "br"
		? "brew install dicklesworthstone/tap/br, or the script at github.com/Dicklesworthstone/beads_rust"
		: "brew install beads, or npm install -g @beads/bd";
	const explain: Record<SetupStep, string> = {
		binary: `Beads (${tracker}) is not installed. Install it in a terminal (${manual}) and check again${installable ? `, or pick an installer found on this machine. Each one installs ${tracker} globally and runs only after you confirm` : ""}.`,
		database: `This project has no Beads database. Setup runs ${tracker === "br" ? "br init" : "bd init --skip-agents"} in ${data.cwd}. Stealth mode keeps .beads/ out of git.`,
		level:
			data.levelSource === "default"
				? "The factory is off until you pick a level. How strict should the factory be in this project? The choice is written to the project layer."
				: "How strict should the factory be in this project? The choice is written to the project layer.",
		done: state.done ?? "Setup complete.",
	};
	// Level and preset choices carry what they do, in one aligned column.
	const installHelp = (option: string): string | undefined => {
		const command = installCommand(option);
		return command ? `global install: ${command}` : undefined;
	};
	const helpOf = (option: string): string | undefined =>
		LEVEL_HELP[option] ??
		(option.startsWith("keep ") ? "leave the level as it is" : undefined) ??
		(option.startsWith("preset ") ? data.presets.find(p => p.name === option.slice(7))?.summary : undefined) ??
		installHelp(option);
	const optionWidth = Math.max(0, ...state.options.filter(o => helpOf(o) !== undefined).map(o => measure(o)));
	const options = state.options.map((option, i) => {
		const help = helpOf(option);
		const label: Span = { t: help ? padCells(option, optionWidth, measure) : option, s: i === state.selected ? "accent strong" : "text" };
		return line([...cursor(i === state.selected, glyphs, measure), label, ...(help ? [{ t: `  ${help}`, s: "dim" }] : [])]);
	});
	const head = [
		...steps,
		blank,
		line([{ t: explain[state.step], s: "muted" }], "wrap", state.step !== "done"),
		...(state.error ? [line([...toneMark(glyphs, "error"), { t: state.error.replace(/^factory: /, ""), s: "error" }], "wrap")] : []),
		blank,
	];
	if (state.busy) return { head, body: [line([{ t: `${spinner} `, s: "warning" }, { t: `${state.busy}…`, s: "muted" }])], foot: [] };
	return { head, body: options, cursor: state.selected, foot: [] };
}

// ---------------------------------------------------------------------------
// Notice row and the inline line editor
// ---------------------------------------------------------------------------

/** A notice as the panel shows it: tone glyph and one row (the painter cuts it), without the `factory:` prefix. */
export function noticeLine(notice: Notice, glyphs: Glyphs = noGlyphs): PanelLine {
	const text = withArrows((notice.text.split("\n")[0] ?? "").replace(/^factory: /, ""), glyphs);
	return line([...toneMark(glyphs, notice.tone), { t: text, s: notice.tone === "error" ? "error" : notice.tone === "warning" ? "warning" : "text" }]);
}

/** A line being edited: its text and the caret, an index into the text's code points. */
export interface EditBuffer {
	text: string;
	caret: number;
}

export type EditOp =
	| { insert: string }
	| "backspace"
	| "delete"
	| "left"
	| "right"
	| "home"
	| "end"
	| "wordLeft"
	| "wordRight"
	| "deleteToStart"
	| "deleteToEnd"
	| "deleteWordBackward";

/** A buffer holding `text` with the caret at its end. */
export const editOf = (text: string): EditBuffer => ({ text, caret: [...text].length });

/** The index where the word before `at` starts (spaces, then the word). */
function wordStart(chars: readonly string[], at: number): number {
	let i = at;
	while (i > 0 && /\s/.test(chars[i - 1] ?? "")) i--;
	while (i > 0 && !/\s/.test(chars[i - 1] ?? "")) i--;
	return i;
}

function wordEnd(chars: readonly string[], at: number): number {
	let i = at;
	while (i < chars.length && /\s/.test(chars[i] ?? "")) i++;
	while (i < chars.length && !/\s/.test(chars[i] ?? "")) i++;
	return i;
}

/** `buffer` after one editing key. */
export function applyEdit(buffer: EditBuffer, op: EditOp): EditBuffer {
	const chars = [...buffer.text];
	const caret = Math.min(Math.max(0, buffer.caret), chars.length);
	const result = (next: readonly string[], at: number): EditBuffer => ({ text: next.join(""), caret: at });
	if (typeof op === "object") {
		const added = [...op.insert.replace(/\s*\n\s*/g, " ")];
		return result([...chars.slice(0, caret), ...added, ...chars.slice(caret)], caret + added.length);
	}
	switch (op) {
		case "backspace":
			return caret === 0 ? buffer : result([...chars.slice(0, caret - 1), ...chars.slice(caret)], caret - 1);
		case "delete":
			return caret >= chars.length ? buffer : result([...chars.slice(0, caret), ...chars.slice(caret + 1)], caret);
		case "left":
			return { text: buffer.text, caret: Math.max(0, caret - 1) };
		case "right":
			return { text: buffer.text, caret: Math.min(chars.length, caret + 1) };
		case "home":
			return { text: buffer.text, caret: 0 };
		case "end":
			return { text: buffer.text, caret: chars.length };
		case "wordLeft":
			return { text: buffer.text, caret: wordStart(chars, caret) };
		case "wordRight":
			return { text: buffer.text, caret: wordEnd(chars, caret) };
		case "deleteToStart":
			return result(chars.slice(caret), 0);
		case "deleteToEnd":
			return result(chars.slice(0, caret), caret);
		case "deleteWordBackward": {
			const from = wordStart(chars, caret);
			return result([...chars.slice(0, from), ...chars.slice(caret)], from);
		}
	}
}

/**
 * The part of a buffer that fits `room` cells with the caret in view: text before the caret, the character under it
 * (a space at the end), the rest, and whether text is hidden on either side. Long text keeps its caret end visible.
 */
export function editWindow(buffer: EditBuffer, room: number, measure: Measure = codePoints): { before: string; at: string; after: string; left: boolean; right: boolean } {
	const chars = [...buffer.text];
	const caret = Math.min(Math.max(0, buffer.caret), chars.length);
	const at = chars[caret] ?? " ";
	const width = Math.max(1, room);
	// Grow left from the caret, then right, within the room (one cell each side is kept for a `…` marker when cut).
	let start = caret;
	let used = measure(at);
	while (start > 0 && used + measure(chars[start - 1] ?? "") <= width - (start - 1 > 0 ? 1 : 0)) used += measure(chars[--start] ?? "");
	let end = caret + 1;
	while (end < chars.length && used + measure(chars[end] ?? "") <= width - (end + 1 < chars.length ? 1 : 0) - (start > 0 ? 1 : 0)) used += measure(chars[end++] ?? "");
	return { before: chars.slice(start, caret).join(""), at, after: chars.slice(caret + 1, Math.max(caret + 1, end)).join(""), left: start > 0, right: end < chars.length };
}

/**
 * An inline text field in `width` cells: label, the visible text with an inverse caret, `…` where text is cut, and
 * the inherited value as a dim placeholder while the field is empty.
 */
export function editLine(label: string, buffer: EditBuffer, width: number, placeholder: string | undefined, glyphs: Glyphs = noGlyphs, measure: Measure = codePoints): PanelLine {
	const ellipsis = glyphs("ellipsis") || "…";
	const prefix = `${label} `;
	const room = Math.max(4, width - measure(prefix));
	const view = editWindow(buffer, room, measure);
	return line([
		{ t: prefix, s: "muted" },
		...(view.left ? [{ t: ellipsis, s: "dim" }] : []),
		{ t: view.before, s: "strong" },
		{ t: view.at, s: "inverse" },
		{ t: view.after, s: "strong" },
		...(view.right ? [{ t: ellipsis, s: "dim" }] : []),
		...(buffer.text === "" && placeholder ? [{ t: ` ${placeholder}`, s: "dim" }] : []),
	]);
}
