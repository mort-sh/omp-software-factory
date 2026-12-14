import { describe, expect, test } from "bun:test";
import { BASE_CATALOG, type Catalog, closest, completeArgs, errorText, overviewText, parseCommand, topicText } from "../src/cli.ts";
import { hashText, stateBlock, staticProtocol, stopText } from "../src/protocol.ts";

const catalog: Catalog = {
	presets: ["relaxed", "default", "strict", "team"],
	userPresets: ["team"],
	scripts: ["lint", "test"],
	allowPaths: [".beads/**", "AGENTS.md", "docs/**"],
};
const parse = (args: string) => parseCommand(args, catalog);
const values = (prefix: string) => completeArgs(prefix, catalog)?.map(c => c.value) ?? [];
const labels = (prefix: string) => completeArgs(prefix, catalog)?.map(c => c.label) ?? [];

describe("parseCommand", () => {
	test("bare opens the hub", () => {
		expect(parse("")).toEqual({ kind: "hub" });
		expect(parse("   ")).toEqual({ kind: "hub" });
	});
	test("levels, scope, reset, status and help keep working", () => {
		expect(parse("strict")).toEqual({ kind: "level", level: "strict", scope: "project" });
		expect(parse("OFF --global")).toEqual({ kind: "level", level: "off", scope: "global" });
		expect(parse("--GLOBAL nudge")).toEqual({ kind: "level", level: "nudge", scope: "global" });
		expect(parse("reset")).toEqual({ kind: "reset" });
		expect(parse("Status")).toEqual({ kind: "status" });
		expect(parse("help")).toEqual({ kind: "help" });
		expect(parse("help strict")).toEqual({ kind: "help", topic: "level" });
		expect(parse("help Config")).toEqual({ kind: "help", topic: "config" });
	});
	test("setup replaces init", () => {
		expect(parse("setup")).toEqual({ kind: "setup", yes: false, stealth: false });
		expect(parse("setup --yes --Stealth")).toEqual({ kind: "setup", yes: true, stealth: true });
		expect(parse("init")).toMatchObject({ kind: "error" });
	});
	test("config: list, get, set with validation, unset and list edits", () => {
		expect(parse("config")).toEqual({ kind: "config-list" });
		expect(parse("config Strict.GateBash")).toEqual({ kind: "config-get", key: "strict.gateBash" });
		expect(parse("config strict.gateBash on --global")).toEqual({ kind: "config-set", key: "strict.gateBash", value: true, scope: "global" });
		expect(parse("config inject.readyLimit 12")).toEqual({ kind: "config-set", key: "inject.readyLimit", value: 12, scope: "project" });
		expect(parse("config shortcut Ctrl+Alt+K")).toEqual({ kind: "config-set", key: "shortcut", value: "ctrl+alt+k", scope: "project" });
		expect(parse('config shortcut ""')).toEqual({ kind: "config-set", key: "shortcut", value: "", scope: "project" });
		expect(parse('config strict.allowPaths "Docs/**" SPEC.md')).toEqual({ kind: "config-set", key: "strict.allowPaths", value: ["Docs/**", "SPEC.md"], scope: "project" });
		expect(parse('config strict.allowPaths ""')).toEqual({ kind: "config-set", key: "strict.allowPaths", value: [], scope: "project" });
		expect(parse("config unset level --global")).toEqual({ kind: "config-unset", key: "level", scope: "global" });
		expect(parse("config add strict.allowPaths Design/**")).toEqual({ kind: "config-add", key: "strict.allowPaths", item: "Design/**", scope: "project" });
		expect(parse("config remove strict.allowpaths docs/** --global")).toEqual({ kind: "config-remove", key: "strict.allowPaths", item: "docs/**", scope: "global" });
	});
	test("config validation errors say what is accepted", () => {
		expect(parse("config inject.readyLimit abc")).toEqual({ kind: "error", message: 'inject.readyLimit: expected a whole number 0-50, got "abc"', topic: "config" });
		expect(parse("config inject.readyLimit 51")).toMatchObject({ message: 'inject.readyLimit: expected a whole number 0-50, got "51"' });
		expect(parse("config level loud")).toMatchObject({ message: 'level: expected one of off, nudge, strict, got "loud"' });
		expect(parse("config stopGate maybe")).toMatchObject({ message: 'stopGate: expected true or false, got "maybe"' });
		expect(parse("config shortcut hyper+k")).toMatchObject({ kind: "error", topic: "config" });
		expect(parse("config add stopGate x")).toMatchObject({ message: expect.stringContaining("stopGate is not a list") });
	});
	test("presets: apply, save, delete; built-ins are protected", () => {
		expect(parse("preset")).toEqual({ kind: "preset-list" });
		expect(parse("preset STRICT --global")).toEqual({ kind: "preset-apply", name: "strict", scope: "global" });
		expect(parse("preset save Mine")).toEqual({ kind: "preset-save", name: "Mine" });
		expect(parse("preset delete team")).toEqual({ kind: "preset-delete", name: "team" });
		expect(parse("preset save default")).toMatchObject({ message: expect.stringContaining("built-in") });
		expect(parse("preset delete relaxed")).toMatchObject({ message: expect.stringContaining("cannot be deleted") });
		expect(parse("preset save has.dot")).toMatchObject({ kind: "error" });
	});
	test("script add keeps the command verbatim: case, quotes and --flags", () => {
		expect(parse('script add --check lint bunx Biome check --Write "src/**" --global')).toEqual({
			kind: "script-add",
			name: "lint",
			command: 'bunx Biome check --Write "src/**" --global',
			check: true,
			scope: "project",
		});
		expect(parse("script add --GLOBAL Test  bun test  ./Src")).toEqual({ kind: "script-add", name: "test", command: "bun test  ./Src", check: false, scope: "global" });
		expect(parse("script add test")).toMatchObject({ message: expect.stringContaining("missing the command") });
		expect(parse("script add --chek test bun test")).toMatchObject({ message: 'unknown option "--chek". Did you mean "--check"?' });
	});
	test("script remove, run, list", () => {
		expect(parse("script")).toEqual({ kind: "script-list" });
		expect(parse("script remove Lint --global")).toEqual({ kind: "script-remove", name: "lint", scope: "global" });
		expect(parse("run test")).toEqual({ kind: "run", name: "test" });
		expect(parseCommand("run test", BASE_CATALOG)).toMatchObject({ message: expect.stringContaining("no scripts yet") });
	});
	test("debug: bare toggles; on/off/true/false set; anything else is an error", () => {
		expect(parse("debug")).toEqual({ kind: "debug", scope: "project" });
		expect(parse("Debug ON --global")).toEqual({ kind: "debug", on: true, scope: "global" });
		expect(parse("debug false")).toEqual({ kind: "debug", on: false, scope: "project" });
		expect(parse("debug constructor")).toMatchObject({ kind: "error", topic: "debug" });
		expect(parse("debug onn")).toMatchObject({ message: 'unknown debug value "onn". Did you mean "on"?' });
		expect(parse("debug on extra")).toMatchObject({ message: 'unexpected argument "extra".' });
		expect(parse("help debug")).toEqual({ kind: "help", topic: "debug" });
	});
	test("unknown words name the closest match and point at the right usage", () => {
		expect(parse("stauts")).toEqual({ kind: "error", message: 'unknown subcommand "stauts". Did you mean "status"?', topic: undefined });
		expect(parse("config gatebash true")).toMatchObject({ message: 'unknown key "gatebash". Did you mean "strict.gateBash"?', topic: "config" });
		expect(parse("preset strcit")).toMatchObject({ message: 'unknown preset "strcit". Did you mean "strict"?', topic: "preset" });
		expect(parse("run tset")).toMatchObject({ message: 'unknown script "tset". Did you mean "test"?', topic: "run" });
		expect(parse("strict --globl")).toMatchObject({ message: 'unknown option "--globl". Did you mean "--global"?', topic: "level" });
		expect(parse("status --global")).toMatchObject({ kind: "error", topic: "status" });
		expect(parse("strict extra")).toMatchObject({ message: 'unexpected argument "extra".' });
		expect(parse("--global")).toMatchObject({ kind: "error" });
		expect(closest("xyzzy", ["status", "setup"])).toBeUndefined();
	});
	test("an error is one line in the factory voice, then where to read more", () => {
		expect(errorText('unknown key "x".', "config")).toBe('factory: unknown key "x".\nsee /factory help config');
		expect(errorText("unknown subcommand.")).toBe("factory: unknown subcommand.\nsee /factory help");
	});
	test("help is short and grouped; topics carry the detail", () => {
		expect(overviewText().split("\n").length).toBeLessThanOrEqual(10);
		expect(overviewText()).not.toContain("init");
		expect(topicText("config")).toContain("inject.readyLimit");
		expect(topicText("config")).toContain("restart omp to apply");
		expect(topicText("preset")).toContain("relaxed");
		expect(topicText("script")).toContain("everything after the name is the command");
	});
});

