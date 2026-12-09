import { beforeEach, describe, expect, test } from "bun:test";
import { EMPTY_SNAPSHOT } from "../src/bd.ts";
import {
	CONTEXT_MESSAGE,
	Factory,
	injectedProtocolLevel,
	projectHasMainClaim,
	rebuildClaims,
	reconcileBdCommand,
	resetRegistryForTests,
	STATE_ENTRY,
} from "../src/state.ts";
import { tempDir } from "./helpers.ts";

beforeEach(resetRegistryForTests);

describe("reconcileBdCommand", () => {
	test("update --claim adds; failures and errors do not", () => {
		expect(reconcileBdCommand("bd update p-1 --claim --json", "[]", false)).toEqual({ add: ["p-1"], remove: [] });
		expect(reconcileBdCommand("bd update p-1 --claim", "", true)).toEqual({ add: [], remove: [] });
		const failed = '{"error":"1 of 1 issues failed","failed":[{"id":"p-1","error":"already claimed by other"}]}';
		expect(reconcileBdCommand("bd update p-1 --claim --json", failed, false)).toEqual({ add: [], remove: [] });
	});
	test("hierarchical ids and flag values are handled", () => {
		expect(reconcileBdCommand("bd --actor me-1 update bd-a3f8.1.2 --claim", "", false).add).toEqual(["bd-a3f8.1.2"]);
	});
	test("close removes; close --claim-next adds the bead from output", () => {
		expect(reconcileBdCommand('bd close p-1 --reason "done it"', "", false)).toEqual({ add: [], remove: ["p-1"] });
		const out = '[{"id":"p-1","status":"closed"}]\n[{"id": "p-2", "title": "Next", "status": "in_progress"}]';
		expect(reconcileBdCommand("bd close p-1 -r done --claim-next --json", out, false)).toEqual({ add: ["p-2"], remove: ["p-1"] });
	});
	test("ready --claim adds from output only", () => {
		const out = '[\n  {\n    "id": "p-9",\n    "title": "T",\n    "status": "in_progress",\n    "dependencies": [{"issue_id": "p-9"}]\n  }\n]';
		expect(reconcileBdCommand("bd ready --claim --json", out, false).add).toEqual(["p-9"]);
		expect(reconcileBdCommand("bd ready --claim --json", "[]", false).add).toEqual([]);
		expect(reconcileBdCommand("bd ready --json", out, false).add).toEqual([]);
	});
	test("release via status or empty assignee removes", () => {
		expect(reconcileBdCommand('bd update p-1 --status open --assignee ""', "", false).remove).toEqual(["p-1"]);
		expect(reconcileBdCommand("bd update p-1 --status in_progress", "", false)).toEqual({ add: [], remove: [] });
		expect(reconcileBdCommand("bd update p-1 --append-notes 'x'", "", false)).toEqual({ add: [], remove: [] });
	});
	test("claim then close in one command nets to removed", () => {
		expect(reconcileBdCommand("bd update p-1 --claim && bd close p-1 -r x", "", false)).toEqual({ add: [], remove: ["p-1"] });
	});
});

describe("rebuild from branch entries", () => {
	const state = (claimed: unknown) => ({ type: "custom", customType: STATE_ENTRY, data: { claimed } });
	test("last state entry wins; other entries ignored", () => {
		const branch = [{ type: "message" }, state(["p-1"]), { type: "custom", customType: "other", data: { claimed: ["x-1"] } }, state(["p-2", "p-2", 5]), null];
		expect(rebuildClaims(branch)).toEqual(["p-2"]);
	});
	test("no entries or malformed data yields none", () => {
		expect(rebuildClaims([])).toEqual([]);
		expect(rebuildClaims([state("nope")])).toEqual([]);
	});
	test("protocol level is read from the last context message and reset by compaction", () => {
		const msg = (protocol: string) => ({ type: "custom_message", customType: CONTEXT_MESSAGE, details: { protocol } });
		expect(injectedProtocolLevel([msg("nudge"), msg("strict")])).toBe("strict");
		expect(injectedProtocolLevel([msg("nudge"), { type: "compaction" }])).toBeUndefined();
		expect(injectedProtocolLevel([])).toBeUndefined();
	});
});

describe("Factory claims", () => {
	const make = (appended: unknown[] = [], clock = { t: 1000 }) => {
		const dir = tempDir("osf-state-");
		const f = new Factory({
			agentDir: dir,
			cwd: dir,
			exec: async () => ({ stdout: "", stderr: "", code: 1 }),
			appendEntry: (type, data) => appended.push({ type, data }),
			now: () => clock.t,
		});
		f.sessionId = "s1";
		return f;
	};
	test("applyDelta persists only on change", () => {
		const appended: unknown[] = [];
		const f = make(appended);
		expect(f.applyDelta({ add: ["p-1"], remove: [] })).toBe(true);
		expect(f.applyDelta({ add: ["p-1"], remove: [] })).toBe(false);
		expect(f.applyDelta({ add: [], remove: ["p-1", "p-x"] })).toBe(true);
		expect(appended).toEqual([
			{ type: STATE_ENTRY, data: { claimed: ["p-1"] } },
			{ type: STATE_ENTRY, data: { claimed: [] } },
		]);
	});
	test("a throwing appendEntry does not break claim tracking", () => {
		const dir = tempDir("osf-state-");
		const f = new Factory({ agentDir: dir, cwd: dir, exec: async () => ({ stdout: "", stderr: "", code: 1 }), appendEntry: () => { throw new Error("not initialized"); } });
		expect(() => f.applyDelta({ add: ["p-1"], remove: [] })).not.toThrow();
		expect(f.claimedIds).toEqual(["p-1"]);
	});
	test("pruneClaims only trusts snapshots that started after the claim", () => {
		const clock = { t: 1000 };
		const f = make([], clock);
		f.applyDelta({ add: ["p-1"], remove: [] });
		const snap = { ...EMPTY_SNAPSHOT, stale: false, inProgress: [] };
		expect(f.pruneClaims({ ...snap, startedAt: 900 })).toBe(false);
		expect(f.pruneClaims({ ...snap, startedAt: 1100, stale: true })).toBe(false);
		expect(f.pruneClaims({ ...snap, startedAt: 1100, inProgress: [{ id: "p-1", title: "", status: "in_progress", priority: 1, type: "task" }] })).toBe(false);
		expect(f.pruneClaims({ ...snap, startedAt: 1100 })).toBe(true);
		expect(f.claimedIds).toEqual([]);
	});
	test("subagents see a main session's claim on the same project; other projects do not", () => {
		const main = make();
		main.applyDelta({ add: ["p-1"], remove: [] });
		expect(projectHasMainClaim(main.projectKey)).toBe(true);
		const child = make();
		child.isSubagent = true;
		expect(child.hasClaim()).toBe(false); // different temp dir = different project
		child.bd.setCwd(main.cwd);
		expect(child.hasClaim()).toBe(true);
		main.applyDelta({ add: [], remove: ["p-1"] });
		expect(child.hasClaim()).toBe(false);
		child.applyDelta({ add: ["p-2"], remove: [] });
		expect(child.hasClaim()).toBe(true);
		expect(projectHasMainClaim(main.projectKey)).toBe(false); // child claims are not published
	});
	test("setLevel writes the right layer and applies immediately", () => {
		const f = make();
		expect(f.level).toBe("nudge");
		f.setLevel("global", "strict");
		expect(f.level).toBe("strict");
		f.setLevel("project", "off");
		expect(f.level).toBe("off");
		f.setLevel("project", undefined);
		expect(f.level).toBe("strict");
	});
});
