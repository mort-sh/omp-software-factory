/** The pi-tui surfaces painted by pi-tui's real terminal backend, at the widths and symbol presets a user can have. */
import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import type { JSXNode, UiNode } from "@oh-my-pi/pi-tui";
import { createTestTerminal } from "@oh-my-pi/pi-tui/testing/terminal";
import { visibleWidth, wrap } from "@oh-my-pi/pi-tui/text/width";
import type { Theme } from "@oh-my-pi/pi-tui/theme/contract";
import { loadThemeSync } from "@oh-my-pi/pi-tui/theme/loader";
import { currentTheme, setCurrentTheme } from "@oh-my-pi/pi-tui/theme/runtime";
import type { ExecLike } from "../src/bd.ts";
import { overviewText, topicText } from "../src/cli.ts";
import { panelActions } from "../src/command.ts";
import { globalConfigPath, projectConfigPath } from "../src/config.ts";
import { hintRow, type PanelActions, type PanelTab } from "../src/panel.ts";
import { createWidget, panelNode, renderOutputMessage, themeGlyphs, toolCard } from "../src/render.tsx";
import { Factory, resetRegistryForTests } from "../src/state.ts";
import type { ScriptRun, WidgetView } from "../src/ui.ts";
import { spawnExec, tempDir } from "./helpers.ts";

const WIDTHS = [120, 80, 40, 20];
const PRESETS = ["unicode", "nerd", "ascii"] as const;
const original = currentTheme();
const unicodeTheme = () => setCurrentTheme(loadThemeSync("dark", { symbolPreset: "unicode" }));
afterEach(() => setCurrentTheme(original));

function paint(node: JSXNode, columns: number, theme: Theme = currentTheme()) {
	return createTestTerminal(() => ({ dock: node }), { columns, rows: 60, theme });
}

/** The screen at `columns`, after checking that no painted row is wider than the terminal. */
function screenOf(node: () => JSXNode, columns: number): string[] {
	const term = paint(node(), columns);
	try {
		for (const row of term.rows()) expect(visibleWidth(row)).toBeLessThanOrEqual(columns);
		return term.screen().filter(row => row.length > 0);
	} finally {
		term.dispose();
	}
}

const b = (id: string, title = `Title of ${id} that is long enough to be cut on a narrow terminal`) => ({ id, title, status: "open", priority: 1, type: "task" });
const busy: WidgetView = {
	level: "strict",
	claimed: [{ id: "fk-9", bead: { ...b("fk-9"), status: "in_progress" } }],
	ready: [b("fk-1"), b("fk-2"), b("fk-3"), b("fk-4")],
	blockedCount: 1,
	stale: false,
};

describe("widget", () => {
	for (const width of WIDTHS) {
		test(`one row per item, never wrapped, at width ${width}`, () => {
			const widget = createWidget();
			widget.update(busy);
			const rows = screenOf(() => widget.factory(), width);
			// top edge + claimed + 3 ready + "… 1 more ready" + bottom edge (screenOf drops the blank gap row)
			expect(rows).toHaveLength(7);
			expect(rows[0]).toContain("software");
			expect(rows[0]).toStartWith("╭");
			expect(rows.at(-1)).toStartWith("╰");
			if (width >= 40) for (const id of ["fk-9", "fk-1", "fk-2", "fk-3"]) expect(rows.join("\n")).toContain(id);
			// A long title is cut inside the box; the right edge stays.
			if (width <= 40) expect(rows[2]).toMatch(/…\s*│$/);
		});
	}

	test("empty queue shows an explicit empty row", () => {
		const widget = createWidget();
		widget.update({ ...busy, claimed: [], ready: [] });
		const rows = screenOf(() => widget.factory(), 80);
		expect(rows).toHaveLength(3);
		expect(rows[1]).toMatch(/^│ \S.*no ready beads\s*│$/);
	});

	test("a blank row sits above the box, so it never touches the widget stacked above", () => {
		const widget = createWidget();
		widget.update(busy);
		const term = paint(widget.factory(), 80);
		try {
			const screen = term.screen();
			expect(screen[0]?.trim()).toBe("");
			expect(screen[1]).toStartWith("╭");
		} finally {
			term.dispose();
		}
	});

	test("an update repaints the mounted widget; no remount needed", () => {
		const widget = createWidget();
		widget.update(busy);
		const term = paint(widget.factory(), 80);
		try {
			expect(term.screen().join("\n")).not.toContain("fk-7");
			widget.update({ ...busy, ready: [b("fk-7")] });
			term.render();
			expect(term.screen().join("\n")).toContain("fk-7");
		} finally {
			term.dispose();
		}
	});

	for (const preset of PRESETS) {
		test(`ids and priorities line up on screen with the ${preset} preset, wide glyphs included`, () => {
			setCurrentTheme(loadThemeSync("dark", { symbolPreset: preset }));
			const widget = createWidget();
			widget.update({ ...busy, ready: [b("fk-1"), b("fk-long-22")] });
			const rows = screenOf(() => widget.factory(), 120).slice(1, 4);
			const priority = rows.map(row => visibleWidth(row.slice(0, row.indexOf(" P1"))));
			expect(new Set(priority).size).toBe(1);
		});
	}
});

