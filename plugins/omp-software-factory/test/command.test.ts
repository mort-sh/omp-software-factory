import { describe, expect, test } from "bun:test";
import { parseCommand } from "../src/command.ts";
import { hashText, stateBlock, staticProtocol, stopText } from "../src/protocol.ts";
import { statusText, widgetLines } from "../src/ui.ts";

describe("parseCommand", () => {
	test("bare opens the picker", () => {
		expect(parseCommand("")).toEqual({ kind: "picker" });
		expect(parseCommand("   ")).toEqual({ kind: "picker" });
	});
	test("levels and scope", () => {
		expect(parseCommand("strict")).toEqual({ kind: "set", level: "strict", scope: "project" });
		expect(parseCommand("OFF --global")).toEqual({ kind: "set", level: "off", scope: "global" });
		expect(parseCommand("--global nudge")).toEqual({ kind: "set", level: "nudge", scope: "global" });
	});
	test("subcommands", () => {
		expect(parseCommand("reset")).toEqual({ kind: "reset" });
		expect(parseCommand("status")).toEqual({ kind: "status" });
		expect(parseCommand("init --stealth --yes")).toEqual({ kind: "init", stealth: true, yes: true });
		expect(parseCommand("init")).toEqual({ kind: "init", stealth: false, yes: false });
	});
	test("errors go to help", () => {
		expect(parseCommand("loud")).toMatchObject({ kind: "help", error: "Unknown subcommand: loud" });
		expect(parseCommand("strict extra")).toMatchObject({ kind: "help" });
		expect(parseCommand("--global")).toMatchObject({ kind: "help" });
	});
});

const b = (id: string, priority = 1) => ({ id, title: `T ${id}`, status: "open", priority, type: "task" });
const snap = { ready: [b("p-1", 0), b("p-2"), b("p-3")], inProgress: [{ ...b("p-9"), status: "in_progress" }], blockedCount: 2, startedAt: 1, fetchedAt: 2, stale: false };

describe("ui + protocol text", () => {
	test("statusText", () => {
		expect(statusText("strict", "ready", ["bd-a1b2"], 4)).toBe("factory: strict · bd-a1b2 · 4 ready");
		expect(statusText("nudge", "ready", [], 0)).toBe("factory: nudge · 0 ready");
		expect(statusText("nudge", "ready", ["a-1", "a-2", "a-3"], 1)).toBe("factory: nudge · a-1 +2 · 1 ready");
		expect(statusText("off", "ready", ["a-1"], 4)).toBe("factory: off");
		for (const h of ["no-binary", "no-database", "error"] as const) expect(statusText("strict", h, [], 0)).toBe("factory: no bd");
	});
	test("widget lists top 3 unclaimed", () => {
		expect(widgetLines([b("p-1"), b("p-2"), b("p-3"), b("p-4")], ["p-2"])).toHaveLength(3);
		expect(widgetLines([], [])).toBeUndefined();
	});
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
});
