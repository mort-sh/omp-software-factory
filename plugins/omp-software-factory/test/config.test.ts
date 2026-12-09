import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { KeybindingsManager } from "@oh-my-pi/pi-coding-agent";
import { decodeKey } from "@oh-my-pi/pi-tui/driver/input/keys";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
	DEFAULTS,
	globalConfigPath,
	loadConfig,
	nextLevel,
	projectConfigPath,
	readLayer,
	resolveConfig,
	sanitize,
	writeLevel,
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
	test("writeLevel creates dirs, preserves other keys, and survives reload", () => {
		const agentDir = path.join(tmp, "agent");
		const cwd = path.join(tmp, "proj");
		fs.mkdirSync(path.join(cwd, ".omp"), { recursive: true });
		fs.writeFileSync(projectConfigPath(cwd), JSON.stringify({ stopGate: false, custom: 1 }));
		writeLevel(globalConfigPath(agentDir), "strict");
		writeLevel(projectConfigPath(cwd), "off");
		const loaded = loadConfig(agentDir, cwd);
		expect(loaded.global.level).toBe("strict");
		expect(loaded.effective.level).toBe("off");
		expect(loaded.effective.stopGate).toBe(false);
		expect(JSON.parse(fs.readFileSync(projectConfigPath(cwd), "utf8")).custom).toBe(1);
	});
	test("removing the project level restores inheritance and deletes an empty file", () => {
		const agentDir = path.join(tmp, "agent");
		const cwd = path.join(tmp, "proj");
		writeLevel(globalConfigPath(agentDir), "strict");
		writeLevel(projectConfigPath(cwd), "off");
		writeLevel(projectConfigPath(cwd), undefined);
		expect(fs.existsSync(projectConfigPath(cwd))).toBe(false);
		expect(loadConfig(agentDir, cwd).effective.level).toBe("strict");
	});
	test("no stray temp files remain", () => {
		writeLevel(globalConfigPath(tmp), "nudge");
		expect(fs.readdirSync(tmp)).toEqual(["software-factory.json"]);
	});
});

test("nextLevel cycles off -> nudge -> strict -> off", () => {
	expect(nextLevel("off")).toBe("nudge");
	expect(nextLevel("nudge")).toBe("strict");
	expect(nextLevel("strict")).toBe("off");
});

describe("default shortcut", () => {
	// Legacy terminals (tmux, Terminal.app, anything without the kitty protocol) send Alt+Shift+<letter> as
	// ESC + the uppercase letter; pi-tui reads ESC B and ESC F as Alt+Left/Right, so those letters never arrive.
	test("arrives as the same chord in legacy and kitty/CSI-u encodings, and omp binds nothing to it", () => {
		const letter = /^alt\+shift\+([a-z])$/.exec(DEFAULTS.shortcut)?.[1];
		if (!letter) throw new Error(`expected an alt+shift+<letter> default, got ${DEFAULTS.shortcut}`);
		for (const kitty of [false, true]) {
			for (const bytes of [`\x1b${letter.toUpperCase()}`, `\x1b[${letter.charCodeAt(0)};4u`, `\x1b[27;4;${letter.toUpperCase().charCodeAt(0)}~`]) {
				expect(decodeKey(bytes, { kitty, backspaceIsCtrl: false })?.id).toBe(DEFAULTS.shortcut);
			}
		}
		expect(Object.values(KeybindingsManager.inMemory().resolvedBindings()).flat()).not.toContain(DEFAULTS.shortcut);
	});
});