// ---------------------------------------------------------------------------
// The control panel, driven by keys against a real Factory in a temp project
// ---------------------------------------------------------------------------

/** bd answers as an initialized project would; `sh` really runs. */
function fakeExec(state: { installed: boolean; calls: string[] }): ExecLike {
	return async (command, args, options) => {
		state.calls.push([command, ...args].join(" "));
		if (command === "sh") return spawnExec()(command, args, options);
		if (command === "bd" && state.installed) {
			if (args[0] === "version") return { stdout: '{"version":"1.3.4"}', stderr: "", code: 0 };
			if (args[0] === "init") fs.mkdirSync(path.join(options?.cwd ?? ".", ".beads"), { recursive: true });
			return { stdout: args[0] === "init" ? "" : "[]", stderr: "", code: 0 };
		}
		throw new Error(`spawn ${command} ENOENT`);
	};
}

async function project(options: { beads?: boolean; installed?: boolean; config?: object } = {}) {
	resetRegistryForTests();
	const dir = tempDir("osf-panel-");
	if (options.beads !== false) fs.mkdirSync(path.join(dir, ".beads"));
	if (options.config) {
		fs.mkdirSync(path.join(dir, ".omp"));
		fs.writeFileSync(projectConfigPath(dir), JSON.stringify(options.config));
	}
	// The factory is off by default; the global layer turns it on.
	fs.mkdirSync(path.join(dir, "agent"));
	fs.writeFileSync(globalConfigPath(path.join(dir, "agent")), JSON.stringify({ level: "nudge" }));
	const state = { installed: options.installed !== false, calls: [] as string[] };
	const factory = new Factory({ agentDir: path.join(dir, "agent"), cwd: dir, exec: fakeExec(state) });
	await factory.bd.detect();
	factory.detected = true;
	return { dir, factory, state, readProject: () => JSON.parse(fs.readFileSync(projectConfigPath(dir), "utf8")) };
}

/** Open the panel on a test terminal of `rows` x `columns`; `screen()` repaints and returns the visible rows. */
function open(factory: Factory, options: { tab?: PanelTab; setup?: boolean; columns?: number; rows?: number; onLateRun?: (run: ScriptRun) => void; actions?: PanelActions } = {}) {
	let closed = 0;
	const columns = options.columns ?? 100;
	const rows = options.rows ?? 60;
	const node = panelNode(
		options.actions ?? panelActions(factory),
		{
			help: overviewText(),
			...(options.tab ? { tab: options.tab } : {}),
			setup: options.setup === true,
			size: () => ({ columns, rows }),
			...(options.onLateRun ? { onLateRun: options.onLateRun } : {}),
		},
		() => closed++,
	) as UiNode;
	const term = createTestTerminal(() => ({ dock: node }), { columns, rows, theme: currentTheme() });
	term.focus(node);
	const lines = () => {
		term.render();
		// Hint pairs hold together with no-break spaces; tests read them as plain spaces.
		return term.screen().filter(row => row.trim().length > 0).map(row => row.replaceAll("\u00a0", " "));
	};
	const screen = () => lines().join("\n");
	return { term, screen, lines, closed: () => closed };
}

