import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import type { ExecLike, ExecLikeResult } from "../src/bd.ts";
import { registerHooks } from "../src/hooks.ts";
import { bdCommandWrites, Factory, resetRegistryForTests } from "../src/state.ts";
import { doltRemoteUrl, failureLine, PUSH_REJECTED_RE, SYNC_COMMIT_MESSAGE } from "../src/sync.ts";
import { tempDir } from "./helpers.ts";

/** bd 1.3.4's output when the Dolt remote moved on (captured from a real two-clone run). */
const REJECTED = [
	"Pushing to Dolt remote...",
	"Error: push to origin/main: Error 1105: To file:///tmp/remote",
	" ! [rejected]            main -> main (non-fast-forward)",
	"error: failed to push some refs to 'file:///tmp/remote'",
	"hint: Updates were rejected because the tip of your current branch is behind",
	"hint: its remote counterpart. Integrate the remote changes (e.g.",
	"hint: 'dolt pull ...') before pushing again.",
].join("\n");

const ok = (stdout = ""): ExecLikeResult => ({ stdout, stderr: "", code: 0 });
const failed = (stderr: string): ExecLikeResult => ({ stdout: "", stderr, code: 1 });

/** A scripted project: what bd and git answer. */
interface Repo {
	inRepo: boolean;
	origin?: string;
	remotes: { name: string; url: string }[];
	/** Answers to successive `bd dolt push` calls; ok once these run out. */
	pushes: ExecLikeResult[];
	/** `bd dolt push` never returns (the process quits in the middle of it). */
	pushHangs?: boolean;
	/** `bd config get` answers (`export.auto`, `export.path`); unset keys answer like bd's defaults. */
	config: Record<string, string>;
	exportResult: ExecLikeResult;
	pull: ExecLikeResult;
	/** `refs/heads/main`, or undefined for a detached HEAD. */
	head?: string;
	status: string;
	upstream: string;
	counts: string;
	log: string;
	commit: ExecLikeResult;
	gitPush: ExecLikeResult;
}

let dir: string;
let beadsDir: string;
let calls: string[];
let repo: Repo;

