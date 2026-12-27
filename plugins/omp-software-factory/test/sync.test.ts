import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import type { ExecLike, ExecLikeResult } from "../src/bd.ts";
import { registerHooks } from "../src/hooks.ts";
import { bdCommandWrites, Factory, resetRegistryForTests } from "../src/state.ts";
import { SYNC_COMMIT_MESSAGE } from "../src/sync.ts";
import { tempDir } from "./helpers.ts";

const ok = (stdout = ""): ExecLikeResult => ({ stdout, stderr: "", code: 0 });
const failed = (stderr: string): ExecLikeResult => ({ stdout: "", stderr, code: 1 });

/** A scripted project: what bd and git answer. */
interface Repo {
	inRepo: boolean;
	/** `bd config get` answers (`export.auto`, `export.path`); unset keys answer like bd's defaults. */
	config: Record<string, string>;
	exportResult: ExecLikeResult;
	/** `refs/heads/main`, or undefined for a detached HEAD. */
	head?: string;
	status: string;
	/** `origin/main`, or "" for a branch without an upstream. */
	upstream: string;
	/** Subjects of the commits the branch has not pushed. */
	log: string;
	commit: ExecLikeResult;
	/** git never returns (the process quits in the middle of the sync). */
	gitHangs?: boolean;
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
		head: "refs/heads/main",
		status: "",
		upstream: "origin/main",
		log: "",
		commit: ok(),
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
		if (repo.gitHangs) return new Promise<never>(() => { });
		if (!repo.inRepo) return failed("fatal: not a git repository");
		if (line === "git rev-parse --show-toplevel") return ok(dir);
		if (line === "git symbolic-ref -q HEAD") return repo.head ? ok(repo.head) : { stdout: "", stderr: "", code: 1 };
		if (rest[0] === "rev-parse" && rest[1] === "--git-path") return ok(rest.filter((_, i) => i % 2 === 0 && i > 0).map(name => `../.git/${name}`).join("\n"));
		if (line === "git status --porcelain -- .") return ok(repo.status);
		if (rest[0] === "add") return ok();
		if (rest[0] === "commit") return repo.commit;
		if (rest[0] === "for-each-ref") return ok(repo.upstream);
		if (rest[0] === "log") return ok(repo.log);
		return failed(`unexpected ${line}`);
	}
	const line = `bd ${args.join(" ")}`;
	calls.push(line);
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
	const factory = new Factory({ agentDir: path.join(dir, "agent"), cwd: dir, exec, bd: { tracker: "bd" }, now: () => NOW, sync: { startDelayMs: 0, debounceMs: 5, ...options.sync } });
	factory.bd.health = "ready";
	factory.bd.beadsDir = beadsDir;
	factory.isSubagent = options.subagent === true;
	factory.ctx = { hasUI: false, ui: { notify: (text: string) => notes.push(text) } } as unknown as Factory["ctx"];
	return { factory, notes };
}

const NOW = 1_000_000;
const commits = () => calls.filter(c => c.startsWith("git commit"));
const pushes = () => calls.filter(c => /^git push|^bd dolt /.test(c));

/** Fire the sync's due timers (fake clock), then wait for the run they started, if any. */
async function fire(factory: Factory, ms = 100): Promise<void> {
	jest.advanceTimersByTime(ms);
	if (factory.sync.running) await factory.sync.run();
}

