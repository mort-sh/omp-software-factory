/**
 * What the status line, widget, `/factory status` and tool cards say. Pure and host-free:
 * rows are spans of semantic theme tokens (painted by omp against the live theme), glyphs come
 * from a lookup (the live theme's symbol preset in a UI, none elsewhere), and every row also has
 * a plain-text form for RPC, print mode and notifications.
 */
import { type BdHealth, type Bead, isRecord } from "./bd.ts";
import type { Level } from "./config.ts";

/** One styled run: `t` is the text, `s` space-separated theme style tokens. Structurally a pi-tui `TspSpan`. */
export interface Span {
	t: string;
	s?: string;
}
export type Row = readonly Span[];

/** Glyph of a theme symbol key (`status.success`); "" when there is none. */
export type Glyphs = (key: string) => string;
export const noGlyphs: Glyphs = () => "";

export function plain(row: Row): string {
	let out = "";
	for (const span of row) out += span.t;
	return out;
}

/** Bead titles come from user data: one line, collapsed whitespace. */
function oneLine(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

function sep(glyphs: Glyphs): string {
	return glyphs("sep.dot") || " · ";
}

/** `glyph ` in `style`, or nothing when the preset has no glyph for `key`. */
function mark(glyphs: Glyphs, key: string, style: string): Span[] {
	const glyph = glyphs(key);
	return glyph ? [{ t: glyph, s: style }, { t: " " }] : [];
}

const HEALTH_LABEL: Record<Exclude<BdHealth, "ready">, string> = {
	"no-binary": "no bd",
	"no-database": "bd not initialized",
	error: "bd error",
};

function claimSummary(claimed: readonly string[]): string {
	return claimed.length <= 2 ? claimed.join(", ") : `${claimed[0]} +${claimed.length - 1}`;
}

// ---------------------------------------------------------------------------
// Status line
// ---------------------------------------------------------------------------

/**
 * omp strips styling from status text, so meaning rides on words and glyphs:
 * level, bd health, this session's claims (or, in strict mode, that edits are blocked), ready count.
 */
export function statusText(
	level: Level,
	health: BdHealth,
	claimed: readonly string[],
	readyCount: number,
	glyphs: Glyphs = noGlyphs,
): string {
	const tag = (key: string, text: string) => {
		const glyph = glyphs(key);
		return glyph ? `${glyph} ${text}` : text;
	};
	if (level === "off") return tag("status.disabled", "factory: off");
	if (health !== "ready") return tag(health === "error" ? "status.error" : "status.warning", `factory: ${HEALTH_LABEL[health]}`);
	const parts = [tag("status.success", `factory: ${level}`)];
	if (claimed.length > 0) parts.push(tag("status.running", claimSummary(claimed)));
	else if (level === "strict") parts.push(tag("status.warning", "no claim"));
	parts.push(`${readyCount} ready`);
	return parts.join(sep(glyphs));
}

// ---------------------------------------------------------------------------
// Widget
// ---------------------------------------------------------------------------

/** Ready beads the widget lists by default. */
export const WIDGET_READY_LIMIT = 3;

export interface WidgetView {
	level: Level;
	/** This session's claims, with the bead when the snapshot knows it. */
	claimed: readonly { id: string; bead?: Bead }[];
	ready: readonly Bead[];
	blockedCount: number;
	stale: boolean;
}

export interface WidgetContent {
	header: Row;
	rows: Row[];
}

function beadSpans(bead: Bead): Span[] {
	return [
		{ t: bead.id, s: "accent" },
		{ t: ` P${bead.priority}`, s: "muted" },
		...(bead.title ? [{ t: " " }, { t: oneLine(bead.title) }] : []),
	];
}

export function widgetContent(view: WidgetView, glyphs: Glyphs = noGlyphs): WidgetContent {
	const claimedIds = new Set(view.claimed.map(c => c.id));
	const ready = view.ready.filter(b => !claimedIds.has(b.id));
	const shown = ready.slice(0, WIDGET_READY_LIMIT);
	const dot = sep(glyphs);
	const facts = [view.level, `${ready.length} ready`];
	if (view.blockedCount > 0) facts.push(`${view.blockedCount} blocked`);
	const header: Span[] = [
		{ t: "software factory", s: "accent strong" },
		{ t: `${dot}${facts.join(dot)}`, s: "dim" },
		...(view.stale ? [{ t: `${dot}stale`, s: "warning" }] : []),
	];
	const rows: Row[] = [];
	for (const { id, bead } of view.claimed) {
		rows.push([...mark(glyphs, "status.running", "warning"), ...(bead ? beadSpans(bead) : [{ t: id, s: "accent" }]), { t: " claimed", s: "dim" }]);
	}
	for (const bead of shown) rows.push([...mark(glyphs, "status.pending", "muted"), ...beadSpans(bead)]);
	if (ready.length > shown.length) rows.push([{ t: `+${ready.length - shown.length} more ready`, s: "dim" }]);
	if (rows.length === 0) rows.push([...mark(glyphs, "status.info", "muted"), { t: "no ready beads", s: "dim" }]);
	return { header, rows };
}

/** The widget as plain lines (RPC clients draw string widgets only). */
export function widgetLines(view: WidgetView, glyphs: Glyphs = noGlyphs): string[] {
	const { header, rows } = widgetContent(view, glyphs);
	return [plain(header), ...rows.map(plain)];
}

// ---------------------------------------------------------------------------
// /factory status
// ---------------------------------------------------------------------------

export interface ReportInput {
	level: Level;
	/** Which layer the effective level comes from. */
	source: "project" | "global" | "default";
	project: { path: string; level?: Level };
	global: { path: string; level?: Level };
	health: BdHealth;
	version?: string;
	beadsDir?: string;
	lastError?: string;
	claimed: readonly string[];
	readyCount: number;
	blockedCount: number;
	stale: boolean;
}

export interface ReportField {
	k: string;
	v: Row;
}

/** Plain-text report for notifications, RPC and print mode. */
export function statusReport(input: ReportInput): string {
	const lines = [
		`effective level: ${input.level}`,
		`project (${input.project.path}): ${input.project.level ?? "inherit"}`,
		`global  (${input.global.path}): ${input.global.level ?? "default (nudge)"}`,
		`bd: ${input.health}${input.version ? ` (v${input.version})` : ""}${input.beadsDir ? ` · ${input.beadsDir}` : ""}${input.lastError ? ` · ${input.lastError}` : ""}`,
	];
	if (input.health === "ready") {
		lines.push(`claimed: ${input.claimed.join(", ") || "none"} · ready: ${input.readyCount} · blocked: ${input.blockedCount}${input.stale ? " (stale)" : ""}`);
	}
	return lines.join("\n");
}

const HEALTH_MARK: Record<BdHealth, [key: string, style: string]> = {
	ready: ["status.success", "success"],
	"no-binary": ["status.warning", "warning"],
	"no-database": ["status.warning", "warning"],
	error: ["status.error", "error"],
};

/** The same facts as {@link statusReport}, as labelled rows for the status panel. */
export function reportFields(input: ReportInput, glyphs: Glyphs = noGlyphs): ReportField[] {
	const dot = sep(glyphs);
	const levelMark = input.level === "off" ? mark(glyphs, "status.disabled", "dim") : mark(glyphs, "status.success", "success");
	const layer = (value: string, path: string): Row => [{ t: value }, { t: "  " }, { t: path, s: "dim path" }];
	const [healthKey, healthStyle] = HEALTH_MARK[input.health];
	const bd: Span[] = [...mark(glyphs, healthKey, healthStyle), { t: input.health, s: healthStyle }];
	if (input.version) bd.push({ t: ` v${input.version}`, s: "muted" });
	if (input.beadsDir) bd.push({ t: "  " }, { t: input.beadsDir, s: "dim path" });
	if (input.lastError) bd.push({ t: `${dot}${input.lastError}`, s: "error" });
	const fields: ReportField[] = [
		{ k: "level", v: [...levelMark, { t: input.level, s: "strong" }, { t: ` (${input.source})`, s: "dim" }] },
		{ k: "project", v: layer(input.project.level ?? "inherit", input.project.path) },
		{ k: "global", v: layer(input.global.level ?? "default (nudge)", input.global.path) },
		{ k: "bd", v: bd },
	];
	if (input.health === "ready") {
		fields.push({
			k: "claimed",
			v: input.claimed.length > 0 ? [...mark(glyphs, "status.running", "warning"), { t: input.claimed.join(", "), s: "accent" }] : [{ t: "none", s: "dim" }],
		});
		const queue: Span[] = [{ t: `${input.readyCount} ready${dot}${input.blockedCount} blocked` }];
		if (input.stale) queue.push({ t: `${dot}stale`, s: "warning" });
		fields.push({ k: "queue", v: queue });
	}
	return fields;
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

/** The card's first row: tool label plus what the call asked for. `args` may be partial while it streams. */
export function toolCallRow(tool: FactoryToolName, args: unknown): Row {
	const a = isRecord(args) ? args : {};
	let detail: string | undefined;
	switch (tool) {
		case "factory_claim":
			detail = str(a.id) ?? "next ready bead";
			break;
		case "factory_close":
			detail = `${str(a.id) ?? "claimed bead"}${a.claimNext === true ? ", then claim next" : ""}`;
			break;
		case "factory_discover":
			detail = str(a.title);
			break;
		case "factory_plan": {
			const count = Array.isArray(a.children) ? a.children.length : undefined;
			const title = str(a.title);
			detail = title ? `${title}${count === undefined ? "" : ` (${count} ${count === 1 ? "child" : "children"})`}` : undefined;
			break;
		}
		case "factory_status":
			detail = undefined;
	}
	return [{ t: TOOL_LABELS[tool], s: "toolTitle strong" }, ...(detail ? [{ t: " " }, { t: detail, s: "muted" }] : [])];
}

export interface ToolResultLike {
	content?: readonly { type: string; text?: string }[];
	details?: unknown;
	isError?: boolean;
}

export interface CardOptions {
	expanded: boolean;
	glyphs?: Glyphs;
	/** Label of the key that expands tool output (`Ctrl+O`). */
	expandKey?: string;
}

function resultText(result: ToolResultLike): string {
	let out = "";
	for (const part of result.content ?? []) if (part.type === "text" && typeof part.text === "string") out += part.text;
	return out.trim();
}

function moreRow(hidden: number, noun: string, expandKey: string | undefined): Row {
	return [{ t: `+${hidden} more ${noun}`, s: "dim" }, ...(expandKey ? [{ t: ` (${expandKey} to expand)`, s: "dim" }] : [])];
}

function beadRows(list: readonly Bead[], glyphKey: string, style: string, options: CardOptions, noun: string): Row[] {
	const glyphs = options.glyphs ?? noGlyphs;
	const shown = options.expanded ? list : list.slice(0, CARD_COLLAPSED_LIMIT);
	const rows: Row[] = shown.map(b => [...mark(glyphs, glyphKey, style), ...beadSpans(b)]);
	if (shown.length < list.length) rows.push(moreRow(list.length - shown.length, noun, options.expandKey));
	return rows;
}

/** Rows under the call row. Reads only `details` (and the error text); the LLM-facing `content` is never rewritten. */
export function toolResultRows(tool: FactoryToolName, result: ToolResultLike, options: CardOptions): Row[] {
	const glyphs = options.glyphs ?? noGlyphs;
	const text = resultText(result);
	if (result.isError) {
		const [first = "failed", ...rest] = text.split("\n");
		const rows: Row[] = [[...mark(glyphs, "status.error", "error"), { t: oneLine(first), s: "error" }]];
		if (options.expanded) for (const line of rest) if (line.trim()) rows.push([{ t: oneLine(line), s: "dim" }]);
		return rows;
	}
	const d = isRecord(result.details) ? result.details : {};
	const dot = sep(glyphs);
	const done = mark(glyphs, "status.success", "success");
	switch (tool) {
		case "factory_status": {
			if (!Array.isArray(d.ready)) break;
			const claimed = Array.isArray(d.claimed) ? d.claimed.filter((id): id is string => typeof id === "string") : [];
			const ready = beads(d.ready).filter(b => !claimed.includes(b.id));
			const facts = [`${claimed.length} claimed`, `${ready.length} ready`];
			if (typeof d.blockedCount === "number") facts.push(`${d.blockedCount} blocked`);
			const summary: Span[] = [...done, { t: typeof d.level === "string" ? d.level : "factory", s: "strong" }, { t: `${dot}${facts.join(dot)}`, s: "muted" }];
			if (d.stale === true) summary.push({ t: `${dot}stale`, s: "warning" });
			const rows: Row[] = [summary];
			for (const id of claimed) rows.push([...mark(glyphs, "status.running", "warning"), { t: id, s: "accent" }, { t: " claimed", s: "dim" }]);
			rows.push(...beadRows(ready, "status.pending", "muted", options, "ready"));
			return rows;
		}
		case "factory_claim": {
			const bead = beadOf(d.bead);
			if (!bead) break;
			return [[...done, { t: "claimed ", s: "success" }, ...beadSpans(bead)]];
		}
		case "factory_close": {
			const closed = str(d.closed);
			if (!closed) break;
			const rows: Row[] = [[...done, { t: "closed ", s: "success" }, { t: closed, s: "accent" }]];
			const next = beadOf(d.next);
			if (next) rows.push([...mark(glyphs, "status.running", "warning"), { t: "next ", s: "warning" }, ...beadSpans(next)]);
			return rows;
		}
		case "factory_discover": {
			const bead = beadOf(d.bead);
			if (!bead) break;
			const from = str(d.from);
			return [[...done, { t: "filed ", s: "success" }, ...beadSpans(bead), ...(from ? [{ t: `${dot}from ${from}`, s: "dim" }] : [])]];
		}
		case "factory_plan": {
			const epic = beadOf(d.epic);
			if (!epic) break;
			const children = beads(d.children);
			const problems = Array.isArray(d.problems) ? d.problems.filter((p): p is string => typeof p === "string") : [];
			const rows: Row[] = [[...done, { t: "epic ", s: "success" }, ...beadSpans(epic), { t: `${dot}${children.length} children`, s: "muted" }]];
			rows.push(...beadRows(children, "status.pending", "muted", options, "children"));
			if (problems.length > 0) {
				const warn = mark(glyphs, "status.warning", "warning");
				if (options.expanded) for (const p of problems) rows.push([...warn, { t: oneLine(p), s: "warning" }]);
				else rows.push([...warn, { t: `${problems.length} ${problems.length === 1 ? "problem" : "problems"}`, s: "warning" }, ...(options.expandKey ? [{ t: ` (${options.expandKey} to expand)`, s: "dim" }] : [])]);
			}
			return rows;
		}
	}
	// Unknown details (an older session, a thrown tool): fall back to the text the model saw.
	return text ? [[{ t: oneLine(text.split("\n")[0] ?? ""), s: "muted" }]] : [];
}
