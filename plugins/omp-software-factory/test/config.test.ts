import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { canonicalKeyId, KeybindingsManager } from "@oh-my-pi/pi-coding-agent";
import { decodeKey } from "@oh-my-pi/pi-tui/driver/input/keys";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
	BUILTIN_PRESETS,
	DEFAULTS,
	globalConfigPath,
	inheritedSetting,
	listPresets,
	loadConfig,
	nextLevel,
	parseChord,
	parseSetting,
	presetChanges,
	presetMatches,
	projectConfigPath,
	readLayer,
	resolveConfig,
	sanitize,
	settingOf,
	settingSource,
	writeLayer,
} from "../src/config.ts";

let tmp: string;
beforeEach(() => {
	tmp = fs.mkdtempSync(path.join(os.tmpdir(), "osf-config-"));
});
afterEach(() => {
	fs.rmSync(tmp, { recursive: true, force: true });
});

describe("resolveConfig", () => {
	test("defaults when both layers empty", () => {
		expect(resolveConfig({}, {})).toEqual(DEFAULTS);
	});
	test("global overrides defaults, project overrides global, key by key", () => {
		const cfg = resolveConfig(
			{ level: "strict", stopGate: false, strict: { gateBash: true } },
			{ level: "off", strict: { allowPaths: ["x/**"] } },
		);
		expect(cfg.level).toBe("off");
		expect(cfg.stopGate).toBe(false);
		expect(cfg.strict).toEqual({ allowPaths: ["x/**"], gateBash: true });
		expect(cfg.inject.readyLimit).toBe(7);
	});
	test("project without level inherits global", () => {
		expect(resolveConfig({ level: "strict" }, { stopGate: false }).level).toBe("strict");
	});
});

describe("sanitize", () => {
	test("drops wrong types and unknown levels", () => {
		expect(sanitize({ level: "loud", stopGate: "yes", inject: { readyLimit: -1 }, strict: { allowPaths: [1, "a"] } })).toEqual({
			strict: { allowPaths: ["a"] },
		});
	});
	test("widgetReadyLimit keeps whole numbers 0-50 and drops the rest; expandShortcut is trimmed", () => {
		expect(sanitize({ widgetReadyLimit: 7.9, expandShortcut: " alt+shift+e " })).toEqual({ widgetReadyLimit: 7, expandShortcut: "alt+shift+e" });
		expect(sanitize({ widgetReadyLimit: 500 })).toEqual({ widgetReadyLimit: 50 });
		for (const bad of [-1, "3", Number.NaN]) expect(sanitize({ widgetReadyLimit: bad })).toEqual({});
		expect(resolveConfig({ widgetReadyLimit: 5 }, {}).widgetReadyLimit).toBe(5);
		expect(resolveConfig({}, {}).widgetReadyLimit).toBe(3);
	});
	test("non-objects become empty", () => {
		expect(sanitize(null)).toEqual({});
		expect(sanitize([1])).toEqual({});
	});
});

