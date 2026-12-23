/** The panel's state rules without a terminal: keys per context, cursor moves, scrolling, fitting and the line editor. */
import { describe, expect, test } from "bun:test";
import {
	applyEdit,
	type EditBuffer,
	editOf,
	editWindow,
	fitView,
	guardTyping,
	hintPairs,
	hubBindings,
	moveIndex,
	noticeLine,
	type PanelKey,
	type PanelKeys,
	type PanelLine,
	route,
	type PanelData,
	scrollWindow,
	setupBindings,
	setupOptions,
	setupView,
	tabLabels,
	unsetChangesEffect,
} from "../src/panel.ts";
import type { SettingDetail } from "../src/ui.ts";

const KEYS: PanelKeys = { up: "↑", down: "↓", confirm: "⏎", cancel: "⎋", cancelAll: "⎋/⌃C", left: "←", right: "→", space: "␣" };
const LETTERS: PanelKey[] = [..."abcdefghijklmnopqrstuvwxyz/-."].map(ch => `letter:${ch}` as PanelKey);

describe("keys per context", () => {
	test("a letter acts only where the hint row shows it; every other printable key does nothing", () => {
		const contexts = [
			{ tab: "overview", listOpen: false, row: {} },
			{ tab: "settings", listOpen: false, row: { kind: "chord" } },
			{ tab: "settings", listOpen: true, row: { addRow: false } },
			{ tab: "presets", listOpen: false, row: { builtin: true } },
			{ tab: "presets", listOpen: false, row: { builtin: false } },
			{ tab: "scripts", listOpen: false, row: undefined },
			{ tab: "scripts", listOpen: false, row: { running: true } },
			{ tab: "help", listOpen: false, row: {} },
		] as const;
		for (const ctx of contexts) {
			const bindings = hubBindings(ctx, KEYS);
			const shown = new Set(hintPairs(bindings).map(([key]) => key));
			for (const letter of LETTERS) {
				if (route(bindings, letter) !== undefined) expect(shown.has(letter.slice("letter:".length))).toBe(true);
			}
		}
		// The QA repro: `/factory config` typed into the Settings tab touches nothing.
		const settings = hubBindings({ tab: "settings", listOpen: false, row: { kind: "chord" } }, KEYS);
		for (const ch of "/factory config") expect(route(settings, ch === " " ? "space" : (`letter:${ch}` as PanelKey))).toBeUndefined();
	});
	test("space only flips a true/false or steps a choice; ⏎ is the one key that edits, applies or runs", () => {
		const on = (kind: "boolean" | "enum" | "chord" | "integer" | "list") => route(hubBindings({ tab: "settings", listOpen: false, row: { kind } }, KEYS), "space");
		expect(on("boolean")).toEqual({ do: "toggle" });
		expect(on("enum")).toEqual({ do: "toggle" });
		for (const kind of ["chord", "integer", "list"] as const) expect(on(kind)).toBeUndefined();
		expect(route(hubBindings({ tab: "presets", listOpen: false, row: { builtin: true } }, KEYS), "space")).toBeUndefined();
		expect(route(hubBindings({ tab: "scripts", listOpen: false, row: {} }, KEYS), "space")).toBeUndefined();
		expect(route(hubBindings({ tab: "settings", listOpen: true, row: { addRow: false } }, KEYS), "space")).toBeUndefined();
	});
	test("built-in presets offer no delete; a running script offers stop, not run or remove", () => {
		const builtin = hubBindings({ tab: "presets", listOpen: false, row: { builtin: true } }, KEYS);
		expect(route(builtin, "letter:d")).toBeUndefined();
		const running = hubBindings({ tab: "scripts", listOpen: false, row: { running: true } }, KEYS);
		expect(route(running, "letter:x")).toEqual({ do: "stop" });
		expect(route(running, "confirm")).toBeUndefined();
		expect(route(running, "letter:d")).toBeUndefined();
	});
	test("cancel closes the hub, leaves a list first, and does nothing while setup runs a process", () => {
		expect(route(hubBindings({ tab: "overview", listOpen: false, row: {} }, KEYS), "cancel")).toEqual({ do: "close" });
		expect(route(hubBindings({ tab: "settings", listOpen: true, row: {} }, KEYS), "cancel")).toEqual({ do: "back" });
		const busy = setupBindings("running bd init", KEYS);
		expect(route(busy, "cancel")).toBeUndefined();
		expect(hintPairs(busy)).toEqual([["", "running bd init; this cannot be interrupted"]]);
	});
});

