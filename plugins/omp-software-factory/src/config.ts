/**
 * Layered config: built-in defaults <- global <- project, key by key (scripts: name by name).
 * Files are plain JSON, written atomically. Reads never throw. Also the settings schema
 * (what each key accepts) and presets, so `/factory` validates and writes through one place.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { isRecord, type Tracker, TRACKERS } from "./bd.ts";

export type Level = "off" | "nudge" | "strict";
export const LEVELS: readonly Level[] = ["off", "nudge", "strict"];
export type Scope = "global" | "project";
/** The layer an effective value comes from. */
export type Source = Scope | "default";

/** A named shell command. A check is one the agent is told to run before closing a bead. */
export interface Script {
	command: string;
	check: boolean;
}

export interface FactoryConfig {
	/** The Beads command driven: `br` unless a layer says otherwise. */
	tracker: Tracker;
	level: Level;
	strict: { allowPaths: string[]; gateBash: boolean };
	inject: { readyLimit: number };
	stopGate: boolean;
	shortcut: string;
	widget: boolean;
	widgetReadyLimit: number;
	expandShortcut: string;
	debug: boolean;
	sync: boolean;
	scripts: Record<string, Script>;
}

export interface PartialConfig {
	tracker?: Tracker;
	level?: Level;
	strict?: { allowPaths?: string[]; gateBash?: boolean };
	inject?: { readyLimit?: number };
	stopGate?: boolean;
	shortcut?: string;
	widget?: boolean;
	widgetReadyLimit?: number;
	expandShortcut?: string;
	debug?: boolean;
	sync?: boolean;
	scripts?: Record<string, Script>;
}

export const CONFIG_FILE = "software-factory.json";

export const DEFAULTS: FactoryConfig = {
	tracker: "br",
	level: "off",
	strict: { allowPaths: [".beads/**", "AGENTS.md", "docs/**"], gateBash: false },
	inject: { readyLimit: 7 },
	stopGate: true,
	shortcut: "alt+shift+s",
	widget: true,
	widgetReadyLimit: 3,
	expandShortcut: "alt+shift+r",
	debug: false,
	sync: true,
	scripts: {},
};

export const READY_LIMIT_MAX = 50;

export function isLevel(value: unknown): value is Level {
	return value === "off" || value === "nudge" || value === "strict";
}

/** Script and preset names: lowercase letters, digits, `-` and `_`, starting with a letter or digit. */
export const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export function globalConfigPath(agentDir: string): string {
	return path.join(agentDir, CONFIG_FILE);
}

export function projectConfigPath(cwd: string): string {
	return path.join(cwd, ".omp", CONFIG_FILE);
}

function sanitizeScripts(raw: unknown): Record<string, Script> | undefined {
	if (!isRecord(raw)) return undefined;
	const out: Record<string, Script> = {};
	for (const [name, value] of Object.entries(raw)) {
		if (!NAME_RE.test(name) || !isRecord(value) || typeof value.command !== "string" || !value.command.trim()) continue;
		out[name] = { command: value.command, check: value.check === true };
	}
	return Object.keys(out).length > 0 ? out : undefined;
}

