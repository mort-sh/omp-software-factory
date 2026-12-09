/**
 * Layered config: built-in defaults <- global <- project, key by key.
 * Files are plain JSON, written atomically. Reads never throw.
 */
import * as fs from "node:fs";
import * as path from "node:path";

export type Level = "off" | "nudge" | "strict";
export const LEVELS: readonly Level[] = ["off", "nudge", "strict"];
export type Scope = "global" | "project";

export interface FactoryConfig {
	level: Level;
	strict: { allowPaths: string[]; gateBash: boolean };
	inject: { readyLimit: number };
	stopGate: boolean;
	shortcut: string;
	widget: boolean;
}

export interface PartialConfig {
	level?: Level;
	strict?: { allowPaths?: string[]; gateBash?: boolean };
	inject?: { readyLimit?: number };
	stopGate?: boolean;
	shortcut?: string;
	widget?: boolean;
}

export const CONFIG_FILE = "software-factory.json";

export const DEFAULTS: FactoryConfig = {
	level: "nudge",
	strict: { allowPaths: [".beads/**", "AGENTS.md", "docs/**"], gateBash: false },
	inject: { readyLimit: 7 },
	stopGate: true,
	shortcut: "alt+shift+f",
	widget: false,
};

export function isLevel(value: unknown): value is Level {
	return value === "off" || value === "nudge" || value === "strict";
}

export function globalConfigPath(agentDir: string): string {
	return path.join(agentDir, CONFIG_FILE);
}

export function projectConfigPath(cwd: string): string {
	return path.join(cwd, ".omp", CONFIG_FILE);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Keep only well-typed known keys; anything else is dropped silently. */
export function sanitize(raw: unknown): PartialConfig {
	if (!isRecord(raw)) return {};
	const out: PartialConfig = {};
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
			out.inject = { readyLimit: Math.min(50, Math.floor(limit)) };
		}
	}
	if (typeof raw.stopGate === "boolean") out.stopGate = raw.stopGate;
	if (typeof raw.shortcut === "string") out.shortcut = raw.shortcut.trim();
	if (typeof raw.widget === "boolean") out.widget = raw.widget;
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

/** Set (or with `undefined`, remove) the `level` key of one layer file. Other keys are kept. */
export function writeLevel(file: string, level: Level | undefined): void {
	const read = readRaw(file);
	// Never clobber a file we could not parse: the user's other settings live there.
	if (read.state === "invalid") throw new Error(`${read.error}. Fix or delete it, then retry.`);
	const raw = read.state === "ok" ? read.raw : {};
	if (level === undefined) {
		if (!("level" in raw)) return;
		delete raw.level;
		if (Object.keys(raw).length === 0) {
			fs.rmSync(file, { force: true });
			return;
		}
	} else {
		raw.level = level;
	}
	writeAtomic(file, raw);
}

export function resolveConfig(global: PartialConfig, project: PartialConfig): FactoryConfig {
	const pick = <T>(p: T | undefined, g: T | undefined, d: T): T => (p !== undefined ? p : g !== undefined ? g : d);
	return {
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
	};
}

export interface LoadedConfig {
	global: PartialConfig;
	project: PartialConfig;
	effective: FactoryConfig;
	globalPath: string;
	projectPath: string;
	/** One message per layer file that exists but could not be parsed. */
	errors: string[];
}

export function loadConfig(agentDir: string, cwd: string): LoadedConfig {
	const globalPath = globalConfigPath(agentDir);
	const projectPath = projectConfigPath(cwd);
	const errors: string[] = [];
	const layer = (file: string): PartialConfig => {
		const read = readRaw(file);
		if (read.state === "invalid") errors.push(read.error);
		return read.state === "ok" ? sanitize(read.raw) : {};
	};
	const global = layer(globalPath);
	const project = layer(projectPath);
	return { global, project, effective: resolveConfig(global, project), globalPath, projectPath, errors };
}

export function nextLevel(level: Level): Level {
	return LEVELS[(LEVELS.indexOf(level) + 1) % LEVELS.length] ?? "nudge";
}
