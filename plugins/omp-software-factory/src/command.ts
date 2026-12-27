/**
 * `/factory`: runs the commands parsed in cli.ts against the factory. In the interactive TUI the
 * panel (render.tsx) is the interactive surface and multi-line results are cards in the transcript;
 * other modes get the same facts as plain text, and setup asks through the host's dialogs where a
 * UI exists. What the messages say lives in ui.ts and panel.ts.
 */
import * as os from "node:os";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { INSTALL_TIMEOUT_MS, INSTALLERS, installerLine, type Installer } from "./bd.ts";
import { closest, completeArgs, errorText, overviewText, type ParsedCommand, parseCommand, type Topic, topicText, type Catalog } from "./cli.ts";
import {
	BUILTIN_PRESET_NAMES,
	inheritedSetting,
	isLevel,
	type LayerChange,
	listPresets,
	NAME_RE,
	nextLevel,
	PRESET_KEYS,
	type Preset,
	parseSetting,
	presetChanges,
	presetMatches,
	presetValues,
	readSetting,
	type Scope,
	SETTING_KEYS,
	SETTINGS,
	type SettingKey,
	type SettingValue,
	settingOf,
	settingSource,
} from "./config.ts";
import { CHECK_AGAIN, INIT, INIT_STEALTH, type Notice, type PanelActions, type PanelData, type PanelTab } from "./panel.ts";
import { renderOutputMessage, showPanel } from "./render.tsx";
import { type Factory, OUTPUT_MESSAGE } from "./state.ts";
import {
	alreadySetUpText,
	bdErrorNotice,
	displayPath,
	briefValue,
	changeText,
	configText,
	installHint,
	type OutputDetails,
	NOTICE_BUDGET,
	presetsText,
	type ReportInput,
	type ScriptRow,
	type ScriptRun,
	SETUP_CANCELLED,
	type SettingRow,
	scriptRunText,
	scriptsText,
	setupDoneText,
	settingText,
	shortcutConflictText,
	statusReport,
	summarizeList,
} from "./ui.ts";

const NOTIFY_TYPE: Record<Notice["tone"], "info" | "warning" | "error"> = { success: "info", info: "info", warning: "warning", error: "error" };

function say(ctx: ExtensionContext, text: string, type: "info" | "warning" | "error" = "info"): void {
	try {
		ctx.ui.notify(text, type);
	} catch {
		// ignore
	}
	// omp-lint-ignore IO003 -- print and JSON modes have no TUI to corrupt, and notify is a no-op there.
	if (ctx.mode === "print" || ctx.mode === "json") process.stderr.write(`${text}\n`);
}

function report(ctx: ExtensionContext, notice: Notice): void {
	say(ctx, notice.text, NOTIFY_TYPE[notice.tone]);
}

const note = (text: string, tone: Notice["tone"] = "success"): Notice => ({ text, tone });

export function reportInput(factory: Factory): ReportInput {
	const { config, bd } = factory;
	const snap = bd.snapshot;
	return {
		level: factory.level,
		source: settingSource(config, "level"),
		project: { path: config.projectPath, level: config.project.level },
		global: { path: config.globalPath, level: config.global.level },
		health: bd.health,
		tracker: bd.tracker,
		version: bd.version,
		beadsDir: bd.beadsDir,
		lastError: bd.lastError,
		claimed: factory.claimedIds,
		readyCount: snap.ready.length,
		blockedCount: snap.blockedCount,
		stale: snap.stale,
		sync: factory.sync.summary(),
	};
}

/** The names `/factory` parses and completes against, from the current config. */
export function catalogOf(factory: Factory): Catalog {
	const presets = listPresets(factory.config);
	return {
		presets: presets.map(p => p.name),
		userPresets: presets.filter(p => !p.builtin).map(p => p.name),
		scripts: Object.keys(factory.config.effective.scripts).sort(),
		allowPaths: factory.config.effective.strict.allowPaths,
		commands: Object.fromEntries(Object.entries(factory.config.effective.scripts).map(([name, script]) => [name, script.command])),
		current: Object.fromEntries(SETTING_KEYS.map(key => [key, readSetting(factory.config.effective, key) as SettingValue])),
	};
}

