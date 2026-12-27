/** br (beads_rust), the default tracker. The real-binary tests are skipped when br is not installed. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { type Bead, BdAdapter, DOLT_MISMATCH } from "../src/bd.ts";
import { globalConfigPath } from "../src/config.ts";
import { bashLooksMutating } from "../src/gate.ts";
import { bdCommandWrites, Factory, reconcileBdCommand, resetRegistryForTests } from "../src/state.ts";
import { factoryClaim, factoryClose, factoryDiscover, factoryPlan } from "../src/tools.ts";
import { spawnExec, tempDir } from "./helpers.ts";

const hasBr = Bun.which("br") !== null;
const T = 60_000;

describe("tracker selection", () => {
	let dir: string;
	beforeEach(() => {
		resetRegistryForTests();
		dir = tempDir("osf-tracker-");
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	const calls: string[] = [];
	const exec = async (command: string, args: string[]) => {
		calls.push([command, ...args].join(" "));
		return { stdout: args[0] === "version" ? '{"version":"1.0.0"}' : "[]", stderr: "", code: 0 };
	};
	const factory = () => new Factory({ agentDir: path.join(dir, "agent"), cwd: dir, exec, bd: { env: {} } });

	test("br unless a layer says bd; a change applies on the next detect without a restart", async () => {
		fs.mkdirSync(path.join(dir, ".beads"));
		const f = factory();
		calls.length = 0;
		await f.bd.detect();
		expect(calls.every(c => c.startsWith("br "))).toBe(true);
		f.writeSettings("project", [[["tracker"], "bd"]]);
		calls.length = 0;
		await f.redetect();
		expect(f.bd.tracker).toBe("bd");
		expect(calls.length).toBeGreaterThan(0);
		expect(calls.every(c => c.startsWith("bd "))).toBe(true);
	});

	test("the global file selects bd for every project", () => {
		fs.mkdirSync(path.join(dir, "agent"), { recursive: true });
		fs.writeFileSync(globalConfigPath(path.join(dir, "agent")), JSON.stringify({ tracker: "bd" }));
		expect(factory().bd.tracker).toBe("bd");
	});

	test("br never runs against a bd (Dolt) workspace, and says how to switch", async () => {
		fs.mkdirSync(path.join(dir, ".beads"));
		fs.writeFileSync(path.join(dir, ".beads", "metadata.json"), JSON.stringify({ database: "dolt", backend: "dolt" }));
		const bd = new BdAdapter(exec, dir, { env: {} });
		calls.length = 0;
		expect(await bd.detect()).toBe("error");
		await bd.refresh();
		expect((await bd.claim("x-1")).ok).toBe(false);
		expect(bd.lastError).toBe(DOLT_MISMATCH);
		expect(calls).toEqual([]);
		expect(await new BdAdapter(exec, dir, { env: {}, tracker: "bd" }).detect()).toBe("ready");
	});

	test("br commands in bash are tracked like bd commands", () => {
		const out = JSON.stringify([{ id: "p-1", status: "in_progress" }]);
		expect(reconcileBdCommand("br update p-1 --claim --json", out, false).add).toEqual(["p-1"]);
		expect(reconcileBdCommand("br close p-1 --reason done", "", false).remove).toEqual(["p-1"]);
		expect(bdCommandWrites("br create x")).toBe(true);
		expect(bdCommandWrites("br ready --json")).toBe(false);
		expect(bdCommandWrites("br doctor --repair")).toBe(true);
		expect(bashLooksMutating("br ready --json")).toBe(false);
	});
});

describe.skipIf(!hasBr)("real br", () => {
	let dir: string;
	beforeAll(() => {
		dir = tempDir("osf-br-");
	});
	afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

	const adapter = () => new BdAdapter(spawnExec(), dir, { env: {}, timeoutMs: 20_000 });

	test("init, create, ready, claim, close, dependency release", async () => {
		const bd = adapter();
		expect(await bd.detect()).toBe("no-database");
		expect((await bd.init()).ok).toBe(true);
		expect(await bd.detect()).toBe("ready");

		const b = await bd.create({ title: "Second", priority: 1 });
		const a = await bd.create({ title: "First", type: "bug", priority: 0 });
		if (!a.ok || !b.ok) throw new Error("create failed");
		expect((await bd.addDep(b.data.id, a.data.id)).ok).toBe(true);
		let snap = await bd.refresh();
		expect(snap.ready.map(x => x.id)).toEqual([a.data.id]);
		expect(snap.blockedCount).toBe(1);

		expect(await bd.claim()).toMatchObject({ ok: true, data: { id: a.data.id, type: "bug", status: "in_progress" } });
		snap = await bd.refresh();
		expect(snap.inProgress.map(x => x.id)).toEqual([a.data.id]);
		expect(await bd.claim()).toEqual({ ok: false, reason: "no ready beads to claim" });

		expect((await bd.close(a.data.id, "done")).ok).toBe(true);
		const again = await bd.close(a.data.id, "again");
		expect(again.ok).toBe(false);
		if (!again.ok) expect(again.reason).toContain("already closed");
		snap = await bd.refresh();
		expect(snap.ready.map(x => x.id)).toEqual([b.data.id]);
		expect(snap.inProgress).toEqual([]);
	}, T);

	test("factory tools against real br output", async () => {
		resetRegistryForTests();
		const factory = new Factory({ agentDir: path.join(dir, "agent"), cwd: dir, exec: spawnExec(), bd: { env: {}, timeoutMs: 20_000 } });
		expect(await factory.bd.detect()).toBe("ready");

		expect((await factoryClaim(factory)).isError).toBeUndefined();
		const held = factory.claimedIds[0]!;
		const found = await factoryDiscover(factory, { title: "Follow-up", type: "bug", priority: 1 });
		expect(found.isError).toBeUndefined();
		// details.bead is the Bead factoryDiscover just stored there.
		const filed = found.details.bead as Bead;
		expect(JSON.stringify(await factory.bd.run(["show", filed.id]))).toContain("discovered-from");

		const plan = await factoryPlan(factory, { title: "Epic", children: [{ title: "Step A" }, { title: "Step B", dependsOn: [0] }] });
		expect(plan.details.problems).toEqual([]);
		expect((await factoryClose(factory, { reason: "finished" })).content[0]?.text).toContain(`Closed ${held}`);
		expect(factory.claimedIds).toEqual([]);
	}, T);

	test("stealth init keeps .beads/ out of git", async () => {
		const repo = tempDir("osf-br-stealth-");
		try {
			const exec = spawnExec();
			await exec("git", ["init", "-q"], { cwd: repo });
			expect((await new BdAdapter(exec, repo, { env: {} }).init({ stealth: true })).ok).toBe(true);
			const status = await exec("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: repo });
			expect(status.stdout).not.toContain(".beads");
		} finally {
			fs.rmSync(repo, { recursive: true, force: true });
		}
	}, T);
});