describe("cursor and scrolling", () => {
	test("moves clamp at both ends; Home, End and pages jump", () => {
		expect(moveIndex(6, 7, 1, 5)).toBe(6);
		expect(moveIndex(0, 7, -1, 5)).toBe(0);
		expect(moveIndex(3, 7, "home", 5)).toBe(0);
		expect(moveIndex(3, 7, "end", 5)).toBe(6);
		expect(moveIndex(0, 20, "pageDown", 5)).toBe(5);
		expect(moveIndex(2, 20, "pageUp", 5)).toBe(0);
		expect(moveIndex(0, 0, 1, 5)).toBe(0);
	});
	test("the window keeps the cursor in view and counts what it hides; markers take rows of their own", () => {
		const twenty = Array.from({ length: 20 }, () => 1);
		expect(scrollWindow(twenty, 30, 5, 0)).toEqual({ start: 0, end: 20, above: 0, below: 0 });
		expect(scrollWindow(twenty, 6, 0, 0)).toEqual({ start: 0, end: 5, above: 0, below: 15 });
		const atEnd = scrollWindow(twenty, 6, 19, 0);
		expect(atEnd).toEqual({ start: 15, end: 20, above: 15, below: 0 });
		const middle = scrollWindow(twenty, 6, 10, 0);
		expect(middle.start).toBeLessThanOrEqual(10);
		expect(middle.end).toBeGreaterThan(10);
		// rows: marker + content + marker never exceed the room
		expect((middle.above > 0 ? 1 : 0) + (middle.end - middle.start) + (middle.below > 0 ? 1 : 0)).toBeLessThanOrEqual(6);
		// Moving up inside the window does not scroll it.
		expect(scrollWindow(twenty, 6, middle.start + 1, middle.start).start).toBe(middle.start);
	});
	test("without a cursor the window scrolls freely but never past the end", () => {
		const ten = Array.from({ length: 10 }, () => 1);
		expect(scrollWindow(ten, 5, undefined, 100)).toEqual({ start: 6, end: 10, above: 6, below: 0 });
		expect(scrollWindow(ten, 5, undefined, 0).below).toBeGreaterThan(0);
	});
	test("fitting a short terminal drops descriptions before the list and pads the body to a steady height", () => {
		const row = (t: string, optional?: boolean): PanelLine => ({ row: [{ t }], ...(optional ? { optional } : {}) });
		const view = { head: [row("layer", true), row(" ", true)], body: Array.from({ length: 8 }, (_, i) => row(`item ${i}`)), cursor: 0, foot: [row("detail", true), row("warning")] };
		const fitted = fitView(view, 5, 0, () => 1, undefined, 3);
		expect(fitted.lines.map(l => l.row[0]?.t)).toEqual(["item 0", "item 1", "item 2", "… 5 more below", "warning"]);
		const roomy = fitView({ ...view, body: view.body.slice(0, 2) }, 9, 0, () => 1);
		expect(roomy.lines).toHaveLength(9);
		// By default descriptions give way until five list rows show.
		const short = fitView({ ...view, foot: [row("detail one", true), row("detail two", true)] }, 8, 0, () => 1);
		expect(short.lines.map(l => l.row[0]?.t)).toEqual(["layer", "item 0", "item 1", "item 2", "item 3", "item 4", "item 5", "… 2 more below"]);
	});
});

describe("the typing guard", () => {
	test("an unbound printable key starts ignoring typing, Space and Enter; navigation ends it and acts, cancel only ends it", () => {
		const move = { do: "move", to: 1 } as const;
		const close = { do: "close" } as const;
		expect(guardTyping(false, "letter:/", undefined)).toEqual({ ignoring: true, action: undefined });
		expect(guardTyping(true, "space", { do: "toggle" })).toEqual({ ignoring: true, action: undefined });
		expect(guardTyping(true, "confirm", { do: "change" })).toEqual({ ignoring: true, action: undefined });
		expect(guardTyping(true, "letter:l", { do: "layer" })).toEqual({ ignoring: true, action: undefined });
		expect(guardTyping(true, "down", move)).toEqual({ ignoring: false, action: move });
		expect(guardTyping(true, "cancel", close)).toEqual({ ignoring: false, action: undefined });
		expect(guardTyping(false, "cancel", close)).toEqual({ ignoring: false, action: close });
		expect(guardTyping(false, "letter:l", { do: "layer" })).toEqual({ ignoring: false, action: { do: "layer" } });
	});
});

describe("the notice row", () => {
	test("one line without the factory: prefix; change arrows follow the symbol preset", () => {
		const notice = { text: "factory: applied preset strict (project): level nudge → strict\nsecond line", tone: "success" as const };
		const text = (glyphs: (key: string) => string) => noticeLine(notice, glyphs).row.map(span => span.t).join("");
		expect(text(key => ({ "status.success": "✔", "key.right": "→" })[key] ?? "")).toBe("✔ applied preset strict (project): level nudge → strict");
		expect(text(key => ({ "status.success": "[+]", "key.right": "Right" })[key] ?? "")).toBe("[+] applied preset strict (project): level nudge -> strict");
	});
});