function settingRow(factory: Factory, key: SettingKey): SettingRow {
	return { key, value: readSetting(factory.config.effective, key) as SettingValue, source: settingSource(factory.config, key) };
}

function scriptRows(factory: Factory): ScriptRow[] {
	const { project } = factory.config;
	const scripts = factory.config.effective.scripts;
	return Object.keys(scripts)
		.sort()
		.map(name => ({ name, command: scripts[name]?.command ?? "", check: scripts[name]?.check === true, source: project.scripts?.[name] ? "project" : "global" }));
}

/** Everything the panel shows, read fresh from the factory. */
export function panelData(factory: Factory): PanelData {
	const { config, bd } = factory;
	const snap = bd.snapshot;
	const home = os.homedir();
	const shown = (file: string) => displayPath(file, factory.cwd, home);
	return {
		level: factory.level,
		levelSource: settingSource(config, "level"),
		health: bd.health,
		tracker: bd.tracker,
		...(bd.version ? { version: bd.version } : {}),
		...(bd.beadsDir ? { beadsDir: shown(bd.beadsDir) } : {}),
		...(bd.lastError ? { lastError: bd.lastError } : {}),
		claimed: factory.claimedIds,
		readyCount: snap.ready.length,
		blockedCount: snap.blockedCount,
		stale: snap.stale,
		sync: factory.sync.summary(),
		settings: SETTINGS.map(s => ({
			...settingRow(factory, s.key),
			key: s.key,
			kind: s.kind,
			choices: s.choices,
			accepts: s.accepts,
			summary: s.summary,
			restart: s.restart,
			project: readSetting(config.project, s.key),
			global: readSetting(config.global, s.key),
			fallback: inheritedSetting(config, "global", s.key),
		})),
		presets: listPresets(config).map(p => ({ name: p.name, builtin: p.builtin, summary: p.summary, current: presetMatches(p, config.effective) })),
		scripts: scriptRows(factory),
		projectPath: shown(config.projectPath),
		globalPath: shown(config.globalPath),
		cwd: displayPath(factory.cwd, "", home),
	};
}

// ---------------------------------------------------------------------------
// Mutations: shared by the argument forms and the panel; each says what it did
// ---------------------------------------------------------------------------

function writeAndConfirm(factory: Factory, scope: Scope, changes: readonly LayerChange[], what: string, key: SettingKey, extra = ""): Notice {
	factory.writeSettings(scope, changes);
	return note(`${changeText({ what, scope, effects: [settingRow(factory, key)], restart: settingOf(key).restart })}${extra}`, extra ? "warning" : "success");
}

export function setSetting(factory: Factory, key: SettingKey, value: SettingValue, scope: Scope): Notice {
	// A chord something else holds is saved (the user asked for it) but never fires: say so.
	const conflict = (key === "shortcut" || key === "expandShortcut") && typeof value === "string" && value !== "" ? factory.shortcutConflict?.(value) : undefined;
	const extra = conflict ? ` · ${shortcutConflictText(value as string, conflict)}` : "";
	return writeAndConfirm(factory, scope, [[settingOf(key).path, value]], `set ${key} to ${briefValue(value)}`, key, extra);
}

/** Parse `text` as `/factory config <key> <text>` would, then set it. */
export function setSettingText(factory: Factory, key: SettingKey, text: string, scope: Scope): Notice {
	const parsed = parseSetting(settingOf(key), [text]);
	return parsed.ok ? setSetting(factory, key, parsed.value, scope) : note(`factory: ${parsed.error}`, "error");
}

export function unsetSetting(factory: Factory, key: SettingKey, scope: Scope): Notice {
	if (readSetting(factory.config[scope], key) === undefined) {
		const row = settingRow(factory, key);
		return note(`factory: ${key} is not set in ${scope}; nothing to unset · effective ${briefValue(row.value)} (from ${row.source})`, "info");
	}
	return writeAndConfirm(factory, scope, [[settingOf(key).path, undefined]], `unset ${key}`, key);
}

