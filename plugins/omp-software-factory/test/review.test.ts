/** Regression tests for the pre-release review findings. */
import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { EMPTY_SNAPSHOT, extractJsonDocs } from "../src/bd.ts";
import { DEFAULTS, loadConfig, projectConfigPath, writeLayer } from "../src/config.ts";
import { allTargetsAllowed, bashLooksMutating, bdInvocations, decide, matchesAny, mutationTargets, relativeTarget } from "../src/gate.ts";
import { nudgeText } from "../src/protocol.ts";
import { Factory, reconcileBdCommand } from "../src/state.ts";
import { tempDir } from "./helpers.ts";

const ip = (id: string, title = "T") => ({ id, title, status: "in_progress", priority: 1, issue_type: "task" });

describe("C1: ids with multi-hyphen prefixes", () => {
	test("claim and close are tracked", () => {
		expect(reconcileBdCommand("bd update omp-multi-hyphen-proj-urw --claim --json", "[]", false).add).toEqual(["omp-multi-hyphen-proj-urw"]);
		expect(reconcileBdCommand("bd close omp-multi-hyphen-proj-urw.1 -r done", "", false).remove).toEqual(["omp-multi-hyphen-proj-urw.1"]);
	});
});

describe("I1/I2: bd ready --claim attribution", () => {
	test("text output without --json", () => {
		expect(reconcileBdCommand("bd ready --claim", "✓ Claimed issue: my-proj-8ub — Fix thing", false).add).toEqual(["my-proj-8ub"]);
		expect(nudgeText("bd")).toContain("bd ready --claim --json");
		expect(nudgeText()).not.toContain("--claim --json");
	});
	test("titles with braces parse", () => {
		expect(reconcileBdCommand("bd ready --claim --json", JSON.stringify([ip("a-1", "Fix {foo} template")]), false).add).toEqual(["a-1"]);
	});
	test("other invocations' output is not adopted", () => {
		const out = `${JSON.stringify([ip("other-9")], null, 2)}\n[]`;
		expect(reconcileBdCommand("bd list --status in_progress --json; bd ready --claim --json", out, false).add).toEqual([]);
		const out2 = `${JSON.stringify([ip("other-9")])}\n${JSON.stringify([ip("mine-1")])}`;
		expect(reconcileBdCommand("bd list --status in_progress --json; bd ready --claim --json", out2, false).add).toEqual(["mine-1"]);
	});
	test("nested in-progress objects are ignored", () => {
		const out = JSON.stringify([{ ...ip("a-1"), dependencies: [{ id: "dep-1", status: "in_progress" }] }]);
		expect(reconcileBdCommand("bd ready --claim --json", out, false).add).toEqual(["a-1"]);
	});
	test("piped output asks for adoption; the next refresh adopts newly in-progress beads only", () => {
		const delta = reconcileBdCommand("ID=$(bd ready --claim --json | jq -r '.[0].id')", "", false);
		expect(delta).toEqual({ add: [], remove: [], adopt: true });
		const dir = tempDir("osf-rev-");
		const clock = { t: 1000 };
		const f = new Factory({ agentDir: dir, cwd: dir, exec: async () => ({ stdout: "", stderr: "", code: 1 }), now: () => clock.t });
		const b = (id: string) => ({ id, title: "", status: "in_progress", priority: 1, type: "task" });
		f.bd.snapshot = { ...EMPTY_SNAPSHOT, stale: false, inProgress: [b("old-1")], startedAt: 900 };
		f.applyDelta(delta);
		f.reconcileSnapshot({ ...EMPTY_SNAPSHOT, stale: false, inProgress: [b("old-1"), b("new-2")], startedAt: 800 });
		expect(f.claimedIds).toEqual([]); // snapshot predates the command
		f.reconcileSnapshot({ ...EMPTY_SNAPSHOT, stale: false, inProgress: [b("old-1"), b("new-2")], startedAt: 1000 });
		expect(f.claimedIds).toEqual(["new-2"]);
		f.reconcileSnapshot({ ...EMPTY_SNAPSHOT, stale: false, inProgress: [b("old-1"), b("new-2"), b("late-3")], startedAt: 2000 });
		expect(f.claimedIds).toEqual(["new-2"]); // adoption is one-shot
	});
	test("extractJsonDocs finds several documents amid noise", () => {
		expect(extractJsonDocs('warning: x\n[{"a":"}"}]\nnoise {bad\n{"b":[1]}')).toEqual([[{ a: "}" }], { b: [1] }]);
		expect(extractJsonDocs("no json")).toEqual([]);
	});
});