describe("files", () => {
	test("missing and malformed files read as empty", () => {
		expect(readLayer(path.join(tmp, "nope.json"))).toEqual({});
		const bad = path.join(tmp, "bad.json");
		fs.writeFileSync(bad, "{not json");
		expect(readLayer(bad)).toEqual({});
	});
	test("writeLayer creates dirs, preserves unknown keys, and survives reload", () => {
		const agentDir = path.join(tmp, "agent");
		const cwd = path.join(tmp, "proj");
		fs.mkdirSync(path.join(cwd, ".omp"), { recursive: true });
		fs.writeFileSync(projectConfigPath(cwd), JSON.stringify({ stopGate: false, custom: 1, strict: { extra: "kept" } }));
		writeLayer(globalConfigPath(agentDir), [[["level"], "strict"]]);
		writeLayer(projectConfigPath(cwd), [
			[["level"], "off"],
			[["strict", "gateBash"], true],
		]);
		const loaded = loadConfig(agentDir, cwd);
		expect(loaded.global.level).toBe("strict");
		expect(loaded.effective.level).toBe("off");
		expect(loaded.effective.stopGate).toBe(false);
		expect(loaded.effective.strict.gateBash).toBe(true);
		const raw = JSON.parse(fs.readFileSync(projectConfigPath(cwd), "utf8"));
		expect(raw.custom).toBe(1);
		expect(raw.strict).toEqual({ extra: "kept", gateBash: true });
	});
	test("unsetting removes the key and parents it empties; an emptied file is removed", () => {
		const agentDir = path.join(tmp, "agent");
		const cwd = path.join(tmp, "proj");
		const file = projectConfigPath(cwd);
		writeLayer(globalConfigPath(agentDir), [[["level"], "strict"]]);
		writeLayer(file, [
			[["level"], "off"],
			[["inject", "readyLimit"], 3],
		]);
		writeLayer(file, [[["inject", "readyLimit"], undefined]]);
		expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ level: "off" });
		writeLayer(file, [[["level"], undefined]]);
		expect(fs.existsSync(file)).toBe(false);
		expect(loadConfig(agentDir, cwd).effective.level).toBe("strict");
	});
	test("a change that changes nothing leaves the user's file byte for byte", () => {
		const file = globalConfigPath(tmp);
		const original = '{ "level": "strict",   "widget": true }';
		fs.writeFileSync(file, original);
		writeLayer(file, [
			[["level"], "strict"],
			[["stopGate"], undefined],
		]);
		expect(fs.readFileSync(file, "utf8")).toBe(original);
	});
	test("no stray temp files remain", () => {
		writeLayer(globalConfigPath(tmp), [[["level"], "nudge"]]);
		expect(fs.readdirSync(tmp)).toEqual(["software-factory.json"]);
	});
});

describe("scripts, sources and presets", () => {
	test("scripts layer by name: project replaces global per name", () => {
		const cfg = resolveConfig(
			{ scripts: { test: { command: "npm test", check: true }, lint: { command: "eslint .", check: false } } },
			{ scripts: { test: { command: "bun test", check: false } } },
		);
		expect(cfg.scripts).toEqual({ test: { command: "bun test", check: false }, lint: { command: "eslint .", check: false } });
		expect(sanitize({ scripts: { Bad: { command: "x" }, ok: { command: " " }, fine: { command: "make", check: "yes" } } })).toEqual({ scripts: { fine: { command: "make", check: false } } });
	});
	test("each key reports the layer it comes from, and what a layer inherits", () => {
		const agentDir = path.join(tmp, "agent");
		const cwd = path.join(tmp, "proj");
		writeLayer(globalConfigPath(agentDir), [[["strict", "allowPaths"], ["g/**"]]]);
		writeLayer(projectConfigPath(cwd), [[["widget"], true]]);
		const loaded = loadConfig(agentDir, cwd);
		expect(settingSource(loaded, "widget")).toBe("project");
		expect(settingSource(loaded, "strict.allowPaths")).toBe("global");
		expect(settingSource(loaded, "level")).toBe("default");
		expect(inheritedSetting(loaded, "project", "strict.allowPaths")).toEqual(["g/**"]);
		expect(inheritedSetting(loaded, "global", "strict.allowPaths")).toEqual(DEFAULTS.strict.allowPaths);
	});
	test("the default preset matches a fresh config turned on at nudge; applying strict makes it match instead", () => {
		const agentDir = path.join(tmp, "agent");
		const cwd = path.join(tmp, "proj");
		const named = (name: string) => BUILTIN_PRESETS.find(p => p.name === name)!;
		let loaded = loadConfig(agentDir, cwd);
		// Off by default: no preset matches until a level is chosen.
		expect(listPresets(loaded).filter(p => presetMatches(p, loaded.effective)).map(p => p.name)).toEqual([]);
		writeLayer(projectConfigPath(cwd), [[["level"], "nudge"]]);
		loaded = loadConfig(agentDir, cwd);
		expect(listPresets(loaded).filter(p => presetMatches(p, loaded.effective)).map(p => p.name)).toEqual(["default"]);
		writeLayer(projectConfigPath(cwd), presetChanges(named("strict")));
		loaded = loadConfig(agentDir, cwd);
		expect(listPresets(loaded).filter(p => presetMatches(p, loaded.effective)).map(p => p.name)).toEqual(["strict"]);
		expect(loaded.effective).toMatchObject({ level: "strict", stopGate: true, widget: true, strict: { gateBash: true } });
		expect(loaded.effective.shortcut).toBe(DEFAULTS.shortcut);
	});
	test("user presets come from the global file only, and never shadow a built-in", () => {
		const agentDir = path.join(tmp, "agent");
		const cwd = path.join(tmp, "proj");
		writeLayer(globalConfigPath(agentDir), [
			[["presets", "team"], { level: "strict", shortcut: "ctrl+k", scripts: { x: { command: "y" } } }],
			[["presets", "strict"], { level: "off" }],
		]);
		writeLayer(projectConfigPath(cwd), [[["presets", "local"], { level: "off" }]]);
		const loaded = loadConfig(agentDir, cwd);
		expect(loaded.presets).toEqual({ team: { level: "strict" } });
		expect(listPresets(loaded).map(p => p.name)).toEqual(["relaxed", "default", "strict", "team"]);
		expect(presetChanges(listPresets(loaded).at(-1)!)).toEqual([[["level"], "strict"]]);
	});
});