/** Add or remove one glob. A layer without its own list starts from the list it inherits. */
export function editList(factory: Factory, key: SettingKey, item: string, scope: Scope, op: "add" | "remove"): Notice {
	const base = (readSetting(factory.config[scope], key) ?? inheritedSetting(factory.config, scope, key)) as readonly string[];
	if (op === "add" && base.includes(item)) return note(`factory: ${item} is already in ${key} (${scope})`, "info");
	if (op === "remove" && !base.includes(item)) {
		const match = closest(item, base);
		return note(`factory: "${item}" is not in ${key} (${scope}).${match ? ` Did you mean "${match}"?` : ""}`, "warning");
	}
	const next = op === "add" ? [...base, item] : base.filter(glob => glob !== item);
	// Without `.beads/**`, strict blocks direct edits under .beads/ (bd itself still works).
	const warn = op === "remove" && item.startsWith(".beads") ? " · strict now gates .beads/ until a claim" : "";
	return writeAndConfirm(factory, scope, [[settingOf(key).path, next]], op === "add" ? `added ${item} to ${key}` : `removed ${item} from ${key}`, key, warn);
}

function presetNamed(factory: Factory, name: string): Preset | undefined {
	return listPresets(factory.config).find(p => p.name === name);
}

/**
 * What applying a preset to `scope` does to the values in effect: `key old → new` for each change, and
 * `key stays v (project wins)` where the project layer masks a global write. Nothing is written.
 */
export function presetEffects(factory: Factory, name: string, scope: Scope): { changed: string[]; now: string[]; masked: string[] } | undefined {
	const preset = presetNamed(factory, name);
	if (!preset) return undefined;
	const changed: string[] = [];
	const now: string[] = [];
	const masked: string[] = [];
	for (const key of PRESET_KEYS) {
		const value = readSetting(preset.values, key);
		if (value === undefined) continue;
		const was = readSetting(factory.config.effective, key);
		const projectValue = readSetting(factory.config.project, key);
		if (scope === "global" && projectValue !== undefined) {
			if (JSON.stringify(projectValue) !== JSON.stringify(value)) masked.push(`${key} stays ${briefValue(projectValue)} (project wins)`);
		} else if (JSON.stringify(was) !== JSON.stringify(value)) {
			changed.push(`${key} ${briefValue(was)} → ${briefValue(value)}`);
			now.push(`${key} ${briefValue(value)}`);
		}
	}
	return { changed, now, masked };
}

/** Apply a preset's keys to one layer and say, in one line, which values in effect changed. */
export function applyPreset(factory: Factory, name: string, scope: Scope): Notice {
	const preset = presetNamed(factory, name);
	const effects = presetEffects(factory, name, scope);
	if (!preset || !effects) return note(`factory: unknown preset "${name}"`, "error");
	factory.writeSettings(scope, presetChanges(preset));
	const head = `factory: applied preset ${name} (${scope}): `;
	// At most four keys: name each with its new value; what did not take effect leads, as it is easy to miss.
	const items = [...effects.masked, ...effects.now];
	if (items.length === 0) return note(`${head}nothing changed`);
	const all = items.join(" · ");
	const body = head.length + all.length <= NOTICE_BUDGET ? all : summarizeList(items, NOTICE_BUDGET - head.length);
	// The other settings are untouched; say so when the line has room.
	const kept = " · other settings kept";
	const text = `${head}${body}`;
	return note(text.length + kept.length <= NOTICE_BUDGET ? `${text}${kept}` : text, effects.masked.length > 0 ? "warning" : "success");
}

/** Save the preset-covered settings in effect as a user preset in the global file. */
export function savePreset(factory: Factory, typed: string): Notice {
	const name = typed.trim().toLowerCase();
	if (!NAME_RE.test(name)) return note(`factory: preset names use letters, digits, - and _ (got "${typed.trim()}")`, "error");
	if (BUILTIN_PRESET_NAMES.includes(name)) return note(`factory: ${name} is a built-in preset; pick another name`, "error");
	const existed = name in factory.config.presets;
	const values = presetValues(factory.config.effective);
	factory.writeSettings("global", [[["presets", name], values]]);
	const renamed = name !== typed.trim() ? ` (typed "${typed.trim()}")` : "";
	return note(`factory: ${existed ? "replaced" : "saved"} preset ${name}${renamed} in the global file, for every project`);
}