describe("commit step", () => {
	test("commits only .beads with a pathspec and never pushes", async () => {
		repo.status = " M .beads/issues.jsonl\n?? .beads/config.yaml";
		repo.log = SYNC_COMMIT_MESSAGE;
		const { factory } = make();
		expect(await factory.sync.run()).toEqual({ kind: "done", committed: true });
		const git = calls.filter(c => /^git (?:add|commit|push)/.test(c));
		expect(git).toEqual(["git add -A -- .", `git commit -m ${SYNC_COMMIT_MESSAGE} -- .`]);
		expect(pushes()).toEqual([]);
		expect(factory.syncProblem).toBeUndefined();
		expect(factory.sync.summary()).toEqual({ state: "ok", agoMs: 0, commitWaiting: true });
	});

	test("nothing changed: no commit, and nothing waits once the branch is pushed", async () => {
		const { factory } = make();
		expect(await factory.sync.run()).toEqual({ kind: "done", committed: false });
		expect(commits()).toEqual([]);
		expect(factory.sync.summary()).toEqual({ state: "ok", agoMs: 0 });
	});

	test("a branch without an upstream keeps its sync commit waiting", async () => {
		repo.status = " M .beads/issues.jsonl";
		repo.upstream = "";
		const { factory } = make();
		expect(await factory.sync.run()).toEqual({ kind: "done", committed: true });
		expect(factory.sync.summary()).toEqual({ state: "ok", agoMs: 0, commitWaiting: true });
	});

	test("outside a git repository there is nothing to commit to, and nothing runs", async () => {
		repo.inRepo = false;
		const { factory } = make();
		expect(await factory.sync.run()).toEqual({ kind: "skipped", why: "no-git" });
		expect(calls.filter(c => !c.startsWith("git rev-parse"))).toEqual([]);
		expect(factory.sync.summary()).toEqual({ state: "no-git" });
		expect(factory.syncProblem).toBeUndefined();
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
		expect(outcome).toMatchObject({ kind: "done", problem: "bd export failed: Error: failed to create output file: permission denied" });
	});

	test("skipped while a rebase (or merge) is in progress, and on a detached HEAD", async () => {
		repo.status = " M .beads/issues.jsonl";
		fs.mkdirSync(path.join(dir, ".git", "rebase-merge"), { recursive: true });
		const { factory } = make();
		await factory.sync.run();
		expect(calls.some(c => /^git (?:status|add|commit)/.test(c))).toBe(false);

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
		expect(await factory.sync.run()).toMatchObject({ kind: "done" });
		expect(fs.existsSync(lock)).toBe(false);
	});

	test("a fresh lock left by a process that is gone (omp quit mid-sync) is taken over at once", async () => {
		const { factory } = make();
		const { lock } = factory.sync.paths();
		fs.mkdirSync(path.dirname(lock), { recursive: true });
		const gone = Bun.spawnSync(["true"]).pid;
		fs.writeFileSync(lock, `${gone}:quit`);
		expect(await factory.sync.run()).toMatchObject({ kind: "done" });
		expect(fs.existsSync(lock)).toBe(false);
	});

	test("quitting while a sync runs leaves it pending: the next session start syncs despite a recent success", async () => {
		const first = make().factory;
		await first.sync.run();
		// The next sync never finishes: omp quits in the middle of it.
		repo.status = " M .beads/issues.jsonl";
		repo.gitHangs = true;
		void first.sync.run();
		await Promise.resolve();
		expect(first.sync.running).toBe(true);
		first.sync.shutdown();
		repo.gitHangs = false;
		// The quitting process took its lock with it.
		const { lock } = first.sync.paths();
		fs.writeFileSync(lock, `${Bun.spawnSync(["true"]).pid}:quit`);

		calls = [];
		const next = make().factory;
		next.sync.start();
		await fire(next);
		expect(commits()).toHaveLength(1);
	});

	test("writes are debounced into one sync", async () => {
		repo.status = " M .beads/issues.jsonl";
		const { factory } = make();
		factory.sync.markDirty();
		factory.sync.markDirty();
		jest.advanceTimersByTime(3);
		factory.sync.markDirty();
		jest.advanceTimersByTime(3);
		factory.sync.markDirty();
		expect(factory.sync.running).toBe(false);
		await fire(factory);
		expect(commits()).toHaveLength(1);
		await fire(factory);
		expect(commits()).toHaveLength(1);
	});

	test("session start syncs unless a recent success (from any process) says it is not needed", async () => {
		repo.status = " M .beads/issues.jsonl";
		const { factory } = make();
		factory.sync.start();
		await fire(factory);
		expect(commits()).toHaveLength(1);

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
		expect(commits()).toHaveLength(1);
	});

	test("failure sets syncProblem; the notice pops up only with debug, once per reason; success clears it", async () => {
		repo.status = " M .beads/issues.jsonl";
		repo.commit = failed("error: pre-commit hook failed");
		const quiet = make();
		await quiet.factory.sync.run();
		expect(quiet.factory.syncProblem).toBe("git commit failed: pre-commit hook failed");
		expect(quiet.notes).toEqual([]);

		const loud = make({ config: { debug: true } });
		await loud.factory.sync.run();
		await loud.factory.sync.run();
		expect(loud.notes).toEqual(["factory: Beads sync failed: git commit failed: pre-commit hook failed"]);
		expect(loud.factory.sync.summary()).toEqual({ state: "failed", reason: "git commit failed: pre-commit hook failed" });

		repo.commit = ok();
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