/** Screen text with the frame and wrapping removed, for wrapped prose. */
const flat = (text: string) => text.replace(/[│\n]/g, " ").replace(/\s+/g, " ");

/** Wait for an async panel action (a script, `bd init`) to show its outcome; fails after ~2 s. */
async function until(condition: () => boolean): Promise<void> {
	for (let i = 0; i < 400 && !condition(); i++) await Bun.sleep(5);
	expect(condition()).toBe(true);
}

const TABS = ["overview", "settings", "presets", "scripts", "help"] as const;

describe("panel", () => {
	const unicode = () => setCurrentTheme(loadThemeSync("dark", { symbolPreset: "unicode" }));
	for (const preset of PRESETS) {
		for (const width of WIDTHS) {
			test(`every tab and the setup view fit ${width} columns with the ${preset} preset`, async () => {
				setCurrentTheme(loadThemeSync("dark", { symbolPreset: preset }));
				const { factory } = await project({ config: { scripts: { test: { command: "echo hi", check: true } } } });
				for (const tab of TABS) {
					const node = panelNode(panelActions(factory), { tab, help: overviewText() }, () => undefined);
					const rows = screenOf(() => node, width);
					expect(rows.join("\n")).toContain("Software");
				}
				const { factory: fresh } = await project({ beads: false });
				expect(screenOf(() => panelNode(panelActions(fresh), { setup: true, help: overviewText() }, () => undefined), width).join("\n")).toContain("Software");
			});
		}
	}

	for (const height of [15, 10]) {
		test(`at 120x${height} every view fits the terminal and keeps its frame, notice row and hint row`, async () => {
			unicode();
			const { factory } = await project({ config: { scripts: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`s${i}`, { command: `echo ${i}` }])) } });
			for (const tab of TABS) {
				const { lines } = open(factory, { tab, columns: 120, rows: height });
				const shown = lines();
				expect(shown.length).toBeLessThanOrEqual(height - 1);
				expect(shown[0]).toStartWith("╭─ Software factory");
				expect(shown.at(-1)).toStartWith("╰");
				expect(shown.at(-2)).toContain("close");
			}
			const { factory: fresh } = await project({ beads: false });
			const setup = open(fresh, { setup: true, columns: 120, rows: height }).lines();
			expect(setup.length).toBeLessThanOrEqual(height - 1);
			expect(setup.at(-1)).toStartWith("╰");
		});
	}

	for (const height of [15, 12]) {
		test(`at 120x${height} descriptions give way so Settings shows at least five settings`, async () => {
			const { factory } = await project();
			const { lines } = open(factory, { tab: "settings", columns: 120, rows: height });
			const keys = ["level", "strict.allowPaths", "strict.gateBash", "inject.readyLimit", "stopGate", "shortcut", "widget"];
			const shown = lines().filter(row => keys.some(key => new RegExp(`^│ [❯ ] ${key.replace(".", "\\.")} `).test(row)));
			expect(shown.length).toBeGreaterThanOrEqual(5);
			expect(lines().length).toBeLessThanOrEqual(height - 1);
		});
	}

	test("a long list scrolls with the cursor, marking what is hidden above and below; moves stop at the ends", async () => {
		unicode();
		const { factory } = await project({ config: { scripts: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`s${String(i).padStart(2, "0")}`, { command: `echo ${i}` }])) } });
		const { term, screen } = open(factory, { tab: "scripts", columns: 120, rows: 15 });
		expect(screen()).toContain("❯ s00");
		expect(screen()).toMatch(/… \d+ more below/);
		expect(screen()).not.toContain("more above");
		term.press("end");
		expect(screen()).toContain("❯ s11");
		expect(screen()).toMatch(/… \d+ more above/);
		expect(screen()).not.toContain("more below");
		term.press("down"); // clamped: no wrap to the top
		expect(screen()).toContain("❯ s11");
		term.press("home");
		expect(screen()).toContain("❯ s00");
		term.press("up");
		expect(screen()).toContain("❯ s00");
		term.press("pageDown");
		expect(screen()).not.toContain("❯ s00");
		expect(screen()).toMatch(/❯ s0[1-9]|❯ s1\d/);
	});

	test("the height stays put across tabs and when a notice appears", async () => {
		unicode();
		const { factory } = await project({ config: { scripts: { test: { command: "echo hi" } } } });
		const { term, lines } = open(factory, { columns: 120, rows: 40 });
		const height = lines().length;
		for (let i = 0; i < 4; i++) {
			term.press("right"); // settings, presets, scripts, help
			expect(lines().length).toBe(height);
		}
		term.press("right"); // overview again
		term.press("right");
		term.press("down");
		term.press("down");
		term.press("enter"); // toggles strict.gateBash: a notice appears
		expect(lines().join("\n")).toContain("set strict.gateBash to true");
		expect(lines().length).toBe(height);
	});

	test("the overview: level with its layer, bd, queue, preset, scripts, files relative to the project", async () => {
		unicode();
		const { factory } = await project({ config: { scripts: { test: { command: "echo hi", check: true } } } });
		const text = open(factory).screen();
		const ok = currentTheme().symbols.symbol("status.success");
		expect(text).toContain(`level    ${ok} nudge from global`);
		expect(text).toContain(`bd       ${ok} ready v1.3.4`);
		expect(text).toContain("queue    0 ready · 0 blocked");
		expect(text).toContain("scripts  1 · 1 check");
		expect(text).toContain("project  .omp/software-factory.json");
		const { factory: bare } = await project({ beads: false });
		const fresh = open(bare).screen();
		expect(fresh).toContain("scripts  none");
		expect(fresh).toContain("queue    after setup");
		expect(fresh).not.toContain("stale");
	});

	test("Help shows no layer row and scrolls when the terminal is short", async () => {
		unicode();
		const { factory } = await project();
		const { term, screen } = open(factory, { tab: "help", columns: 120, rows: 15 });
		expect(screen()).not.toContain("writing to");
		expect(screen()).toMatch(/more below/);
		term.press("end");
		expect(screen()).toContain("Keys not shown in the hint row do nothing");
	});

	test("settings: ⏎ and space toggle a true/false in place, one key switches the layer, unset asks first", async () => {
		const { dir, factory, readProject } = await project();
		const { term, screen } = open(factory, { tab: "settings" });
		for (let i = 0; i < 4; i++) term.press("down"); // stopGate
		term.press("enter");
		expect(readProject()).toEqual({ stopGate: false });
		expect(screen()).toContain("set stopGate to false (project)");
		term.press("space");
		expect(readProject()).toEqual({ stopGate: true });

		term.press("l"); // global layer
		expect(screen()).toContain("The project value wins here");
		term.press("enter");
		expect(JSON.parse(fs.readFileSync(globalConfigPath(path.join(dir, "agent")), "utf8"))).toEqual({ stopGate: false });
		expect(screen()).toContain("in effect: true (from project)");

		term.press("l");
		term.press("u"); // the project's true masks the global false: unsetting changes the value in effect
		expect(screen()).toContain("Unset stopGate in project? The value in effect changes.");
		term.press("n");
		expect(readProject()).toEqual({ stopGate: true });
		term.press("u");
		term.press("y");
		await until(() => !fs.existsSync(projectConfigPath(dir)));
		expect(screen()).toContain("in effect: false (from global)");
	});

	for (const [tab, downs] of [["settings", 6], ["scripts", 0]] as const) {
		for (const typed of ["/factory config", "/model"]) {
			test(`stray typing on ${tab}: "${typed}" + Enter writes nothing and keeps the layer; an arrow key re-arms the keys`, async () => {
				const { dir, factory } = await project({ config: { widget: false, scripts: { greet: { command: "echo hi" } } } });
				const before = fs.readFileSync(projectConfigPath(dir), "utf8");
				const ran: string[] = [];
				const actions = { ...panelActions(factory), runScript: async (name: string) => (ran.push(name), factory.runScript(name)) };
				const { term, screen } = open(factory, { tab, actions });
				for (let i = 0; i < downs; i++) term.press("down"); // settings: widget, a true/false
				term.type(typed);
				term.press("enter");
				term.press("space");
				expect(screen()).toContain("typing is ignored here; use the keys below");
				expect(fs.readFileSync(projectConfigPath(dir), "utf8")).toBe(before);
				expect(fs.existsSync(globalConfigPath(path.join(dir, "agent")))).toBe(false);
				expect(ran).toEqual([]);
				expect(screen()).toContain("writing to ◉ project");
				expect(screen()).not.toContain("(project):"); // no field opened
				// An arrow key ends the guard; keys act again.
				term.press(tab === "settings" ? "up" : "down");
				expect(screen()).not.toContain("typing is ignored");
				if (tab === "settings") {
					term.press("down");
					term.press("space");
					expect(JSON.parse(fs.readFileSync(projectConfigPath(dir), "utf8")).widget).toBe(true);
				} else {
					term.press("enter");
					expect(ran).toEqual(["greet"]);
				}
			});
		}
	}

	test("the first cancel key only ends the typing guard; space never opens an editor", async () => {
		const { dir, factory } = await project();
		const { term, screen, closed } = open(factory, { tab: "settings" });
		for (let i = 0; i < 5; i++) term.press("down"); // shortcut, a text setting
		term.press("space");
		expect(screen()).not.toContain("shortcut (project):");
		term.type("/x");
		term.press("escape");
		expect(closed()).toBe(0);
		expect(screen()).not.toContain("typing is ignored");
		term.press("escape");
		expect(closed()).toBe(1);
		expect(fs.existsSync(projectConfigPath(dir))).toBe(false);
	});

	test("the edit field: prefilled, placeholder when empty, Ctrl+U/Ctrl+W/Home/End/Delete/arrows, caret end in view", async () => {
		unicode();
		const { factory, readProject } = await project({ config: { inject: { readyLimit: 12 } } });
		const { term, screen } = open(factory, { tab: "settings", columns: 60 });
		for (let i = 0; i < 3; i++) term.press("down"); // inject.readyLimit
		term.press("enter");
		expect(screen()).toContain("inject.readyLimit (project): 12");
		term.press("ctrl+u");
		expect(screen()).toContain("inherits default: 7");
		term.type("3 4");
		term.press("ctrl+w"); // drops "4"
		term.press("home");
		term.type("1");
		term.press("end");
		term.press("backspace"); // the space
		term.press("left");
		term.press("delete"); // the 3
		term.type("5");
		term.press("enter");
		expect(readProject()).toEqual({ inject: { readyLimit: 15 } });
		// A long value keeps its end (where the caret is) in view.
		for (let i = 0; i < 2; i++) term.press("down"); // shortcut
		term.press("enter");
		term.type(`ctrl+alt+${"x".repeat(80)}end`);
		expect(screen()).toContain("xend");
		expect(screen()).toContain("…");
	});

	test("an invalid value keeps the field open with the reason; a valid one saves and the notice clears on the next move", async () => {
		const { factory, readProject } = await project();
		const { term, screen } = open(factory, { tab: "settings" });
		for (let i = 0; i < 5; i++) term.press("down"); // shortcut
		term.press("enter");
		term.type("nonsense");
		term.press("enter");
		expect(screen()).toContain('shortcut: expected a chord like alt+shift+s');
		expect(screen()).toContain("shortcut (project): nonsense");
		term.press("ctrl+u");
		term.type("ctrl+alt+k");
		term.press("enter");
		expect(readProject()).toEqual({ shortcut: "ctrl+alt+k" });
		expect(screen()).toContain("set shortcut to ctrl+alt+k (project)");
		term.press("up");
		expect(screen()).not.toContain("set shortcut");
	});

	test("a list opens as its own view; ⏎ and d on a glob ask y/n before removing", async () => {
		const { factory, readProject } = await project();
		const { term, screen } = open(factory, { tab: "settings" });
		term.press("down");
		term.press("enter");
		expect(screen()).toContain("inherited by project");
		term.press("a");
		term.type("Specs/**");
		term.press("enter");
		expect(readProject().strict.allowPaths).toEqual([".beads/**", "AGENTS.md", "docs/**", "Specs/**"]);
		term.press("home");
		term.press("enter"); // on .beads/**
		expect(flat(screen())).toContain("Remove .beads/** from strict.allowPaths (project)? strict then gates .beads/ edits until a claim.");
		term.press("n");
		term.press("d");
		term.press("n");
		expect(readProject().strict.allowPaths).toHaveLength(4);
		term.press("d");
		term.press("y");
		await until(() => readProject().strict.allowPaths.length === 3);
		expect(screen()).toContain("strict now gates .beads/ until a claim");
		term.press("escape");
		expect(screen()).toContain("strict.allowPaths  project  AGENTS.md, docs/**, Specs/**");
	});

	test("presets: opens on the one in effect; the line below previews what applying the selected one changes", async () => {
		unicode();
		const { factory, readProject } = await project({ config: { strict: { allowPaths: ["src/gen/**"] } } });
		const { term, screen } = open(factory, { tab: "presets" });
		expect(screen()).toContain(`❯ ${currentTheme().symbols.symbol("status.success")} default`);
		expect(screen()).toContain("default matches the current settings");
		term.press("down");
		expect(flat(screen())).toContain("applying strict to project: level nudge → strict · strict.gateBash false → true");
		term.press("enter");
		expect(readProject()).toEqual({ level: "strict", strict: { allowPaths: ["src/gen/**"], gateBash: true }, stopGate: true, widget: true });
		expect(screen()).toContain("applied preset strict (project): level strict · strict.gateBash true");
		expect(screen()).toContain("strict matches the current settings");
	});

	test("saving a preset says global in the field, re-prompts on a bad name; deleting asks first", async () => {
		const { dir, factory } = await project();
		const { term, screen } = open(factory, { tab: "presets" });
		term.press("s");
		expect(screen()).toContain("name for a new global preset (every project):");
		term.type("Bad Name!");
		term.press("enter");
		expect(screen()).toContain('preset names use letters, digits, - and _ (got "Bad Name!")');
		term.press("ctrl+u");
		term.type("Team");
		term.press("enter");
		expect(screen()).toContain('saved preset team (typed "Team") in the global file, for every project');
		expect(JSON.parse(fs.readFileSync(globalConfigPath(path.join(dir, "agent")), "utf8")).presets.team).toEqual({ level: "nudge", strict: { gateBash: false }, stopGate: true, widget: true });
		term.press("end"); // team, listed last
		term.press("d");
		expect(screen()).toContain("Delete the user preset team (global, every project)?");
		term.press("n");
		expect(fs.readFileSync(globalConfigPath(path.join(dir, "agent")), "utf8")).toContain("team");
		// Deleting the last row keeps the cursor on a row that exists.
		term.press("d");
		term.press("y");
		await until(() => screen().includes("deleted preset team (global)"));
		expect(screen()).toMatch(/❯ .*strict/);
		term.press("up");
		term.press("d"); // built-in: d is not offered and does nothing
		expect(screen()).not.toContain("Delete the user preset");
	});

	test("scripts: add, run with a spinner and its result in place, stop a running one, remove after y", async () => {
		unicode();
		const { factory, readProject } = await project();
		const { term, screen } = open(factory, { tab: "scripts" });
		expect(screen()).toContain("No scripts yet. Press a to add one.");
		term.press("a");
		term.type("Greet");
		term.press("enter");
		term.type("echo Hello --World");
		term.press("enter");
		expect(readProject().scripts).toEqual({ greet: { command: "echo Hello --World", check: false } });
		term.press("enter");
		expect(screen()).toContain("running");
		await until(() => screen().includes("greet passed"));
		expect(screen()).toContain("Hello --World");
		term.press("c");
		expect(readProject().scripts.greet.check).toBe(true);
		term.press("a");
		term.type("slow");
		term.press("enter");
		term.type("sleep 5");
		term.press("enter");
		term.press("end");
		term.press("enter");
		expect(screen()).toContain("x stop");
		term.press("x");
		await until(() => screen().includes("slow stopped"));
		term.press("d");
		expect(screen()).toContain("Remove the script slow from project?");
		term.press("y");
		await until(() => readProject().scripts.slow === undefined);
	});

	test("a script still running when the panel closes posts its result when it finishes", async () => {
		const { factory } = await project({ config: { scripts: { wait: { command: "sleep 0.2; echo done" } } } });
		const late: ScriptRun[] = [];
		const { term, closed } = open(factory, { tab: "scripts", onLateRun: run => late.push(run) });
		term.press("enter");
		term.press("escape");
		expect(closed()).toBe(1);
		await until(() => late.length === 1);
		expect(late[0]).toMatchObject({ name: "wait", code: 0, output: "done\n" });
	});

	test("Esc and Ctrl+C are the same key: each leaves a field, a question or a list first, then closes; releases are ignored", async () => {
		const { factory } = await project();
		for (const cancel of ["escape", "ctrl+c"]) {
			const { term, closed, screen } = open(factory, { tab: "settings" });
			term.press(cancel, { kind: "release" });
			expect(closed()).toBe(0);
			term.press("down");
			term.press("enter"); // open the list
			term.press("enter"); // remove .beads/**? (asks)
			expect(screen()).toContain("Remove .beads/**");
			term.press(cancel);
			expect(screen()).not.toContain("Remove .beads/**");
			term.press("a"); // a field
			term.press(cancel);
			expect(screen()).not.toContain("add to strict.allowPaths");
			expect(closed()).toBe(0);
			term.press(cancel); // the list
			expect(closed()).toBe(0);
			term.press(cancel);
			expect(closed()).toBe(1);
		}
	});

	test("setup: no bd, check again, stealth init (uninterruptible), preset, then the hub", async () => {
		const { dir, factory, state } = await project({ beads: false, installed: false });
		const { term, screen, closed } = open(factory, { setup: true });
		expect(screen()).toContain("not found on PATH");
		term.press("enter"); // Check again: still missing
		await until(() => screen().includes("bd is still not on PATH"));
		state.installed = true;
		term.press("enter");
		await until(() => screen().includes("This project has no Beads database"));
		// bd init waits until released: cancel keys meanwhile do nothing, and the hint says why.
		let release = () => { };
		const gate = new Promise<void>(resolve => (release = resolve));
		const actions = panelActions(factory);
		const slow = { ...actions, initDatabase: async (stealth: boolean) => (await gate, actions.initDatabase(stealth)) };
		const view = open(factory, { setup: true, actions: slow });
		view.term.press("down");
		view.term.press("enter"); // stealth
		expect(view.screen()).toContain("running bd init; this cannot be interrupted");
		view.term.press("escape");
		view.term.press("ctrl+c");
		expect(view.closed()).toBe(0);
		release();
		await until(() => view.screen().includes("How strict should the factory be"));
		expect(state.calls).toContain("bd init --skip-agents --quiet --non-interactive --stealth");
		expect(fs.existsSync(path.join(dir, ".beads"))).toBe(true);
		view.term.press("end"); // preset strict (the last option)
		view.term.press("enter");
		const done = view.screen();
		expect(done).toContain("setup complete");
		expect(done).toContain("(stealth)");
		expect(JSON.parse(fs.readFileSync(projectConfigPath(dir), "utf8")).level).toBe("strict");
		view.term.press("enter"); // open the control panel
		expect(view.screen()).toContain("Overview");
		expect(closed()).toBe(0);
	});
});