export function deletePreset(factory: Factory, name: string): Notice {
	if (!(name in factory.config.presets)) return note(`factory: there is no user preset "${name}"`, "error");
	factory.writeSettings("global", [[["presets", name], undefined]]);
	return note(`factory: deleted preset ${name} (global)`);
}

export function addScript(factory: Factory, typed: string, command: string, check: boolean, scope: Scope): Notice {
	const name = typed.trim().toLowerCase();
	if (!NAME_RE.test(name)) return note(`factory: script names use letters, digits, - and _ (got "${typed.trim()}")`, "error");
	const existed = factory.config[scope].scripts?.[name] !== undefined;
	factory.writeSettings(scope, [[["scripts", name], { command, check }]]);
	const effective = factory.config.effective.scripts[name];
	const masked = effective && effective.command !== command ? " · the project script of the same name still applies" : "";
	return note(`factory: ${existed ? "replaced" : "added"} script ${name}${check ? " (check)" : ""} (${scope}) · run it with /factory run ${name}${masked}`, masked ? "warning" : "success");
}

export function removeScript(factory: Factory, name: string, scope: Scope): Notice {
	const other: Scope = scope === "project" ? "global" : "project";
	if (factory.config[scope].scripts?.[name] === undefined) {
		return note(`factory: script ${name} is not in ${scope}; it is defined in ${other}. Remove it there: /factory script remove ${name}${other === "global" ? " --global" : ""}`, "warning");
	}
	factory.writeSettings(scope, [[["scripts", name], undefined]]);
	const still = factory.config.effective.scripts[name];
	return note(`factory: removed script ${name} (${scope})${still ? ` · the ${other} script ${name} now applies` : ""}`);
}

/** Flip a script's check mark in the layer it is defined in (project first). */
export function toggleCheck(factory: Factory, name: string): Notice {
	const scope: Scope = factory.config.project.scripts?.[name] ? "project" : "global";
	const script = factory.config[scope].scripts?.[name];
	if (!script) return note(`factory: there is no script "${name}"`, "error");
	factory.writeSettings(scope, [[["scripts", name], { command: script.command, check: !script.check }]]);
	return note(`factory: ${name} is ${script.check ? "no longer a check" : "now a check"} (${scope})`);
}

/** A run's details for the transcript card: the output's last lines are enough. */
function runDetails(run: ScriptRun): OutputDetails {
	const lines = run.output.split("\n");
	return { kind: "run", run: { ...run, output: lines.slice(-200).join("\n") } };
}

// ---------------------------------------------------------------------------
// Setup steps, shared by the panel and the dialog flow
// ---------------------------------------------------------------------------

async function installersHere(factory: Factory): Promise<Installer[]> {
	const found: Installer[] = [];
	for (const installer of INSTALLERS[factory.bd.tracker]) {
		try {
			if ((await factory.exec(installer.command, installer.probe, { cwd: factory.cwd, timeout: 5000 })).code === 0) found.push(installer);
		} catch {
			// not installed here
		}
	}
	return found;
}

async function checkBinary(factory: Factory): Promise<Notice> {
	await factory.redetect();
	const { tracker, version } = factory.bd;
	return factory.bd.health === "no-binary" ? note(`factory: ${tracker} is still not on PATH.`, "warning") : note(`factory: found ${tracker}${version ? ` v${version}` : ""}`);
}

async function runInstaller(factory: Factory, installer: Installer): Promise<Notice> {
	const display = installerLine(installer);
	let failure: string | undefined;
	try {
		const result = await factory.exec(installer.command, installer.args, { cwd: factory.cwd, timeout: INSTALL_TIMEOUT_MS });
		if (result.killed) failure = "timed out";
		else if (result.code !== 0) failure = result.stderr.trim().split("\n").pop() || `exit ${result.code}`;
	} catch (error) {
		failure = error instanceof Error ? error.message : String(error);
	}
	await factory.redetect();
	if (failure) return note(`factory: ${display} failed: ${failure}`, "error");
	const tracker = factory.bd.tracker;
	if (factory.bd.health === "no-binary") return note(`factory: the install finished but omp still cannot find ${tracker} on PATH; restart omp or fix PATH, then check again.`, "warning");
	return note(`factory: installed ${tracker}${factory.bd.version ? ` v${factory.bd.version}` : ""}`);
}

