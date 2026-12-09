import { describe, expect, test } from "bun:test";
import { ThemeSymbols } from "@oh-my-pi/pi-tui/theme/symbols";
import {
	CARD_COLLAPSED_LIMIT,
	type Glyphs,
	plain,
	type ReportInput,
	reportFields,
	statusReport,
	statusText,
	toolCallRow,
	toolResultRows,
	type WidgetView,
	widgetContent,
	widgetLines,
} from "../src/ui.ts";

const unicode = new ThemeSymbols({ preset: "unicode" });
const ascii = new ThemeSymbols({ preset: "ascii" });
const glyphsOf = (symbols: ThemeSymbols): Glyphs => key => symbols.symbol(key);
const b = (id: string, priority = 1, title = `T ${id}`) => ({ id, title, status: "open", priority, type: "task" });
const u = glyphsOf(unicode);
const [OK, ERR, WARN, RUN, PEND, OFF] = ["status.success", "status.error", "status.warning", "status.running", "status.pending", "status.disabled"].map(u);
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
	test("each bd health reads differently", () => {
		expect(statusText("strict", "no-binary", [], 0)).toBe("factory: no bd");
		expect(statusText("strict", "no-database", [], 0)).toBe("factory: bd not initialized");
		expect(statusText("strict", "error", [], 0)).toBe("factory: bd error");
	});
	test("every state carries the theme glyph that matches its meaning", () => {
		const g = glyphsOf(unicode);
		expect(statusText("strict", "ready", ["a-1"], 3, g)).toBe(`${OK} factory: strict · ${RUN} a-1 · 3 ready`);
		expect(statusText("strict", "ready", [], 3, g)).toBe(`${OK} factory: strict · ${WARN} no claim · 3 ready`);
		expect(statusText("off", "ready", [], 0, g)).toBe(`${OFF} factory: off`);
		expect(statusText("nudge", "no-database", [], 0, g)).toBe(`${WARN} factory: bd not initialized`);
		expect(statusText("nudge", "error", [], 0, g)).toBe(`${ERR} factory: bd error`);
	});
	test("the ascii preset swaps glyphs and separator", () => {
		expect(statusText("nudge", "ready", ["a-1"], 1, glyphsOf(ascii))).toBe("[+] factory: nudge - [~] a-1 - 1 ready");
	});
});

describe("widget content", () => {
	test("explicit empty state instead of a blank widget", () => {
		const { header, rows } = widgetContent(view());
		expect(plain(header)).toBe("software factory · nudge · 0 ready");
		expect(rows.map(plain)).toEqual(["no ready beads"]);
	});
	test("claimed beads first, then the top ready beads, then the remainder count", () => {
		const lines = widgetLines(
			view({
				claimed: [{ id: "p-9", bead: { ...b("p-9"), status: "in_progress" } }, { id: "p-8" }],
				ready: [b("p-1", 0), b("p-9"), b("p-2"), b("p-3"), b("p-4"), b("p-5")],
				blockedCount: 2,
				stale: true,
			}),
		);
		expect(lines).toEqual([
			"software factory · nudge · 5 ready · 2 blocked · stale",
			"p-9 P1 T p-9 claimed",
			"p-8 claimed",
			"p-1 P0 T p-1",
			"p-2 P1 T p-2",
			"p-3 P1 T p-3",
			"+2 more ready",
		]);
	});
	test("rows pair state with a glyph and titles stay on one line", () => {
		const { rows } = widgetContent(view({ claimed: [{ id: "p-1" }], ready: [b("p-2", 1, "multi\nline\ttitle")] }), glyphsOf(unicode));
		expect(rows.map(plain)).toEqual([`${RUN} p-1 claimed`, `${PEND} p-2 P1 multi line title`]);
	});
});

describe("status report", () => {
	const input: ReportInput = {
		level: "strict",
		source: "project",
		project: { path: "/p/.omp/software-factory.json", level: "strict" },
		global: { path: "/a/software-factory.json" },
		health: "ready",
		version: "1.3.4",
		beadsDir: "/p/.beads",
		claimed: ["p-1"],
		readyCount: 3,
		blockedCount: 1,
		stale: false,
	};
	test("plain text keeps its line format", () => {
		expect(statusReport(input)).toBe(
			[
				"effective level: strict",
				"project (/p/.omp/software-factory.json): strict",
				"global  (/a/software-factory.json): default (nudge)",
				"bd: ready (v1.3.4) · /p/.beads",
				"claimed: p-1 · ready: 3 · blocked: 1",
			].join("\n"),
		);
	});
	test("panel fields carry the same facts, with the layer the level comes from", () => {
		const fields = reportFields(input, glyphsOf(unicode));
		expect(fields.map(f => [f.k, plain(f.v)])).toEqual([
			["level", `${OK} strict (project)`],
			["project", "strict  /p/.omp/software-factory.json"],
			["global", "default (nudge)  /a/software-factory.json"],
			["bd", `${OK} ready v1.3.4  /p/.beads`],
			["claimed", `${RUN} p-1`],
			["queue", "3 ready · 1 blocked"],
		]);
	});
	test("without a ready bd there is no claim or queue row, and the error is shown", () => {
		const fields = reportFields({ ...input, health: "error", lastError: "bd timed out", version: undefined, beadsDir: undefined }, glyphsOf(unicode));
		expect(fields.map(f => f.k)).toEqual(["level", "project", "global", "bd"]);
		expect(plain(fields[3]!.v)).toBe(`${ERR} error · bd timed out`);
	});
});

