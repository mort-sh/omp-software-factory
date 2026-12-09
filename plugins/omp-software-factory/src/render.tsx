/** @jsxImportSource @oh-my-pi/pi-tui */
/**
 * The terminal surfaces: the widget, the `/factory status` panel and the factory_* tool cards.
 * pi-tui nodes over the pure content in ui.ts. Span tokens are painted against the live theme;
 * glyphs are read from `currentTheme()` inside accessors, so a theme or symbol-preset switch
 * repaints them. Text nodes never wrap: the painter truncates each row to the width.
 */
import {
	type AgentToolResult,
	type ExtensionCommandContext,
	formatKeyHint,
	getKeybindings,
	type ToolRenderResultOptions,
} from "@oh-my-pi/pi-coding-agent";
import { type Accessor, computed, Index, type JSXNode, type KeyEvent, signal } from "@oh-my-pi/pi-tui";
import type { Theme } from "@oh-my-pi/pi-tui/theme/contract";
import { currentTheme } from "@oh-my-pi/pi-tui/theme/runtime";
import {
	type FactoryToolName,
	type Glyphs,
	type ReportInput,
	type Row,
	reportFields,
	toolCallRow,
	toolResultRows,
	type WidgetView,
	widgetContent,
} from "./ui.ts";

/** Glyph lookup over `theme`'s symbol preset (pi-tui 19: `theme.symbols.symbol(key)`). */
export function themeGlyphs(theme: Theme): Glyphs {
	// omp-lint-ignore TP006 -- the 18.x lint rule predates pi-tui 19's `Theme.symbols`.
	return key => theme.symbols.symbol(key);
}

function line(row: Row | Accessor<Row>): JSXNode {
	return <text spans={row} wrap="none" truncate="end" />;
}

// ---------------------------------------------------------------------------
// Widget
// ---------------------------------------------------------------------------

/** The belowEditor widget: install `factory` once per session, then feed it with `update`. */
export interface WidgetMount {
	/** Passed to `ctx.ui.setWidget`; returns the widget node. */
	readonly factory: () => JSXNode;
	update(view: WidgetView): void;
}

/** Titled rule, then one row per claimed and top ready bead, or an explicit empty row. */
export function widgetNode(view: Accessor<WidgetView | undefined>): JSXNode {
	const content = computed(() => {
		const current = view();
		return current ? widgetContent(current, themeGlyphs(currentTheme())) : undefined;
	});
	return (
		<col>
			<rule label={() => content()?.header ?? []} />
			<Index each={() => content()?.rows ?? []}>{row => line(row)}</Index>
		</col>
	);
}

export function createWidget(): WidgetMount {
	const view = signal<WidgetView | undefined>(undefined);
	return {
		factory: () => widgetNode(view),
		update: next => view.set(next),
	};
}

// ---------------------------------------------------------------------------
// /factory status
// ---------------------------------------------------------------------------

const CLOSE_KEYS: Readonly<Record<string, true>> = { escape: true, enter: true, q: true };

/** The status card: labelled fields, then a key hint. `close` runs on Esc, Enter or q. */
export function statusPanelNode(input: ReportInput, close: () => void): JSXNode {
	const onKey = (key: KeyEvent): boolean => {
		if (!CLOSE_KEYS[key.id]) return false;
		close();
		return true;
	};
	return (
		<card head={[{ t: "Software factory", s: "accent strong" }]} onKey={onKey}>
			<kv items={() => reportFields(input, themeGlyphs(currentTheme())).map(field => ({ k: field.k, v: field.v }))} />
			{line(() => [
				{ t: formatKeyHint("escape"), s: "dim" },
				{ t: " close", s: "muted" },
			])}
		</card>
	);
}

/** Show the status card as an overlay until the user closes it. Interactive TUI only. */
export async function showStatusPanel(ctx: ExtensionCommandContext, input: ReportInput): Promise<void> {
	await ctx.ui.custom<void>((_ui, _theme, _keybindings, done) => statusPanelNode(input, () => done()), { overlay: true });
}

// ---------------------------------------------------------------------------
// Tool cards
// ---------------------------------------------------------------------------

function expandKey(): string | undefined {
	const key = getKeybindings().keysFor("app.tools.expand")[0];
	return key === undefined ? undefined : formatKeyHint(key);
}

/** The render hooks `registerTool` takes for one factory tool. */
export interface ToolCard {
	renderCall(args: unknown): JSXNode;
	renderResult(result: AgentToolResult<unknown>, options: ToolRenderResultOptions): JSXNode;
}

/** `renderCall` / `renderResult` for one factory tool: a title row, then rows read from `details`. */
export function toolCard(tool: FactoryToolName): ToolCard {
	return {
		renderCall: (args: unknown): JSXNode => line(toolCallRow(tool, args)),
		renderResult: (result: AgentToolResult<unknown>, options: ToolRenderResultOptions): JSXNode => {
			const rows = computed(() =>
				toolResultRows(tool, result, { expanded: options.expanded, glyphs: themeGlyphs(currentTheme()), expandKey: expandKey() }),
			);
			return (
				<col>
					<Index each={rows}>{row => line(row)}</Index>
				</col>
			);
		},
	};
}
