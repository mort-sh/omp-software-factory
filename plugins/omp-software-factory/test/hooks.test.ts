import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import type { ExecLike } from "../src/bd.ts";
import { registerCommand, toggleReadyList } from "../src/command.ts";
import { globalConfigPath } from "../src/config.ts";
import { registerHooks } from "../src/hooks.ts";
import type { WidgetMount } from "../src/render.tsx";
import { CONTEXT_MESSAGE, Factory, type FactoryOptions, resetRegistryForTests, STATE_ENTRY } from "../src/state.ts";
import { installOffer, type WidgetView } from "../src/ui.ts";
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
	/** Send `data` to the `pi.events` listeners of `channel`. */
	emit: (channel: string, data: unknown) => void;
}

let dir: string;
beforeEach(() => {
	resetRegistryForTests();
	dir = tempDir("osf-hooks-");
	fs.mkdirSync(path.join(dir, ".beads"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function host(
	options: {
		level?: string;
		widget?: boolean;
		debug?: boolean;
		mode?: string;
		kind?: "main" | "sub";
		bin?: string;
		sessionId?: string;
		timeoutMs?: number;
		exec?: ExecLike;
		shortcutConflict?: FactoryOptions["shortcutConflict"];
		/** Leave the level unset in every layer, so it is off by default; otherwise the global layer turns the factory on. */
		levelUnset?: boolean;
	} = {},
): Host {
	if (!options.levelUnset) {
		fs.mkdirSync(path.join(dir, "agent"), { recursive: true });
		fs.writeFileSync(globalConfigPath(path.join(dir, "agent")), JSON.stringify({ level: "nudge" }));
	}
	if (options.level || options.widget !== undefined || options.debug !== undefined) {
		fs.mkdirSync(path.join(dir, ".omp"), { recursive: true });
		fs.writeFileSync(path.join(dir, ".omp", "software-factory.json"), JSON.stringify({ level: options.level, widget: options.widget, debug: options.debug }));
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
		exec: options.exec ?? ((c, a, o) => spawnExec(env)(c, a, o)),
		appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
		bd: { bin: options.bin ?? (options.exec ? "bd" : FAKE_BD), env: {}, tracker: "bd", timeoutMs: options.timeoutMs ?? 3000 },
		widget,
		...(options.shortcutConflict ? { shortcutConflict: options.shortcutConflict } : {}),
	});
	const listeners = new Map<string, (data: unknown) => void>();
	const pi: any = {
		on: (name: string, handler: Handler) => handlers.set(name, handler),
		events: { on: (channel: string, listener: (data: unknown) => void) => listeners.set(channel, listener) },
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
	const emit = (channel: string, data: unknown) => listeners.get(channel)?.(data);
	return { factory, handlers, ctx, entries, status, widgets, views, notes, env, fire, emit };
}

const edit = (h: Host, p = "src/a.ts") => h.fire("tool_call", { toolName: "write", toolCallId: "t", input: { path: p } });
const bash = (h: Host, command: string, text = "", isError = false) =>
	h.fire("tool_result", { toolName: "bash", toolCallId: "t", input: { command }, content: [{ type: "text", text }], isError });
const settle = () => new Promise(r => setTimeout(r, 150));

describe("ready list fold", () => {
	test("the widget gets the ready limit and expand key from config; the expand key unfolds and folds the list", async () => {
		writeJson(dir, "ready.json", [bead("fk-1"), bead("fk-2")]);
		fs.mkdirSync(path.join(dir, ".omp"), { recursive: true });
		fs.writeFileSync(path.join(dir, ".omp", "software-factory.json"), JSON.stringify({ widgetReadyLimit: 1, expandShortcut: "alt+shift+x" }));
		const h = host();
		await h.fire("session_start");
		expect(h.views.at(-1)).toMatchObject({ readyLimit: 1, expanded: false, expandKey: "alt+shift+x" });
		toggleReadyList(h.ctx as any, h.factory);
		expect(h.views.at(-1)?.expanded).toBe(true);
		toggleReadyList(h.ctx as any, h.factory);
		expect(h.views.at(-1)?.expanded).toBe(false);
	});
	test("with no expand key the view names none", async () => {
		writeJson(dir, "ready.json", [bead("fk-1")]);
		fs.mkdirSync(path.join(dir, ".omp"), { recursive: true });
		fs.writeFileSync(path.join(dir, ".omp", "software-factory.json"), JSON.stringify({ expandShortcut: "" }));
		const h = host();
		await h.fire("session_start");
		expect(h.views.at(-1)?.expandKey).toBeUndefined();
	});
});

describe("session start + injection", () => {
	test("fresh session injects protocol and ready queue once, then only on change", async () => {
		writeJson(dir, "ready.json", [bead("fk-1"), bead("fk-2")]);
		const h = host();
		await h.fire("session_start");
		// In the TUI the widget carries level and queue; the status row under the prompt is for problems.
		expect(h.status.get("software-factory")).toBeUndefined();
		expect(h.views.at(-1)?.ready.map(b => b.id)).toEqual(["fk-1", "fk-2"]);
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
		expect(h.status.get("software-factory")).toBeUndefined();
	});
	test("level change re-injects the protocol", async () => {
		const h = host();
		await h.fire("session_start");
		await h.fire("before_agent_start", { reason: "prompt" });
		h.factory.setLevel("project", "strict");
		expect((await h.fire("before_agent_start", { reason: "prompt" })).message.content).toContain("[software-factory: strict]");
	});
	test("no bd and no database are one state: nothing drawn until /factory, no notice, one agent note, no enforcement", async () => {
		fs.rmSync(path.join(dir, ".beads"), { recursive: true });
		for (const bin of [undefined, path.join(dir, "no-such-bd")]) {
			resetRegistryForTests();
			const h = host({ level: "strict", bin });
			await h.fire("session_start");
			await h.fire("session_start");
			expect(h.status.get("software-factory")).toBeUndefined();
			h.factory.summoned = true;
			h.factory.updateUi();
			expect(h.status.get("software-factory")).toBe("run /factory setup for beads software-factory");
			expect(h.notes).toEqual([]);
			expect(h.widgets.every(w => w.content === undefined)).toBe(true);
			expect(h.views).toEqual([]);
			expect((await h.fire("before_agent_start", { reason: "prompt" })).message.content).toContain("`/factory setup`");
			expect(await h.fire("before_agent_start", { reason: "prompt" })).toBeUndefined();
			expect(await edit(h)).toBeUndefined();
			expect(await h.fire("session_stop", {})).toBeUndefined();
		}
	});
	test("level off draws nothing, not even a setup hint", async () => {
		fs.rmSync(path.join(dir, ".beads"), { recursive: true });
		const off = host({ level: "off" });
		await off.fire("session_start");
		expect(off.notes).toEqual([]);
		expect(off.status.get("software-factory")).toBeUndefined();
		off.factory.summoned = true;
		off.factory.updateUi();
		expect(off.status.get("software-factory")).toBeUndefined();
		expect(off.widgets.every(w => w.content === undefined)).toBe(true);
	});
	test("a workspace with .beads/ draws the status line without /factory, even before bd is installed", async () => {
		const h = host({ level: "nudge", bin: path.join(dir, "no-such-bd") });
		await h.fire("session_start");
		expect(h.factory.usesBeads).toBe(true);
		expect(h.factory.summoned).toBe(false);
		expect(h.status.get("software-factory")).toBe("run /factory setup for beads software-factory");
	});
	test("leaving a Beads workspace takes the status line and widget down", async () => {
		writeJson(dir, "ready.json", [bead("fk-1")]);
		const h = host({ mode: "rpc" });
		await h.fire("session_start");
		expect(h.status.get("software-factory")).toBeDefined();
		fs.rmSync(path.join(dir, ".beads"), { recursive: true });
		await h.factory.redetect();
		expect(h.status.get("software-factory")).toBeUndefined();
		expect(h.widgets.at(-1)?.content).toBeUndefined();
	});
});

describe("status line", () => {
	test("healthy: hidden in the TUI while the widget shows, kept elsewhere and when the widget is off", async () => {
		writeJson(dir, "ready.json", [bead("fk-1")]);
		const rpc = host({ mode: "rpc" });
		await rpc.fire("session_start");
		expect(rpc.status.get("software-factory")).toBe("factory: nudge · 1 ready");
		fs.rmSync(path.join(dir, ".omp"), { recursive: true, force: true });
		const plain = host({ widget: false });
		await plain.fire("session_start");
		expect(plain.status.get("software-factory")).toBe("factory: nudge · 1 ready");
	});
	test("strict without a claim keeps its warning in the TUI", async () => {
		const h = host({ level: "strict" });
		await h.fire("session_start");
		expect(h.status.get("software-factory")).toBe("factory: strict · no claim · 0 ready");
	});
	test("the widget ends up last below the prompt after a widget that never announces itself", async () => {
		const h = host();
		// The host's belowEditor stack: a new key goes to the end, a replaced key keeps its place.
		let order: string[] = [];
		const setWidget = (key: string, content: unknown) => {
			if (content === undefined) order = order.filter(k => k !== key);
			else if (!order.includes(key)) order.push(key);
		};
		const timers: (() => void)[] = [];
		const ctx = { ...h.ctx, setTimeout: (fn: () => void) => timers.push(fn), ui: { ...h.ctx.ui, setWidget } };
		await h.fire("session_start", {}, ctx);
		// Another extension's session_start draws its status line as a widget after ours.
		setWidget("starship:statusline", ["pills"]);
		expect(order).toEqual(["software-factory", "starship:statusline"]);
		for (const run of timers) run();
		expect(order).toEqual(["starship:statusline", "software-factory"]);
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
		expect(h.status.get("software-factory")).toBeUndefined();
		expect(h.views.at(-1)?.claimed.map(c => c.id)).toEqual(["fk-1"]);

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
	test("bd failing at session start shows only in the status line unless debug is on", async () => {
		const h = host({ level: "strict" });
		h.env.FAKE_BD_MODE = "fail";
		await h.fire("session_start");
		await h.fire("session_switch");
		expect(h.notes).toEqual([]);
		expect(h.status.get("software-factory")).toBe("factory: bd error");
		expect(await edit(h)).toBeUndefined();
	});
	test("with debug on, bd failing at session start pops up a single notice", async () => {
		const h = host({ level: "strict", debug: true });
		h.env.FAKE_BD_MODE = "fail";
		await h.fire("session_start");
		await h.fire("session_switch");
		expect(h.notes.filter(n => n.includes("not responding"))).toHaveLength(1);
	});
	test("a fresh clone's missing database is bootstrapped at session start instead of pausing enforcement", async () => {
		const h = host({ level: "strict" });
		h.env.FAKE_BD_MODE = "nodb";
		await h.fire("session_start");
		expect(h.factory.bd.health).toBe("ready");
		expect(h.notes.some(n => n.includes("not responding"))).toBe(false);
		expect(h.notes.filter(n => n.startsWith("factory: the Beads database was missing, so factory ran bd bootstrap"))).toHaveLength(1);
		expect((await edit(h)).block).toBe(true);
		await h.fire("session_switch");
		expect(h.notes.filter(n => n.includes("bd bootstrap"))).toHaveLength(1);
	});
	test("a beads-enabled project on a machine without bd gets one offer of /factory setup; nothing installs on its own", async () => {
		const calls: string[] = [];
		const h = host({
			level: "strict",
			exec: async (command, args) => {
				calls.push([command, ...args].join(" "));
				if (command === "brew") return { stdout: "", stderr: "", code: 0 };
				throw new Error("ENOENT");
			},
		});
		await h.fire("session_start");
		expect(h.notes).toContain(installOffer("bd"));
		await settle();
		expect(calls.some(call => call.includes("install"))).toBe(false);
		expect(h.factory.bd.health).toBe("no-binary");
		await h.fire("session_switch");
		expect(h.notes.filter(n => n === installOffer("bd"))).toHaveLength(1);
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
	test("tools refuse while setup is required and tell the agent to ask for /factory setup", async () => {
		fs.rmSync(path.join(dir, ".beads"), { recursive: true });
		for (const bin of [undefined, path.join(dir, "no-such-bd")]) {
			const h = host({ bin });
			await h.fire("session_start");
			for (const out of [await factoryStatus(h.factory), await factoryClaim(h.factory), await factoryDiscover(h.factory, { title: "x" })]) {
				expect(out.isError).toBe(true);
				expect(out.content[0]?.text).toContain("Ask the user to run `/factory setup`");
			}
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
	test("set again, so it is last, when another extension adds a widget below the prompt", async () => {
		writeJson(dir, "ready.json", [bead("fk-1")]);
		const h = host({ widget: true });
		// Nothing is shown yet: nothing to move.
		h.emit("widget:placed", { key: "worktrunk-tree", placement: "belowEditor" });
		expect(h.widgets).toHaveLength(0);
		await h.fire("session_start");
		expect(h.widgets).toHaveLength(1);

		h.emit("widget:placed", { key: "worktrunk-tree", placement: "belowEditor" });
		expect(h.widgets.slice(1).map(w => typeof w.content)).toEqual(["undefined", "function"]);
		expect(h.widgets.at(-1)?.placement).toBe("belowEditor");

		// Widgets above the prompt, its own widget and junk leave it where it is.
		h.emit("widget:placed", { key: "worktrunk-tree", placement: "aboveEditor" });
		h.emit("widget:placed", { key: "software-factory", placement: "belowEditor" });
		h.emit("widget:placed", undefined);
		expect(h.widgets).toHaveLength(3);

		h.factory.setLevel("project", "off");
		h.emit("widget:placed", { key: "worktrunk-tree", placement: "belowEditor" });
		expect(h.widgets.at(-1)?.content).toBeUndefined();
		expect(h.widgets).toHaveLength(4);
	});
	test("remains last when a widget arrives while Factory is disabled", async () => {
		writeJson(dir, "ready.json", [bead("fk-1")]);
		const h = host({ widget: true });
		const mounted = new Map<string, () => unknown>();
		let disabled = false;
		h.ctx.ui.setWidget = (key: string, content: (() => unknown) | undefined) => {
			if (disabled) return;
			if (content) mounted.set(key, content);
			else mounted.delete(key);
		};
		await h.fire("session_start");
		mounted.get("software-factory")?.();

		// First reorder successfully, so the retained widget is itself a replacement.
		h.emit("widget:placed", { key: "other", placement: "belowEditor" });
		mounted.get("software-factory")?.();
		disabled = true;
		mounted.set("worktrunk-tree", () => "worktrees");
		h.emit("widget:placed", { key: "worktrunk-tree", placement: "belowEditor" });
		disabled = false;
		mounted.get("software-factory")?.();
		await Promise.resolve();

		expect([...mounted.keys()]).toEqual(["worktrunk-tree", "software-factory"]);
	});
	test("RPC gets plain lines", async () => {
		writeJson(dir, "ready.json", [bead("fk-1")]);
		const rpc = host({ widget: true, mode: "rpc" });
		await rpc.fire("session_start");
		expect(rpc.widgets.at(-1)?.content).toEqual(["software factory · nudge · 1 ready", "fk-1 P1 Title fk-1"]);
		expect(rpc.views).toHaveLength(0);
	});
	test("on by default: widget shows without the config key", async () => {
		writeJson(dir, "ready.json", [bead("fk-1")]);
		const h = host();
		await h.fire("session_start");
		expect(h.widgets.length).toBeGreaterThan(0);
	});
	test("widget false hides it", async () => {
		writeJson(dir, "ready.json", [bead("fk-1")]);
		const h = host({ widget: false });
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
		expect(h.notes.at(-1)).toContain("factory: level nudge (from global)");
		expect(h.notes.at(-1)).toContain("none claimed · 1 ready · 0 blocked");
	});
});

interface RegisteredFactoryCommand {
	handler: (args: string, ctx: unknown) => Promise<void>;
	getArgumentCompletions: (prefix: string) => { label: string }[] | null;
}

interface Posted {
	customType: string;
	content: string;
	display: boolean;
	excludeFromContext?: boolean;
	details: unknown;
}

/**
 * `/factory` registered on a host, with dialogs answered from `answers` in order (a function gets the title and
 * labels). `panels` records each panel opened (the overlay resolves at once, as if closed).
 */
function cli(h: Host, answers: unknown[] = []) {
	let command: RegisteredFactoryCommand | undefined;
	const posted: Posted[] = [];
	const pi = {
		registerCommand: (_name: string, cmd: RegisteredFactoryCommand) => (command = cmd),
		registerMessageRenderer: () => undefined,
		sendMessage: (message: Posted) => posted.push(message),
	};
	registerCommand(pi as unknown as Parameters<typeof registerCommand>[0], h.factory);
	const dialogs: { kind: string; title: string; labels?: string[] }[] = [];
	const panels: unknown[] = [];
	const next = (kind: string, title: string, labels?: string[]) => {
		dialogs.push({ kind, title, labels });
		const answer = answers.shift();
		return typeof answer === "function" ? answer(title, labels) : answer;
	};
	const ui = {
		...h.ctx.ui,
		select: async (title: string, options: { label: string }[]) => next("select", title, options.map(o => o.label)),
		confirm: async (title: string) => (next("confirm", title) as boolean | undefined) ?? false,
		input: async (title: string) => next("input", title),
		custom: async (_factory: unknown, options: unknown) => {
			panels.push(options);
		},
	};
	return {
		run: (args: string, overrides: Record<string, unknown> = {}): Promise<void> => command!.handler(args, { ...h.ctx, ui, ...overrides }),
		complete: (prefix: string): string[] => (command!.getArgumentCompletions(prefix) ?? []).map(c => c.label),
		dialogs,
		panels,
		posted,
	};
}

/** A scripted bd (and brew) through the injected exec: nothing is installed until `state` says so. */
function fakeExec(state: { installed: boolean; brew?: boolean }, calls: string[]): ExecLike {
	return async (command, args, options) => {
		calls.push([command, ...args].join(" "));
		if (command === "bd" && state.installed) {
			if (args[0] === "version") return { stdout: '{"version":"1.3.4"}', stderr: "", code: 0 };
			if (args[0] === "init") fs.mkdirSync(path.join(options?.cwd ?? dir, ".beads"), { recursive: true });
			return { stdout: args[0] === "init" ? "" : "[]", stderr: "", code: 0 };
		}
		if (command === "brew" && state.brew) {
			if (args[0] === "install") state.installed = true;
			return { stdout: "", stderr: "", code: 0 };
		}
		throw new Error(`spawn ${command} ENOENT`);
	};
}

describe("/factory debug", () => {
	test("toggles the project setting; turning it on mid-error pops up the bd problem the status line summarised", async () => {
		const h = host({ level: "strict" });
		h.env.FAKE_BD_MODE = "fail";
		await h.fire("session_start");
		expect(h.notes).toEqual([]);
		const c = cli(h);
		await c.run("debug");
		expect(h.factory.config.project.debug).toBe(true);
		expect(h.notes.filter(n => n.includes("not responding"))).toHaveLength(1);
		await c.run("debug off");
		expect(h.factory.config.project.debug).toBe(false);
		expect(h.notes.filter(n => n.includes("not responding"))).toHaveLength(1);
		await c.run("debug on --global");
		expect(h.factory.config.global.debug).toBe(true);
		// The project's explicit off still wins.
		expect(h.factory.config.effective.debug).toBe(false);
	});
});

const CANCELLED = "factory: setup cancelled; nothing was created. Run /factory setup to start again.";

describe("/factory setup", () => {
	beforeEach(() => fs.rmSync(path.join(dir, ".beads"), { recursive: true }));

	test("in the TUI it opens the setup panel; closing it early says setup was cancelled", async () => {
		const h = host({ exec: fakeExec({ installed: true }, []) });
		await h.fire("session_start");
		const c = cli(h);
		await c.run("");
		expect(c.panels).toEqual([{ overlay: true }]);
		expect(h.notes.at(-1)).toBe(CANCELLED);
		expect(fs.existsSync(path.join(dir, ".beads"))).toBe(false);
	});
	test("/factory help leaves a workspace without .beads/ undrawn", async () => {
		const h = host({ exec: fakeExec({ installed: true }, []), mode: "rpc" });
		await h.fire("session_start");
		await cli(h).run("help");
		expect(h.factory.summoned).toBe(false);
		expect(h.status.get("software-factory")).toBeUndefined();
	});
	test("dialogs (RPC): no bd -> check again -> bd init -> preset; the status line updates at once", async () => {
		const state = { installed: false };
		const calls: string[] = [];
		const h = host({ exec: fakeExec(state, calls), mode: "rpc" });
		await h.fire("session_start");
		// No .beads/ here: nothing is drawn until /factory runs.
		expect(h.status.get("software-factory")).toBeUndefined();
		const c = cli(h, [
			() => {
				state.installed = true; // installed in another terminal meanwhile
				return "Check again";
			},
			"Initialize Beads here",
			"preset strict",
		]);
		await c.run("");
		expect(h.factory.summoned).toBe(true);
		expect(c.dialogs.map(d => d.kind)).toEqual(["select", "select", "select"]);
		expect(c.dialogs[0]?.labels).toEqual(["Check again", "Cancel"]);
		expect(c.dialogs[1]?.labels).toEqual(["Initialize Beads here", "Initialize in stealth mode", "Cancel"]);
		expect(calls).toContain("bd init --skip-agents --quiet --non-interactive");
		expect(h.factory.bd.health).toBe("ready");
		expect(h.status.get("software-factory")).toBe("factory: strict · no claim · 0 ready");
		expect(h.factory.config.project).toMatchObject({ level: "strict", widget: true, strict: { gateBash: true } });
		expect(h.notes.at(-1)).toContain("factory: setup complete · bd v1.3.4");
		expect(h.notes.at(-1)).toContain("preset strict");

		calls.length = 0;
		await c.run("setup");
		expect(h.notes.at(-1)).toContain("already set up");
		expect(calls.some(call => call.includes("init"))).toBe(false);
	});
	test("dialogs: cancelling at the database question creates nothing and says so (not a silent non-stealth init)", async () => {
		const calls: string[] = [];
		const h = host({ exec: fakeExec({ installed: true }, calls), mode: "rpc" });
		await h.fire("session_start");
		const c = cli(h, [undefined]);
		await c.run("setup");
		expect(calls.some(call => call.includes("init"))).toBe(false);
		expect(fs.existsSync(path.join(dir, ".beads"))).toBe(false);
		expect(h.notes.at(-1)).toBe(CANCELLED);
	});
	test("dialogs: cancelling at the level question finishes setup and says the level was left as is", async () => {
		const h = host({ exec: fakeExec({ installed: true }, []), mode: "rpc" });
		await h.fire("session_start");
		const c = cli(h, ["Initialize in stealth mode", undefined]);
		await c.run("setup");
		expect(h.notes.at(-1)).toContain("setup complete");
		expect(h.notes.at(-1)).toContain("(stealth)");
		expect(h.notes.at(-1)).toContain("level nudge (from global), left as is");
		expect(h.factory.config.project.level).toBeUndefined();
	});
	test("dialogs: an installer runs only after an explicit Install", async () => {
		const state = { installed: false, brew: true };
		const calls: string[] = [];
		const h = host({ exec: fakeExec(state, calls), mode: "rpc" });
		await h.fire("session_start");
		const c = cli(h, [
			"Install with Homebrew",
			() => {
				expect(calls).not.toContain("brew install beads");
				return "Cancel"; // declined: nothing runs
			},
			"Install with Homebrew",
			"Install",
			"Initialize Beads here",
			"keep nudge",
		]);
		await c.run("setup");
		expect(c.dialogs[0]?.labels).toEqual(["Check again", "Install with Homebrew", "Cancel"]);
		expect(calls.filter(call => call === "brew install beads")).toHaveLength(1);
		expect(h.factory.bd.health).toBe("ready");
		expect(h.factory.config.project.level).toBeUndefined();
	});
	test("without a UI: --yes initializes; a missing bd only prints how to install it", async () => {
		const state = { installed: false, brew: true };
		const calls: string[] = [];
		const h = host({ exec: fakeExec(state, calls), mode: "rpc" });
		await h.fire("session_start");
		const c = cli(h);
		await c.run("setup --yes", { hasUI: false });
		expect(h.notes.at(-1)).toContain("brew install beads");
		expect(calls).not.toContain("brew install beads");
		state.installed = true;
		await c.run("setup", { hasUI: false });
		expect(h.notes.at(-1)).toContain("/factory setup --yes");
		await c.run("setup --yes --stealth", { hasUI: false });
		expect(calls).toContain("bd init --skip-agents --quiet --non-interactive --stealth");
		expect(h.notes.at(-1)).toContain("(stealth)");
		expect(c.dialogs).toEqual([]);
	});
});

describe("/factory management", () => {
	test("config writes confirm scope and effective value; a project value masks a global write", async () => {
		const h = host();
		await h.fire("session_start");
		const c = cli(h);
		await c.run("config strict.gateBash true");
		expect(h.notes.at(-1)).toBe("factory: set strict.gateBash to true (project)");
		await c.run("config strict.gateBash false --global");
		expect(h.notes.at(-1)).toBe("factory: set strict.gateBash to false (global) · in effect: true (from project)");
		await c.run("config unset strict.gateBash");
		expect(h.notes.at(-1)).toContain("in effect: false (from global)");
		expect(JSON.parse(fs.readFileSync(globalConfigPath(path.join(dir, "agent")), "utf8"))).toEqual({ level: "nudge", strict: { gateBash: false } });
		await c.run("config shortcut ctrl+alt+k");
		expect(h.notes.at(-1)).toContain("restart omp to apply");
		await c.run("config inject.readyLimit abc");
		expect(h.notes.at(-1)).toBe('factory: inject.readyLimit: expected a whole number 0-50, got "abc"\nsee /factory help config');
	});
	test("every notice speaks in one voice: errors and confirmations alike start with factory:", async () => {
		const h = host();
		await h.fire("session_start");
		const c = cli(h);
		const commands = ["config readylimit 5", "preset strct", "run nope", "preset delete default", "strict", "config add strict.allowPaths x", "bogus"];
		// Confirmations are one line that fits a 120-column terminal; long change lists are summarised.
		const confirmations = ["preset strict", "preset relaxed --global", "config strict.gateBash false --global", "config remove strict.allowPaths .beads/**", "preset save My-Team", "config unset level", "preset delete my-team"];
		for (const args of [...commands, ...confirmations]) {
			await c.run(args);
			expect(h.notes.at(-1)).toStartWith("factory: ");
			expect(h.notes.at(-1)?.split("\n").length).toBeLessThanOrEqual(2);
			if (confirmations.includes(args)) {
				expect(h.notes.at(-1)).not.toContain("\n");
				expect(h.notes.at(-1)?.length).toBeLessThanOrEqual(105);
			}
		}
	});
	test("a shortcut must be a chord; one something else holds is saved with a warning that says what holds it", async () => {
		const h = host({ shortcutConflict: chord => (chord === "ctrl+c" ? { kind: "keybinding", keybindings: ["app.interrupt"] } : undefined) });
		await h.fire("session_start");
		const c = cli(h);
		await c.run("config shortcut nonsense");
		expect(h.notes.at(-1)).toStartWith('factory: shortcut: expected a chord like alt+shift+s');
		expect(h.factory.config.project.shortcut).toBeUndefined();
		await c.run("config shortcut Ctrl+Alt+K");
		expect(h.notes.at(-1)).toBe("factory: set shortcut to ctrl+alt+k (project) · restart omp to apply");
		await c.run("config shortcut ctrl+c");
		expect(h.notes.at(-1)).toBe("factory: set shortcut to ctrl+c (project) · restart omp to apply · ctrl+c is bound to app.interrupt; pick another");
	});
	test("allowPaths edits start from the inherited list; removing .beads/** warns what it implies", async () => {
		const h = host();
		await h.fire("session_start");
		const c = cli(h);
		await c.run("config add strict.allowPaths Specs/**");
		expect(h.factory.config.project.strict?.allowPaths).toEqual([".beads/**", "AGENTS.md", "docs/**", "Specs/**"]);
		expect(h.notes.at(-1)).toBe("factory: added Specs/** to strict.allowPaths (project)");
		await c.run("config remove strict.allowPaths doc/**");
		expect(h.notes.at(-1)).toContain('Did you mean "docs/**"?');
		await c.run("config remove strict.allowPaths .beads/**");
		expect(h.notes.at(-1)).toBe("factory: removed .beads/** from strict.allowPaths (project) · strict now gates .beads/ until a claim");
		expect(h.factory.config.effective.strict.allowPaths).toEqual(["AGENTS.md", "docs/**", "Specs/**"]);
	});
	test("presets: apply reports exactly what changed and keeps the rest; save names the global file", async () => {
		const h = host({ mode: "rpc" });
		await h.fire("session_start");
		const c = cli(h);
		await c.run("config strict.allowPaths src/gen/**");
		await c.run("preset strict");
		expect(h.notes.at(-1)).toBe("factory: applied preset strict (project): level strict · strict.gateBash true · other settings kept");
		expect(h.factory.config.effective).toMatchObject({ level: "strict", widget: true, stopGate: true, strict: { gateBash: true, allowPaths: ["src/gen/**"] } });
		await c.run("preset strict");
		expect(h.notes.at(-1)).toContain("nothing changed");
		await c.run("preset save My-Team");
		expect(h.notes.at(-1)).toContain('saved preset my-team (typed "My-Team") in the global file, for every project');
		expect(h.factory.config.presets["my-team"]).toEqual({ level: "strict", strict: { gateBash: true }, stopGate: true, widget: true });
		await c.run("preset");
		expect(h.notes.at(-1)).toMatch(/^\* +strict/m);
		expect(h.notes.at(-1)).toMatch(/^ +default/m);
		await c.run("preset delete my-team");
		expect(h.factory.config.presets).toEqual({});
		await c.run("preset delete default");
		expect(h.notes.at(-1)).toContain("built-in preset and cannot be deleted");
	});
	test("a global preset change the project overrides says which value stays", async () => {
		const h = host({ level: "off" });
		await h.fire("session_start");
		const c = cli(h);
		await c.run("preset strict --global");
		expect(h.notes.at(-1)).toContain("level stays off (project wins)");
	});
	test("scripts: add keeps case and flags; in the TUI the run is a transcript card kept out of the model's context", async () => {
		const h = host();
		await h.fire("session_start");
		await h.fire("before_agent_start", { reason: "prompt" });
		const c = cli(h);
		await c.run("script add --check greet echo Hello --World");
		expect(h.factory.config.project.scripts?.greet).toEqual({ command: "echo Hello --World", check: true });
		expect(c.complete("run ")).toEqual(["greet"]);
		await c.run("run greet");
		const card = c.posted.at(-1);
		expect(card).toMatchObject({ customType: "io.github.mort-sh.omp-software-factory.output", display: true, excludeFromContext: true });
		expect(card?.content).toMatch(/^factory: script greet passed · exit 0 · [\d.]+s\n\$ echo Hello --World\nHello --World$/);
		expect((await h.fire("before_agent_start", { reason: "prompt" })).message.content).toContain("  greet: echo Hello --World");
		await c.run("script add boom exit 3");
		await c.run("run boom", { mode: "rpc" });
		expect(h.notes.at(-1)).toContain("factory: script boom failed · exit 3");
		await c.run("script remove greet --global");
		expect(h.notes.at(-1)).toContain("it is defined in project");
		await c.run("script remove greet");
		expect(h.factory.config.effective.scripts.greet).toBeUndefined();
	});
	test("in the TUI, bare /factory, status, config, preset and script open the panel; help is a transcript card", async () => {
		const h = host();
		await h.fire("session_start");
		const c = cli(h);
		for (const args of ["", "status", "config", "preset", "script"]) await c.run(args);
		expect(c.panels).toHaveLength(5);
		expect(c.dialogs).toEqual([]);
		await c.run("help");
		expect(c.posted.at(-1)).toMatchObject({ display: true, excludeFromContext: true, details: { kind: "text", title: "help" } });
	});
	test("with the level never chosen, bare /factory is setup: the TUI opens the setup panel", async () => {
		const h = host({ levelUnset: true });
		await h.fire("session_start");
		expect(h.factory.level).toBe("off");
		const c = cli(h);
		await c.run("");
		expect(c.panels).toHaveLength(1);
		expect(h.notes.at(-1)).toContain("level off (from default), left as is");
	});
	test("with the level never chosen, dialogs offer nudge first and write the choice to the project", async () => {
		const h = host({ levelUnset: true, mode: "rpc" });
		await h.fire("session_start");
		const c = cli(h, ["nudge"]);
		await c.run("");
		expect(c.dialogs.at(-1)?.labels?.slice(0, 3)).toEqual(["nudge", "strict", "off"]);
		expect(h.factory.config.project.level).toBe("nudge");
		expect(h.factory.level).toBe("nudge");
		await c.run("");
		expect(c.dialogs).toHaveLength(1);
	});
	test("without a UI, bare /factory prints the status and the short help", async () => {
		const h = host({ mode: "rpc" });
		await h.fire("session_start");
		await cli(h).run("", { hasUI: false });
		expect(h.notes.at(-1)).toContain("factory: level nudge (from global)");
		expect(h.notes.at(-1)).toContain("Details: /factory help");
	});
});