/** Keep only well-typed known keys; anything else is dropped silently. */
export function sanitize(raw: unknown): PartialConfig {
	if (!isRecord(raw)) return {};
	const out: PartialConfig = {};
	if ((TRACKERS as readonly unknown[]).includes(raw.tracker)) out.tracker = raw.tracker as Tracker;
	if (isLevel(raw.level)) out.level = raw.level;
	if (isRecord(raw.strict)) {
		const strict: NonNullable<PartialConfig["strict"]> = {};
		if (Array.isArray(raw.strict.allowPaths)) {
			strict.allowPaths = raw.strict.allowPaths.filter((p): p is string => typeof p === "string" && p.length > 0);
		}
		if (typeof raw.strict.gateBash === "boolean") strict.gateBash = raw.strict.gateBash;
		if (Object.keys(strict).length > 0) out.strict = strict;
	}
	if (isRecord(raw.inject)) {
		const limit = raw.inject.readyLimit;
		if (typeof limit === "number" && Number.isFinite(limit) && limit >= 0) {
			out.inject = { readyLimit: Math.min(READY_LIMIT_MAX, Math.floor(limit)) };
		}
	}
	if (typeof raw.stopGate === "boolean") out.stopGate = raw.stopGate;
	if (typeof raw.shortcut === "string") out.shortcut = raw.shortcut.trim();
	if (typeof raw.widget === "boolean") out.widget = raw.widget;
	const widgetLimit = raw.widgetReadyLimit;
	if (typeof widgetLimit === "number" && Number.isFinite(widgetLimit) && widgetLimit >= 0) {
		out.widgetReadyLimit = Math.min(READY_LIMIT_MAX, Math.floor(widgetLimit));
	}
	if (typeof raw.expandShortcut === "string") out.expandShortcut = raw.expandShortcut.trim();
	if (typeof raw.debug === "boolean") out.debug = raw.debug;
	if (typeof raw.sync === "boolean") out.sync = raw.sync;
	const scripts = sanitizeScripts(raw.scripts);
	if (scripts) out.scripts = scripts;
	return out;
}

type RawRead = { state: "missing" } | { state: "invalid"; error: string } | { state: "ok"; raw: Record<string, unknown> };

function readRaw(file: string): RawRead {
	let text: string;
	try {
		text = fs.readFileSync(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { state: "missing" };
		return { state: "invalid", error: `${file} could not be read: ${(error as Error).message}` };
	}
	try {
		const parsed: unknown = JSON.parse(text);
		if (isRecord(parsed)) return { state: "ok", raw: parsed };
		return { state: "invalid", error: `${file} is not valid JSON config (expected an object)` };
	} catch {
		return { state: "invalid", error: `${file} is not valid JSON (comments are not supported); it is being ignored` };
	}
}

/** Read one layer. Missing, unreadable or malformed files yield `{}`. */
export function readLayer(file: string): PartialConfig {
	const read = readRaw(file);
	return read.state === "ok" ? sanitize(read.raw) : {};
}

function writeAtomic(file: string, data: Record<string, unknown>): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
	fs.writeFileSync(tmp, `${JSON.stringify(data, null, "\t")}\n`);
	fs.renameSync(tmp, file);
}

/** One edit to a layer file: the key path and its new value; `undefined` removes the key. */
export type LayerChange = readonly [path: readonly string[], value: unknown];

/** Apply one change in place. Removing a key also removes parent objects it leaves empty. Returns whether anything changed. */
function applyChange(target: Record<string, unknown>, [head, ...rest]: readonly string[], value: unknown): boolean {
	if (head === undefined) return false;
	if (rest.length === 0) {
		if (value === undefined) {
			if (!(head in target)) return false;
			delete target[head];
			return true;
		}
		if (JSON.stringify(target[head]) === JSON.stringify(value)) return false;
		target[head] = value;
		return true;
	}
	let child = target[head];
	if (!isRecord(child)) {
		if (value === undefined) return false;
		child = {};
		target[head] = child;
	}
	const changed = applyChange(child as Record<string, unknown>, rest, value);
	if (changed && value === undefined && Object.keys(child as Record<string, unknown>).length === 0) delete target[head];
	return changed;
}

/**
 * Apply `changes` to one layer file in a single atomic write. Keys this extension does not know are kept,
 * a file that fails to parse is never overwritten (the error says so), a file left empty is removed, and
 * a no-op leaves the file untouched.
 */
export function writeLayer(file: string, changes: readonly LayerChange[]): void {
	const read = readRaw(file);
	// Never clobber a file we could not parse: the user's other settings live there.
	if (read.state === "invalid") throw new Error(`${read.error}. Fix or delete it, then retry.`);
	const raw = read.state === "ok" ? read.raw : {};
	let changed = false;
	for (const [keyPath, value] of changes) changed = applyChange(raw, keyPath, value) || changed;
	if (!changed) return;
	if (Object.keys(raw).length === 0) {
		fs.rmSync(file, { force: true });
		return;
	}
	writeAtomic(file, raw);
}