describe("tool cards", () => {
	const card = toolCard("factory_status");
	const ready = Array.from({ length: 7 }, (_, i) => b(`fk-${i}`));
	const result = { content: [{ type: "text" as const, text: "state" }], details: { level: "nudge", claimed: [], ready, blockedCount: 0, stale: false } };

	test("call and result are one card: the result draws the head with its final glyph", () => {
		expect(card.mergeCallAndResult).toBe(true);
	});

	for (const preset of PRESETS) {
		for (const width of WIDTHS) {
			test(`collapsed and expanded results fit width ${width} with the ${preset} preset`, () => {
				setCurrentTheme(loadThemeSync("dark", { symbolPreset: preset }));
				const collapsed = screenOf(() => card.renderResult(result, { expanded: false, isPartial: false }), width);
				const expanded = screenOf(() => card.renderResult(result, { expanded: true, isPartial: false }), width);
				// head + 4 beads + "… 3 more" vs head + 7 beads
				expect(collapsed).toHaveLength(6);
				expect(expanded).toHaveLength(8);
				expect(screenOf(() => card.renderCall({}), width)).toHaveLength(1);
			});
		}
	}

	test("an error result renders the head and the error text, not the details", () => {
		const failed = { content: [{ type: "text" as const, text: "Claim failed: fk-1 already claimed by someone" }], details: {}, isError: true };
		const rows = screenOf(() => toolCard("factory_claim").renderResult(failed, { expanded: false, isPartial: false }, undefined, { id: "fk-1" }), 80);
		expect(rows).toEqual([`${currentTheme().symbols.symbol("status.error")} Factory Claim fk-1`, `${currentTheme().symbols.symbol("tree.last")} Claim failed: fk-1 already claimed by someone`]);
	});
});

