/** @jsxImportSource @oh-my-pi/pi-tui */
/**
 * The terminal surfaces: the widget, the `/factory` control panel (with its setup view), the
 * factory_* tool cards and the transcript cards for `/factory` output. pi-tui nodes over the pure
 * content in ui.ts and panel.ts. Span tokens are painted against the live theme; glyphs, key labels
 * and cell widths are read inside accessors from `currentTheme()`, so a theme or symbol-preset
 * switch repaints them. Rows never wrap unless they are prose; the painter cuts them to the width.
 */
import {
	type AgentToolResult,
	type ExtensionCommandContext,
	formatKeyHint,
	getKeybindings,
	type KeybindingsManager,
	type ToolRenderResultOptions,
} from "@oh-my-pi/pi-coding-agent";
import { type Accessor, computed, effect, Index, type JSXNode, type KeyEvent, onCleanup, type PasteEvent, Show, signal, untrack } from "@oh-my-pi/pi-tui";
import { visibleWidth, wrap } from "@oh-my-pi/pi-tui/text/width";
import type { Theme } from "@oh-my-pi/pi-tui/theme/contract";
import { currentTheme } from "@oh-my-pi/pi-tui/theme/runtime";
import { installCommand } from "./bd.ts";
import { NAME_RE, nextLevel, type Scope, type SettingKey } from "./config.ts";
import {
	applyEdit,
	CHECK_AGAIN,
	CLOSE,
	confirmHints,
	type EditBuffer,
	type EditOp,
	editHints,
	editLine,
	editOf,
	fitView,
	helpView,
	hintPairs,
	hintRow,
	hubBindings,
	INIT,
	INIT_STEALTH,
	listItemsOf,
	listView,
	type Move,
	moveIndex,
	type Notice,
	noticeLine,
	OPEN_PANEL,
	overviewView,
	PANEL_TABS,
	type PanelAction,
	type PanelActions,
	type PanelData,
	type PanelKey,
	type PanelKeys,
	type PanelLine,
	type PanelTab,
	type PanelView,
	presetsView,
	type RowFacts,
	type RunState,
	route,
	scriptsView,
	selectableCount,
	settingsView,
	setupBindings,
	setupOptions,
	setupStep,
	setupView,
	guardTyping,
	tabLabels,
	TYPING_IGNORED,
	unsetChangesEffect,
} from "./panel.ts";
import {
	type CardRow,
	type FactoryToolName,
	formatValue,
	type Glyphs,
	isRow,
	type Measure,
	type OutputCard,
	outputCardOf,
	type Row,
	type ScriptRun,
	sep,
	toolCallRow,
	toolResultRows,
	type WidgetView,
	widgetContent,
} from "./ui.ts";

/** Glyph lookup over `theme`'s symbol preset (pi-tui 19: `theme.symbols.symbol(key)`), plus its ellipsis. */
export function themeGlyphs(theme: Theme): Glyphs {
	// omp-lint-ignore TP006 -- the 18.x lint rule predates pi-tui 19's `Theme.symbols`.
	return key => (key === "ellipsis" ? theme.symbols.ellipsis : theme.symbols.symbol(key));
}

/** Terminal cell width (wide glyphs such as `⏳` take two cells). */
export const cells: Measure = text => visibleWidth(text);

function line(row: Row | Accessor<Row>): JSXNode {
	return <text spans={row} wrap="none" truncate="end" />;
}