test("nextLevel cycles off -> nudge -> strict -> off", () => {
	expect(nextLevel("off")).toBe("nudge");
	expect(nextLevel("nudge")).toBe("strict");
	expect(nextLevel("strict")).toBe("off");
});

describe("default shortcuts", () => {
	// Legacy terminals (tmux, Terminal.app, anything without the kitty protocol) send Alt+Shift+<letter> as
	// ESC + the uppercase letter; pi-tui reads ESC B and ESC F as Alt+Left/Right, so those letters never arrive.
	for (const key of ["shortcut", "expandShortcut"] as const) {
		test(`${key} arrives as the same chord in legacy and kitty/CSI-u encodings, and omp binds nothing to it`, () => {
			const chord = DEFAULTS[key];
			const letter = /^alt\+shift\+([a-z])$/.exec(chord)?.[1];
			if (!letter) throw new Error(`expected an alt+shift+<letter> default, got ${chord}`);
			for (const kitty of [false, true]) {
				for (const bytes of [`\x1b${letter.toUpperCase()}`, `\x1b[${letter.charCodeAt(0)};4u`, `\x1b[27;4;${letter.toUpperCase().charCodeAt(0)}~`]) {
					expect(decodeKey(bytes, { kitty, backspaceIsCtrl: false })?.id).toBe(chord);
				}
			}
			expect(Object.values(KeybindingsManager.inMemory().resolvedBindings()).flat()).not.toContain(chord);
		});
	}
	test("the two defaults differ", () => {
		expect(DEFAULTS.expandShortcut).not.toBe(DEFAULTS.shortcut);
	});
});

describe("shortcut chords", () => {
	test("a chord is modifiers plus a key in the host's key-id grammar, spelled as the host spells it", () => {
		for (const chord of ["alt+shift+s", "ctrl+alt+k", "Shift+Alt+S", "super+f5", "f5", "ctrl+pageup", "alt+esc", "ctrl++", "alt+/", "ctrl+shift+enter"]) {
			expect(parseChord(chord)).toBe(canonicalKeyId(chord.toLowerCase()));
		}
	});
	test("words, bare keys, shift-only typing and repeated modifiers are not chords", () => {
		for (const text of ["nonsense", "config", "s", "shift+s", "shift+1", "enter", "space", "ctrl+", "ctrl+ctrl+s", "alt+shift+nope", "hyper+s", ""]) expect(parseChord(text)).toBeUndefined();
	});
	test("the shortcut setting refuses a non-chord with what it accepts and an example; \"\" still means none", () => {
		const shortcut = settingOf("shortcut");
		expect(parseSetting(shortcut, ["nonsense"])).toEqual({ ok: false, error: `shortcut: expected ${shortcut.accepts}, got "nonsense"` });
		expect(shortcut.accepts).toContain("alt+shift+s");
		expect(parseSetting(shortcut, ["Ctrl+Alt+K"])).toEqual({ ok: true, value: "ctrl+alt+k" });
		expect(parseSetting(shortcut, [""])).toEqual({ ok: true, value: "" });
	});
});
