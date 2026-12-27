import { describe, expect, test } from "bun:test";
import { visibleWidth } from "@oh-my-pi/pi-tui/text/width";
import { ThemeSymbols } from "@oh-my-pi/pi-tui/theme/symbols";
import {
	briefValue,
	CARD_COLLAPSED_LIMIT,
	cardText,
	changeText,
	displayPath,
	type Glyphs,
	outputCardOf,
	plain,
	type ReportInput,
	type Row,
	summarizeList,
	runCard,
	statusReport,
	statusText,
	toolCallRow,
	toolResultRows,
	type WidgetView,
	widgetContent,
	widgetLines,
} from "../src/ui.ts";

const presets = ["unicode", "nerd", "ascii"] as const;
const symbolsOf = (preset: (typeof presets)[number]) => new ThemeSymbols({ preset });
const glyphsOf = (symbols: ThemeSymbols): Glyphs => key => (key === "ellipsis" ? symbols.ellipsis : symbols.symbol(key));
const unicode = symbolsOf("unicode");
const ascii = symbolsOf("ascii");
const b = (id: string, priority = 1, title = `T ${id}`) => ({ id, title, status: "open", priority, type: "task" });
const u = glyphsOf(unicode);
const [OK, ERR, WARN, RUN, PEND, OFF, BRANCH, LAST] = ["status.success", "status.error", "status.warning", "status.running", "status.pending", "status.disabled", "tree.branch", "tree.last"].map(u);
const view = (extra: Partial<WidgetView> = {}): WidgetView => ({ level: "nudge", claimed: [], ready: [], blockedCount: 0, stale: false, ...extra });

describe("statusText", () => {
	test("without glyphs it reads as words", () => {
		expect(statusText("strict", "ready", ["bd-a1b2"], 4)).toBe("factory: strict · bd-a1b2 · 4 ready");
		expect(statusText("nudge", "ready", [], 0)).toBe("factory: nudge · 0 ready");
		expect(statusText("nudge", "ready", ["a-1", "a-2", "a-3"], 1)).toBe("factory: nudge · a-1 +2 · 1 ready");
		expect(statusText("off", "ready", ["a-1"], 4)).toBe("factory: off");
	});
	test("strict without a claim says edits are blocked", () => {
		expect(statusText("strict", "ready", [], 2)).toBe("factory: strict · no claim · 2 ready");
	});
	test("no bd and no database read as one state that names /factory setup; a failing bd reads as an error", () => {
		for (const health of ["no-binary", "no-database"] as const) {
			expect(statusText("strict", health, [], 0, u)).toBe("run /factory setup for beads software-factory");
			expect(statusText("off", health, [], 0)).toBe("factory: off");
		}
		expect(statusText("strict", "error", [], 0, undefined, false, "bd")).toBe("factory: bd error");
		expect(statusText("nudge", "ready", ["a-1"], 3, undefined, true)).toBe("factory: sync failed");
		// bd's own problem outranks a failed sync.
		expect(statusText("nudge", "error", [], 0, undefined, true, "bd")).toBe("factory: bd error");
		expect(statusText("off", "ready", [], 0, undefined, true)).toBe("factory: off");
	});
	test("every state carries the theme glyph that matches its meaning", () => {
		expect(statusText("strict", "ready", ["a-1"], 3, u)).toBe(`${OK} factory: strict · ${RUN} a-1 · 3 ready`);
		expect(statusText("strict", "ready", [], 3, u)).toBe(`${OK} factory: strict · ${WARN} no claim · 3 ready`);
		expect(statusText("off", "ready", [], 0, u)).toBe(`${OFF} factory: off`);
		expect(statusText("nudge", "error", [], 0, u, false, "bd")).toBe(`${ERR} factory: bd error`);
	});
	test("the ascii preset swaps glyphs and separator", () => {
		expect(statusText("nudge", "ready", ["a-1"], 1, glyphsOf(ascii))).toBe("[+] factory: nudge - [~] a-1 - 1 ready");
	});
});