beforeEach(() => {
	resetRegistryForTests();
	dir = tempDir("osf-sync-");
	beadsDir = path.join(dir, ".beads");
	fs.mkdirSync(beadsDir);
	calls = [];
	repo = {
		inRepo: true,
		origin: "https://github.com/o/r.git",
		remotes: [{ name: "origin", url: "git+https://github.com/o/r.git" }],
		pushes: [],
		pull: ok("Pull complete."),
		head: "refs/heads/main",
		status: "",
		upstream: "origin\trefs/heads/main",
		counts: "0\t0",
		log: "",
		commit: ok(),
		gitPush: ok(),
		config: {},
		exportResult: ok("Exported 2 issues to issues.jsonl"),
	};
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const exec: ExecLike = async (command, args) => {
	if (command === "git") {
		const rest = args.slice(2);
		const line = `git ${rest.join(" ")}`;
		calls.push(line);
		if (!repo.inRepo) return failed("fatal: not a git repository");
		if (line === "git rev-parse --show-toplevel") return ok(dir);
		if (line === "git remote get-url origin") return repo.origin ? ok(repo.origin) : failed("error: No such remote 'origin'");
		if (line === "git symbolic-ref -q HEAD") return repo.head ? ok(repo.head) : { stdout: "", stderr: "", code: 1 };
		if (rest[0] === "rev-parse" && rest[1] === "--git-path") return ok(rest.filter((_, i) => i % 2 === 0 && i > 0).map(name => `../.git/${name}`).join("\n"));
		if (line === "git status --porcelain -- .") return ok(repo.status);
		if (rest[0] === "add") return ok();
		if (rest[0] === "commit") return repo.commit;
		if (rest[0] === "for-each-ref") return ok(repo.upstream);
		if (rest[0] === "rev-list") return ok(repo.counts);
		if (rest[0] === "log") return ok(repo.log);
		if (rest[0] === "push") return repo.gitPush;
		return failed(`unexpected ${line}`);
	}
	const line = `bd ${args.join(" ")}`;
	calls.push(line);
	if (line === "bd dolt remote list --json") return ok(JSON.stringify(repo.remotes));
	if (args[0] === "dolt" && args[1] === "remote" && args[2] === "add") return ok(JSON.stringify({ name: args[3], url: args[4] }));
	if (line === "bd dolt push" && repo.pushHangs) return new Promise<never>(() => { });
	if (line === "bd dolt push") return repo.pushes.shift() ?? ok("Pushing to Dolt remote...\nPush complete.");
	if (line === "bd dolt pull") return repo.pull;
	if (args[0] === "config" && args[1] === "get" && args[2]) {
		const defaults: Record<string, string> = { "export.auto": "false", "export.path": "issues.jsonl" };
		return ok(JSON.stringify({ key: args[2], value: repo.config[args[2]] ?? defaults[args[2]] ?? "" }));
	}
	if (args[0] === "export") return repo.exportResult;
	return ok("[]");
};

function make(options: { config?: Record<string, unknown>; subagent?: boolean; sync?: ConstructorParameters<typeof Factory>[0]["sync"] } = {}) {
	// The factory is off by default, and the sync runs only while it is on.
	fs.mkdirSync(path.join(dir, ".omp"), { recursive: true });
	fs.writeFileSync(path.join(dir, ".omp", "software-factory.json"), JSON.stringify({ level: "nudge", ...options.config }));
	const notes: string[] = [];
	const factory = new Factory({ agentDir: path.join(dir, "agent"), cwd: dir, exec, now: () => NOW, sync: { startDelayMs: 0, debounceMs: 5, ...options.sync } });
	factory.bd.health = "ready";
	factory.bd.beadsDir = beadsDir;
	factory.isSubagent = options.subagent === true;
	factory.ctx = { hasUI: false, ui: { notify: (text: string) => notes.push(text) } } as unknown as Factory["ctx"];
	return { factory, notes };
}

const NOW = 1_000_000;
const doltCalls = () => calls.filter(c => c.startsWith("bd dolt "));

/** Fire the sync's due timers (fake clock), then wait for the run they started, if any. */
async function fire(factory: Factory, ms = 100): Promise<void> {
	jest.advanceTimersByTime(ms);
	if (factory.sync.running) await factory.sync.run();
}

describe("Dolt step", () => {
	test("pushes to the configured remote and records the success", async () => {
		const { factory } = make();
		expect(await factory.sync.run()).toEqual({ kind: "done", pushed: true, committed: false, gitPushed: false });
		expect(doltCalls()).toEqual(["bd dolt remote list --json", "bd dolt push"]);
		expect(factory.syncProblem).toBeUndefined();
		expect(factory.sync.summary()).toEqual({ state: "ok", agoMs: 0 });
	});

	test("a push the remote rejects pulls, then pushes once more", async () => {
		repo.pushes = [failed(REJECTED)];
		const { factory } = make();
		const outcome = await factory.sync.run();
		expect(outcome).toMatchObject({ kind: "done", pushed: true });
		expect(doltCalls()).toEqual(["bd dolt remote list --json", "bd dolt push", "bd dolt pull", "bd dolt push"]);
		expect(factory.syncProblem).toBeUndefined();
		// The pulled beads reach the widget and the agent's ready queue.
		expect(calls).toContain("bd ready --limit 50 --json");
	});

	test("a second rejection is a problem; no endless retry", async () => {
		repo.pushes = [failed(REJECTED), failed(REJECTED)];
		const { factory } = make();
		await factory.sync.run();
		expect(doltCalls().filter(c => c === "bd dolt push")).toHaveLength(2);
		expect(factory.syncProblem).toContain("rejected again after bd dolt pull");
	});

	test("other push failures are not retried and keep bd's error line", async () => {
		repo.pushes = [failed("Warning: .beads has permissions 0755\nError: authentication required for https://github.com/o/r.git")];
		const { factory } = make();
		await factory.sync.run();
		expect(doltCalls()).toEqual(["bd dolt remote list --json", "bd dolt push"]);
		expect(factory.syncProblem).toBe("bd dolt push failed: authentication required for https://github.com/o/r.git");
	});

	test("a missing Dolt remote is wired from git origin (https and scp-style)", async () => {
		repo.remotes = [];
		const { factory } = make();
		await factory.sync.run();
		expect(doltCalls()).toEqual(["bd dolt remote list --json", "bd dolt remote add origin git+https://github.com/o/r.git --json", "bd dolt push"]);

		calls = [];
		repo.origin = "git@github.com:o/r.git";
		await factory.sync.run();
		expect(doltCalls()).toContain("bd dolt remote add origin git+ssh://git@github.com/o/r.git --json");
	});

	test("no Dolt remote and no git origin: nothing to push to, nothing runs", async () => {
		repo.remotes = [];
		repo.origin = undefined;
		repo.status = " M .beads/issues.jsonl";
		const { factory } = make();
		expect(await factory.sync.run()).toEqual({ kind: "skipped", why: "no-remote" });
		expect(calls.some(c => /dolt (?:push|remote add)|git (?:add|commit|push)/.test(c))).toBe(false);
		expect(factory.sync.summary()).toEqual({ state: "no-remote" });
		expect(factory.syncProblem).toBeUndefined();
	});

	test("git origin URLs map to Dolt git remotes", () => {
		expect(doltRemoteUrl("https://github.com/o/r.git")).toBe("git+https://github.com/o/r.git");
		expect(doltRemoteUrl("ssh://git@host:2222/o/r.git")).toBe("git+ssh://git@host:2222/o/r.git");
		expect(doltRemoteUrl("git@github.com:o/r.git")).toBe("git+ssh://git@github.com/o/r.git");
		expect(doltRemoteUrl("git+ssh://git@github.com/o/r.git")).toBe("git+ssh://git@github.com/o/r.git");
		expect(doltRemoteUrl("/srv/git/r.git")).toBeUndefined();
		expect(doltRemoteUrl("file:///srv/git/r.git")).toBeUndefined();
	});

	test("bd's real rejection wording is recognized; other failures are not", () => {
		expect(PUSH_REJECTED_RE.test(REJECTED)).toBe(true);
		expect(PUSH_REJECTED_RE.test("Error: authentication required")).toBe(false);
		expect(failureLine(REJECTED)).toBe("push to origin/main: Error 1105: To file:///tmp/remote");
	});
});

describe("git step", () => {
	test("commits only .beads with a pathspec and pushes when that commit is all the branch has to push", async () => {
		repo.status = " M .beads/issues.jsonl\n?? .beads/config.yaml";
		repo.counts = "0\t1";
		repo.log = SYNC_COMMIT_MESSAGE;
		const { factory } = make();
		expect(await factory.sync.run()).toEqual({ kind: "done", pushed: true, committed: true, gitPushed: true });
		const git = calls.filter(c => /^git (?:add|commit|push)/.test(c));
		expect(git).toEqual(["git add -A -- .", `git commit -m ${SYNC_COMMIT_MESSAGE} -- .`, "git push origin HEAD:refs/heads/main"]);
		expect(factory.sync.summary()).toEqual({ state: "ok", agoMs: 0 });
	});

	test("a project that tracks bd's JSONL export gets it refreshed before the commit; others get none", async () => {
		const { factory } = make();
		await factory.sync.run();
		expect(calls.some(c => c.startsWith("bd export"))).toBe(false);

		calls = [];
		repo.config = { "export.auto": "true", "export.path": "beads.jsonl" };
		await factory.sync.run();
		const exportAt = calls.indexOf(`bd export -o ${path.join(beadsDir, "beads.jsonl")}`);
		expect(exportAt).toBeGreaterThan(-1);
		expect(exportAt).toBeLessThan(calls.indexOf("git status --porcelain -- ."));

		repo.exportResult = failed("Error: failed to create output file: permission denied");
		const outcome = await factory.sync.run();
		expect(outcome).toMatchObject({ kind: "done", pushed: true, problem: "bd export failed: Error: failed to create output file: permission denied" });
	});

	test("the user's own unpushed commits leave the sync commit for their next push", async () => {
		repo.status = " M .beads/issues.jsonl";
		repo.counts = "0\t2";
		repo.log = `${SYNC_COMMIT_MESSAGE}\nfeat: user work`;
		const { factory } = make();
		expect(await factory.sync.run()).toMatchObject({ committed: true, gitPushed: false });
		expect(calls.some(c => c.startsWith("git push"))).toBe(false);
		expect(factory.sync.summary()).toEqual({ state: "ok", agoMs: 0, commitWaiting: true });
	});

	test("a branch behind its upstream is not pushed", async () => {
		repo.status = " M .beads/issues.jsonl";
		repo.counts = "3\t1";
		repo.log = SYNC_COMMIT_MESSAGE;
		const { factory } = make();
		await factory.sync.run();
		expect(calls.some(c => c.startsWith("git push"))).toBe(false);
	});

	test("an earlier unpushed sync commit is pushed once the branch allows it", async () => {
		repo.counts = "0\t1";
		repo.log = SYNC_COMMIT_MESSAGE;
		const { factory } = make();
		expect(await factory.sync.run()).toMatchObject({ committed: false, gitPushed: true });
	});

	test("skipped while a rebase (or merge) is in progress, and on a detached HEAD", async () => {
		repo.status = " M .beads/issues.jsonl";
		fs.mkdirSync(path.join(dir, ".git", "rebase-merge"), { recursive: true });
		const { factory } = make();
		await factory.sync.run();
		expect(calls.some(c => /^git (?:status|add|commit|push)/.test(c))).toBe(false);
		expect(doltCalls()).toContain("bd dolt push");

		fs.rmSync(path.join(dir, ".git"), { recursive: true });
		fs.mkdirSync(path.join(dir, ".git"));
		fs.writeFileSync(path.join(dir, ".git", "MERGE_HEAD"), "abc\n");
		calls = [];
		await factory.sync.run();
		expect(calls.some(c => /^git (?:status|add|commit)/.test(c))).toBe(false);

		fs.rmSync(path.join(dir, ".git", "MERGE_HEAD"));
		repo.head = undefined;
		calls = [];
		await factory.sync.run();
		expect(calls.some(c => /^git (?:status|add|commit)/.test(c))).toBe(false);
	});

	test("unmerged .beads paths are left alone", async () => {
		repo.status = "UU .beads/issues.jsonl";
		const { factory } = make();
		await factory.sync.run();
		expect(calls.some(c => /^git (?:add|commit)/.test(c))).toBe(false);
	});

	test("a failing commit hook is a problem", async () => {
		repo.status = " M .beads/issues.jsonl";
		repo.commit = failed("husky - pre-commit hook exited with code 1 (error)");
		const { factory } = make();
		await factory.sync.run();
		expect(factory.syncProblem).toBe("git commit failed: husky - pre-commit hook exited with code 1 (error)");
	});
});

describe("when the sync runs", () => {
	beforeEach(() => jest.useFakeTimers());
	afterEach(() => jest.useRealTimers());

	test("subagents and `sync false` never sync", async () => {
		for (const options of [{ subagent: true }, { config: { sync: false } }]) {
			calls = [];
			const { factory } = make(options);
			factory.sync.markDirty();
			expect(await factory.sync.flush()).toBeUndefined();
			expect(await factory.sync.run()).toEqual({ kind: "skipped", why: "disabled" });
			factory.sync.start();
			await fire(factory);
			expect(calls).toEqual([]);
			expect(factory.sync.summary().state).toBe("off");
		}
	});

	test("a lock held by a live process skips the run; a stale one is taken over", async () => {
		const { factory } = make();
		const { lock } = factory.sync.paths();
		fs.mkdirSync(path.dirname(lock), { recursive: true });
		fs.writeFileSync(lock, `${process.pid}:other`);
		expect(await factory.sync.run()).toEqual({ kind: "skipped", why: "locked" });
		expect(calls).toEqual([]);
		const old = new Date(Date.now() - 10 * 60_000);
		fs.utimesSync(lock, old, old);
		expect(await factory.sync.run()).toMatchObject({ kind: "done", pushed: true });
		expect(fs.existsSync(lock)).toBe(false);
	});

	test("a fresh lock left by a process that is gone (omp quit mid-sync) is taken over at once", async () => {
		const { factory } = make();
		const { lock } = factory.sync.paths();
		fs.mkdirSync(path.dirname(lock), { recursive: true });
		const gone = Bun.spawnSync(["true"]).pid;
		fs.writeFileSync(lock, `${gone}:quit`);
		expect(await factory.sync.run()).toMatchObject({ kind: "done", pushed: true });
		expect(fs.existsSync(lock)).toBe(false);
	});

	test("quitting while a sync runs leaves it pending: the next session start syncs despite a recent success", async () => {
		const first = make().factory;
		await first.sync.run();
		// The next push never finishes: omp quits in the middle of it.
		repo.pushHangs = true;
		void first.sync.run();
		await Promise.resolve();
		expect(first.sync.running).toBe(true);
		first.sync.shutdown();
		repo.pushHangs = false;
		// The quitting process took its lock with it.
		const { lock } = first.sync.paths();
		fs.writeFileSync(lock, `${Bun.spawnSync(["true"]).pid}:quit`);

		calls = [];
		const next = make().factory;
		next.sync.start();
		await fire(next);
		expect(doltCalls()).toContain("bd dolt push");
	});

	test("writes are debounced into one sync", async () => {
		const { factory } = make();
		factory.sync.markDirty();
		factory.sync.markDirty();
		jest.advanceTimersByTime(3);
		factory.sync.markDirty();
		jest.advanceTimersByTime(3);
		factory.sync.markDirty();
		expect(factory.sync.running).toBe(false);
		await fire(factory);
		expect(doltCalls().filter(c => c === "bd dolt push")).toHaveLength(1);
		await fire(factory);
		expect(doltCalls().filter(c => c === "bd dolt push")).toHaveLength(1);
	});

	test("session start syncs unless a recent success (from any process) says it is not needed", async () => {
		const { factory } = make();
		factory.sync.start();
		await fire(factory);
		expect(doltCalls()).toContain("bd dolt push");

		calls = [];
		const again = make().factory;
		again.sync.start();
		await fire(again);
		expect(calls).toEqual([]);

		// A process that ended with unsynced writes leaves them for the next start.
		again.sync.markDirty();
		again.sync.shutdown();
		const next = make().factory;
		next.sync.start();
		await fire(next);
		expect(doltCalls()).toContain("bd dolt push");
	});

	test("failure sets syncProblem; the notice pops up only with debug, once per reason; success clears it", async () => {
		repo.pushes = [failed("Error: authentication required"), failed("Error: authentication required")];
		const quiet = make();
		await quiet.factory.sync.run();
		expect(quiet.factory.syncProblem).toBe("bd dolt push failed: authentication required");
		expect(quiet.notes).toEqual([]);

		repo.pushes = [failed("Error: authentication required"), failed("Error: authentication required")];
		const loud = make({ config: { debug: true } });
		await loud.factory.sync.run();
		await loud.factory.sync.run();
		expect(loud.notes).toEqual(["factory: Beads sync failed: bd dolt push failed: authentication required"]);
		expect(loud.factory.sync.summary()).toEqual({ state: "failed", reason: "bd dolt push failed: authentication required" });

		await loud.factory.sync.run();
		expect(loud.factory.syncProblem).toBeUndefined();
	});
});

describe("which bd commands count as writes", () => {
	test("reads do not, writes do", () => {
		for (const read of ["bd ready --json", "bd show p-1", "bd list --status open", "bd dolt push", "bd dolt remote list", "bd dep tree p-1", "bd comments p-1", "bd update --help", "bd doctor", "bd prime"]) {
			expect([read, bdCommandWrites(read)]).toEqual([read, false]);
		}
		for (const write of ["bd update p-1 --claim", "bd close p-1 -r done", 'bd create "x" -t task', "bd ready --claim", "bd dolt remote add origin u", "bd comments add p-1 hi", "bd dep add a b", "bd doctor --fix", "bd show p-1 && bd close p-1"]) {
			expect([write, bdCommandWrites(write)]).toEqual([write, true]);
		}
	});

	test("the bash hook marks the sync dirty only after a write", async () => {
		const { factory } = make();
		type Handler = (event: unknown, ctx: unknown) => unknown;
		const handlers = new Map<string, Handler>();
		const pi = { on: (name: string, handler: Handler) => handlers.set(name, handler), events: { on: () => undefined }, logger: { warn: () => undefined } };
		// Only the hooks this test fires are needed from the host.
		registerHooks(pi as unknown as ExtensionAPI, factory);
		const bash = (command: string) => handlers.get("tool_result")?.({ toolName: "bash", input: { command }, content: [], isError: false }, factory.ctx);
		bash("bd show p-1 --json");
		bash("bd ready --json");
		expect(await factory.sync.flush()).toBeUndefined();
		bash("bd close p-1 --reason done --json");
		expect(await factory.sync.flush()).toMatchObject({ kind: "done" });
	});
});