describe("tab strip at 40 columns", () => {
	for (const tab of ["overview", "settings", "presets", "scripts", "help"] as const) {
		test(`one row with ${tab} active`, async () => {
			unicodeTheme();
			const { factory } = await project();
			const rows = open(factory, { tab, columns: 40, rows: 40 }).lines();
			expect(rows[1]).toMatch(/Ov|Overview/);
			expect(rows[1]).toMatch(/\?|Help/);
			expect(rows[2]).toContain("─");
		});
	}
});

describe("key hints", () => {
	test("a narrow panel wraps the hint row between pairs, never between a key and its label", () => {
		const pairs = [["↑/↓", "move"], ["⏎", "cycle level"], ["u", "unset"], ["l", "layer"], ["⎋", "close"]] as const;
		const text = hintRow(pairs, themeGlyphs(currentTheme()))
			.map(span => span.t)
			.join("");
		for (const width of [16, 20, 36]) {
			for (const row of wrap(text, width)) expect(pairs.some(([key]) => row.trimStart().startsWith(key))).toBe(true);
		}
	});
});

describe("transcript cards", () => {
	for (const width of [120, 40]) {
		test(`help cards align commands and descriptions and wrap long ones instead of cutting them, at ${width} columns`, () => {
			unicodeTheme();
			const text = topicText("config");
			const rows = screenOf(() => renderOutputMessage({ kind: "text", title: "help config", text }, false) as JSXNode, width);
			const all = flat(rows.join("\n"));
			// Nothing is cut with an ellipsis; at 120 columns every word is on screen whole (at 40 a long key may break).
			expect(all).not.toContain("…");
			if (width === 120) for (const word of text.split(/\s+/).filter(w => w.length > 3)) expect(all).toContain(word);
		});
	}

	test("a run result is a card in the run's tone; unreadable details fall back to the host's card", () => {
		setCurrentTheme(loadThemeSync("dark", { symbolPreset: "unicode" }));
		const node = renderOutputMessage({ kind: "run", run: { name: "test", command: "bun test", code: 0, killed: false, output: "12 pass", ms: 1500, timeoutMs: 1 } }, false);
		expect(node).toBeDefined();
		const rows = screenOf(() => node as JSXNode, 60);
		expect(rows[0]).toContain(`factory · ${currentTheme().symbols.symbol("status.success")} script test passed · exit 0 · 1.5s`);
		expect(rows.join("\n")).toContain("12 pass");
		expect(renderOutputMessage({ kind: "nope" }, false)).toBeUndefined();
	});
});