describe("widget content", () => {
	test("no surface prints bd internals while setup is required", () => {
		for (const health of ["no-binary", "no-database"] as const) {
			const input: ReportInput = { level: "nudge", source: "default", project: { path: "/p" }, global: { path: "/g" }, health, tracker: "bd", version: "1.3.4", claimed: [], readyCount: 0, blockedCount: 0, stale: true };
			for (const text of [statusText("nudge", health, [], 0, undefined, false, "bd"), statusReport(input)]) expect(text).not.toMatch(/no bd|no-binary|no-database|not initialized/);
			expect(statusReport(input)).toContain("bd       setup required · run /factory setup");
		}
	});
	test("explicit empty state instead of a blank widget", () => {
		const { header, rows } = widgetContent(view());
		expect(plain(header)).toBe("software factory · nudge · 0 ready");
		expect(rows.map(plain)).toEqual(["no ready beads"]);
	});
	test("claimed beads first with a claimed count, then the top ready beads, then the remainder", () => {
		const lines = widgetLines(
			view({
				claimed: [{ id: "p-9", bead: { ...b("p-9"), status: "in_progress" } }, { id: "p-8" }],
				ready: [b("p-1", 0), b("p-9"), b("p-2"), b("p-3"), b("p-4"), b("p-5")],
				blockedCount: 2,
				stale: true,
			}),
		);
		expect(lines).toEqual([
			"software factory · nudge · 2 claimed · 5 ready · 2 blocked · stale",
			"p-9 P1 T p-9 claimed",
			"p-8    claimed",
			"p-1 P0 T p-1",
			"p-2 P1 T p-2",
			"p-3 P1 T p-3",
			"… 2 more ready",
		]);
	});
	test("widgetReadyLimit sets how many ready beads show; the fold row names the expand key", () => {
		const ready = [b("p-1"), b("p-2"), b("p-3"), b("p-4"), b("p-5")];
		expect(widgetLines(view({ ready, readyLimit: 1 }))).toEqual(["software factory · nudge · 5 ready", "p-1 P1 T p-1", "… 4 more ready"]);
		expect(widgetLines(view({ ready, readyLimit: 0, expandKey: "Alt+Shift+R" })).slice(1)).toEqual(["… 5 more ready (Alt+Shift+R to expand)"]);
		expect(widgetLines(view({ ready, readyLimit: 5, expandKey: "Alt+Shift+R" })).at(-1)).toBe("p-5 P1 T p-5");
	});
	test("unfolded, every ready bead shows, then a row that names the key to fold them again", () => {
		const ready = [b("p-1"), b("p-2"), b("p-3"), b("p-4"), b("p-5")];
		const lines = widgetLines(view({ ready, readyLimit: 2, expanded: true, expandKey: "Alt+Shift+R" }));
		expect(lines.slice(1)).toEqual(["p-1 P1 T p-1", "p-2 P1 T p-2", "p-3 P1 T p-3", "p-4 P1 T p-4", "p-5 P1 T p-5", "(Alt+Shift+R to collapse)"]);
		// Nothing was folded, so there is nothing to collapse.
		expect(widgetLines(view({ ready: ready.slice(0, 2), readyLimit: 2, expanded: true, expandKey: "Alt+Shift+R" })).at(-1)).toBe("p-2 P1 T p-2");
		// With no key bound the list still unfolds, with no hint.
		expect(widgetLines(view({ ready, readyLimit: 2, expanded: true })).at(-1)).toBe("p-5 P1 T p-5");
	});
	test("columns line up in every symbol preset, wide glyphs included, and titles stay on one line", () => {
		for (const preset of presets) {
			const glyphs = glyphsOf(symbolsOf(preset));
			const { rows } = widgetContent(
				view({ claimed: [{ id: "a-1", bead: b("a-1") }], ready: [b("long-id-77", 3, "multi\nline\ttitle"), b("x-2")] }),
				glyphs,
				visibleWidth,
			);
			const texts = rows.map(plain);
			// The priority column starts at the same cell on every bead row.
			const starts = texts.map(text => visibleWidth(text.slice(0, text.search(/ P\d/))));
			expect(new Set(starts).size).toBe(1);
			expect(texts[1]).toContain("P3 multi line title");
		}
	});
});

