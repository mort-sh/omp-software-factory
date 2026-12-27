import { describe, expect, test } from "bun:test";
import type { BdHealth } from "../src/bd.ts";
import { DEFAULTS, type Level } from "../src/config.ts";
import {
	allTargetsAllowed,
	bashLooksMutating,
	bdInvocations,
	decide,
	type GateInput,
	matchesAny,
	mutationTargets,
	relativeTarget,
	unwrapHashlineHeader,
} from "../src/gate.ts";

const CWD = "/proj";
const READY = [
	{ id: "p-1", title: "One", status: "open", priority: 0, type: "task" },
	{ id: "p-2", title: "Two", status: "open", priority: 1, type: "task" },
	{ id: "p-3", title: "Three", status: "open", priority: 1, type: "task" },
	{ id: "p-4", title: "Four", status: "open", priority: 2, type: "task" },
];
const gate = (over: Partial<GateInput>): GateInput => ({
	tracker: "bd",
	level: "strict",
	health: "ready",
	toolName: "write",
	input: { path: "src/a.ts" },
	cwd: CWD,
	strict: DEFAULTS.strict,
	hasClaim: false,
	nudgedThisTurn: false,
	ready: READY,
	...over,
});

describe("mutationTargets", () => {
	test("non-mutating tools are undefined", () => {
		for (const tool of ["read", "grep", "glob", "bash", "task", "factory_claim"]) expect(mutationTargets(tool, { path: "x" })).toBeUndefined();
	});
	test("write path, hashline header, edit paths, ast_edit paths", () => {
		expect(mutationTargets("write", { path: "a.ts" })).toEqual(["a.ts"]);
		expect(mutationTargets("write", { path: "[src/a.ts#1A2b]" })).toEqual(["src/a.ts"]);
		expect(mutationTargets("edit", { paths: ["a.ts", "b.ts"] })).toEqual(["a.ts", "b.ts"]);
		expect(mutationTargets("edit", { path: "a.ts", paths: ["a.ts"] })).toEqual(["a.ts"]);
		expect(mutationTargets("ast_edit", { ops: [], paths: ["src/"] })).toEqual(["src/"]);
	});
	test("apply_patch headers", () => {
		const patch = "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-x\n+y\n*** Add File: docs/n.md\n+hi\n*** End Patch";
		expect(mutationTargets("apply_patch", { input: patch })).toEqual(["src/a.ts", "docs/n.md"]);
		expect(mutationTargets("edit", { input: patch })).toEqual(["src/a.ts", "docs/n.md"]);
	});
	test("unknown targets are an empty list (gated)", () => {
		expect(mutationTargets("edit", {})).toEqual([]);
	});
	test("unwrapHashlineHeader leaves other shapes alone", () => {
		expect(unwrapHashlineHeader("[a.ts]")).toBe("a.ts");
		expect(unwrapHashlineHeader("a#b.ts")).toBe("a#b.ts");
	});
});

describe("allowPaths", () => {
	test("glob matching", () => {
		expect(matchesAny(".beads/issues.jsonl", [".beads/**"])).toBe(true);
		expect(matchesAny(".beads/a/b.json", [".beads/**"])).toBe(true);
		expect(matchesAny("AGENTS.md", ["AGENTS.md"])).toBe(true);
		expect(matchesAny("sub/AGENTS.md", ["AGENTS.md"])).toBe(false);
		expect(matchesAny("sub/AGENTS.md", ["**/AGENTS.md"])).toBe(true);
		expect(matchesAny("AGENTS.md", ["**/AGENTS.md"])).toBe(true);
		expect(matchesAny("docs/x/y.md", ["docs/**"])).toBe(true);
		expect(matchesAny("docsx/y.md", ["docs/**"])).toBe(false);
		expect(matchesAny("src/a.ts", ["src/*.ts"])).toBe(true);
		expect(matchesAny("src/b/a.ts", ["src/*.ts"])).toBe(false);
		expect(matchesAny("a+b.ts", ["a+b.ts"])).toBe(true);
	});
	test("relativeTarget", () => {
		expect(relativeTarget(CWD, "src/a.ts")).toBe("src/a.ts");
		expect(relativeTarget(CWD, "/proj/src/a.ts")).toBe("src/a.ts");
		expect(relativeTarget(CWD, "./docs/../src/a.ts")).toBe("src/a.ts");
		expect(relativeTarget(CWD, "/tmp/x")).toBeUndefined();
		expect(relativeTarget(CWD, "../x")).toBeUndefined();
	});
	test("every in-project target must match; outside-project targets are ignored", () => {
		expect(allTargetsAllowed(CWD, ["docs/a.md", "AGENTS.md"], DEFAULTS.strict.allowPaths)).toBe(true);
		expect(allTargetsAllowed(CWD, ["docs/a.md", "src/a.ts"], DEFAULTS.strict.allowPaths)).toBe(false);
		expect(allTargetsAllowed(CWD, ["/tmp/scratch.txt"], DEFAULTS.strict.allowPaths)).toBe(true);
		expect(allTargetsAllowed(CWD, [], DEFAULTS.strict.allowPaths)).toBe(false);
	});
});