describe("I5: bd argv shapes", () => {
	test("unknown boolean flags, wrappers and keywords", () => {
		expect(reconcileBdCommand("bd --no-daemon update a-1 --claim", "", false).add).toEqual(["a-1"]);
		expect(reconcileBdCommand("bd --actor me update a-1 --claim", "", false).add).toEqual(["a-1"]);
		for (const cmd of ["if bd update a-1 --claim; then echo ok; fi", "env X=1 bd update a-1 --claim", "timeout 10 bd update a-1 --claim", "time bd update a-1 --claim", "! bd update a-1 --claim"]) {
			expect(reconcileBdCommand(cmd, "", false).add).toEqual(["a-1"]);
		}
	});
	test("comments are not arguments", () => {
		expect(reconcileBdCommand("bd update a-1 --claim # see b-2", "", false).add).toEqual(["a-1"]);
		expect(bdInvocations("# bd update a-1 --claim")).toEqual([]);
	});
	test("text error with exit 0 does not record a claim", () => {
		expect(reconcileBdCommand("bd update a-1 --claim; echo done", "Error updating a-1: issue already claimed by bob\ndone", false).add).toEqual([]);
	});
});

describe("I3: project root and path edge cases", () => {
	const g = (paths: string[]) => decide({ level: "strict", health: "ready", toolName: "ast_edit", input: { paths }, cwd: "/proj", strict: DEFAULTS.strict, hasClaim: false, nudgedThisTurn: false, ready: [] }).kind;
	test("the project root itself is gated", () => {
		for (const p of [".", "./", "/proj"]) expect(g([p])).toBe("block");
	});
	test("dot-dot-prefixed names are inside the project", () => {
		expect(relativeTarget("/proj", "..foo/x.ts")).toBe("..foo/x.ts");
		expect(relativeTarget("/proj", "..")).toBeUndefined();
	});
	test("a second (real) root catches symlinked paths", () => {
		expect(allTargetsAllowed(["/tmp/proj", "/private/tmp/proj"], ["/private/tmp/proj/src/a.ts"], DEFAULTS.strict.allowPaths)).toBe(false);
		expect(allTargetsAllowed(["/tmp/proj", "/private/tmp/proj"], ["/private/tmp/proj/docs/a.md"], DEFAULTS.strict.allowPaths)).toBe(true);
	});
	test("patch headers are always unioned with explicit paths", () => {
		expect(mutationTargets("edit", { path: "docs/a.md", input: "*** Update File: src/a.ts\n" })).toEqual(["docs/a.md", "src/a.ts"]);
	});
	test("directory-style allow patterns cover their contents", () => {
		expect(matchesAny("docs/a/b.md", ["docs/"])).toBe(true);
		expect(matchesAny("docs/a/b.md", ["docs"])).toBe(true);
		expect(matchesAny("docsx/b.md", ["docs"])).toBe(false);
	});
});

describe("I6: gateBash classification", () => {
	test("quoted > and harmless redirects are read-only", () => {
		for (const cmd of ["rg '=>' src", "grep -c 'a > b' f", "git log --format='%an <%ae>'", "echo x >> /dev/null", "ls 2>/dev/null", "cat a 2>&1 | head", "git -C /x status", "git config user.name", "git config --get user.name", "git -c core.pager=cat log -1", "git remote -v", "git branch -a"]) {
			expect(bashLooksMutating(cmd)).toBe(false);
		}
	});
	test("real writes and unknowable commands are mutating", () => {
		for (const cmd of ["echo $(touch x)", "echo `touch x`", "env rm -rf x", "echo hi &> out.txt", "ls 2> err.txt", "sort -o f f", "git diff --output=x", "git stash", "git config user.name bob", "git tag -d v1", "git worktree add ../x"]) {
			expect(bashLooksMutating(cmd)).toBe(true);
		}
	});
});

describe("I4: unparseable config is never overwritten", () => {
	test("writeLayer refuses and loadConfig reports the error", () => {
		const dir = tempDir("osf-cfg-");
		const file = projectConfigPath(dir);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		const original = '{\n  // my notes\n  "strict": { "gateBash": true }\n}\n';
		fs.writeFileSync(file, original);
		expect(() => writeLayer(file, [[["level"], "strict"]])).toThrow(/not valid JSON/);
		expect(fs.readFileSync(file, "utf8")).toBe(original);
		const loaded = loadConfig(path.join(dir, "agent"), dir);
		expect(loaded.errors).toHaveLength(1);
		expect(loaded.effective.level).toBe("off");
	});
});
