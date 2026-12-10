#!/usr/bin/env bun
// Regenerates docs/images/*.svg (repo root). Every widget, card and status row comes from the real code: the nodes of
// src/render.tsx and the text of src/ui.ts are painted by pi-tui's own terminal backend (`createTestTerminal`) with
// omp's built-in `dark` theme and the unicode symbol preset, and each picture is drawn from the painted cells.
// Hand-drawn (section "omp stand-ins" below): the window frame, the prompt box under the transcript, and the padded,
// tinted box omp paints around a tool card. Fixed sample data, no clock and no random input: two runs give identical
// files, and test/screenshots.test.ts fails when the committed pictures differ from this script's output.
// Approach, cell metrics and frame follow omp-sidebar-extension's scripts/screenshots.ts (same author, MIT).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jsx, type JSXNode } from "@oh-my-pi/pi-tui";
import { type Cell as TuiCell, cellRow } from "@oh-my-pi/pi-tui/testing/cells";
import { createTestTerminal } from "@oh-my-pi/pi-tui/testing/terminal";
import { padTo } from "@oh-my-pi/pi-tui/text/width";
import { setKeyHintPlatform } from "@oh-my-pi/pi-tui/theme/keys";
import { loadThemeSync } from "@oh-my-pi/pi-tui/theme/loader";
import { currentTheme, setCurrentTheme } from "@oh-my-pi/pi-tui/theme/runtime";
import type { ResolvedTheme } from "@oh-my-pi/pi-tui/theme/theme";
import type { AgentToolResult } from "@oh-my-pi/pi-coding-agent";
import type { Bead } from "../src/bd.ts";
import { overviewText } from "../src/cli.ts";
import { panelActions } from "../src/command.ts";
import type { PanelActions, PanelTab } from "../src/panel.ts";
import { createWidget, panelNode, type ToolCard, themeGlyphs, toolCard } from "../src/render.tsx";
import { Factory } from "../src/state.ts";
import { statusText, type WidgetView } from "../src/ui.ts";

const CELL_WIDTH = 8.4;
const LINE_HEIGHT = 20;
const FONT_SIZE = 14;
const PADDING = 18;
const TITLE_BAR = 34;
const FONT_FAMILY = "ui-monospace, SFMono-Regular, 'Cascadia Mono', 'JetBrains Mono', Menlo, Consolas, monospace";

/** Hero width in columns: 92 * 8.4 + 2 * 18 = 809 px, the README width. */
const HERO_COLUMNS = 92;
/** Half-width pictures for side-by-side pairs (540 px). */
const PAIR_COLUMNS = 60;
const CARD_COLUMNS = 80;

const round = (n: number): number => Math.round(n * 10) / 10;

type Style = { fg: string | null; bg: string | null; bold: boolean; dim: boolean; italic: boolean; underline: boolean };
type Cell = Style & { ch: string };
type Grid = Cell[][];

const PLAIN: Style = { fg: null, bg: null, bold: false, dim: false, italic: false, underline: false };
const blank = (): Cell => ({ ...PLAIN, ch: " " });
const emptyGrid = (cols: number, rows: number): Grid => Array.from({ length: rows }, () => Array.from({ length: cols }, blank));

function check(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Error(`screenshots: ${message}`);
}

// ---------------------------------------------------------------------------------------------- colors

const hex = (r: number, g: number, b: number) => `#${[r, g, b].map(v => v.toString(16).padStart(2, "0")).join("")}`;
const BASIC = [
	"#000000",
	"#cd0000",
	"#00cd00",
	"#cdcd00",
	"#0000ee",
	"#cd00cd",
	"#00cdcd",
	"#e5e5e5",
	"#7f7f7f",
	"#ff0000",
	"#00ff00",
	"#ffff00",
	"#5c5cff",
	"#ff00ff",
	"#00ffff",
	"#ffffff",
];
const LEVELS = [0, 95, 135, 175, 215, 255];
function palette(n: number): string {
	if (n < 16) return BASIC[n] ?? "#000000";
	if (n < 232) {
		const i = n - 16;
		return hex(LEVELS[Math.floor(i / 36)] ?? 0, LEVELS[Math.floor(i / 6) % 6] ?? 0, LEVELS[i % 6] ?? 0);
	}
	const v = 8 + (n - 232) * 10;
	return hex(v, v, v);
}