describe("bash classification", () => {
	test("read-only commands", () => {
		for (const cmd of ["git status", "git diff --stat && git log -3", "ls -la | head", "bd ready --json", "cat a 2>&1", "rg foo > /dev/null", "FOO=1 bd list", "sed -n 1,3p a.ts", "git branch", "git stash list"]) {
			expect(bashLooksMutating(cmd)).toBe(false);
		}
	});
	test("mutating commands", () => {
		for (const cmd of ["rm -rf x", "echo hi > a.txt", "git commit -m x", "npm install", "sed -i s/a/b/ a.ts", "ls && touch x", "cat a >> b", "git stash pop", "find . -delete", "python script.py", "git branch -D foo bar"]) {
			expect(bashLooksMutating(cmd)).toBe(true);
		}
	});
	test("bdInvocations finds bd across chains and keeps empty quoted args", () => {
		expect(bdInvocations('cd x && BEADS_DIR=/y bd update p-1 --claim --json; echo "bd nope"')).toEqual([["update", "p-1", "--claim", "--json"]]);
		expect(bdInvocations('bd update p-1 --assignee "" --status open')).toEqual([["update", "p-1", "--assignee", "", "--status", "open"]]);
		expect(bdInvocations("/opt/homebrew/bin/bd ready | jq .")).toEqual([["ready"]]);
		expect(bdInvocations("git status")).toEqual([]);
	});
});

describe("decision table", () => {
	const levels: Level[] = ["off", "nudge", "strict"];
	const healths: BdHealth[] = ["ready", "no-binary", "no-database", "error"];
	test("never blocks or nudges when off or bd is unhealthy", () => {
		for (const level of levels) {
			for (const health of healths) {
				if (level !== "off" && health === "ready") continue;
				for (const toolName of ["write", "edit", "ast_edit", "apply_patch", "bash", "read"]) {
					expect(decide(gate({ level, health, toolName, input: { path: "src/a.ts", command: "rm -rf /" }, strict: { ...DEFAULTS.strict, gateBash: true } }))).toEqual({ kind: "pass" });
				}
			}
		}
	});
	test("strict: unclaimed edit is blocked with top 3 ready ids and the next step", () => {
		const d = decide(gate({}));
		expect(d.kind).toBe("block");
		if (d.kind !== "block") return;
		expect(d.reason).toContain("bd update p-1 --claim");
		expect(d.reason).toContain("p-2");
		expect(d.reason).toContain("p-3");
		expect(d.reason).not.toContain("p-4");
	});
	test("strict: empty queue tells the agent to create a bead", () => {
		const d = decide(gate({ ready: [] }));
		expect(d.kind === "block" && d.reason.includes("bd create")).toBe(true);
	});
	test("strict: claim, allowed path, non-mutating tool, and outside-project paths pass", () => {
		expect(decide(gate({ hasClaim: true })).kind).toBe("pass");
		expect(decide(gate({ input: { path: "docs/readme.md" } })).kind).toBe("pass");
		expect(decide(gate({ input: { path: ".beads/config.yaml" } })).kind).toBe("pass");
		expect(decide(gate({ toolName: "read" })).kind).toBe("pass");
		expect(decide(gate({ input: { path: "/tmp/scratch" } })).kind).toBe("pass");
		expect(decide(gate({ toolName: "edit", input: {} })).kind).toBe("block");
	});
	test("nudge: one reminder per turn, never a block", () => {
		expect(decide(gate({ level: "nudge" })).kind).toBe("nudge");
		expect(decide(gate({ level: "nudge", nudgedThisTurn: true })).kind).toBe("pass");
		expect(decide(gate({ level: "nudge", hasClaim: true })).kind).toBe("pass");
	});
	test("bash is gated only with gateBash, and never for bd or read-only commands", () => {
		const bash = (command: string, gateBash: boolean) => decide(gate({ toolName: "bash", input: { command }, strict: { ...DEFAULTS.strict, gateBash } })).kind;
		expect(bash("rm -rf src", false)).toBe("pass");
		expect(bash("rm -rf src", true)).toBe("block");
		expect(bash("bd update p-1 --claim", true)).toBe("pass");
		expect(bash("git status", true)).toBe("pass");
	});
	test("malformed input never throws", () => {
		expect(() => decide(gate({ input: { path: 42, paths: [null, {}] } as never }))).not.toThrow();
		expect(() => decide(gate({ toolName: "bash", input: { command: 7 }, strict: { ...DEFAULTS.strict, gateBash: true } }))).not.toThrow();
	});
});