export function resolveConfig(global: PartialConfig, project: PartialConfig): FactoryConfig {
	const pick = <T>(p: T | undefined, g: T | undefined, d: T): T => (p !== undefined ? p : g !== undefined ? g : d);
	return {
		tracker: pick(project.tracker, global.tracker, DEFAULTS.tracker),
		level: pick(project.level, global.level, DEFAULTS.level),
		strict: {
			allowPaths: [...pick(project.strict?.allowPaths, global.strict?.allowPaths, DEFAULTS.strict.allowPaths)],
			gateBash: pick(project.strict?.gateBash, global.strict?.gateBash, DEFAULTS.strict.gateBash),
		},
		inject: {
			readyLimit: pick(project.inject?.readyLimit, global.inject?.readyLimit, DEFAULTS.inject.readyLimit),
		},
		stopGate: pick(project.stopGate, global.stopGate, DEFAULTS.stopGate),
		shortcut: pick(project.shortcut, global.shortcut, DEFAULTS.shortcut),
		widget: pick(project.widget, global.widget, DEFAULTS.widget),
		widgetReadyLimit: pick(project.widgetReadyLimit, global.widgetReadyLimit, DEFAULTS.widgetReadyLimit),
		expandShortcut: pick(project.expandShortcut, global.expandShortcut, DEFAULTS.expandShortcut),
		debug: pick(project.debug, global.debug, DEFAULTS.debug),
		sync: pick(project.sync, global.sync, DEFAULTS.sync),
		scripts: { ...global.scripts, ...project.scripts },
	};
}

export interface LoadedConfig {
	global: PartialConfig;
	project: PartialConfig;
	effective: FactoryConfig;
	/** User presets, read from the global file only. */
	presets: Record<string, PartialConfig>;
	globalPath: string;
	projectPath: string;
	/** One message per layer file that exists but could not be parsed. */
	errors: string[];
}

export function loadConfig(agentDir: string, cwd: string): LoadedConfig {
	const globalPath = globalConfigPath(agentDir);
	const projectPath = projectConfigPath(cwd);
	const errors: string[] = [];
	const read = (file: string): Record<string, unknown> => {
		const result = readRaw(file);
		if (result.state === "invalid") errors.push(result.error);
		return result.state === "ok" ? result.raw : {};
	};
	const globalRaw = read(globalPath);
	const global = sanitize(globalRaw);
	const project = sanitize(read(projectPath));
	return {
		global,
		project,
		effective: resolveConfig(global, project),
		presets: sanitizePresets(globalRaw.presets),
		globalPath,
		projectPath,
		errors,
	};
}

export function layerPath(config: LoadedConfig, scope: Scope): string {
	return scope === "global" ? config.globalPath : config.projectPath;
}

export function nextLevel(level: Level): Level {
	return LEVELS[(LEVELS.indexOf(level) + 1) % LEVELS.length] ?? "nudge";
}

// ---------------------------------------------------------------------------
// Settings schema: every key `/factory config` reads and writes
// ---------------------------------------------------------------------------

export type SettingKey =
	| "tracker"
	| "level"
	| "strict.allowPaths"
	| "strict.gateBash"
	| "inject.readyLimit"
	| "stopGate"
	| "shortcut"
	| "widget"
	| "widgetReadyLimit"
	| "expandShortcut"
	| "debug"
	| "sync";
export type SettingValue = string | number | boolean | readonly string[];
export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

export interface Setting {
	key: SettingKey;
	path: readonly string[];
	kind: "enum" | "boolean" | "integer" | "chord" | "list";
	/** Values offered by completion and menus (enums and booleans). */
	choices: readonly string[];
	/** What the key accepts, in words; used in help and validation errors. */
	accepts: string;
	summary: string;
	/** True when a change only applies after omp restarts. */
	restart: boolean;
}

