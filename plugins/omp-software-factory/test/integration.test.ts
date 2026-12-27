/** Real `bd` in a temp dir, driven through the adapter. Skipped when bd is not installed. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { BdAdapter } from "../src/bd.ts";
import { Factory, reconcileBdCommand, resetRegistryForTests } from "../src/state.ts";
import { factoryClaim, factoryClose, factoryDiscover, factoryPlan } from "../src/tools.ts";
import { spawnExec, tempDir } from "./helpers.ts";

const hasBd = Bun.which("bd") !== null;
const T = 60_000;

describe.skipIf(!hasBd)("real bd: a checked-in .beads/ whose database is missing", () => {
	test(
		"detect runs bd bootstrap and comes up ready",
		async () => {
			const dir = tempDir("osf-boot-");
			try {
				const env = { BEADS_DIR: path.join(dir, ".beads"), BEADS_ACTOR: "factory-test", BD_NON_INTERACTIVE: "1" };
				expect((await new BdAdapter(spawnExec(env), dir, { env, timeoutMs: 20_000, tracker: "bd" }).init({ stealth: true })).ok).toBe(true);
				// What a fresh clone has: the tracked .beads/ files, not the gitignored database.
				fs.rmSync(path.join(dir, ".beads", "embeddeddolt"), { recursive: true, force: true });
				const bd = new BdAdapter(spawnExec(env), dir, { env, timeoutMs: 20_000, tracker: "bd" });
				expect(await bd.detect()).toBe("ready");
				expect(bd.takeRepair()).toStartWith("the Beads database was missing, so factory ran bd bootstrap");
			} finally {
				fs.rmSync(dir, { recursive: true, force: true });
			}
		},
		T,
	);
});

describe.skipIf(!hasBd)("real bd", () => {
	let dir: string;
	let env: Record<string, string>;
	let bd: BdAdapter;

	beforeAll(async () => {
		dir = tempDir("osf-int-");
		env = { BEADS_DIR: path.join(dir, ".beads"), BEADS_ACTOR: "factory-test", BD_NON_INTERACTIVE: "1" };
		bd = new BdAdapter(spawnExec(env), dir, { env, timeoutMs: 20_000, tracker: "bd" });
		expect(await bd.detect()).toBe("no-database");
		expect((await bd.init({ stealth: true })).ok).toBe(true);
		expect(await bd.detect()).toBe("ready");
	}, T);
	afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

	test("create, ready, claim, close, dependency release", async () => {
		const a = await bd.create({ title: "First", type: "task", priority: 0 });
		const b = await bd.create({ title: "Second", priority: 1 });
		if (!a.ok || !b.ok) throw new Error("create failed");
		expect((await bd.addDep(b.data.id, a.data.id)).ok).toBe(true);

		let snap = await bd.refresh();
		expect(snap.stale).toBe(false);
		expect(snap.ready.map(x => x.id)).toEqual([a.data.id]);
		expect(snap.blockedCount).toBe(1);

		const claimed = await bd.claim();
		expect(claimed).toMatchObject({ ok: true, data: { id: a.data.id, status: "in_progress" } });
		snap = await bd.refresh();
		expect(snap.inProgress.map(x => x.id)).toEqual([a.data.id]);
		expect(snap.ready).toEqual([]);

		const other = new BdAdapter(spawnExec({ ...env, BEADS_ACTOR: "someone-else" }), dir, { env, timeoutMs: 20_000, tracker: "bd" });
		const stolen = await other.claim(a.data.id);
		expect(stolen.ok).toBe(false);
		if (!stolen.ok) expect(stolen.reason).toContain("already claimed");

		expect(await bd.close(a.data.id, "done")).toMatchObject({ ok: true, data: { status: "closed" } });
		snap = await bd.refresh();
		expect(snap.ready.map(x => x.id)).toEqual([b.data.id]);
		expect(snap.blockedCount).toBe(0);
		expect(snap.inProgress).toEqual([]);
	}, T);

	test("factory tools and bash reconciliation against real output", async () => {
		resetRegistryForTests();
		const factory = new Factory({ agentDir: path.join(dir, "agent"), cwd: dir, exec: spawnExec(env), bd: { env, timeoutMs: 20_000, tracker: "bd" } });
		expect(await factory.bd.detect()).toBe("ready");

		const claim = await factoryClaim(factory);
		expect(claim.isError).toBeUndefined();
		const held = factory.claimedIds[0]!;

		const found = await factoryDiscover(factory, { title: "Follow-up", type: "bug", priority: 1 });
		expect(found.isError).toBeUndefined();
		const show = await factory.bd.run(["show", (found.details.bead as { id: string }).id]);
		expect(JSON.stringify(show)).toContain("discovered-from");

		const plan = await factoryPlan(factory, { title: "Epic", children: [{ title: "Step A" }, { title: "Step B", dependsOn: [0] }] });
		expect(plan.details.problems).toEqual([]);
		const kids = plan.details.children as { id: string }[];
		expect(kids[0]!.id).toContain(".");

		const closed = await factoryClose(factory, { reason: "finished" });
		expect(closed.content[0]?.text).toContain(`Closed ${held}`);
		expect(factory.claimedIds).toEqual([]);

		// Raw CLI output, as a bash tool_result would carry it.
		const raw = await spawnExec(env)("bd", ["ready", "--claim", "--json"], { cwd: dir });
		const delta = reconcileBdCommand("bd ready --claim --json", raw.stdout, raw.code !== 0);
		expect(delta.add).toHaveLength(1);
		factory.applyDelta(delta);
		await factory.refresh();
		expect(factory.claimedIds).toEqual(delta.add);

		// Release the claim the way stopText tells the agent to.
		const release = await spawnExec(env)("bd", ["update", delta.add[0]!, "--status", "open", "--assignee", "", "--json"], { cwd: dir });
		expect(release.code).toBe(0);
		const released = reconcileBdCommand(`bd update ${delta.add[0]} --status open --assignee ""`, release.stdout, false);
		expect(released.remove).toEqual(delta.add);
		factory.applyDelta(released);
		expect(factory.claimedIds).toEqual([]);
		await factory.refresh();
		expect(factory.claimedIds).toEqual([]);
		expect(factory.bd.snapshot.inProgress).toEqual([]);
	}, T);
});