describe("messages", () => {
	test("confirmations stay one line: long lists become a count", () => {
		expect(briefValue(["a", "b"])).toBe("a, b");
		expect(briefValue(["a", "b", "c", "d"])).toBe("4 globs");
		// The layer written decides: no clause. Another layer decides: it says which value applies.
		expect(changeText({ what: "added src/** to strict.allowPaths", scope: "project", effects: [{ key: "strict.allowPaths", value: ["a", "b", "c", "src/**"], source: "project" }] })).toBe(
			"factory: added src/** to strict.allowPaths (project)",
		);
		expect(changeText({ what: "unset widget", scope: "project", effects: [{ key: "widget", value: ["a", "b", "c"], source: "global" }] })).toBe("factory: unset widget (project) · in effect: 3 globs (from global)");
	});
	test("long change lists are summarised to fit one line, always keeping the first", () => {
		const items = ["level nudge → strict", "strict.gateBash false → true", "widget false → true"];
		expect(summarizeList(items, 100)).toBe(items.join(", "));
		expect(summarizeList(items, 40)).toBe("level nudge → strict +2 more");
		expect(summarizeList(items, 60)).toBe("level nudge → strict, strict.gateBash false → true +1 more");
		expect(summarizeList(["a very long first item that is over budget"], 5)).toBe("a very long first item that is over budget");
	});
	test("paths read relative to the project and the home directory", () => {
		expect(displayPath("/p/acme/.omp/software-factory.json", "/p/acme", "/home/me")).toBe(".omp/software-factory.json");
		expect(displayPath("/home/me/.omp/agent/software-factory.json", "/p/acme", "/home/me")).toBe("~/.omp/agent/software-factory.json");
		expect(displayPath("/elsewhere/x", "/p/acme", "/home/me")).toBe("/elsewhere/x");
		expect(displayPath("/home/me/code", "", "/home/me")).toBe("~/code");
	});
	test("a run card shows the verdict, the command and the end of the output; collapsed it names the expand key", () => {
		const output = Array.from({ length: 12 }, (_, i) => `line ${i}`).join("\n");
		const run = { name: "test", command: "bun   test", code: 1, killed: false, output, ms: 2500, timeoutMs: 600_000 };
		const card = runCard(run, { expanded: false, glyphs: u, expandKey: "Ctrl+O" });
		expect(card.tone).toBe("error");
		expect(plain(card.head)).toBe(`${ERR} script test failed · exit 1 · 2.5s`);
		expect(card.rows.map(row => plain(row as Row))).toEqual(["$ bun test", "… 4 earlier lines (Ctrl+O for more)", ...Array.from({ length: 8 }, (_, i) => `line ${i + 4}`)]);
		expect(cardText(runCard(run, { expanded: true }))).toBe(["factory: script test failed · exit 1 · 2.5s", "$ bun test", ...Array.from({ length: 12 }, (_, i) => `line ${i}`)].join("\n"));
	});
	test("persisted output details are decoded defensively", () => {
		// Help text becomes two aligned columns; other lines are prose.
		expect(outputCardOf({ kind: "text", title: "help", text: "intro\n/factory status   show it\n/factory run <name>   run one" }, { expanded: false })?.rows).toEqual([
			{ prose: [{ t: "intro", s: "text" }] },
			{
				kv: [
					[[{ t: "/factory status", s: "accent" }], [{ t: "show it", s: "muted" }]],
					[[{ t: "/factory run <name>", s: "accent" }], [{ t: "run one", s: "muted" }]],
				],
			},
		]);
		expect(outputCardOf({ kind: "run", run: { name: "t", command: "x", code: 0, output: "" } }, { expanded: false })?.tone).toBe("success");
		for (const junk of [undefined, null, 3, { kind: "run" }, { kind: "run", run: { name: 1 } }, { kind: "other" }]) expect(outputCardOf(junk, { expanded: false })).toBeUndefined();
	});
});