async function initDatabase(factory: Factory, stealth: boolean): Promise<Notice> {
	const result = await factory.bd.init({ stealth });
	if (!result.ok) return note(`factory: ${factory.bd.tracker} init failed: ${result.reason}`, "error");
	await factory.redetect();
	if (factory.setupRequired) return note(`factory: ${factory.bd.tracker} init finished, but no .beads/ was found from ${factory.cwd}.`, "error");
	return note(`factory: initialized Beads${stealth ? " (stealth)" : ""} in ${factory.bd.beadsDir ?? factory.cwd}`);
}

/** A level name or `preset <name>` written to the project layer; `keep …` (or anything else) changes nothing. */
function chooseLevel(factory: Factory, choice: string): Notice {
	if (isLevel(choice)) {
		factory.setLevel("project", choice);
		return note(`factory: level ${choice} (project)`);
	}
	if (choice.startsWith("preset ")) return applyPreset(factory, choice.slice("preset ".length), "project");
	return note(`factory: level left as is (${factory.level} from ${settingSource(factory.config, "level")})`, "info");
}

function finishSetup(factory: Factory, stealth: boolean, preset: string | undefined, kept: boolean): Notice {
	factory.setupNoted = false;
	factory.lastInjectedHash = undefined;
	factory.protocolKey = undefined;
	factory.updateUi();
	return note(
		setupDoneText({
			tracker: factory.bd.tracker,
			version: factory.bd.version,
			beadsDir: factory.bd.beadsDir,
			level: factory.level,
			source: settingSource(factory.config, "level"),
			stealth,
			...(preset ? { preset } : {}),
			kept,
		}),
	);
}

/** What the panel does to the project, over the same functions the argument forms use. */
export function panelActions(factory: Factory): PanelActions & { readonly summary: Notice | undefined } {
	let installers: Installer[] = [];
	let summary: Notice | undefined;
	return {
		/** The setup summary, once setup finished in the panel. */
		get summary() {
			return summary;
		},
		data: () => panelData(factory),
		setSetting: (key, value, scope) => setSetting(factory, key, value, scope),
		setSettingText: (key, text, scope) => setSettingText(factory, key, text, scope),
		unsetSetting: (key, scope) => unsetSetting(factory, key, scope),
		editList: (key, item, scope, op) => editList(factory, key, item, scope, op),
		applyPreset: (name, scope) => applyPreset(factory, name, scope),
		savePreset: name => savePreset(factory, name),
		deletePreset: name => deletePreset(factory, name),
		addScript: (name, command, scope) => addScript(factory, name, command, false, scope),
		removeScript: (name, scope) => removeScript(factory, name, scope),
		toggleCheck: name => toggleCheck(factory, name),
		runScript: (name, signal) => factory.runScript(name, signal),
		previewPreset: (name, scope) => {
			const effects = presetEffects(factory, name, scope);
			return effects ? [...effects.changed, ...effects.masked] : [];
		},
		checkBinary: () => checkBinary(factory),
		installers: async () => {
			installers = await installersHere(factory);
			return installers.map(i => i.label);
		},
		install: async label => {
			const installer = installers.find(i => i.label === label);
			return installer ? runInstaller(factory, installer) : note(`factory: unknown installer "${label}"`, "error");
		},
		initDatabase: stealth => initDatabase(factory, stealth),
		chooseLevel: choice => chooseLevel(factory, choice),
		finishSetup: (stealth, preset) => {
			summary = finishSetup(factory, stealth, preset, false);
			return summary;
		},
	};
}

// ---------------------------------------------------------------------------
// Setup through the host's dialogs (UIs without the panel, such as RPC clients)
// ---------------------------------------------------------------------------

const CANCEL = "Cancel";

/** No layer sets the level: the factory is off by default until `/factory` setup turns it on. */
function levelNeverChosen(factory: Factory): boolean {
	return settingSource(factory.config, "level") === "default";
}