describe("completeArgs", () => {
	test("values replace the whole argument text, so earlier words survive", () => {
		expect(values("strict --g")).toEqual(["strict --global "]);
		expect(values("config strict.g")).toEqual(["config strict.gateBash "]);
	});
	test("every item says what it is: values, the current and default value of free-form keys, script commands, topics, flags", () => {
		const rich: Catalog = { ...catalog, commands: { lint: "biome check .", test: "bun test" }, current: { shortcut: "ctrl+alt+k", "inject.readyLimit": 7 } };
		const items = (prefix: string) => (completeArgs(prefix, rich) ?? []).map(c => [c.label, c.description]);
		expect(items("config level ")).toEqual([
			["off", "inert apart from /factory"],
			["nudge", "inject bead state, remind on unclaimed edits, never block"],
			["strict", "block file edits until a bead is claimed"],
		]);
		expect(items("config widget ")).toEqual([
			["true", "show claimed and ready beads below the editor"],
			["false", "off"],
		]);
		expect(items("config shortcut ")).toEqual([
			["ctrl+alt+k", "current"],
			["alt+shift+s", "default"],
		]);
		expect(items("config inject.readyLimit ")).toEqual([["7", "current, default"]]);
		expect(items("config strict.allowPaths ")).toEqual([[".beads/** AGENTS.md docs/**", "default"]]);
		expect(items("run ")).toEqual([
			["lint", "biome check ."],
			["test", "bun test"],
		]);
		expect(items("help co")).toEqual([["config", "every setting and how to change it"]]);
		expect(items("strict ")).toEqual([["--global", "the global file (every project) instead of this project"]]);
	});
	test("every position: subcommands, keys, values, presets, scripts and flags", () => {
		expect(labels("")).toEqual(["status", "off", "nudge", "strict", "reset", "setup", "config", "preset", "script", "run", "debug", "help"]);
		expect(labels("debug ")).toEqual(["on", "off", "--global"]);
		expect(labels("debug on ")).toEqual(["--global"]);
		expect(labels("s")).toEqual(["status", "strict", "setup", "script"]);
		expect(labels("setup ")).toEqual(["--yes", "--stealth"]);
		expect(labels("setup --yes ")).toEqual(["--stealth"]);
		expect(labels("config ")).toContain("inject.readyLimit");
		expect(labels("config ")).toContain("unset");
		// Values first: --global only once a value is typed.
		expect(labels("config level ")).toEqual(["off", "nudge", "strict"]);
		expect(labels("config level strict ")).toEqual(["--global"]);
		expect(labels("config widget t")).toEqual(["true"]);
		expect(labels("config unset ")).toContain("shortcut");
		expect(labels("config add ")).toEqual(["strict.allowPaths"]);
		expect(labels("config remove strict.allowPaths ")).toEqual([".beads/**", "AGENTS.md", "docs/**"]);
		expect(labels("preset ")).toEqual(["relaxed", "default", "strict", "team", "save", "delete"]);
		expect(labels("preset strict ")).toEqual(["--global"]);
		expect(labels("preset delete ")).toEqual(["team"]);
		expect(labels("script ")).toEqual(["add", "remove"]);
		expect(labels("script add ")).toEqual(["lint", "test", "--check", "--global"]);
		expect(labels("script remove ")).toEqual(["lint", "test", "--global"]);
		expect(labels("run ")).toEqual(["lint", "test"]);
		expect(labels("help ")).toContain("preset");
	});
	test("nothing to offer is null; a script's command is free text", () => {
		expect(completeArgs("status ", catalog)).toBeNull();
		expect(completeArgs("script add lint bun ", catalog)).toBeNull();
		expect(completeArgs("bogus ", catalog)).toBeNull();
	});
});