describe("tool cards", () => {
	const ok = (details: unknown, text = "ok") => ({ content: [{ type: "text", text }], details });
	test("the call head tolerates partial and missing args", () => {
		expect(plain(toolCallRow("factory_claim", undefined))).toBe("Factory Claim next ready bead");
		expect(plain(toolCallRow("factory_claim", { id: "p-1" }, u))).toBe(`${PEND} Factory Claim p-1`);
		expect(plain(toolCallRow("factory_close", { claimNext: true }))).toBe("Factory Close claimed bead · then claim next");
		expect(plain(toolCallRow("factory_plan", { title: "Epic", children: [{}, {}] }))).toBe("Factory Plan Epic · 2 children");
		expect(plain(toolCallRow("factory_plan", { children: "streaming" }))).toBe("Factory Plan");
		expect(plain(toolCallRow("factory_status", {}))).toBe("Factory Status");
	});
	test("errors: error glyph in the head, the message in the error style; expanded shows the rest", () => {
		const failed = { content: [{ type: "text", text: "Claim failed: already claimed\nby someone" }], details: { id: "p-1" }, isError: true };
		const collapsed = toolResultRows("factory_claim", failed, { expanded: false, glyphs: u }, { id: "p-1" });
		expect(collapsed.map(plain)).toEqual([`${ERR} Factory Claim p-1`, `${LAST} Claim failed: already claimed`]);
		expect(collapsed[1]?.some(s => s.s === "error")).toBe(true);
		expect(toolResultRows("factory_claim", failed, { expanded: true }).map(plain)).toEqual(["Factory Claim next ready bead", "Claim failed: already claimed", "by someone"]);
	});
	test("setup required reads as the one state, not the agent-facing sentence", () => {
		const failed = { content: [{ type: "text", text: "Beads is not set up in this project, so factory tools are unavailable. Ask the user…" }], details: { setupRequired: true }, isError: true };
		expect(toolResultRows("factory_status", failed, { expanded: false, glyphs: u }).map(plain)).toEqual([`${ERR} Factory Status`, `${LAST} setup required · run /factory setup`]);
	});
	test("the status card is a head with facts, then tree rows that collapse and name the expand key", () => {
		const ready = Array.from({ length: CARD_COLLAPSED_LIMIT + 3 }, (_, i) => b(`p-${i}`));
		const result = ok({ level: "nudge", claimed: ["p-0"], ready, blockedCount: 2, stale: false });
		const collapsed = toolResultRows("factory_status", result, { expanded: false, glyphs: u, expandKey: "Ctrl+O" }).map(plain);
		expect(collapsed[0]).toBe(`${OK} Factory Status · nudge · 1 claimed · 6 ready · 2 blocked`);
		expect(collapsed[1]).toBe(`${BRANCH} ${RUN} p-0    claimed`);
		expect(collapsed).toHaveLength(2 + CARD_COLLAPSED_LIMIT + 1);
		expect(collapsed.at(-1)).toBe(`${LAST} … 2 more ready (Ctrl+O to expand)`);
		const expanded = toolResultRows("factory_status", result, { expanded: true, glyphs: u }).map(plain);
		expect(expanded).toHaveLength(2 + 6);
		expect(expanded.at(-1)).toBe(`${LAST} ${PEND} p-6 P1 T p-6`);
	});
	test("claim, close, discover and plan read their details", () => {
		expect(toolResultRows("factory_claim", ok({ bead: b("p-1", 0) }), { expanded: false }).map(plain)).toEqual(["Factory Claim p-1 · P0", "T p-1"]);
		expect(toolResultRows("factory_close", ok({ closed: "p-1", next: b("p-2") }), { expanded: false }).map(plain)).toEqual(["Factory Close p-1 · closed", "next p-2 P1 T p-2"]);
		expect(toolResultRows("factory_discover", ok({ bead: b("p-3"), from: "p-1" }), { expanded: false }).map(plain)).toEqual(["Factory Discover p-3 · from p-1", "P1 T p-3"]);
		const plan = ok({ epic: b("e-1"), children: [b("e-1.1"), b("e-1.2")], problems: ["child 2 (C): dependsOn 9 is not a valid child index"] });
		expect(toolResultRows("factory_plan", plan, { expanded: false }).map(plain)).toEqual(["Factory Plan e-1 T e-1 · 2 children", "e-1.1 P1 T e-1.1", "e-1.2 P1 T e-1.2", "1 problem"]);
		expect(toolResultRows("factory_plan", plan, { expanded: true }).map(plain).at(-1)).toBe("child 2 (C): dependsOn 9 is not a valid child index");
	});
	test("unknown details fall back to the first line the model saw", () => {
		expect(toolResultRows("factory_claim", ok({}, "Claimed p-1 [P1] T.\nmore"), { expanded: false }).map(plain)).toEqual(["Factory Claim next ready bead", "Claimed p-1 [P1] T."]);
		expect(toolResultRows("factory_status", { content: [], details: undefined }, { expanded: false }).map(plain)).toEqual(["Factory Status"]);
	});
});