async function setupDialogs(ctx: ExtensionCommandContext, factory: Factory, stealth: boolean): Promise<void> {
	while (factory.bd.health === "no-binary") {
		const installers = await installersHere(factory);
		const tracker = factory.bd.tracker;
		const choice = await ctx.ui.select(`Beads (${tracker}) is not installed. Install it, then check again.`, [
			{ label: CHECK_AGAIN, description: installHint(tracker) },
			...installers.map(i => ({ label: i.label, description: `global install: ${installerLine(i)}` })),
			{ label: CANCEL, description: "stop here; nothing is created" },
		]);
		if (choice === CHECK_AGAIN) {
			const outcome = await checkBinary(factory);
			if (outcome.tone !== "success") report(ctx, outcome);
			continue;
		}
		const installer = installers.find(i => i.label === choice);
		if (!installer) return say(ctx, SETUP_CANCELLED);
		const display = installerLine(installer);
		const go = await ctx.ui.select(`Run ${display} now? It installs ${tracker} globally and can take a few minutes.`, [{ label: "Install" }, { label: CANCEL }]);
		if (go !== "Install") continue;
		say(ctx, `factory: running ${display}…`);
		const outcome = await runInstaller(factory, installer);
		if (outcome.tone !== "success") report(ctx, outcome);
	}
	let useStealth = stealth;
	if (factory.bd.health === "no-database") {
		// One question with explicit answers: cancelling is never mistaken for "no".
		const choice = await ctx.ui.select(`Initialize Beads in ${factory.cwd}?`, [
			{ label: INIT, description: `runs ${factory.bd.tracker === "br" ? "br init" : "bd init --skip-agents"}; .beads/ is tracked by git` },
			{ label: INIT_STEALTH, description: "same, and keeps .beads/ out of git" },
			{ label: CANCEL, description: "stop here; nothing is created" },
		], { initialIndex: stealth ? 1 : 0 });
		if (choice !== INIT && choice !== INIT_STEALTH) return say(ctx, SETUP_CANCELLED);
		useStealth = choice === INIT_STEALTH;
		const outcome = await initDatabase(factory, useStealth);
		if (outcome.tone === "error") return report(ctx, outcome);
	}
	const keep = `keep ${factory.level}`;
	const off = { label: "off", description: "level: inert apart from /factory" };
	const levels = [
		{ label: "nudge", description: "level: inject bead state, remind on unclaimed edits, never block" },
		{ label: "strict", description: "level: block file edits until a bead is claimed" },
	];
	const presets = listPresets(factory.config).map(p => ({ label: `preset ${p.name}`, description: `preset: ${p.summary}` }));
	// Never chosen: the factory is off by default, and setup is where it gets turned on.
	const options = levelNeverChosen(factory)
		? [...levels, off, ...presets]
		: [{ label: keep, description: `the current level (from ${settingSource(factory.config, "level")})` }, off, ...levels, ...presets];
	const choice = await ctx.ui.select("How strict should the factory be in this project?", options);
	const chosen = choice !== undefined && choice !== keep;
	const preset = chosen && choice.startsWith("preset ") ? choice.slice("preset ".length) : undefined;
	if (chosen) chooseLevel(factory, choice);
	report(ctx, finishSetup(factory, useStealth, preset, !chosen));
}

/** `/factory setup`: the panel in the TUI, dialogs in other UIs, `--yes` (or no UI) without questions. */
async function setup(ctx: ExtensionCommandContext, factory: Factory, yes: boolean, stealth: boolean): Promise<void> {
	await factory.redetect();
	if (!factory.setupRequired) {
		const summary = { tracker: factory.bd.tracker, version: factory.bd.version, beadsDir: factory.bd.beadsDir, level: factory.level, source: settingSource(factory.config, "level") };
		say(ctx, alreadySetUpText(summary, factory.bd.health === "error" ? (factory.bd.lastError ?? "unknown error") : undefined));
		return;
	}
	if (!yes && ctx.mode === "tui") return openSetupPanel(ctx, factory);
	if (!yes && ctx.hasUI) return setupDialogs(ctx, factory, stealth);
	if (factory.bd.health === "no-binary") {
		say(ctx, `factory: setup required: Beads (${factory.bd.tracker}) is not installed. ${installHint(factory.bd.tracker)}, then run /factory setup again.`, "error");
		return;
	}
	if (!yes) {
		say(ctx, "factory: setup required. Run /factory setup --yes [--stealth] to initialize Beads here (this mode has no dialogs).", "warning");
		return;
	}
	const outcome = await initDatabase(factory, stealth);
	if (outcome.tone === "error") return report(ctx, outcome);
	report(ctx, finishSetup(factory, stealth, undefined, true));
}