const BOOLEAN_CHOICES = ["true", "false"] as const;

// The host's key-id grammar (pi-coding-agent `config/keybindings/key-id.ts`, `canonicalKeyId`), mirrored here because
// this module imports nothing from the host at runtime.
const MODIFIER_ORDER = ["ctrl", "alt", "shift", "super"] as const;
const SYMBOL_KEYS = "`-=[]\\;',./!@#$%^&*()_+|~{}:<>?";
const NAMED_KEYS: Readonly<Record<string, string>> = {
	escape: "escape",
	esc: "escape",
	enter: "enter",
	return: "enter",
	tab: "tab",
	space: "space",
	backspace: "backspace",
	delete: "delete",
	insert: "insert",
	clear: "clear",
	home: "home",
	end: "end",
	pageup: "pageUp",
	pagedown: "pageDown",
	up: "up",
	down: "down",
	left: "left",
	right: "right",
	...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i + 1}`, `f${i + 1}`])),
};

/**
 * A shortcut chord in the host's canonical spelling (`ctrl+alt+shift+super` order, `esc` as `escape`), or undefined
 * when it is not one. A shortcut must not take a key the editor types or uses on its own: a letter, digit, symbol or
 * space needs ctrl, alt or super; any other named key needs a modifier, except the function keys f1-f12.
 */
export function parseChord(text: string): string | undefined {
	const modifiers = new Set<string>();
	let rest = text.trim();
	for (let found = true; found;) {
		found = false;
		for (const modifier of MODIFIER_ORDER) {
			// `ctrl+` needs a key after it; `ctrl++` is Ctrl and the plus key.
			if (rest.length > modifier.length + 1 && rest[modifier.length] === "+" && rest.slice(0, modifier.length).toLowerCase() === modifier) {
				if (modifiers.has(modifier)) return undefined;
				modifiers.add(modifier);
				rest = rest.slice(modifier.length + 1);
				found = true;
				break;
			}
		}
	}
	const lower = rest.toLowerCase();
	const printable = /^[a-z0-9]$/.test(lower) || (rest.length === 1 && SYMBOL_KEYS.includes(rest)) || lower === "space";
	const base = printable ? (lower === "space" ? "space" : lower) : NAMED_KEYS[lower];
	if (base === undefined) return undefined;
	const strong = modifiers.has("ctrl") || modifiers.has("alt") || modifiers.has("super");
	if (printable ? !strong : modifiers.size === 0 && !/^f\d+$/.test(base)) return undefined;
	return [...MODIFIER_ORDER.filter(m => modifiers.has(m)), base].join("+");
}

export const SETTINGS: readonly Setting[] = [
	{ key: "level", path: ["level"], kind: "enum", choices: LEVELS, accepts: "one of off, nudge, strict", summary: "how hard the extension enforces claims", restart: false },
	{ key: "strict.allowPaths", path: ["strict", "allowPaths"], kind: "list", choices: [], accepts: 'project-relative globs ("" for none)', summary: "paths editable without a claim in strict", restart: false },
	{ key: "strict.gateBash", path: ["strict", "gateBash"], kind: "boolean", choices: BOOLEAN_CHOICES, accepts: "true or false", summary: "also gate bash commands that look mutating", restart: false },
	{ key: "inject.readyLimit", path: ["inject", "readyLimit"], kind: "integer", choices: [], accepts: `a whole number 0-${READY_LIMIT_MAX}`, summary: "ready beads shown to the agent", restart: false },
	{ key: "stopGate", path: ["stopGate"], kind: "boolean", choices: BOOLEAN_CHOICES, accepts: "true or false", summary: "ask the agent to close its beads before stopping", restart: false },
	{
		key: "shortcut",
		path: ["shortcut"],
		kind: "chord",
		choices: [],
		accepts: 'a chord like alt+shift+s (ctrl/alt/super + a key, or f1-f12), or "" for none',
		summary: "chord that cycles the project level",
		restart: true,
	},
	{ key: "widget", path: ["widget"], kind: "boolean", choices: BOOLEAN_CHOICES, accepts: "true or false", summary: "show claimed and ready beads below the editor", restart: false },
	{
		key: "widgetReadyLimit",
		path: ["widgetReadyLimit"],
		kind: "integer",
		choices: [],
		accepts: `a whole number 0-${READY_LIMIT_MAX}`,
		summary: "ready beads the widget lists before the rest fold into \"N more ready\"",
		restart: false,
	},
	{
		key: "expandShortcut",
		path: ["expandShortcut"],
		kind: "chord",
		choices: [],
		accepts: 'a chord like alt+shift+r (ctrl/alt/super + a key, or f1-f12), or "" for none',
		summary: "chord that shows every ready bead in the widget, or folds them again",
		restart: true,
	},
	{ key: "debug", path: ["debug"], kind: "boolean", choices: BOOLEAN_CHOICES, accepts: "true or false", summary: "pop up tracker problems as notices, not only in the status line", restart: false },
	{
		key: "sync",
		path: ["sync"],
		kind: "boolean",
		choices: BOOLEAN_CHOICES,
		accepts: "true or false",
		summary: "commit .beads/ changes automatically (never pushes)",
		restart: false,
	},
	{ key: "tracker", path: ["tracker"], kind: "enum", choices: TRACKERS, accepts: "br or bd", summary: "Beads command to drive: br (beads_rust) or bd", restart: false },
];

export const SETTING_KEYS: readonly SettingKey[] = SETTINGS.map(s => s.key);

/** Case-insensitive key lookup. */
export function findSetting(key: string): Setting | undefined {
	const lower = key.toLowerCase();
	return SETTINGS.find(s => s.key.toLowerCase() === lower);
}

export function settingOf(key: SettingKey): Setting {
	return SETTINGS.find(s => s.key === key) as Setting;
}

/** A key's value in a full or partial config; `undefined` when the layer does not set it. */
export function readSetting(config: PartialConfig | FactoryConfig, key: SettingKey): SettingValue | undefined {
	let node: unknown = config;
	for (const part of settingOf(key).path) node = isRecord(node) ? node[part] : undefined;
	return node as SettingValue | undefined;
}

/** Where a key's effective value comes from. */
export function settingSource(config: LoadedConfig, key: SettingKey): Source {
	if (readSetting(config.project, key) !== undefined) return "project";
	if (readSetting(config.global, key) !== undefined) return "global";
	return "default";
}

/** The value `scope` would see without its own setting: the layers below it. */
export function inheritedSetting(config: LoadedConfig, scope: Scope, key: SettingKey): SettingValue {
	const below = scope === "project" ? resolveConfig(config.global, {}) : DEFAULTS;
	return readSetting(below, key) as SettingValue;
}

/** Parse the words typed after a key into its value. Errors name what the key accepts. */
export function parseSetting(setting: Setting, words: readonly string[]): Parsed<SettingValue> {
	const bad = (got: string): Parsed<SettingValue> => ({ ok: false, error: `${setting.key}: expected ${setting.accepts}, got "${got}"` });
	if (setting.kind === "list") return { ok: true, value: words.filter(w => w.length > 0) };
	if (words.length !== 1) {
		return { ok: false, error: words.length === 0 ? `${setting.key}: missing value; expected ${setting.accepts}` : `${setting.key}: expected one value (${setting.accepts}), got ${words.length}` };
	}
	const raw = words[0] as string;
	const word = raw.trim().toLowerCase();
	switch (setting.kind) {
		case "enum":
			return setting.choices.includes(word) ? { ok: true, value: word } : bad(raw);
		case "boolean":
			if (["true", "on", "yes"].includes(word)) return { ok: true, value: true };
			if (["false", "off", "no"].includes(word)) return { ok: true, value: false };
			return bad(raw);
		case "integer": {
			if (!/^\d+$/.test(word)) return bad(raw);
			const n = Number(word);
			return n <= READY_LIMIT_MAX ? { ok: true, value: n } : bad(raw);
		}
		case "chord": {
			if (word === "") return { ok: true, value: "" };
			const chord = parseChord(raw);
			return chord ? { ok: true, value: chord } : bad(raw);
		}
	}
	return bad(raw);
}

// ---------------------------------------------------------------------------
// Presets: named bundles of settings, applied to one layer in one write
// ---------------------------------------------------------------------------

/**
 * The settings a preset covers: how hard the factory pushes. Paths, the ready limit, the shortcut and
 * scripts are project facts and personal choices, so no preset (built-in or saved) touches them.
 */
export const PRESET_KEYS: readonly SettingKey[] = ["level", "strict.gateBash", "stopGate", "widget"];

export interface Preset {
	name: string;
	builtin: boolean;
	summary: string;
	values: PartialConfig;
}

export const BUILTIN_PRESETS: readonly Preset[] = [
	{
		name: "relaxed",
		builtin: true,
		summary: "nudge, no stop gate, no bash gate, no widget",
		values: { level: "nudge", strict: { gateBash: false }, stopGate: false, widget: false },
	},
	{
		name: "default",
		builtin: true,
		summary: "nudge, stop gate and widget on, no bash gate",
		values: { level: "nudge", strict: { gateBash: DEFAULTS.strict.gateBash }, stopGate: DEFAULTS.stopGate, widget: DEFAULTS.widget },
	},
	{
		name: "strict",
		builtin: true,
		summary: "strict, bash gate, stop gate and widget on",
		values: { level: "strict", strict: { gateBash: true }, stopGate: true, widget: true },
	},
];

export const BUILTIN_PRESET_NAMES: readonly string[] = BUILTIN_PRESETS.map(p => p.name);

/** The preset-covered keys of `config` ({@link PRESET_KEYS}), as a preset body. */
export function presetValues(config: PartialConfig | FactoryConfig): PartialConfig {
	const raw: Record<string, unknown> = {};
	for (const key of PRESET_KEYS) {
		const value = readSetting(config, key);
		if (value === undefined) continue;
		const path = settingOf(key).path;
		if (path.length === 1) raw[path[0] as string] = value;
		else raw[path[0] as string] = { ...(raw[path[0] as string] as object | undefined), [path[1] as string]: value };
	}
	return sanitize(raw);
}

function sanitizePresets(raw: unknown): Record<string, PartialConfig> {
	const out: Record<string, PartialConfig> = {};
	if (!isRecord(raw)) return out;
	for (const [name, value] of Object.entries(raw)) {
		if (!NAME_RE.test(name) || BUILTIN_PRESET_NAMES.includes(name)) continue;
		const values = presetValues(sanitize(value));
		if (Object.keys(values).length > 0) out[name] = values;
	}
	return out;
}

function describePreset(values: PartialConfig): string {
	return PRESET_KEYS.flatMap(key => {
		const value = readSetting(values, key);
		return value === undefined ? [] : [`${key}=${Array.isArray(value) ? value.join(",") : String(value)}`];
	}).join(" ");
}

/** Built-ins first, then user presets by name. */
export function listPresets(config: LoadedConfig): Preset[] {
	const user = Object.keys(config.presets)
		.sort()
		.map(name => {
			const values = config.presets[name] as PartialConfig;
			return { name, builtin: false, summary: describePreset(values), values };
		});
	return [...BUILTIN_PRESETS, ...user];
}

/** True when every key the preset sets equals the effective value. */
export function presetMatches(preset: Preset, effective: FactoryConfig): boolean {
	return PRESET_KEYS.every(key => {
		const value = readSetting(preset.values, key);
		return value === undefined || JSON.stringify(value) === JSON.stringify(readSetting(effective, key));
	});
}

/** The layer edits that apply `preset`. */
export function presetChanges(preset: Preset): LayerChange[] {
	return PRESET_KEYS.flatMap(key => {
		const value = readSetting(preset.values, key);
		return value === undefined ? [] : [[settingOf(key).path, value] as const];
	});
}
