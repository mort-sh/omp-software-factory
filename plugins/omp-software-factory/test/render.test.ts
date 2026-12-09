/** The pi-tui surfaces painted by pi-tui's real terminal backend, at the widths a user can have. */
import { afterEach, describe, expect, test } from "bun:test";
import type { JSXNode, UiNode } from "@oh-my-pi/pi-tui";
import { createTestTerminal } from "@oh-my-pi/pi-tui/testing/terminal";
import { visibleWidth } from "@oh-my-pi/pi-tui/text/width";
import type { Theme } from "@oh-my-pi/pi-tui/theme/contract";
import { loadThemeSync } from "@oh-my-pi/pi-tui/theme/loader";
import { currentTheme, setCurrentTheme } from "@oh-my-pi/pi-tui/theme/runtime";
import { createWidget, statusPanelNode, toolCard } from "../src/render.tsx";
import type { ReportInput, WidgetView } from "../src/ui.ts";

const WIDTHS = [120, 80, 40, 20];
const original = currentTheme();
afterEach(() => setCurrentTheme(original));

function paint(node: JSXNode, columns: number, theme: Theme = currentTheme()) {
	const term = createTestTerminal(() => ({ dock: node }), { columns, rows: 30, theme });
	return term;
}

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
			// rule + claimed + 3 ready + "+1 more ready"
			expect(rows).toHaveLength(6);
			expect(rows[0]).toContain("software");
			if (width >= 40) for (const id of ["fk-9", "fk-1", "fk-2", "fk-3"]) expect(rows.join("\n")).toContain(id);
			if (width <= 40) expect(rows[2]).toEndWith("…");
		});
	}

	test("empty queue shows an explicit empty row", () => {
		const widget = createWidget();
		widget.update({ ...busy, claimed: [], ready: [] });
		const rows = screenOf(() => widget.factory(), 80);
		expect(rows).toHaveLength(2);
		expect(rows[1]).toContain("no ready beads");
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

	test("glyphs follow a live symbol-preset switch", () => {
		setCurrentTheme(loadThemeSync("dark", { symbolPreset: "unicode" }));
		const widget = createWidget();
		widget.update({ ...busy, claimed: [] });
		const term = paint(widget.factory(), 80);
		try {
			const pending = currentTheme().symbols.symbol("status.pending");
			expect(term.screen()[1]).toStartWith(pending);
			setCurrentTheme(loadThemeSync("dark", { symbolPreset: "ascii" }));
			term.render();
			expect(term.screen()[1]).toStartWith("[ ] fk-1");
		} finally {
			term.dispose();
		}
	});
});

describe("status panel", () => {
	const input: ReportInput = {
		level: "nudge",
		source: "default",
		project: { path: "/very/long/project/path/that/does/not/fit/.omp/software-factory.json" },
		global: { path: "/home/user/.omp/agent/software-factory.json" },
		health: "ready",
		version: "1.3.4",
		beadsDir: "/very/long/project/path/that/does/not/fit/.beads",
		claimed: [],
		readyCount: 2,
		blockedCount: 0,
		stale: false,
	};

	for (const width of WIDTHS) {
		test(`fits width ${width}`, () => {
			const rows = screenOf(() => statusPanelNode(input, () => undefined), width);
			expect(rows.join("\n")).toContain("Software");
		});
	}

	test("Esc, Enter and q close it; other keys do not", () => {
		for (const key of ["escape", "enter", "q"]) {
			let closed = 0;
			const node = statusPanelNode(input, () => closed++) as UiNode;
			const term = paint(node, 80);
			try {
				term.focus(node);
				term.press("x");
				expect(closed).toBe(0);
				term.press(key);
				expect(closed).toBe(1);
			} finally {
				term.dispose();
			}
		}
	});
});

describe("tool cards", () => {
	const card = toolCard("factory_status");
	const ready = Array.from({ length: 7 }, (_, i) => b(`fk-${i}`));
	const result = { content: [{ type: "text" as const, text: "state" }], details: { level: "nudge", claimed: [], ready, blockedCount: 0, stale: false } };

	for (const width of WIDTHS) {
		test(`collapsed and expanded results fit width ${width}`, () => {
			const collapsed = screenOf(() => card.renderResult(result, { expanded: false, isPartial: false }), width);
			const expanded = screenOf(() => card.renderResult(result, { expanded: true, isPartial: false }), width);
			// summary + 4 beads + "+3 more" vs summary + 7 beads
			expect(collapsed).toHaveLength(6);
			expect(expanded).toHaveLength(8);
			expect(screenOf(() => card.renderCall({}), width)).toHaveLength(1);
		});
	}

	test("an error result renders the error text, not the details", () => {
		const failed = { content: [{ type: "text" as const, text: "Claim failed: fk-1 already claimed by someone" }], details: {}, isError: true };
		const rows = screenOf(() => toolCard("factory_claim").renderResult(failed, { expanded: false, isPartial: false }), 80);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toContain("Claim failed: fk-1 already claimed");
	});
});