// ---------------------------------------------------------------------------
// The panel and transcript output (interactive TUI)
// ---------------------------------------------------------------------------

/** The hub. A script still running when the panel closes posts its result card when it finishes. */
async function openPanel(ctx: ExtensionCommandContext, factory: Factory, tab: PanelTab, post: Post): Promise<void> {
	// The panel shows the files as they are now, hand edits included.
	factory.reloadConfig();
	await showPanel(ctx, panelActions(factory), {
		tab,
		help: overviewText(),
		onLateRun: run => {
			const { text, ok } = scriptRunText(run);
			post(ctx, runDetails(run), text, ok ? "info" : "error");
		},
	});
}

/** Setup in the panel. Closing it early says what happened: cancelled, or done with the level left as is. */
async function openSetupPanel(ctx: ExtensionCommandContext, factory: Factory): Promise<void> {
	const actions = panelActions(factory);
	await showPanel(ctx, actions, { setup: true, help: overviewText() });
	// The panel showed the whole summary; the transcript keeps its first line as the record.
	if (actions.summary) return report(ctx, { ...actions.summary, text: actions.summary.text.split("\n")[0] ?? "" });
	if (factory.setupRequired) say(ctx, SETUP_CANCELLED);
	else report(ctx, finishSetup(factory, false, undefined, true));
}

type Post = (ctx: ExtensionCommandContext, details: OutputDetails, text: string, type?: "info" | "warning" | "error") => void;

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

/** Run one parsed command. Returns false only for a parse error. */
async function dispatch(ctx: ExtensionCommandContext, factory: Factory, parsed: ParsedCommand, post: Post): Promise<boolean> {
	const tui = ctx.mode === "tui";
	const help = (title: string, text: string) => post(ctx, { kind: "text", title, text }, text);
	// Any `/factory` command but help or a typo brings the factory's UI out in a workspace without `.beads/`.
	if (parsed.kind !== "help" && parsed.kind !== "error" && !factory.summoned) {
		factory.summoned = true;
		factory.updateUi();
	}
	switch (parsed.kind) {
		case "hub":
			if (!factory.detected || factory.setupRequired) await factory.redetect();
			// Setup also runs while the level was never chosen: `/factory` is how the factory gets turned on.
			if (tui) {
				if (factory.setupRequired || levelNeverChosen(factory)) await openSetupPanel(ctx, factory);
				else await openPanel(ctx, factory, "overview", post);
			} else if (ctx.hasUI && (factory.setupRequired || levelNeverChosen(factory))) await setupDialogs(ctx, factory, false);
			else say(ctx, `${statusReport(reportInput(factory))}\n\n${overviewText()}`);
			break;
		case "level":
			report(ctx, setSetting(factory, "level", parsed.level, parsed.scope));
			break;
		case "reset":
			report(ctx, unsetSetting(factory, "level", "project"));
			break;
		case "status":
			// Always re-detect: this is how a mid-session `brew install beads` gets picked up.
			await factory.redetect();
			if (tui) await openPanel(ctx, factory, "overview", post);
			else say(ctx, statusReport(reportInput(factory)));
			break;
		case "setup":
			await setup(ctx, factory, parsed.yes, parsed.stealth);
			break;
		case "help":
			help(parsed.topic ? `help ${parsed.topic}` : "help", parsed.topic ? topicText(parsed.topic) : overviewText());
			break;
		case "config-list":
			if (tui) await openPanel(ctx, factory, "settings", post);
			else say(ctx, configText(SETTING_KEYS.map(k => settingRow(factory, k)), Object.keys(factory.config.effective.scripts).length));
			break;
		case "config-get": {
			const setting = settingOf(parsed.key);
			const text = settingText({
				...settingRow(factory, parsed.key),
				project: readSetting(factory.config.project, parsed.key),
				global: readSetting(factory.config.global, parsed.key),
				fallback: inheritedSetting(factory.config, "global", parsed.key),
				accepts: setting.accepts,
				summary: setting.summary,
			});
			post(ctx, { kind: "text", title: parsed.key, text: text.replace(/^factory: /, "") }, text);
			break;
		}
		case "config-set":
			report(ctx, setSetting(factory, parsed.key, parsed.value, parsed.scope));
			break;
		case "config-unset":
			report(ctx, unsetSetting(factory, parsed.key, parsed.scope));
			break;
		case "config-add":
		case "config-remove":
			report(ctx, editList(factory, parsed.key, parsed.item, parsed.scope, parsed.kind === "config-add" ? "add" : "remove"));
			break;
		case "preset-list":
			if (tui) await openPanel(ctx, factory, "presets", post);
			else say(ctx, presetsText(panelData(factory).presets));
			break;
		case "preset-apply":
			report(ctx, applyPreset(factory, parsed.name, parsed.scope));
			break;
		case "preset-save":
			report(ctx, savePreset(factory, parsed.name));
			break;
		case "preset-delete":
			report(ctx, deletePreset(factory, parsed.name));
			break;
		case "script-list":
			if (tui) await openPanel(ctx, factory, "scripts", post);
			else say(ctx, scriptsText(scriptRows(factory)));
			break;
		case "script-add":
			report(ctx, addScript(factory, parsed.name, parsed.command, parsed.check, parsed.scope));
			break;
		case "script-remove":
			report(ctx, removeScript(factory, parsed.name, parsed.scope));
			break;
		case "run": {
			if (tui) say(ctx, `factory: running ${parsed.name}…`);
			const run = await factory.runScript(parsed.name);
			const { text, ok } = scriptRunText(run);
			post(ctx, runDetails(run), text, ok ? "info" : "error");
			break;
		}
		case "debug": {
			const on = parsed.on ?? !factory.config.effective.debug;
			report(ctx, setSetting(factory, "debug", on, parsed.scope));
			// Turning it on mid-problem shows the problem the status line has been summarising.
			if (factory.config.effective.debug && factory.bd.health === "error") say(ctx, bdErrorNotice(factory.bd.lastError, factory.bd.tracker), "warning");
			break;
		}
		case "error":
			say(ctx, errorText(parsed.message, parsed.topic as Topic | undefined), "warning");
			return false;
	}
	return true;
}