describe("tool cards", () => {
	const ok = (details: unknown, text = "ok") => ({ content: [{ type: "text", text }], details });
	test("call rows tolerate partial and missing args", () => {
		expect(plain(toolCallRow("factory_claim", undefined))).toBe("Factory Claim next ready bead");
		expect(plain(toolCallRow("factory_claim", { id: "p-1" }))).toBe("Factory Claim p-1");
		expect(plain(toolCallRow("factory_close", { claimNext: true }))).toBe("Factory Close claimed bead, then claim next");
		expect(plain(toolCallRow("factory_plan", { title: "Epic", children: [{}, {}] }))).toBe("Factory Plan Epic (2 children)");
		expect(plain(toolCallRow("factory_plan", { children: "streaming" }))).toBe("Factory Plan");
		expect(plain(toolCallRow("factory_status", {}))).toBe("Factory Status");
	});
	test("errors show the first line in the error style; expanded shows the rest", () => {
		const failed = { content: [{ type: "text", text: "Claim failed: already claimed\nby someone" }], details: { id: "p-1" }, isError: true };
		const collapsed = toolResultRows("factory_claim", failed, { expanded: false, glyphs: glyphsOf(unicode) });
		expect(collapsed.map(plain)).toEqual([`${ERR} Claim failed: already claimed`]);
		expect(collapsed[0]?.some(s => s.s === "error")).toBe(true);
		expect(toolResultRows("factory_claim", failed, { expanded: true }).map(plain)).toEqual(["Claim failed: already claimed", "by someone"]);
	});
	test("status card collapses the ready list and names the expand key", () => {
		const ready = Array.from({ length: CARD_COLLAPSED_LIMIT + 3 }, (_, i) => b(`p-${i}`));
		const result = ok({ level: "nudge", claimed: ["p-0"], ready, blockedCount: 2, stale: false });
		const collapsed = toolResultRows("factory_status", result, { expanded: false, expandKey: "Ctrl+O" }).map(plain);
		expect(collapsed[0]).toBe("nudge · 1 claimed · 6 ready · 2 blocked");
		expect(collapsed[1]).toBe("p-0 claimed");
		expect(collapsed).toHaveLength(2 + CARD_COLLAPSED_LIMIT + 1);
		expect(collapsed.at(-1)).toBe("+2 more ready (Ctrl+O to expand)");
		const expanded = toolResultRows("factory_status", result, { expanded: true, expandKey: "Ctrl+O" }).map(plain);
		expect(expanded).toHaveLength(2 + 6);
		expect(expanded.at(-1)).toBe("p-6 P1 T p-6");
	});
	test("claim, close, discover and plan read their details", () => {
		expect(toolResultRows("factory_claim", ok({ bead: b("p-1", 0) }), { expanded: false }).map(plain)).toEqual(["claimed p-1 P0 T p-1"]);
		expect(toolResultRows("factory_close", ok({ closed: "p-1", next: b("p-2") }), { expanded: false }).map(plain)).toEqual(["closed p-1", "next p-2 P1 T p-2"]);
		expect(toolResultRows("factory_discover", ok({ bead: b("p-3"), from: "p-1" }), { expanded: false }).map(plain)).toEqual(["filed p-3 P1 T p-3 · from p-1"]);
		const plan = ok({ epic: b("e-1"), children: [b("e-1.1"), b("e-1.2")], problems: ["child 2 (C): dependsOn 9 is not a valid child index"] });
		expect(toolResultRows("factory_plan", plan, { expanded: false }).map(plain)).toEqual(["epic e-1 P1 T e-1 · 2 children", "e-1.1 P1 T e-1.1", "e-1.2 P1 T e-1.2", "1 problem"]);
		expect(toolResultRows("factory_plan", plan, { expanded: true }).map(plain).at(-1)).toBe("child 2 (C): dependsOn 9 is not a valid child index");
	});
	test("unknown details fall back to the first line the model saw", () => {
		expect(toolResultRows("factory_claim", ok({}, "Claimed p-1 [P1] T.\nmore"), { expanded: false }).map(plain)).toEqual(["Claimed p-1 [P1] T."]);
		expect(toolResultRows("factory_status", { content: [], details: undefined }, { expanded: false })).toEqual([]);
	});
});