function panelLine(item: Accessor<PanelLine>): JSXNode {
	return (
		<text
			spans={() => item().row}
			wrap={() => (item().fit === "wrap" ? "word" : "none")}
			truncate={() => (item().fit === "wrap" ? undefined : "end")}
		/>
	);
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

/**
 * omp's rounded box: the header facts in the top edge, one row per claimed and top ready bead (or an explicit empty
 * row) inside, the border in the warning tone while setup is required or the data is stale.
 */
export function widgetNode(view: Accessor<WidgetView | undefined>): JSXNode {
	const content = computed(() => {
		const current = view();
		return current ? widgetContent(current.expandKey ? { ...current, expandKey: formatKeyHint(current.expandKey) } : current, themeGlyphs(currentTheme()), cells) : undefined;
	});
	// One blank row first: the host gives below-prompt widgets no gap, and the box would touch the widget above it.
	return (
		<col>
			<text text=" " />
			<card head={() => content()?.header ?? []} tone={() => content()?.tone}>
				<Index each={() => content()?.rows ?? []}>{row => line(row)}</Index>
			</card>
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
// The /factory control panel
// ---------------------------------------------------------------------------

/** Key labels from the live keymap and symbol preset. */
function panelKeys(keybindings: KeybindingsManager): PanelKeys {
	const key = (action: Parameters<KeybindingsManager["keysFor"]>[0], fallback: string) => formatKeyHint(keybindings.keysFor(action)[0] ?? fallback);
	const cancels = keybindings.keysFor("tui.select.cancel");
	return {
		up: key("tui.select.up", "up"),
		down: key("tui.select.down", "down"),
		confirm: key("tui.select.confirm", "enter"),
		cancel: key("tui.select.cancel", "escape"),
		cancelAll: cancels.length > 0 ? cancels.map(k => formatKeyHint(k)).join("/") : formatKeyHint("escape"),
		left: formatKeyHint("left"),
		right: formatKeyHint("right"),
		space: formatKeyHint("space"),
	};
}

export interface PanelOptions {
	/** The tab the hub opens on. */
	tab?: PanelTab;
	/** Open the setup view (the hub follows once setup is done). */
	setup?: boolean;
	/** The `/factory help` overview, shown on the Help tab. */
	help: string;
	keybindings?: KeybindingsManager;
	/** The terminal's size (`ui.size()`, reactive); without it the panel takes the height its content needs. */
	size?: () => { readonly columns: number; readonly rows: number };
	/** A script still running when the panel closes: its result, when it finishes. */
	onLateRun?: (run: ScriptRun) => void;
}

/** Terminal rows the panel leaves free for the host's chrome around an overlay. */
const SCREEN_MARGIN = 1;
/** Cells the card's frame takes from each row (`│ ` and ` │`). */
const FRAME_CELLS = 4;

/** An inline text field: what it asks, its buffer, a placeholder, and what saving does (an error keeps it open). */
interface Edit {
	label: string;
	buffer: EditBuffer;
	placeholder?: string;
	commit(text: string): Notice | Edit;
}

/** A yes/no question asked inline. */
interface Confirm {
	question: string;
	yes(): Notice | Promise<Notice>;
}

const isEdit = (value: Notice | Edit): value is Edit => "commit" in value;

const plainOf = (row: Row): string => row.map(span => span.t).join("");

/** Editing keys of the host's keymap (`tui.editor.*`), with the plain keys as a fallback. */
const EDIT_ACTIONS: readonly (readonly [Parameters<KeybindingsManager["matches"]>[1], EditOp, string?])[] = [
	["tui.editor.deleteCharBackward", "backspace", "backspace"],
	["tui.editor.deleteCharForward", "delete", "delete"],
	["tui.editor.deleteToLineStart", "deleteToStart"],
	["tui.editor.deleteToLineEnd", "deleteToEnd"],
	["tui.editor.deleteWordBackward", "deleteWordBackward"],
	["tui.editor.cursorWordLeft", "wordLeft"],
	["tui.editor.cursorWordRight", "wordRight"],
	["tui.editor.cursorLeft", "left", "left"],
	["tui.editor.cursorRight", "right", "right"],
	["tui.editor.cursorLineStart", "home", "home"],
	["tui.editor.cursorLineEnd", "end", "end"],
];

/**
 * The control panel: tabs (Overview, Settings, Presets, Scripts, Help) over one frame, or the setup view while Beads
 * is not set up. What each key does in each context, how the cursor moves, the scroll window and the line editor
 * are the pure functions of panel.ts; this wires them to signals. `close` runs on the bound cancel keys once nothing
 * is being edited, asked or listed.
 */
export function panelNode(actions: PanelActions, options: PanelOptions, close: () => void): JSXNode {
	const keybindings = options.keybindings ?? getKeybindings();
	const data = signal<PanelData>(actions.data());
	const setup = signal(options.setup === true);
	const tab = signal<PanelTab>(options.tab ?? "overview");
	const scope = signal<Scope>("project");
	// The presets tab opens on the preset in effect; every tab keeps its cursor while the panel is open.
	const cursors = signal<Record<PanelTab, number>>({ overview: 0, settings: 0, presets: Math.max(0, data.peek().presets.findIndex(p => p.current)), scripts: 0, help: 0 });
	const notice = signal<Notice | undefined>(undefined);
	const ignoringTyping = signal(false);
	const edit = signal<Edit | undefined>(undefined);
	const confirm = signal<Confirm | undefined>(undefined);
	const listKey = signal<SettingKey | undefined>(undefined);
	const listCursor = signal(0);
	const runs = signal<Record<string, RunState>>({});
	const frame = signal(0);
	// Help scrolls a window kept outside signals; this repaints it.
	const scrolled = signal(0);
	// Setup view state.
	const levelChosen = signal(false);
	const stealth = signal(false);
	const setupSelected = signal(0);
	const busy = signal<string | undefined>(undefined);
	const setupError = signal<string | undefined>(undefined);
	const done = signal<string | undefined>(undefined);
	const installers = signal<string[]>([]);
	// Not reactive: where each view's window starts, the body rows last shown (a page), the tallest panel so far.
	const tops = new Map<string, number>();
	let pageRows = 5;
	let stableRows = 0;
	let closed = false;
	const stops = new Map<string, AbortController>();

	const glyphs = () => themeGlyphs(currentTheme());
	const keys = () => panelKeys(keybindings);
	const finish = () => {
		closed = true;
		close();
	};

	const listInfo = computed(() => {
		const key = listKey();
		return key ? data().settings.find(s => s.key === key) : undefined;
	});
	const listItems = computed(() => {
		const info = listInfo();
		return info ? listItemsOf(info, scope()) : [];
	});

	/** After an action the lists can shrink (a preset or script deleted): keep every cursor on a row that exists. */
	const reload = () => {
		const next = actions.data();
		data.set(next);
		cursors.update(all => {
			const out = { ...all };
			for (const t of PANEL_TABS) out[t.id] = Math.min(all[t.id], Math.max(0, selectableCount(t.id, next) - 1));
			return out;
		});
		listCursor.set(Math.min(untrack(listCursor), untrack(listItems).length));
	};
	const say = (next: Notice) => {
		notice.set(next);
		reload();
	};
	const failure = (error: unknown): Notice => ({ text: error instanceof Error ? error.message : String(error), tone: "error" });
	const attempt = (run: () => Notice): void => {
		try {
			say(run());
		} catch (error) {
			say(failure(error));
		}
	};
	const ask = (question: string, yes: () => Notice | Promise<Notice>) => confirm.set({ question, yes });
	const attemptAsync = async (label: string | undefined, run: () => Promise<void>): Promise<void> => {
		if (label) busy.set(label);
		try {
			await run();
		} catch (error) {
			setupError.set(failure(error).text);
		} finally {
			busy.set(undefined);
			reload();
		}
	};

	const loadInstallers = () => {
		void actions.installers().then(
			list => installers.set(list),
			() => installers.set([]),
		);
	};
	if (untrack(setup) && untrack(data).health === "no-binary") loadInstallers();

	const step = computed(() => setupStep(data().health, levelChosen()));
	const stepOptions = computed(() => setupOptions(step(), data(), installers()));

	// The spinner glyph steps while a script or a setup process runs.
	const anyRunning = computed(() => busy() !== undefined || Object.values(runs()).some(r => r.running));
	effect(() => {
		if (!anyRunning()) return;
		const timer = setInterval(() => frame.update(n => n + 1), 100);
		onCleanup(() => clearInterval(timer));
	});
	const spinner = () => {
		const frames = currentTheme().symbols.spinnerFrames;
		return frames[frame() % Math.max(1, frames.length)] ?? "*";
	};

	// --- what is on screen ---------------------------------------------------

	const columns = () => options.size?.().columns;
	const contentWidth = () => Math.max(8, (columns() ?? 200) - FRAME_CELLS);
	const heightOf = (item: PanelLine): number => (item.fit === "wrap" ? Math.max(1, wrap(plainOf(item.row), contentWidth()).length) : 1);

	const rowFacts = computed<RowFacts | undefined>(() => {
		const d = data();
		const at = cursors()[tab()];
		if (listKey()) return { addRow: listCursor() >= listItems().length };
		switch (tab()) {
			case "settings": {
				const info = d.settings[at];
				return info ? { kind: info.kind } : undefined;
			}
			case "presets": {
				const preset = d.presets[at];
				return preset ? { builtin: preset.builtin } : undefined;
			}
			case "scripts": {
				const script = d.scripts[at];
				return script ? { running: runs()[script.name]?.running === true } : undefined;
			}
			default:
				return {};
		}
	});
	const bindings = computed(() => (setup() ? setupBindings(busy(), keys()) : hubBindings({ tab: tab(), listOpen: listKey() !== undefined, row: rowFacts() }, keys())));

	/** The view a tab shows now. */
	const viewOf = (which: PanelTab): PanelView => {
		const g = glyphs();
		const d = data();
		const at = cursors()[which];
		switch (which) {
			case "overview":
				return overviewView(d, scope(), g, cells);
			case "settings": {
				const info = listInfo();
				return info && which === tab() ? listView(info, listCursor(), scope(), g, cells) : settingsView(d, at, scope(), g, cells);
			}
			case "presets": {
				const chosen = d.presets[at];
				return presetsView(d, at, scope(), chosen ? actions.previewPreset(chosen.name, scope()) : [], g, cells);
			}
			case "scripts":
				return scriptsView(d, at, scope(), runs(), spinner(), g, cells);
			case "help":
				return helpView(options.help, keys(), g);
		}
	};
	const currentView = (): PanelView => {
		if (setup()) {
			return setupView(
				{ step: step(), options: stepOptions(), selected: setupSelected(), stealth: stealth(), busy: busy(), error: setupError(), done: done() },
				data(),
				spinner(),
				glyphs(),
				cells,
			);
		}
		return viewOf(tab());
	};
	/** What an open field or question adds under the view. */
	const extras = (): PanelLine[] => {
		const field = edit();
		const question = confirm();
		const out: PanelLine[] = [];
		if (field) out.push({ row: [{ t: " " }] }, editLine(field.label, field.buffer, contentWidth(), field.placeholder, glyphs(), cells));
		if (question) out.push({ row: [{ t: " " }] }, { row: [{ t: question.question, s: "warning" }], fit: "wrap" });
		return out;
	};

	const hints = computed<Row>(() => {
		const k = keys();
		if (edit()) return hintRow(editHints(k), glyphs());
		if (confirm()) return hintRow(confirmHints(k), glyphs());
		return hintRow(hintPairs(bindings()), glyphs());
	});

	const tabStrip = computed(() => tabLabels(tab(), contentWidth(), cells));

	/** Rows around the content: the frame, the tab strip and its rule, the notice row, the rule and the hint row. */
	const chromeRows = (withRules: boolean): number => {
		const width = contentWidth();
		const rules = withRules ? (setup() ? 1 : 2) : 0;
		const tabsRows = setup() ? 0 : tabStrip().fits ? 1 : 2;
		return 2 + tabsRows + 1 + rules + Math.max(1, wrap(plainOf(hints()), width).length);
	};
	/** On a short terminal the two rules give their rows to the list (five rows and its markers). */
	const compact = computed(() => {
		const size = options.size?.();
		return size !== undefined && size.rows - SCREEN_MARGIN - chromeRows(true) < 7;
	});

	const lines = computed<PanelLine[]>(() => {
		const view = currentView();
		const withExtras: PanelView = { ...view, foot: [...view.foot, ...extras()] };
		const size = options.size?.();
		const key = setup() ? "setup" : listKey() ? `list:${listKey()}` : tab();
		scrolled();
		const top = tops.get(key) ?? 0;
		if (!size) return fitView(withExtras, undefined, top, heightOf, glyphs()).lines;
		const room = Math.max(2, size.rows - SCREEN_MARGIN - chromeRows(!compact()));
		// One height per session: the tallest of the hub's tabs (help scrolls), never shrinking, within the terminal.
		const natural = (v: PanelView) => [...v.head, ...v.body, ...v.foot].reduce((n, l) => n + heightOf(l), 0);
		const others = PANEL_TABS.filter(t => t.id !== "help").map(t => natural(untrack(() => viewOf(t.id))));
		// Help is long and scrolls inside the height of the other tabs.
		const tallest = setup() ? natural(withExtras) : Math.max(tab() === "help" ? 0 : natural(withExtras), ...others);
		stableRows = Math.min(room, Math.max(stableRows, tallest));
		const fitted = fitView(withExtras, stableRows, top, heightOf, glyphs());
		tops.set(key, fitted.top);
		const headRows = withExtras.head.reduce((n, l) => n + heightOf(l), 0);
		pageRows = Math.max(1, stableRows - headRows - 2);
		return fitted.lines;
	});

	const head = computed<Row>(() => [{ t: "Software factory", s: "accent strong" }, ...(setup() ? [{ t: `${sep(glyphs())}setup`, s: "accent" }] : [])]);
	const noticeRow = computed<Row>(() => {
		if (ignoringTyping()) return noticeLine({ text: TYPING_IGNORED, tone: "warning" }, glyphs()).row;
		const current = notice();
		return current ? noticeLine(current, glyphs()).row : [{ t: " " }];
	});

	// --- actions ------------------------------------------------------------

	const is = (key: KeyEvent, action: Parameters<KeybindingsManager["matches"]>[1]) => keybindings.matches(key, action);
	const typed = (key: KeyEvent): string | undefined => (key.text !== undefined && key.text.length > 0 && !/^(ctrl|alt|super)\+/.test(key.id) ? key.text : undefined);

	/** A key press as panel.ts names it; undefined for keys no table can use. */
	const panelKeyOf = (key: KeyEvent): PanelKey | undefined => {
		if (is(key, "tui.select.cancel")) return "cancel";
		if (is(key, "tui.select.confirm")) return "confirm";
		if (is(key, "tui.select.up")) return "up";
		if (is(key, "tui.select.down")) return "down";
		if (is(key, "tui.select.pageUp")) return "pageUp";
		if (is(key, "tui.select.pageDown")) return "pageDown";
		const named: Readonly<Record<string, PanelKey>> = { home: "home", end: "end", left: "left", right: "right", tab: "tab", "shift+tab": "shiftTab", space: "space" };
		if (named[key.id]) return named[key.id];
		const text = typed(key);
		// Several characters at once is typing too: no table binds them, so the guard catches it.
		if (text === undefined) return undefined;
		return [...text].length === 1 ? `letter:${text.toLowerCase()}` : "letter:…";
	};

	const move = (to: Move) => {
		if (setup()) {
			setupSelected.set(moveIndex(setupSelected(), stepOptions().length, to, pageRows));
			return;
		}
		if (listKey()) {
			listCursor.set(moveIndex(listCursor(), listItems().length + 1, to, pageRows));
			return;
		}
		if (tab() === "help") {
			// Help has no cursor: keys scroll its window (scrollWindow clamps it at the end).
			const current = tops.get("help") ?? 0;
			const next = to === "home" ? 0 : to === "end" ? Number.MAX_SAFE_INTEGER : to === "pageUp" ? current - pageRows : to === "pageDown" ? current + pageRows : current + to;
			tops.set("help", Math.max(0, next));
			scrolled.update(n => n + 1);
			return;
		}
		const count = selectableCount(tab(), data());
		cursors.update(all => ({ ...all, [tab()]: moveIndex(all[tab()], count, to, pageRows) }));
	};

	const switchTab = (by: 1 | -1) => {
		listKey.set(undefined);
		const index = PANEL_TABS.findIndex(t => t.id === tab());
		tab.set(PANEL_TABS[(index + by + PANEL_TABS.length) % PANEL_TABS.length]!.id);
	};

	const commitEdit = () => {
		const field = edit();
		if (!field) return;
		let outcome: Notice | Edit;
		try {
			outcome = field.commit(field.buffer.text.trim());
		} catch (error) {
			outcome = failure(error);
		}
		if (isEdit(outcome)) {
			notice.set(undefined);
			edit.set(outcome);
			return;
		}
		say(outcome);
		// An invalid value keeps the field open for another try.
		if (outcome.tone !== "error") edit.set(undefined);
	};

	const selectedSetting = () => data().settings[cursors().settings];

	/** ⏎ on a setting: toggle, cycle, open the list, or edit the text in place. */
	const change = () => {
		const info = selectedSetting();
		if (!info) return;
		const target = scope();
		if (info.kind === "boolean" || info.kind === "enum") return toggle();
		if (info.kind === "list") {
			listKey.set(info.key);
			listCursor.set(0);
			return;
		}
		const own = target === "project" ? info.project : info.global;
		const inherited = target === "project" && info.global !== undefined ? info.global : info.fallback;
		edit.set({
			label: `${info.key} (${target}):`,
			buffer: editOf(own === undefined ? "" : String(own)),
			placeholder: `inherits ${target === "project" && info.global !== undefined ? "global" : "default"}: ${formatValue(inherited)}`,
			commit: text => actions.setSettingText(info.key, text, target),
		});
	};

	/** Space (and ⏎ on the same rows): flip a true/false, step a choice. Never opens an editor. */
	const toggle = () => {
		const info = selectedSetting();
		if (!info) return;
		if (info.kind === "boolean") attempt(() => actions.setSetting(info.key, info.value !== true, scope()));
		else if (info.kind === "enum") {
			const choices = info.choices;
			const next = choices[(choices.indexOf(String(info.value)) + 1) % choices.length] ?? choices[0] ?? "";
			attempt(() => actions.setSetting(info.key, next, scope()));
		}
	};

	/** `u`: unset in the layer being written; asks first when that changes the value in effect. */
	const unset = (key: SettingKey) => {
		const info = data().settings.find(s => s.key === key);
		const target = scope();
		if (info && unsetChangesEffect(info, target)) ask(`Unset ${key} in ${target}? The value in effect changes.`, () => actions.unsetSetting(key, target));
		else attempt(() => actions.unsetSetting(key, target));
	};

	const addGlob = (key: SettingKey) =>
		edit.set({
			label: `add to ${key} (${scope()}):`,
			buffer: editOf(""),
			commit: text => (text ? actions.editList(key, text, scope(), "add") : { text: "Type a glob first.", tone: "error" }),
		});

	const removeGlob = (key: SettingKey) => {
		const item = listItems()[listCursor()];
		if (item === undefined) return;
		const target = scope();
		const warn = item.startsWith(".beads") ? " strict then gates .beads/ edits until a claim." : "";
		ask(`Remove ${item} from ${key} (${target})?${warn}`, () => actions.editList(key, item, target, "remove"));
	};

	const addScript = () =>
		edit.set({
			label: `new script name (${scope()}):`,
			buffer: editOf(""),
			commit: text => {
				const name = text.toLowerCase();
				if (!NAME_RE.test(name)) return { text: `factory: script names use letters, digits, - and _ (got "${text}")`, tone: "error" };
				return {
					label: `command for ${name}:`,
					buffer: editOf(""),
					commit: command => (command ? actions.addScript(name, command, scope()) : { text: "Type a command first.", tone: "error" }),
				};
			},
		});

	const runScript = (name: string) => {
		const stop = new AbortController();
		stops.set(name, stop);
		runs.update(all => ({ ...all, [name]: { running: true } }));
		void actions.runScript(name, stop.signal).then(
			run => {
				stops.delete(name);
				// Closed meanwhile: the result goes to the transcript instead of a panel no one sees.
				if (closed) return options.onLateRun?.(run);
				runs.update(all => ({ ...all, [name]: { running: false, run } }));
				reload();
			},
			error => {
				stops.delete(name);
				runs.update(all => {
					const { [name]: _, ...rest } = all;
					return rest;
				});
				if (!closed) say(failure(error));
			},
		);
	};

	const chooseSetup = (option: string) => {
		setupError.set(undefined);
		switch (step()) {
			case "binary":
				if (option === CHECK_AGAIN) {
					void attemptAsync("checking for bd", async () => {
						const outcome = await actions.checkBinary();
						if (outcome.tone === "error" || outcome.tone === "warning") setupError.set(outcome.text);
					});
				} else {
					ask(`Run ${installCommand(option) ?? option}? It installs bd globally and can take a few minutes.`, async () => {
						let outcome: Notice = { text: "", tone: "info" };
						await attemptAsync(`${option.toLowerCase()}`, async () => {
							outcome = await actions.install(option);
							if (outcome.tone === "error" || outcome.tone === "warning") setupError.set(outcome.text);
						});
						return outcome;
					});
				}
				return;
			case "database":
				stealth.set(option === INIT_STEALTH);
				if (option === INIT || option === INIT_STEALTH) {
					void attemptAsync("running bd init", async () => {
						const outcome = await actions.initDatabase(stealth());
						if (outcome.tone === "error") setupError.set(outcome.text);
					});
				}
				return;
			case "level": {
				const outcome = actions.chooseLevel(option);
				if (outcome.tone === "error") {
					setupError.set(outcome.text);
					return;
				}
				const preset = option.startsWith("preset ") ? option.slice("preset ".length) : undefined;
				levelChosen.set(true);
				done.set(actions.finishSetup(stealth(), preset).text.replace(/^factory: /, ""));
				reload();
				return;
			}
			case "done":
				if (option === OPEN_PANEL) {
					setup.set(false);
					tab.set("overview");
				} else if (option === CLOSE) finish();
				return;
		}
	};

	// Reaching a step (a key, or an install or `bd init` finishing) puts its cursor on the first option.
	let lastStep = untrack(step);
	effect(() => {
		const now = step();
		if (now === lastStep) return;
		lastStep = now;
		untrack(() => setupSelected.set(0));
	});

	const perform = (action: PanelAction) => {
		const d = data();
		const at = cursors()[tab()];
		switch (action.do) {
			case "close":
				return finish();
			case "back":
				return listKey.set(undefined);
			case "move":
				return move(action.to);
			case "tab":
				return switchTab(action.by);
			case "layer":
				return scope.set(scope() === "project" ? "global" : "project");
			case "cycleLevel":
				return attempt(() => actions.setSetting("level", nextLevel(d.level), scope()));
			case "change":
				return change();
			case "toggle":
				return toggle();
			case "unset": {
				const key = listKey() ?? (tab() === "overview" ? "level" : d.settings[at]?.key);
				if (key) unset(key);
				return;
			}
			case "apply": {
				const preset = d.presets[at];
				if (preset) attempt(() => actions.applyPreset(preset.name, scope()));
				return;
			}
			case "savePreset":
				return edit.set({ label: "name for a new global preset (every project):", buffer: editOf(""), commit: text => actions.savePreset(text) });
			case "deletePreset": {
				const preset = d.presets[at];
				if (preset && !preset.builtin) ask(`Delete the user preset ${preset.name} (global, every project)?`, () => actions.deletePreset(preset.name));
				return;
			}
			case "run": {
				const script = d.scripts[at];
				if (script) runScript(script.name);
				return;
			}
			case "stop": {
				const script = d.scripts[at];
				if (script) stops.get(script.name)?.abort();
				return;
			}
			case "addScript":
				return addScript();
			case "check": {
				const script = d.scripts[at];
				if (script) attempt(() => actions.toggleCheck(script.name));
				return;
			}
			case "removeScript": {
				const script = d.scripts[at];
				const target = scope();
				if (script) ask(`Remove the script ${script.name} from ${target}?`, () => actions.removeScript(script.name, target));
				return;
			}
			case "listEnter": {
				const key = listKey();
				if (!key) return;
				if (listCursor() >= listItems().length) addGlob(key);
				else removeGlob(key);
				return;
			}
			case "addGlob": {
				const key = listKey();
				if (key) addGlob(key);
				return;
			}
			case "removeGlob": {
				const key = listKey();
				if (key) removeGlob(key);
				return;
			}
			case "select": {
				const option = stepOptions()[setupSelected()];
				if (option !== undefined) chooseSetup(option);
				return;
			}
		}
	};

	const editKey = (key: KeyEvent, field: Edit) => {
		if (is(key, "tui.select.cancel")) return edit.set(undefined);
		if (is(key, "tui.select.confirm")) return commitEdit();
		for (const [action, op, raw] of EDIT_ACTIONS) {
			if (is(key, action) || (raw !== undefined && key.id === raw)) return edit.set({ ...field, buffer: applyEdit(field.buffer, op) });
		}
		const text = typed(key);
		if (text !== undefined) edit.set({ ...field, buffer: applyEdit(field.buffer, { insert: text }) });
	};

	const confirmKey = (key: KeyEvent, question: Confirm) => {
		const letter = typed(key)?.toLowerCase();
		if (letter === "y" || is(key, "tui.select.confirm")) {
			confirm.set(undefined);
			void Promise.resolve(question.yes()).then(
				outcome => (outcome.text ? say(outcome) : reload()),
				error => say(failure(error)),
			);
		} else if (letter === "n" || is(key, "tui.select.cancel")) confirm.set(undefined);
	};

	const onKey = (key: KeyEvent): boolean => {
		if (key.kind === "release") return false;
		try {
			const field = edit();
			if (field) {
				editKey(key, field);
				return true;
			}
			const question = confirm();
			if (question) {
				confirmKey(key, question);
				return true;
			}
			const name = panelKeyOf(key);
			if (name === undefined) return true;
			const guarded = guardTyping(ignoringTyping(), name, route(bindings(), name));
			ignoringTyping.set(guarded.ignoring);
			// Every key the panel acts on clears the last outcome; keys it does not list do nothing at all.
			if (guarded.action) {
				notice.set(undefined);
				perform(guarded.action);
			}
			return true;
		} catch (error) {
			say(failure(error));
			return true;
		}
	};

	const onPaste = (paste: PasteEvent): boolean => {
		const field = edit();
		if (!field) return false;
		edit.set({ ...field, buffer: applyEdit(field.buffer, { insert: paste.text }) });
		return true;
	};

	return (
		<card head={head} onKey={onKey} onPaste={onPaste}>
			<Show when={() => !setup()}>
				<tabs items={() => tabStrip().labels} active={tab} />
				<Show when={() => !compact()}>
					<rule />
				</Show>
			</Show>
			<Index each={lines}>{item => panelLine(item)}</Index>
			<text spans={noticeRow} wrap="none" truncate="end" />
			<Show when={() => !compact()}>
				<rule />
			</Show>
			<text spans={hints} wrap="word" />
		</card>
	);
}

/** Open the panel as an overlay until it closes. Interactive TUI only. */
export async function showPanel(ctx: ExtensionCommandContext, actions: PanelActions, options: PanelOptions): Promise<void> {
	await ctx.ui.custom<void>((ui, _theme, keybindings, done) => panelNode(actions, { keybindings, size: () => ui.size(), ...options }, () => done()), { overlay: true });
}

// ---------------------------------------------------------------------------
// Tool cards
// ---------------------------------------------------------------------------

function expandKey(): string | undefined {
	const key = getKeybindings().keysFor("app.tools.expand")[0];
	return key === undefined ? undefined : formatKeyHint(key);
}

/** The render hooks `registerTool` takes for one factory tool (call and result drawn as one card). */
export interface ToolCard {
	renderCall(args: unknown, options?: ToolRenderResultOptions): JSXNode;
	renderResult(result: AgentToolResult<unknown>, options: ToolRenderResultOptions, theme?: unknown, args?: unknown): JSXNode;
	/** The result draws the head too, with its final status glyph. */
	readonly mergeCallAndResult: true;
}

/** `renderCall` / `renderResult` for one factory tool: a head row, then frameless tree rows read from `details`. */
export function toolCard(tool: FactoryToolName): ToolCard {
	return {
		mergeCallAndResult: true,
		renderCall: (args: unknown): JSXNode => line(() => toolCallRow(tool, args, themeGlyphs(currentTheme()))),
		renderResult: (result: AgentToolResult<unknown>, options: ToolRenderResultOptions, _theme?: unknown, args?: unknown): JSXNode => {
			const rows = computed(() => toolResultRows(tool, result, { expanded: options.expanded, glyphs: themeGlyphs(currentTheme()), measure: cells, expandKey: expandKey() }, args));
			return (
				<col>
					<Index each={rows}>{row => line(row)}</Index>
				</col>
			);
		},
	};
}

// ---------------------------------------------------------------------------
// /factory output in the transcript
// ---------------------------------------------------------------------------

/** One card block: a row cut to the width, wrapping prose, or two columns whose right one wraps under itself. */
function cardRow(row: Accessor<CardRow>): JSXNode {
	const current = row();
	if (isRow(current)) return line(() => row() as Row);
	if ("prose" in current) return <text spans={() => (row() as { prose: Row }).prose} wrap="word" />;
	return <kv items={() => (row() as { kv: readonly (readonly [Row, Row])[] }).kv.map(([k, v]) => ({ k, v }))} />;
}

/** A `/factory` result card: `factory · <head>` in the top edge, rows inside, border in the card's tone. */
export function outputCardNode(card: Accessor<OutputCard>): JSXNode {
	const head = computed<Row>(() => [{ t: "factory", s: "accent strong" }, { t: sep(themeGlyphs(currentTheme())), s: "dim" }, ...card().head]);
	return (
		<card head={head} tone={() => card().tone}>
			<Index each={() => card().rows}>{row => cardRow(row)}</Index>
		</card>
	);
}

/** The card for a posted `/factory` result, or undefined (the host's plain card) for details this version cannot read. */
export function renderOutputMessage(details: unknown, expanded: boolean): JSXNode | undefined {
	const card = () => outputCardOf(details, { expanded, glyphs: themeGlyphs(currentTheme()), expandKey: expandKey() });
	if (!untrack(card)) return undefined;
	return outputCardNode(() => card() as OutputCard);
}