export function registerCommand(pi: ExtensionAPI, factory: Factory): void {
	try {
		pi.registerMessageRenderer(OUTPUT_MESSAGE, (message, options) => renderOutputMessage(message.details, options.expanded));
	} catch {
		// Without a renderer the host draws the message's plain text.
	}
	/** Multi-line results: a card in the TUI transcript (shown, never sent to the model), plain text elsewhere. */
	const post: Post = (ctx, details, text, type = "info") => {
		if (ctx.mode !== "tui") return say(ctx, text, type);
		try {
			pi.sendMessage({ customType: OUTPUT_MESSAGE, content: text, display: true, excludeFromContext: true, details });
		} catch {
			say(ctx, text, type);
		}
	};
	pi.registerCommand("factory", {
		description: "Software factory: level, settings, presets, scripts and Beads setup",
		getArgumentCompletions: prefix => {
			try {
				return completeArgs(prefix, catalogOf(factory));
			} catch {
				return null;
			}
		},
		handler: async (args, ctx) => {
			try {
				factory.ctx = ctx;
				await dispatch(ctx, factory, parseCommand(args, catalogOf(factory)), post);
			} catch (error) {
				say(ctx, `factory: ${error instanceof Error ? error.message : String(error)}`, "error");
			}
		},
	});
}

/** The expand shortcut: show every ready bead in the widget, or fold them back to `widgetReadyLimit`. */
export function toggleReadyList(ctx: ExtensionContext, factory: Factory): void {
	try {
		factory.ctx = ctx;
		factory.toggleReadyExpanded();
	} catch {
		// never throw from a key handler
	}
}

/** Shortcut handler: cycle off -> nudge -> strict for the project layer. */
export function cycleLevel(ctx: ExtensionContext, factory: Factory): void {
	try {
		factory.ctx = ctx;
		factory.setLevel("project", nextLevel(factory.level));
		ctx.ui.notify(`factory: ${factory.level} (project)`, "info");
	} catch {
		// never throw from a key handler
	}
}
