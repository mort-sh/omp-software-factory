import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { registerCommand } from "../src/command.ts";
import { registerHooks } from "../src/hooks.ts";
import type { WidgetMount } from "../src/render.tsx";
import { CONTEXT_MESSAGE, Factory, resetRegistryForTests, STATE_ENTRY } from "../src/state.ts";
import type { WidgetView } from "../src/ui.ts";
import { factoryClaim, factoryClose, factoryDiscover, factoryPlan, factoryStatus } from "../src/tools.ts";
import { bead, FAKE_BD, spawnExec, tempDir, writeJson } from "./helpers.ts";

type Handler = (event: any, ctx: any) => any;

interface Host {
	factory: Factory;
	handlers: Map<string, Handler>;
	ctx: any;
	entries: any[];
	status: Map<string, string | undefined>;
	/** Every `setWidget` call, in order. */
	widgets: { content: unknown; placement?: string }[];
	/** Views the TUI widget was fed. */
	views: WidgetView[];
	notes: string[];
	env: Record<string, string>;
	fire: (name: string, event?: Record<string, unknown>, ctx?: any) => Promise<any>;
}

let dir: string;
beforeEach(() => {
	resetRegistryForTests();
	dir = tempDir("osf-hooks-");
	fs.mkdirSync(path.join(dir, ".beads"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function host(
	options: { level?: string; widget?: boolean; mode?: string; kind?: "main" | "sub"; bin?: string; sessionId?: string; timeoutMs?: number } = {},
): Host {
	if (options.level || options.widget !== undefined) {
		fs.mkdirSync(path.join(dir, ".omp"), { recursive: true });
		fs.writeFileSync(path.join(dir, ".omp", "software-factory.json"), JSON.stringify({ level: options.level, widget: options.widget }));
	}
	const env: Record<string, string> = { FAKE_BD_DIR: dir, FAKE_BD_MODE: "ok" };
	const entries: any[] = [];
	const handlers = new Map<string, Handler>();
	const status = new Map<string, string | undefined>();
	const widgets: Host["widgets"] = [];
	const views: WidgetView[] = [];
	const widget: WidgetMount = { factory: () => "widget", update: view => views.push(view) };
	const notes: string[] = [];
	const factory = new Factory({
		agentDir: path.join(dir, "agent"),
		cwd: dir,
		exec: (c, a, o) => spawnExec(env)(c, a, o),
		appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
		bd: { bin: options.bin ?? FAKE_BD, env: {}, timeoutMs: options.timeoutMs ?? 3000 },
		widget,
	});
	const pi: any = {
		on: (name: string, handler: Handler) => handlers.set(name, handler),
		logger: { warn: () => undefined },
		getShortcutConflict: () => undefined,
	};
	registerHooks(pi, factory);
	const ctx = {
		cwd: dir,
		hasUI: true,
		mode: options.mode ?? "tui",
		agent: { kind: options.kind ?? "main", id: "Main", name: "main", depth: 0 },
		sessionManager: { getSessionId: () => options.sessionId ?? "s1", getBranch: () => entries },
		ui: {
			notify: (m: string) => notes.push(m),
			setStatus: (k: string, v: string | undefined) => status.set(k, v),
			setWidget: (_key: string, content: unknown, opts?: { placement?: string }) => widgets.push({ content, placement: opts?.placement }),
			// A preset without glyphs: status text reads as plain words.
			theme: { symbols: { symbol: () => "" } },
		},
		setInterval: () => 0,
	};
	const fire = async (name: string, event: Record<string, unknown> = {}, c: any = ctx) => handlers.get(name)?.({ type: name, ...event }, c);
	return { factory, handlers, ctx, entries, status, widgets, views, notes, env, fire };
}

const edit = (h: Host, p = "src/a.ts") => h.fire("tool_call", { toolName: "write", toolCallId: "t", input: { path: p } });
const bash = (h: Host, command: string, text = "", isError = false) =>
	h.fire("tool_result", { toolName: "bash", toolCallId: "t", input: { command }, content: [{ type: "text", text }], isError });
const settle = () => new Promise(r => setTimeout(r, 150));

describe("session start + injection", () => {
	test("fresh session injects protocol and ready queue once, then only on change", async () => {
		writeJson(dir, "ready.json", [bead("fk-1"), bead("fk-2")]);
		const h = host();
		await h.fire("session_start");
		expect(h.status.get("software-factory")).toBe("factory: nudge · 2 ready");
		const first = await h.fire("before_agent_start", { reason: "prompt" });
		expect(first.message.customType).toBe(CONTEXT_MESSAGE);
		expect(first.message.display).toBe(false);
		expect(first.message.content).toContain("Pull work from `bd ready`");
		expect(first.message.content).toContain("fk-1 [P1] Title fk-1");
		expect(first.systemPrompt).toBeUndefined();
		expect(await h.fire("before_agent_start", { reason: "prompt" })).toBeUndefined();
		h.factory.applyDelta({ add: ["fk-1"], remove: [] });
		const third = await h.fire("before_agent_start", { reason: "prompt" });
		expect(third.message.content).not.toContain("Pull work from");
		expect(third.message.content).toContain("Claimed by this session:\n  fk-1");
	});
	test("revive returns early; level off injects nothing", async () => {
		const h = host();
		await h.fire("session_start");
		expect(await h.fire("before_agent_start", { reason: "revive" })).toBeUndefined();
		h.factory.setLevel("project", "off");
		expect(await h.fire("before_agent_start", { reason: "prompt" })).toBeUndefined();
		expect(h.status.get("software-factory")).toBe("factory: off");
	});
	test("level change re-injects the protocol", async () => {
		const h = host();
		await h.fire("session_start");
		await h.fire("before_agent_start", { reason: "prompt" });
		h.factory.setLevel("project", "strict");
		expect((await h.fire("before_agent_start", { reason: "prompt" })).message.content).toContain("[software-factory: strict]");
	});
	test("no database: one line, once; no binary: one notice, nothing injected", async () => {
		fs.rmSync(path.join(dir, ".beads"), { recursive: true });
		const h = host({ level: "strict" });
		await h.fire("session_start");
		expect(h.status.get("software-factory")).toBe("factory: bd not initialized");
		expect((await h.fire("before_agent_start", { reason: "prompt" })).message.content).toContain("/factory init");
		expect(await h.fire("before_agent_start", { reason: "prompt" })).toBeUndefined();
		expect(await edit(h)).toBeUndefined();

		const missing = host({ level: "strict", bin: path.join(dir, "no-such-bd") });
		await missing.fire("session_start");
		await missing.fire("session_start");
		expect(missing.notes.filter(n => n.includes("not found"))).toHaveLength(1);
		expect(await missing.fire("before_agent_start", { reason: "prompt" })).toBeUndefined();
		expect(await edit(missing)).toBeUndefined();
	});
});

describe("gate + claim tracking", () => {
	test("strict: blocked, claim via bash unblocks, close re-blocks", async () => {
		writeJson(dir, "ready.json", [bead("fk-1")]);
		const h = host({ level: "strict" });
		await h.fire("session_start");
		const blocked = await edit(h);
		expect(blocked.block).toBe(true);
		expect(blocked.reason).toContain("bd update fk-1 --claim");
		expect(await edit(h, "docs/notes.md")).toBeUndefined();

		writeJson(dir, "in_progress.json", [bead("fk-1", { status: "in_progress" })]);
		writeJson(dir, "ready.json", []);
		await bash(h, "bd update fk-1 --claim --json", "[]");
		expect(await edit(h)).toBeUndefined();
		expect(h.entries.at(-1)).toEqual({ type: "custom", customType: STATE_ENTRY, data: { claimed: ["fk-1"] } });
		await settle();
		expect(h.status.get("software-factory")).toBe("factory: strict · fk-1 · 0 ready");

		writeJson(dir, "in_progress.json", []);
		await bash(h, "bd close fk-1 --reason done", "[]");
		expect((await edit(h)).block).toBe(true);
	});
	test("nudge: edit succeeds with one reminder per turn", async () => {
		const h = host({ level: "nudge" });
		await h.fire("session_start");
		expect((await edit(h)).additionalContext).toContain("No bead claimed");
		expect((await edit(h))?.block).toBeUndefined();
		expect(await edit(h)).toBeUndefined();
		await h.fire("turn_start");
		expect((await edit(h)).additionalContext).toContain("No bead claimed");
	});
	test("resume and branch restore claims from entries", async () => {
		writeJson(dir, "in_progress.json", [bead("fk-1", { status: "in_progress" })]);
		const h = host({ level: "strict" });
		h.entries.push({ type: "custom", customType: STATE_ENTRY, data: { claimed: ["fk-1"] } });
		await h.fire("session_start");
		expect(h.factory.claimedIds).toEqual(["fk-1"]);
		expect(await edit(h)).toBeUndefined();
		h.entries.length = 0; // branch to a point before the claim
		await h.fire("session_branch");
		expect(h.factory.claimedIds).toEqual([]);
		expect((await edit(h)).block).toBe(true);
	});
	test("a restored claim that bd no longer shows in progress is pruned", async () => {
		const h = host({ level: "strict" });
		h.entries.push({ type: "custom", customType: STATE_ENTRY, data: { claimed: ["fk-gone"] } });
		await h.fire("session_start");
		expect(h.factory.claimedIds).toEqual([]);
	});
	test("failed bd claim does not unblock", async () => {
		const h = host({ level: "strict" });
		await h.fire("session_start");
		await bash(h, "bd update fk-1 --claim", "Error updating fk-1: issue already claimed by other", true);
		expect((await edit(h)).block).toBe(true);
	});
	test("subagent passes when its parent holds a claim, or after claiming itself", async () => {
		writeJson(dir, "in_progress.json", [bead("fk-1", { status: "in_progress" }), bead("fk-2", { status: "in_progress" })]);
		const main = host({ level: "strict" });
		await main.fire("session_start");
		const child = host({ kind: "sub", sessionId: "c1" });
		await child.fire("session_start");
		expect((await edit(child)).block).toBe(true);
		await bash(main, "bd update fk-1 --claim", "[]");
		expect(await edit(child)).toBeUndefined();
		await bash(main, "bd close fk-1 -r x", "[]");
		expect((await edit(child)).block).toBe(true);
		await bash(child, "bd update fk-2 --claim", "[]");
		expect(await edit(child)).toBeUndefined();
		expect((await child.fire("before_agent_start", { reason: "prompt" })).message.content).toContain("You are a subagent");
	});
});

describe("failure drills", () => {
	for (const mode of ["garbage", "fail", "hang"]) {
		test(`bd ${mode} mid-session: nothing is blocked and nothing throws`, async () => {
			writeJson(dir, "ready.json", [bead("fk-1")]);
			const h = host({ level: "strict", timeoutMs: 300 });
			await h.fire("session_start");
			expect((await edit(h)).block).toBe(true);
			h.env.FAKE_BD_MODE = mode;
			await h.factory.refresh();
			expect(h.factory.bd.health).toBe("error");
			expect(await edit(h)).toBeUndefined();
			expect(await h.fire("before_agent_start", { reason: "prompt" })).toBeUndefined();
			expect(await h.fire("session_stop", {})).toBeUndefined();
			expect(await h.fire("session.compacting", { sessionId: "s1", messages: [] })).toBeUndefined();
			expect(h.status.get("software-factory")).toBe("factory: bd error");
			expect((await factoryClaim(h.factory, "fk-1")).isError).toBe(true);
			h.env.FAKE_BD_MODE = "ok";
			await h.factory.refresh();
			expect((await edit(h)).block).toBe(true);
		});
	}
	test("bd disappearing at session start degrades with a single notice", async () => {
		const h = host({ level: "strict" });
		h.env.FAKE_BD_MODE = "fail";
		await h.fire("session_start");
		await h.fire("session_switch");
		expect(h.notes.filter(n => n.includes("not responding"))).toHaveLength(1);
		expect(await edit(h)).toBeUndefined();
	});
	test("tool_call survives hostile events and a broken ctx", async () => {
		const h = host({ level: "strict" });
		await h.fire("session_start");
		const call = h.handlers.get("tool_call")!;
		expect(() => call({ type: "tool_call", toolName: "write", input: null }, h.ctx)).not.toThrow();
		expect(() => call({ type: "tool_call" }, null)).not.toThrow();
		expect(() => call(null, undefined)).not.toThrow();
		expect(call({ type: "tool_call", toolName: "write", input: null }, h.ctx)).toBeUndefined(); // errors fail open
		expect(call(null, undefined)).toBeUndefined();
		const result = h.handlers.get("tool_result")!;
		expect(() => result(null, null)).not.toThrow();
		expect(() => result({ toolName: "bash", input: { command: "bd close" }, content: null }, null)).not.toThrow();
	});
	test("tool_call is synchronous (returns a value, not a promise)", async () => {
		const h = host({ level: "strict" });
		await h.fire("session_start");
		const out = h.handlers.get("tool_call")!({ type: "tool_call", toolName: "write", input: { path: "a.ts" } }, h.ctx);
		expect(out instanceof Promise).toBe(false);
	});
});

describe("stop gate, compaction, subagent spawn", () => {
	test("stop gate asks to close held beads, at most twice per prompt, and not when disabled", async () => {
		writeJson(dir, "in_progress.json", [bead("fk-1", { status: "in_progress" })]);
		const h = host();
		await h.fire("session_start");
		expect(await h.fire("session_stop", {})).toBeUndefined();
		h.factory.applyDelta({ add: ["fk-1"], remove: [] });
		const out = await h.fire("session_stop", {});
		expect(out.continue).toBe(true);
		expect(out.decision).toBeUndefined();
		expect(out.additionalContext).toContain("You still hold fk-1");
		expect((await h.fire("session_stop", {})).continue).toBe(true);
		expect(await h.fire("session_stop", {})).toBeUndefined();
		await h.fire("before_agent_start", { reason: "prompt" });
		expect((await h.fire("session_stop", {})).continue).toBe(true);
		h.factory.setLevel("project", "off");
		expect(await h.fire("session_stop", {})).toBeUndefined();
	});
	test("stop gate lets go once the bead is closed elsewhere", async () => {
		const h = host();
		await h.fire("session_start");
		h.factory.claimed.set("fk-1", 0);
		expect(await h.fire("session_stop", {})).toBeUndefined();
	});
	test("compaction carries bead state and forces re-injection", async () => {
		writeJson(dir, "ready.json", [bead("fk-2")]);
		writeJson(dir, "in_progress.json", [bead("fk-1", { status: "in_progress" })]);
		const h = host();
		await h.fire("session_start");
		h.factory.applyDelta({ add: ["fk-1"], remove: [] });
		await h.fire("before_agent_start", { reason: "prompt" });
		const out = await h.fire("session.compacting", { sessionId: "s1", messages: [] });
		expect(out.context[0]).toContain("fk-1 [P1] Title fk-1");
		expect(out.context[0]).toContain("fk-2");
		expect(Object.values(out.preserveData)).toEqual([["fk-1"]]);
		await h.fire("session_compact", {});
		const again = await h.fire("before_agent_start", { reason: "prompt" });
		expect(again.message.content).toContain("Pull work from `bd ready`");
		expect(again.message.content).toContain("fk-1");
	});
	test("subagent spawn gets a note only when active", async () => {
		const h = host({ level: "strict" });
		await h.fire("session_start");
		expect(await h.fire("before_subagent_spawn", { agent: "task" })).toEqual({ note: "factory: strict" });
		h.factory.setLevel("project", "off");
		expect(await h.fire("before_subagent_spawn", { agent: "task" })).toBeUndefined();
	});
});

describe("tools", () => {
	test("status, claim top, close with claimNext, discover, plan", async () => {
		writeJson(dir, "ready.json", [bead("fk-1")]);
		writeJson(dir, "claim.json", [bead("fk-1", { status: "in_progress" })]);
		const log = path.join(dir, "log");
		const h = host({ level: "strict" });
		h.env.FAKE_BD_LOG = log;
		await h.fire("session_start");
		expect((await factoryStatus(h.factory)).content[0]?.text).toContain("fk-1");

		const claimed = await factoryClaim(h.factory);
		expect(claimed.isError).toBeUndefined();
		expect(h.factory.claimedIds).toEqual(["fk-1"]);
		expect(await edit(h)).toBeUndefined();

		const found = await factoryDiscover(h.factory, { title: "Found bug", type: "bug" });
		expect(found.content[0]?.text).toContain("discovered from fk-1");

		writeJson(dir, "claim.json", [bead("fk-2", { status: "in_progress" })]);
		const closed = await factoryClose(h.factory, { reason: "done", claimNext: true });
		expect(closed.content[0]?.text).toContain("Closed fk-1. Claimed next: fk-2");
		expect(h.factory.claimedIds).toEqual(["fk-2"]);

		const plan = await factoryPlan(h.factory, { title: "Epic", children: [{ title: "A" }, { title: "B", dependsOn: [0] }, { title: "C", dependsOn: [9] }] });
		expect(plan.isError).toBeUndefined();
		expect((plan.details.problems as string[])).toHaveLength(1);
		await settle();
		const calls = fs.readFileSync(log, "utf8");
		expect(calls).toContain("create Found bug -t bug --deps discovered-from:fk-1 --json");
		expect(calls).toContain("create Epic -t epic --json");
		expect(calls).toMatch(/create A --parent fk-new\d+ --json/);
		expect(calls).toMatch(/dep add fk-new\d+ fk-new\d+ --json/);
	});
	test("close without id and without a claim explains itself; several claims need an id", async () => {
		const h = host();
		await h.fire("session_start");
		expect((await factoryClose(h.factory, { reason: "x" })).isError).toBe(true);
		h.factory.applyDelta({ add: ["a-1", "a-2"], remove: [] });
		expect((await factoryClose(h.factory, { reason: "x" })).content[0]?.text).toContain("pass the id");
	});
	test("tools degrade without a database", async () => {
		fs.rmSync(path.join(dir, ".beads"), { recursive: true });
		const h = host();
		await h.fire("session_start");
		for (const out of [await factoryStatus(h.factory), await factoryClaim(h.factory), await factoryDiscover(h.factory, { title: "x" })]) {
			expect(out.isError).toBe(true);
			expect(out.content[0]?.text).toContain("/factory init");
		}
	});
});

describe("widget lifecycle", () => {
	test("installed once, fed on change, installed again after /new or /resume", async () => {
		writeJson(dir, "ready.json", [bead("fk-1"), bead("fk-2")]);
		const h = host({ widget: true });
		await h.fire("session_start");
		expect(h.widgets).toHaveLength(1);
		expect(typeof h.widgets[0]?.content).toBe("function");
		expect(h.widgets[0]?.placement).toBe("belowEditor");
		expect(h.views.at(-1)?.ready.map(b => b.id)).toEqual(["fk-1", "fk-2"]);

		h.factory.applyDelta({ add: ["fk-1"], remove: [] });
		expect(h.widgets).toHaveLength(1);
		expect(h.views.at(-1)?.claimed.map(c => c.id)).toEqual(["fk-1"]);

		// The host drops every widget on /new and /resume, then fires session_switch.
		await h.fire("session_switch", { reason: "new" });
		expect(h.widgets).toHaveLength(2);
		expect(typeof h.widgets[1]?.content).toBe("function");
		// Branch and tree navigation keep widgets.
		await h.fire("session_branch");
		expect(h.widgets).toHaveLength(2);
	});
	test("removed when the level goes off, installed again when it comes back", async () => {
		writeJson(dir, "ready.json", [bead("fk-1")]);
		const h = host({ widget: true });
		await h.fire("session_start");
		h.factory.setLevel("project", "off");
		expect(h.widgets.at(-1)?.content).toBeUndefined();
		h.factory.setLevel("project", "nudge");
		expect(typeof h.widgets.at(-1)?.content).toBe("function");
		expect(h.widgets).toHaveLength(3);
	});
	test("RPC gets plain lines", async () => {
		writeJson(dir, "ready.json", [bead("fk-1")]);
		const rpc = host({ widget: true, mode: "rpc" });
		await rpc.fire("session_start");
		expect(rpc.widgets.at(-1)?.content).toEqual(["software factory · nudge · 1 ready", "fk-1 P1 Title fk-1"]);
		expect(rpc.views).toHaveLength(0);
	});
	test("off by default: no widget without the config key", async () => {
		writeJson(dir, "ready.json", [bead("fk-1")]);
		const h = host();
		await h.fire("session_start");
		expect(h.widgets).toHaveLength(0);
	});
});

describe("/factory status", () => {
	const run = async (mode: string) => {
		writeJson(dir, "ready.json", [bead("fk-1")]);
		const h = host({ mode });
		await h.fire("session_start");
		let handler: ((args: string, ctx: any) => Promise<void>) | undefined;
		registerCommand({ registerCommand: (_name: string, cmd: any) => (handler = cmd.handler) } as any, h.factory);
		const overlays: unknown[] = [];
		await handler?.("status", { ...h.ctx, ui: { ...h.ctx.ui, custom: async (_f: unknown, options: unknown) => overlays.push(options) } });
		return { h, overlays };
	};
	test("the interactive TUI opens the status card as an overlay", async () => {
		const { h, overlays } = await run("tui");
		expect(overlays).toEqual([{ overlay: true }]);
		expect(h.notes).toHaveLength(0);
	});
	test("RPC clients get the report as text", async () => {
		const { h, overlays } = await run("rpc");
		expect(overlays).toHaveLength(0);
		expect(h.notes.at(-1)).toContain("effective level: nudge");
		expect(h.notes.at(-1)).toContain("ready: 1");
	});
});