const b = (id: string, priority = 1) => ({ id, title: `T ${id}`, status: "open", priority, type: "task" });
const snap = { ready: [b("p-1", 0), b("p-2"), b("p-3")], inProgress: [{ ...b("p-9"), status: "in_progress" }], blockedCount: 2, startedAt: 1, fetchedAt: 2, stale: false };

describe("protocol text", () => {
	test("stateBlock caps the ready list and is hash-stable", () => {
		const text = stateBlock(snap, ["p-9"], 2);
		expect(text).toContain("p-9 [P1] T p-9");
		expect(text).toContain("Ready (3, top 2):");
		expect(text).not.toContain("p-3");
		expect(text).toContain("Blocked: 2");
		expect(hashText(text)).toBe(hashText(stateBlock(snap, ["p-9"], 2)));
		expect(hashText(text)).not.toBe(hashText(stateBlock(snap, [], 2)));
	});
	test("static protocol differs for subagents and strict", () => {
		expect(staticProtocol("nudge", false)).toContain("factory_claim");
		expect(staticProtocol("nudge", true)).not.toContain("factory_claim");
		expect(staticProtocol("strict", false)).toContain("STRICT");
		expect(stopText(["p-1", "p-2"])).toContain("p-1, p-2");
	});
	test("checks are listed one line each, whitespace collapsed and length capped", () => {
		const long = `bun test ${"x".repeat(300)}`;
		const text = staticProtocol("nudge", false, [{ name: "test", command: "bun   test\n  --bail" }, { name: "huge", command: long }]);
		const lines = text.split("\n");
		expect(lines).toContain("  test: bun test --bail");
		const huge = lines.find(l => l.startsWith("  huge: "));
		expect(huge?.length).toBeLessThanOrEqual("  huge: ".length + 160);
		expect(huge).toEndWith("…");
		expect(staticProtocol("nudge", false)).not.toContain("checks");
	});
});
