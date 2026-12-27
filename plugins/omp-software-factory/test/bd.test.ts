import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { BdAdapter, declaredPrefix, type ExecLike, findBeadsDir, parseJson, toBeads } from "../src/bd.ts";
import { bead, FAKE_BD, spawnExec, tempDir, writeJson } from "./helpers.ts";

let dir: string;
beforeEach(() => {
	dir = tempDir("osf-bd-");
	fs.mkdirSync(path.join(dir, ".beads"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const adapter = (mode = "ok", timeoutMs = 3000, bin = FAKE_BD) =>
	new BdAdapter(spawnExec({ FAKE_BD_MODE: mode, FAKE_BD_DIR: dir }), dir, { bin, timeoutMs, env: {}, tracker: "bd" });

describe("parsing", () => {
	test("parseJson tolerates leading warnings and trailing noise", () => {
		expect(parseJson('warning: x\n[{"id":"a-1"}]')).toEqual({ ok: true, data: [{ id: "a-1" }] });
		expect(parseJson('{\n  "action": "init"\n}\n  ✓ Configured Dolt remote: origin')).toEqual({ ok: true, data: { action: "init" } });
		expect(parseJson("").ok).toBe(false);
		expect(parseJson("<<<nope>>>").ok).toBe(false);
	});
	test("toBeads maps recorded bd 1.3.4 shapes and ignores unknown fields", () => {
		const recorded = [
			{ id: "bdtest-3x9", title: "Task two", status: "open", priority: 0, issue_type: "task", owner: "x", dependency_count: 0, lease_expires_at: "z" },
			{ title: "no id" },
			"junk",
		];
		expect(toBeads(recorded)).toEqual([{ id: "bdtest-3x9", title: "Task two", status: "open", priority: 0, type: "task" }]);
		expect(toBeads({ id: "a-1" })).toEqual([{ id: "a-1", title: "", status: "open", priority: 2, type: "task" }]);
		expect(toBeads({ issues: [{ id: "a-2", assignee: "me" }] })[0]?.assignee).toBe("me");
		expect(toBeads(null)).toEqual([]);
	});
});

describe("findBeadsDir", () => {
	test("walks up from nested dirs; BEADS_DIR wins", () => {
		const nested = path.join(dir, "a", "b");
		fs.mkdirSync(nested, { recursive: true });
		expect(findBeadsDir(nested, {})).toBe(path.join(dir, ".beads"));
		expect(findBeadsDir(nested, { BEADS_DIR: dir })).toBe(dir);
		expect(findBeadsDir(nested, { BEADS_DIR: path.join(dir, "missing") })).toBeUndefined();
	});
});

describe("detect", () => {
	test("uses a 15s default timeout when none is configured", async () => {
		const seen: number[] = [];
		const exec: ExecLike = async (_command, args, options) => {
			seen.push(options?.timeout ?? -1);
			return { stdout: args[0] === "version" ? '{"version":"1.0.0"}' : "[]", stderr: "", code: 0 };
		};
		const bd = new BdAdapter(exec, dir, { env: {}, tracker: "bd" });
		expect(await bd.detect()).toBe("ready");
		expect(seen.every(timeout => timeout === 15_000)).toBe(true);
	});

	test("ready with snapshot", async () => {
		writeJson(dir, "ready.json", [bead("fk-1"), bead("fk-2")]);
		writeJson(dir, "in_progress.json", [bead("fk-3", { status: "in_progress" })]);
		writeJson(dir, "blocked.json", [bead("fk-4")]);
		const bd = adapter();
		expect(await bd.detect()).toBe("ready");
		expect(bd.version).toBe("9.9.9");
		expect(bd.snapshot.ready.map(b => b.id)).toEqual(["fk-1", "fk-2"]);
		expect(bd.snapshot.inProgress.map(b => b.id)).toEqual(["fk-3"]);
		expect(bd.snapshot.blockedCount).toBe(1);
		expect(bd.snapshot.stale).toBe(false);
	});
	test("no-binary when the executable is missing", async () => {
		expect(await adapter("ok", 3000, path.join(dir, "nope-bd")).detect()).toBe("no-binary");
	});
	test("no-database without .beads", async () => {
		fs.rmSync(path.join(dir, ".beads"), { recursive: true });
		// tempdir parents never contain .beads
		expect(await adapter().detect()).toBe("no-database");
	});
	test("error on garbage output, failures and hangs; never throws", async () => {
		for (const mode of ["garbage", "fail"]) {
			const bd = adapter(mode);
			expect(await bd.detect()).toBe("error");
			expect(bd.snapshot.stale).toBe(true);
		}
		const hung = adapter("hang", 200);
		const started = Date.now();
		expect(await hung.detect()).toBe("error");
		expect(Date.now() - started).toBeLessThan(3000);
		expect(await adapter("hang-all", 200).detect()).toBe("error");
	});
});

describe("a checked-in .beads/ without its database (fresh clone)", () => {
	const logged = (log: string) => fs.readFileSync(log, "utf8").trim().split("\n");
	const nodb = (log: string) => new BdAdapter(spawnExec({ FAKE_BD_MODE: "nodb", FAKE_BD_DIR: dir, FAKE_BD_LOG: log }), dir, { bin: FAKE_BD, env: {}, tracker: "bd" });

	test("is restored with bd bootstrap and reported once", async () => {
		writeJson(dir, "ready.json", [bead("fk-1")]);
		const log = path.join(dir, "log");
		const bd = nodb(log);
		expect(await bd.detect()).toBe("ready");
		expect(bd.snapshot.ready.map(b => b.id)).toEqual(["fk-1"]);
		expect(logged(log)).toContain("bootstrap --yes --json");
		expect(bd.takeRepair()).toBe(
			"the Beads database was missing, so factory ran bd bootstrap (No existing database, remote, or backup — will create fresh database).",
		);
		expect(bd.takeRepair()).toBeUndefined();
	});
	test("a failed bootstrap is reported and not retried on every detect", async () => {
		fs.writeFileSync(path.join(dir, "bootstrap_error"), "");
		const log = path.join(dir, "log");
		const bd = nodb(log);
		expect(await bd.detect()).toBe("error");
		expect(bd.lastError).toBe("bd bootstrap failed: Error: cloning from remote: authentication required");
		expect(bd.takeRepair()).toBeUndefined();
		expect(await bd.detect()).toBe("error");
		expect(logged(log).filter(l => l.startsWith("bootstrap"))).toHaveLength(1);
	});
	test("a fresh database gets the issue prefix the project declares", async () => {
		fs.writeFileSync(path.join(dir, ".beads", "config.yaml"), '# issue-prefix: ""\nissue-prefix: "my-proj"  # kept\n');
		const log = path.join(dir, "log");
		const bd = new BdAdapter(spawnExec({ FAKE_BD_MODE: "nodb", FAKE_BD_DIR: dir, FAKE_BD_LOG: log }), dir, { bin: FAKE_BD, env: { BEADS_DIR: path.join(dir, ".beads") }, tracker: "bd" });
		expect(await bd.detect()).toBe("ready");
		expect(logged(log)).toContain("rename-prefix my-proj");
		expect(bd.takeRepair()).toEndWith("Issue prefix: my-proj.");
	});
	test("declaredPrefix ignores comments and a missing file", () => {
		const beads = path.join(dir, ".beads");
		expect(declaredPrefix(beads)).toBeUndefined();
		fs.writeFileSync(path.join(beads, "config.yaml"), '# issue-prefix: ""\n');
		expect(declaredPrefix(beads)).toBeUndefined();
		fs.writeFileSync(path.join(beads, "config.yaml"), "issue-prefix: omp-software-factory\n");
		expect(declaredPrefix(beads)).toBe("omp-software-factory");
	});
	test("a database that goes missing mid-session is restored by the next refresh, not reported", async () => {
		const log = path.join(dir, "log");
		const bd = nodb(log);
		expect(await bd.detect()).toBe("ready");
		bd.takeRepair();
		fs.rmSync(path.join(dir, ".db"));
		const snapshot = await bd.refresh();
		expect(snapshot.stale).toBe(false);
		expect(bd.health).toBe("ready");
		expect(bd.lastError).toBeUndefined();
		expect(bd.takeRepair()).toStartWith("the Beads database was missing");
		expect(logged(log).filter(l => l.startsWith("bootstrap"))).toHaveLength(2);
	});
	test("concurrent detects share one bootstrap and all come up ready", async () => {
		const log = path.join(dir, "log");
		const bd = nodb(log);
		expect(await Promise.all([bd.detect(), bd.detect(), bd.refresh().then(() => bd.detect())])).toEqual(["ready", "ready", "ready"]);
		expect(logged(log).filter(l => l.startsWith("bootstrap"))).toHaveLength(1);
	});
	test("a failed bootstrap is retried once the wait is over, and bd's raw error is never shown", async () => {
		fs.writeFileSync(path.join(dir, "bootstrap_error"), "");
		const bd = new BdAdapter(spawnExec({ FAKE_BD_MODE: "nodb", FAKE_BD_DIR: dir }), dir, { bin: FAKE_BD, env: {}, tracker: "bd", repairRetryMs: 0 });
		expect(await bd.detect()).toBe("error");
		expect(bd.lastError).not.toContain("no beads database found");
		fs.rmSync(path.join(dir, "bootstrap_error"));
		expect(await bd.detect()).toBe("ready");
	});
	test("other bd failures never trigger bootstrap", async () => {
		const log = path.join(dir, "log");
		const bd = new BdAdapter(spawnExec({ FAKE_BD_MODE: "fail", FAKE_BD_DIR: dir, FAKE_BD_LOG: log }), dir, { bin: FAKE_BD, env: {}, tracker: "bd" });
		expect(await bd.detect()).toBe("error");
		expect(logged(log).some(l => l.startsWith("bootstrap"))).toBe(false);
	});
});

describe("installing bd", () => {
	/** A machine where `bd` exists only after a working installer ran; `tools` are the installers present. */
	const machine = (tools: Record<string, number>) => {
		const calls: string[] = [];
		let installed = false;
		const exec: ExecLike = async (command, args) => {
			const name = path.basename(command);
			calls.push(`${name} ${args.join(" ")}`);
			if (name === "bd") {
				if (!installed) throw new Error("ENOENT");
				return { stdout: args[0] === "version" ? '{"version":"1.3.4"}' : "[]", stderr: "", code: 0 };
			}
			const code = tools[name];
			if (code === undefined) throw new Error("ENOENT");
			// Like the real tools: `go` has `go version` and rejects `--version` (exit 2).
			if (args[0] === (name === "go" ? "version" : "--version")) return { stdout: "1.0", stderr: "", code: 0 };
			if (args[0] === "--version" || args[0] === "version") return { stdout: "", stderr: "flag provided but not defined", code: 2 };
			if (code === 0) installed = true;
			return { stdout: "", stderr: code === 0 ? "" : `Error: ${name} install failed`, code };
		};
		return { exec, calls };
	};

	test("uses the first installer present, then comes up ready", async () => {
		const { exec, calls } = machine({ npm: 0, go: 0 });
		const bd = new BdAdapter(exec, dir, { env: {}, tracker: "bd" });
		expect(await bd.detect()).toBe("no-binary");
		const install = bd.install();
		expect(bd.health).toBe("installing");
		expect(await bd.detect()).toBe("installing");
		expect(await install).toEqual({ ok: true, data: "Install with npm" });
		expect(bd.health).toBe("ready");
		expect(bd.version).toBe("1.3.4");
		expect(calls).toContain("npm install -g @beads/bd");
		expect(calls.some(c => c.startsWith("go install"))).toBe(false);
	});
	test("falls through failing installers and reports each", async () => {
		const { exec } = machine({ brew: 1, npm: 0 });
		const bd = new BdAdapter(exec, dir, { env: {}, tracker: "bd" });
		expect(await bd.install()).toEqual({ ok: true, data: "Install with npm" });
		const none = new BdAdapter(machine({ brew: 1 }).exec, dir, { env: {}, tracker: "bd" });
		expect(await none.install()).toEqual({ ok: false, reason: "brew: Error: brew install failed" });
		expect(none.health).toBe("no-binary");
		expect(await new BdAdapter(machine({}).exec, dir, { env: {}, tracker: "bd" }).install()).toEqual({ ok: false, reason: "no installer found (Homebrew, npm or Go)" });
	});
	test("finds Go by `go version`, since `go --version` exits 2", async () => {
		const { exec, calls } = machine({ go: 0 });
		const bd = new BdAdapter(exec, dir, { env: {}, tracker: "bd" });
		expect(await bd.install()).toEqual({ ok: true, data: "Install with Go" });
		expect(calls).toContain("go version");
		expect(calls).not.toContain("go --version");
		expect(calls).toContain("go install github.com/steveyegge/beads/cmd/bd@latest");
	});
	test("finds bd off PATH (omp started from a GUI) and keeps using that path", async () => {
		const home = path.join(dir, "home");
		const local = path.join(home, ".local", "bin", "bd");
		fs.mkdirSync(path.dirname(local), { recursive: true });
		fs.writeFileSync(local, "");
		const exec: ExecLike = async (command, args) => {
			if (command !== local) throw new Error("ENOENT");
			return { stdout: args[0] === "version" ? '{"version":"1.3.4"}' : "[]", stderr: "", code: 0 };
		};
		const bd = new BdAdapter(exec, dir, { env: { HOME: home }, tracker: "bd" });
		expect(await bd.detect()).toBe("ready");
		expect(bd.bin).toBe(local);
	});
});

describe("refresh", () => {
	test("failure after ready marks stale and flips health; recovery restores it", async () => {
		writeJson(dir, "ready.json", [bead("fk-1")]);
		let mode = "ok";
		const exec = spawnExec({ FAKE_BD_DIR: dir });
		const bd = new BdAdapter((c, a, o) => spawnExec({ FAKE_BD_DIR: dir, FAKE_BD_MODE: mode })(c, a, o), dir, { bin: FAKE_BD, env: {}, tracker: "bd" });
		void exec;
		expect(await bd.detect()).toBe("ready");
		mode = "garbage";
		const stale = await bd.refresh();
		expect(stale.stale).toBe(true);
		expect(stale.ready.map(b => b.id)).toEqual(["fk-1"]);
		expect(bd.health).toBe("error");
		mode = "ok";
		expect((await bd.refresh()).stale).toBe(false);
		expect(bd.health).toBe("ready");
	});
	test("concurrent refreshes share one run", async () => {
		const log = path.join(dir, "log");
		const bd = new BdAdapter(spawnExec({ FAKE_BD_DIR: dir, FAKE_BD_LOG: log }), dir, { bin: FAKE_BD, env: {}, tracker: "bd" });
		await Promise.all([bd.refresh(), bd.refresh(), bd.refresh()]);
		expect(fs.readFileSync(log, "utf8").trim().split("\n")).toHaveLength(3);
	});
});

describe("mutations", () => {
	test("claim by id, claim top, claim failure", async () => {
		const bd = adapter();
		expect(await bd.claim("fk-7")).toMatchObject({ ok: true, data: { id: "fk-7", status: "in_progress" } });
		expect(await bd.claim()).toEqual({ ok: false, reason: "no ready beads to claim" });
		writeJson(dir, "claim.json", [bead("fk-9", { status: "in_progress" })]);
		expect(await bd.claim()).toMatchObject({ ok: true, data: { id: "fk-9" } });
		fs.writeFileSync(path.join(dir, "claim_error"), "");
		expect(await bd.claim("fk-7")).toEqual({ ok: false, reason: "updating issue: issue already claimed by other" });
	});
	test("close, create with deps, unknown command", async () => {
		const log = path.join(dir, "log");
		const bd = new BdAdapter(spawnExec({ FAKE_BD_DIR: dir, FAKE_BD_LOG: log }), dir, { bin: FAKE_BD, env: {}, tracker: "bd" });
		expect(await bd.close("fk-1", "all done")).toMatchObject({ ok: true, data: { id: "fk-1", status: "closed" } });
		expect(await bd.create({ title: "New", type: "bug", priority: 0, deps: ["discovered-from:fk-1"] })).toMatchObject({ ok: true });
		const lines = fs.readFileSync(log, "utf8").trim().split("\n");
		expect(lines[0]).toBe("close fk-1 --reason all done --json");
		expect(lines[1]).toBe("create New -t bug -p 0 --deps discovered-from:fk-1 --json");
		expect((await bd.run(["bogus"])).ok).toBe(false);
	});
});

describe("a busy workspace right after bd init", () => {
	const BUSY = [
		"Error: a maintenance operation is running on this workspace; retry when it completes:",
		"workspacegate: /p/.beads.gate.lock (shared mode) held by pid 86605 on host (bd init)",
		"since 2026-12-10T17:44:58Z: workspace gate busy",
	].join("\n");
	/** bd that reports its workspace busy for the first `busyFor` calls, then answers. */
	const busyBd = (busyFor: number) => {
		let calls = 0;
		return async (_command: string, args: string[]) => {
			if (args[0] === "version") return { stdout: '{"version":"1.3.4"}', stderr: "", code: 0 };
			calls++;
			return calls <= busyFor ? { stdout: "", stderr: BUSY, code: 1 } : { stdout: "[]", stderr: "", code: 0 };
		};
	};
	test("is waited out (bounded) instead of reported as an error", async () => {
		const bd = new BdAdapter(busyBd(2), dir, { env: {}, tracker: "bd", busyRetryMs: [0, 0, 0] });
		expect(await bd.detect()).toBe("ready");
	});
	test("still busy after the retries: one short line, no lock details", async () => {
		const bd = new BdAdapter(busyBd(100), dir, { env: {}, tracker: "bd", busyRetryMs: [0, 0] });
		expect(await bd.detect()).toBe("error");
		expect(bd.lastError).toBe("bd is busy (bd init or maintenance still running); try again in a moment");
	});
});