describe("the tab strip", () => {
	test("tabs farthest from the active one shrink first so the strip stays one row; the active tab keeps its label", () => {
		expect(tabLabels("settings", 120).labels.map(t => t.label)).toEqual(["Overview", "Settings", "Presets", "Scripts", "Help"]);
		expect(tabLabels("settings", 40)).toEqual({
			labels: [
				{ id: "overview", label: "Ovw" },
				{ id: "settings", label: "Settings" },
				{ id: "presets", label: "Pre" },
				{ id: "scripts", label: "Scr" },
				{ id: "help", label: "Help" },
			],
			fits: true,
		});
		expect(tabLabels("settings", 36).labels.map(t => t.label)).toEqual(["Ovw", "Settings", "Pre", "Scr", "?"]);
		expect(tabLabels("help", 36).labels.map(t => t.label)).toEqual(["Ovw", "Set", "Pre", "Scr", "Help"]);
		expect(tabLabels("overview", 16).fits).toBe(false);
	});
});

describe("unset asks first only when the value in effect changes", () => {
	const detail = (project: unknown, global: unknown, fallback: unknown): SettingDetail =>
		({ key: "k", value: (project ?? global ?? fallback) as never, source: "default", project, global, fallback, accepts: "", summary: "" }) as SettingDetail;
	test("project and global layers", () => {
		expect(unsetChangesEffect(detail(true, undefined, false), "project")).toBe(true);
		expect(unsetChangesEffect(detail(false, undefined, false), "project")).toBe(false);
		expect(unsetChangesEffect(detail(undefined, true, false), "project")).toBe(false);
		expect(unsetChangesEffect(detail(undefined, true, false), "global")).toBe(true);
		// The project value wins either way: unsetting global changes nothing in effect.
		expect(unsetChangesEffect(detail(true, false, true), "global")).toBe(false);
	});
});

describe("the line editor", () => {
	const typed = (text: string, ...ops: Parameters<typeof applyEdit>[1][]): EditBuffer => ops.reduce(applyEdit, editOf(text));
	test("insert at the caret, delete either side, move by character, word and line", () => {
		expect(typed("ab", "left", { insert: "X" })).toEqual({ text: "aXb", caret: 2 });
		expect(typed("abc", "home", "delete")).toEqual({ text: "bc", caret: 0 });
		expect(typed("abc", "backspace")).toEqual({ text: "ab", caret: 2 });
		expect(typed("one two three", "deleteWordBackward")).toEqual({ text: "one two ", caret: 8 });
		expect(typed("one two", "wordLeft", "deleteToStart")).toEqual({ text: "two", caret: 0 });
		expect(typed("one two", "home", "wordRight", "deleteToEnd")).toEqual({ text: "one", caret: 3 });
		expect(typed("", "backspace", "delete", "left")).toEqual({ text: "", caret: 0 });
		expect(typed("a", { insert: "b\nc" })).toEqual({ text: "ab c", caret: 4 });
	});
	test("a long value shows the part around the caret, marking cut text", () => {
		const long = editOf(`${"x".repeat(50)}END`);
		const end = editWindow(long, 20);
		expect(end.before.endsWith("END")).toBe(true);
		expect(end.left).toBe(true);
		expect(end.right).toBe(false);
		expect(end.before.length + 1 + 1).toBeLessThanOrEqual(20);
		const start = editWindow(applyEdit(long, "home"), 20);
		expect(start.before).toBe("");
		expect(start.left).toBe(false);
		expect(start.right).toBe(true);
	});
});

describe("setup", () => {
	const data = (extra: Partial<PanelData> = {}): PanelData => ({
		level: "off",
		levelSource: "default",
		health: "ready",
		tracker: "bd",
		claimed: [],
		readyCount: 0,
		blockedCount: 0,
		stale: false,
		settings: [],
		presets: [{ name: "strict", builtin: true, summary: "strict, bash gate" } as PanelData["presets"][number]],
		scripts: [],
		projectPath: "/p/.omp/software-factory.json",
		globalPath: "/g/software-factory.json",
		cwd: "/p",
		...extra,
	});
	const plain = (view: ReturnType<typeof setupView>) => [...view.head, ...view.body].map(l => l.row.map(s => s.t).join("")).join("\n");

	test("a level never chosen offers nudge first, with no keep: the factory is off until setup turns it on", () => {
		expect(setupOptions("level", data(), [])).toEqual(["nudge", "strict", "off", "preset strict"]);
		expect(plain(setupView({ step: "level", options: setupOptions("level", data(), []), selected: 0, stealth: false }, data(), "*"))).toContain("The factory is off until you pick a level");
	});
	test("a chosen level keeps its keep option first", () => {
		expect(setupOptions("level", data({ level: "strict", levelSource: "project" }), [])).toEqual(["keep strict", "off", "nudge", "strict", "preset strict"]);
	});
	test("each installer shows the global command it runs, and that it runs only after a confirm", () => {
		const d = data({ health: "no-binary" });
		const options = setupOptions("binary", d, ["Install with Homebrew", "Install with npm"]);
		const text = plain(setupView({ step: "binary", options, selected: 0, stealth: false }, d, "*"));
		expect(text).toContain("global install: brew install beads");
		expect(text).toContain("global install: npm install -g @beads/bd");
		expect(text).toContain("runs only after you confirm");
	});
});