/** A pi-tui cell color (`""`, `p0`-`p15`, `x16`-`x255`, `#rrggbb`) as a hex color, `null` for the terminal default. */
function color(value: string): string | null {
	if (value === "") return null;
	if (value.startsWith("#")) return value;
	return palette(Number(value.slice(1)));
}

// ---------------------------------------------------------------------------------------------- the real UI

/** omp's built-in dark theme with a symbol preset; built-in, so it never reads the user's files. */
const themeOf = (preset: "unicode" | "ascii"): ResolvedTheme => loadThemeSync("dark", { symbolPreset: preset });

/** Colors of the window chrome and the omp stand-ins. */
interface Frame {
	page: string;
	titleBar: string;
	text: string;
	dim: string;
	accent: string;
	border: string;
}

/** The window chrome is fixed; the rest are the dark theme's own colors. */
function frameOf(theme: ResolvedTheme): Frame {
	return {
		page: "#18181e",
		titleBar: "#121212",
		text: theme.hex("text"),
		dim: theme.hex("dim"),
		accent: theme.hex("accent"),
		border: theme.hex("borderMuted"),
	};
}

/** Rows `node` paints at `columns`, with escapes, blank rows above and below dropped. */
function paintRows(node: JSXNode, columns: number, theme: ResolvedTheme): string[] {
	const term = createTestTerminal(() => ({ dock: node }), { columns, rows: 60, theme });
	try {
		const rows = [...term.rows()];
		const shows = (row: string) => row.replace(/\x1b\[[0-9;:]*m/g, "").trim() !== "";
		const first = rows.findIndex(shows);
		check(first >= 0, "a node painted nothing");
		let last = rows.length - 1;
		while (!shows(rows[last] ?? "")) last--;
		return rows.slice(first, last + 1);
	} finally {
		term.dispose();
	}
}

function toCells(rows: readonly string[], columns: number, inverseFallback: Frame): Grid {
	return rows.map(row => {
		const cells: Cell[] = cellRow(row).map((c: TuiCell) => {
			let s: Style = {
				fg: color(c.fg),
				bg: color(c.bg),
				bold: c.bold,
				dim: c.faint,
				italic: c.italic,
				underline: c.underline > 0,
			};
			if (c.inverse) s = { ...s, fg: s.bg ?? inverseFallback.page, bg: s.fg ?? inverseFallback.text };
			return { ...s, ch: c.ch };
		});
		check(cells.length <= columns, `a row is ${cells.length} cells wide at ${columns} columns`);
		while (cells.length < columns) cells.push(blank());
		return cells;
	});
}

function blit(g: Grid, y: number, rows: Grid, x = 0): void {
	rows.forEach((row, i) => {
		const target = g[y + i];
		if (target) row.forEach((c, j) => (target[x + j] = c));
	});
}

const bead = (id: string, title: string, priority: number, status = "open"): Bead => ({ id, title, status, priority, type: "task" });

const CLAIMED = bead("acme-9k2", "Retry failed webhook deliveries", 1, "in_progress");
const READY = [
	bead("acme-3fd", "Rate-limit the public search endpoint", 0),
	bead("acme-7ua", "Document the export API", 2),
	bead("acme-1qc", "Flaky test in billing/invoice.test.ts", 1),
	bead("acme-5mw", "Upgrade the queue client", 3),
];
const WIDGET: WidgetView = { level: "strict", claimed: [{ id: CLAIMED.id, bead: CLAIMED }], ready: READY, blockedCount: 1, stale: false };

function widgetRows(theme: ResolvedTheme, columns: number): string[] {
	const widget = createWidget();
	widget.update(WIDGET);
	return paintRows(widget.factory(), columns, theme);
}

/** A status string painted the way omp paints an extension status row: the text as is, no styling. */
const statusRow = (text: string, columns: number, theme: ResolvedTheme) => paintRows(jsx("text", { text, wrap: "none" }), columns, theme);

const ok = (details: unknown, text: string) => ({ content: [{ type: "text" as const, text }], details });

// ---------------------------------------------------------------------------------------------- omp stand-ins

/** omp's prompt editor, as in the author's other READMEs: a rounded box with an accent `›`. */
function promptBox(g: Grid, y: number, width: number, frame: Frame): void {
	const put = (x: number, row: number, text: string, fg: string) =>
		[...text].forEach((ch, i) => {
			const target = g[row];
			if (target && x + i < width) target[x + i] = { ...PLAIN, fg, ch };
		});
	put(0, y, `╭${"─".repeat(width - 2)}╮`, frame.border);
	put(0, y + 1, "│", frame.border);
	put(2, y + 1, "›", frame.accent);
	put(width - 1, y + 1, "│", frame.border);
	put(0, y + 2, `╰${"─".repeat(width - 2)}╯`, frame.border);
}

/**
 * The box omp paints around an extension's tool card (`ui/styles/tools/legacy.ts` in omp): one blank row above and
 * below, one column of left padding, every row filled with the card's tint (`toolSuccessBg` or `toolErrorBg`).
 */
function toolBox(card: ToolCard, args: unknown, result: AgentToolResult<unknown>, width: number, theme: ResolvedTheme): string[] {
	// The cards merge call and result: the result draws the head row with its final glyph.
	const lines = paintRows(card.renderResult(result, { expanded: false, isPartial: false }, theme, args), width - 2, theme);
	const tint = result.isError ? "toolErrorBg" : "toolSuccessBg";
	return ["", ...lines.map(line => ` ${line}`), ""].map(row => theme.bg(tint, padTo(row, width)));
}

// ---------------------------------------------------------------------------------------------- scenes

function hero(theme: ResolvedTheme): Grid {
	const frame = frameOf(theme);
	const card = toCells(
		toolBox(toolCard("factory_claim"), { id: CLAIMED.id }, ok({ bead: CLAIMED }, `Claimed ${CLAIMED.id}.`), HERO_COLUMNS, theme),
		HERO_COLUMNS,
		frame,
	);
	const status = toCells(statusRow(statusText("strict", "ready", [CLAIMED.id], READY.length, themeGlyphs(theme)), HERO_COLUMNS, theme), HERO_COLUMNS, frame);
	const widget = toCells(widgetRows(theme, HERO_COLUMNS), HERO_COLUMNS, frame);
	const g = emptyGrid(HERO_COLUMNS, card.length + 1 + 3 + status.length + widget.length);
	blit(g, 0, card);
	promptBox(g, card.length + 1, HERO_COLUMNS, frame);
	blit(g, card.length + 4, status);
	blit(g, card.length + 4 + status.length, widget);
	return g;
}

/** The widget alone; the scene's symbol preset is the only difference between the pair. */
const widgetPicture = (theme: ResolvedTheme): Grid => toCells(widgetRows(theme, PAIR_COLUMNS), PAIR_COLUMNS, frameOf(theme));

/**
 * The control panel over a real Factory in a throwaway project (no bd: `exec` answers as bd 1.3.4 would). The
 * snapshot's machine-specific facts (paths, queue) are pinned so the picture is the same on every machine.
 */
function panelPicture(tab: PanelTab | "setup", theme: ResolvedTheme): Grid {
	const dir = mkdtempSync(join(tmpdir(), "osf-shot-"));
	try {
		mkdirSync(join(dir, ".omp"));
		writeFileSync(
			join(dir, ".omp", "software-factory.json"),
			JSON.stringify({ level: "strict", widget: true, stopGate: true, strict: { gateBash: true }, scripts: { test: { command: "bun test", check: true } } }),
		);
		const exec = async () => ({ stdout: "[]", stderr: "", code: 0 });
		const factory = new Factory({ agentDir: join(dir, "agent"), cwd: dir, exec });
		const real = panelActions(factory);
		const actions: PanelActions = {
			...real,
			data: () => ({
				...real.data(),
				health: tab === "setup" ? "no-database" : "ready",
				version: "1.3.4",
				beadsDir: tab === "setup" ? undefined : ".beads",
				claimed: [CLAIMED.id],
				readyCount: READY.length,
				blockedCount: 1,
				stale: false,
				projectPath: ".omp/software-factory.json",
				globalPath: "~/.omp/agent/software-factory.json",
				cwd: "~/code/acme",
			}),
		};
		const node = panelNode(actions, tab === "setup" ? { setup: true, help: overviewText() } : { tab, help: overviewText() }, () => undefined);
		return toCells(paintRows(node, CARD_COLUMNS, theme), CARD_COLUMNS, frameOf(theme));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

function toolCards(theme: ResolvedTheme): Grid {
	const frame = frameOf(theme);
	const queue = [...READY, bead("acme-8rt", "Remove the legacy CSV importer", 3), bead("acme-2hv", "Tune the cache TTLs", 2)];
	const boxes = [
		toolBox(toolCard("factory_claim"), { id: CLAIMED.id }, ok({ bead: CLAIMED }, `Claimed ${CLAIMED.id}.`), CARD_COLUMNS, theme),
		toolBox(
			toolCard("factory_status"),
			{},
			ok({ level: "strict", claimed: [CLAIMED.id], ready: queue, blockedCount: 1, stale: false }, "state"),
			CARD_COLUMNS,
			theme,
		),
		toolBox(
			toolCard("factory_claim"),
			{ id: "acme-3fd" },
			{ ...ok({ id: "acme-3fd" }, "Claim failed: acme-3fd already claimed by alice"), isError: true },
			CARD_COLUMNS,
			theme,
		),
	].map(rows => toCells(rows, CARD_COLUMNS, frame));
	const g = emptyGrid(CARD_COLUMNS, boxes.reduce((n, b) => n + b.length, 0) + boxes.length - 1);
	let y = 0;
	for (const box of boxes) {
		blit(g, y, box);
		y += box.length + 1;
	}
	return g;
}

interface Scene {
	name: string;
	title: string;
	preset: "unicode" | "ascii";
	build: (theme: ResolvedTheme) => Grid;
}

const SCENES: Scene[] = [
	{ name: "hero", title: "omp — ~/code/acme", preset: "unicode", build: hero },
	{ name: "panel-overview", title: "/factory", preset: "unicode", build: theme => panelPicture("overview", theme) },
	{ name: "panel-settings", title: "/factory config", preset: "unicode", build: theme => panelPicture("settings", theme) },
	{ name: "panel-setup", title: "/factory setup", preset: "unicode", build: theme => panelPicture("setup", theme) },
	{ name: "tool-cards", title: "factory tool cards", preset: "unicode", build: toolCards },
	{ name: "widget-unicode", title: "symbol preset: unicode", preset: "unicode", build: widgetPicture },
	{ name: "widget-ascii", title: "symbol preset: ascii", preset: "ascii", build: widgetPicture },
];

// ---------------------------------------------------------------------------------------------- SVG

type Run = { x: number; cells: Cell[]; s: Style };

function runs(row: Cell[]): Run[] {
	const out: Run[] = [];
	row.forEach((c, x) => {
		const { ch, ...s } = c;
		const last = out.at(-1);
		if (last && JSON.stringify(last.s) === JSON.stringify(s)) last.cells.push(c);
		else out.push({ x, cells: [c], s });
	});
	return out;
}

const escapeXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function attrs(s: Style, frame: Frame): string {
	const a: string[] = [`fill="${s.fg ?? frame.text}"`];
	if (s.dim) a.push('opacity="0.6"');
	if (s.bold) a.push('font-weight="700"');
	if (s.italic) a.push('font-style="italic"');
	if (s.underline) a.push('text-decoration="underline"');
	return a.join(" ");
}

/** Vertical box rules are drawn as lines, so they join up whatever font draws the rest. */
const isRule = (c: Cell): boolean => c.ch === "│";

function gridSvg(title: string, g: Grid, frame: Frame): string {
	const cols = g[0]?.length ?? 0;
	const width = Math.ceil(cols * CELL_WIDTH + PADDING * 2);
	const height = Math.ceil(TITLE_BAR + PADDING * 2 + g.length * LINE_HEIGHT);
	const bgs: string[] = [];
	const rules: string[] = [];
	const texts: string[] = [];
	g.forEach((row, y) => {
		const top = TITLE_BAR + PADDING + y * LINE_HEIGHT;
		row.forEach((c, x) => {
			if (isRule(c))
				rules.push(
					`<rect x="${round(PADDING + (x + 0.5) * CELL_WIDTH - 0.5)}" y="${top}" width="1" height="${LINE_HEIGHT}" fill="${c.fg ?? frame.text}"${c.dim ? ' opacity="0.6"' : ""}/>`,
				);
		});
		for (const run of runs(row.map(c => (isRule(c) ? { ...c, ch: " " } : c)))) {
			if (run.s.bg) {
				bgs.push(
					`<rect x="${round(PADDING + run.x * CELL_WIDTH)}" y="${top}" width="${round(run.cells.length * CELL_WIDTH)}" height="${LINE_HEIGHT}" fill="${run.s.bg}"/>`,
				);
			}
			// Each word is its own <text>, pinned to its column: a font that draws a glyph wider than the cell
			// (arrows, box drawing, emoji) cannot push the rest of the run out of line, and spaces draw nothing.
			let word = 0;
			for (let i = 0; i <= run.cells.length; i++) {
				const cell = run.cells[i];
				if (i < run.cells.length && cell && cell.ch !== " ") continue;
				if (i > word) {
					const text = run.cells
						.slice(word, i)
						.map(c => c.ch)
						.join("");
					texts.push(
						`<text x="${round(PADDING + (run.x + word) * CELL_WIDTH)}" y="${top + FONT_SIZE}" textLength="${round((i - word) * CELL_WIDTH)}" ${attrs(run.s, frame)}>${escapeXml(text)}</text>`,
					);
				}
				word = i + 1;
			}
		}
	});
	const dots = ["#ff5f57", "#febc2e", "#28c840"].map((fill, i) => `<circle cx="${20 + i * 18}" cy="${TITLE_BAR / 2}" r="5.5" fill="${fill}"/>`).join("");
	return [
		`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(title)}">`,
		`<rect width="${width}" height="${height}" rx="10" fill="${frame.page}"/>`,
		`<path d="M0 10a10 10 0 0 1 10-10h${width - 20}a10 10 0 0 1 10 10v${TITLE_BAR - 10}H0z" fill="${frame.titleBar}"/>`,
		dots,
		`<text x="${width / 2}" y="${TITLE_BAR / 2 + 4}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="12" fill="${frame.dim}">${escapeXml(title)}</text>`,
		`<g font-family="${FONT_FAMILY}" font-size="${FONT_SIZE}">`,
		...bgs,
		...rules,
		...texts,
		"</g>",
		`<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="10" fill="none" stroke="${frame.border}"/>`,
		"</svg>",
		"",
	].join("\n");
}

// ---------------------------------------------------------------------------------------------- output

export const OUT_DIR = join(import.meta.dir, "..", "..", "..", "docs", "images");

/** Every picture as `[file name, SVG]`. Leaves the active theme and key-hint platform as it found them. */
export function pictures(): [string, string][] {
	const previous = currentTheme();
	// Key hints in the pictures read as on Linux and Windows (`Ctrl+O`, `Esc`), whatever machine runs this.
	setKeyHintPlatform("linux");
	try {
		return SCENES.map(scene => {
			const theme = themeOf(scene.preset);
			setCurrentTheme(theme);
			return [`${scene.name}.svg`, gridSvg(scene.title, scene.build(theme), frameOf(theme))];
		});
	} finally {
		setKeyHintPlatform(undefined);
		setCurrentTheme(previous);
	}
}

if (import.meta.main) {
	mkdirSync(OUT_DIR, { recursive: true });
	for (const [name, svg] of pictures()) {
		writeFileSync(join(OUT_DIR, name), svg);
		console.log(`wrote docs/images/${name}`);
	}
}
