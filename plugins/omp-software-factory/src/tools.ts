/** LLM-callable tools. Thin wrappers over the bd adapter that keep session state in sync. */
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import type { Bead } from "./bd.ts";
import { SETUP_REQUIRED_TOOL_TEXT, stateBlock } from "./protocol.ts";
import { toolCard } from "./render.tsx";
import type { Factory } from "./state.ts";
import { TOOL_LABELS } from "./ui.ts";

interface ToolOutput {
	content: { type: "text"; text: string }[];
	details: Record<string, unknown>;
	isError?: boolean;
}

function ok(text: string, details: Record<string, unknown> = {}): ToolOutput {
	return { content: [{ type: "text", text }], details };
}

function fail(text: string, details: Record<string, unknown> = {}): ToolOutput {
	return { content: [{ type: "text", text }], details, isError: true };
}

function describe(bead: Bead): string {
	return `${bead.id} [P${bead.priority}] ${bead.title}`.trimEnd();
}

/** Shared precondition: explain why the tracker is unavailable instead of throwing. */
function unavailable(factory: Factory): ToolOutput | undefined {
	if (factory.bd.health === "ready") return undefined;
	if (factory.setupRequired) return fail(SETUP_REQUIRED_TOOL_TEXT, { setupRequired: true });
	const tracker = factory.bd.tracker;
	if (factory.bd.health === "installing") return fail(`${tracker} is being installed. Continue without bead tracking for now; the factory tools work once it finishes.`);
	return fail(`${tracker} is not responding (${factory.bd.lastError ?? "unknown error"}). Continue without bead tracking.`);
}

export interface PlanChild {
	title: string;
	type?: string;
	priority?: number;
	description?: string;
	dependsOn?: number[];
}

export async function factoryStatus(factory: Factory): Promise<ToolOutput> {
	const down = unavailable(factory);
	if (down) return down;
	await factory.refresh();
	const snap = factory.bd.snapshot;
	return ok(stateBlock(snap, factory.claimedIds, factory.config.effective.inject.readyLimit), {
		level: factory.level,
		claimed: factory.claimedIds,
		ready: snap.ready,
		blockedCount: snap.blockedCount,
		stale: snap.stale,
	});
}

export async function factoryClaim(factory: Factory, id?: string): Promise<ToolOutput> {
	const down = unavailable(factory);
	if (down) return down;
	const result = await factory.bd.claim(id?.trim() || undefined);
	if (!result.ok) {
		void factory.refresh(); // a hanging bd flips health here, which lifts the gate
		return fail(`Claim failed: ${result.reason}`, { id });
	}
	factory.applyDelta({ add: [result.data.id], remove: [] });
	factory.sync.markDirty();
	void factory.refresh();
	return ok(`Claimed ${describe(result.data)}. You may edit files now. Close it with factory_close when done.`, { bead: result.data });
}

export async function factoryClose(factory: Factory, params: { id?: string; reason: string; claimNext?: boolean }): Promise<ToolOutput> {
	const down = unavailable(factory);
	if (down) return down;
	const claimed = factory.claimedIds;
	const id = params.id?.trim() || (claimed.length === 1 ? claimed[0] : undefined);
	if (!id) {
		return fail(claimed.length === 0 ? "No bead id given and this session holds no claim." : `Several beads are claimed (${claimed.join(", ")}); pass the id to close.`);
	}
	const result = await factory.bd.close(id, params.reason);
	if (!result.ok) return fail(`Close failed: ${result.reason}`, { id });
	factory.applyDelta({ add: [], remove: [id] });
	factory.sync.markDirty();
	let text = `Closed ${id}.`;
	const details: Record<string, unknown> = { closed: id };
	if (params.claimNext) {
		const next = await factory.bd.claim();
		if (next.ok) {
			factory.applyDelta({ add: [next.data.id], remove: [] });
			text += ` Claimed next: ${describe(next.data)}.`;
			details.next = next.data;
		} else {
			text += ` No next bead claimed (${next.reason}).`;
		}
	}
	void factory.refresh();
	return ok(text, details);
}

export async function factoryDiscover(
	factory: Factory,
	params: { title: string; type?: string; priority?: number; description?: string; from?: string },
): Promise<ToolOutput> {
	const down = unavailable(factory);
	if (down) return down;
	const from = params.from?.trim() || factory.claimedIds[0];
	const result = await factory.bd.create({
		title: params.title,
		type: params.type,
		priority: params.priority,
		description: params.description,
		deps: from ? [`discovered-from:${from}`] : undefined,
	});
	if (!result.ok) return fail(`Create failed: ${result.reason}`);
	factory.sync.markDirty();
	void factory.refresh();
	return ok(`Filed ${describe(result.data)}${from ? ` (discovered from ${from})` : ""}.`, { bead: result.data, from });
}

export async function factoryPlan(
	factory: Factory,
	params: { title: string; description?: string; priority?: number; children: PlanChild[] },
): Promise<ToolOutput> {
	const down = unavailable(factory);
	if (down) return down;
	const epic = await factory.bd.create({ title: params.title, type: "epic", priority: params.priority, description: params.description });
	if (!epic.ok) return fail(`Could not create epic: ${epic.reason}`);
	factory.sync.markDirty();
	const created: (Bead | undefined)[] = [];
	const problems: string[] = [];
	for (const [index, child] of params.children.entries()) {
		const result = await factory.bd.create({
			title: child.title,
			type: child.type,
			priority: child.priority,
			description: child.description,
			parent: epic.data.id,
		});
		if (result.ok) created.push(result.data);
		else {
			created.push(undefined);
			problems.push(`child ${index} (${child.title}): ${result.reason}`);
		}
	}
	for (const [index, child] of params.children.entries()) {
		const self = created[index];
		if (!self) continue;
		for (const dep of child.dependsOn ?? []) {
			const blocker = created[dep];
			if (!blocker || dep === index) {
				problems.push(`child ${index}: dependsOn ${dep} is not a valid child index`);
				continue;
			}
			const linked = await factory.bd.addDep(self.id, blocker.id);
			if (!linked.ok) problems.push(`dep ${self.id} -> ${blocker.id}: ${linked.reason}`);
		}
	}
	void factory.refresh();
	const lines = [`Created epic ${describe(epic.data)}`];
	for (const [index, bead] of created.entries()) if (bead) lines.push(`  ${index}: ${describe(bead)}`);
	if (problems.length > 0) lines.push("Problems:", ...problems.map(p => `  ${p}`));
	const out = { epic: epic.data, children: created.filter(Boolean), problems };
	return problems.length > 0 && created.every(c => !c) ? fail(lines.join("\n"), out) : ok(lines.join("\n"), out);
}

export function registerTools(pi: ExtensionAPI, factory: Factory): void {
	const type = pi.arktype;
	const guard = async (run: () => Promise<ToolOutput>): Promise<ToolOutput> => {
		try {
			return await run();
		} catch (error) {
			return fail(`software-factory tool error: ${error instanceof Error ? error.message : String(error)}`);
		}
	};

	const statusParams = type({});
	pi.registerTool<typeof statusParams>({
		name: "factory_status",
		...toolCard("factory_status"),
		label: TOOL_LABELS.factory_status,
		description: "Show the beads this session has claimed, the ready queue, and the blocked count.",
		parameters: statusParams,
		approval: "read",
		loadMode: "essential",
		execute: () => guard(() => factoryStatus(factory)),
	});

	const claimParams = type({
		"id?": type("string").describe("Bead id to claim. Omit to claim the top ready bead."),
	});
	pi.registerTool<typeof claimParams>({
		name: "factory_claim",
		...toolCard("factory_claim"),
		label: TOOL_LABELS.factory_claim,
		description: "Claim a bead before editing files. With no id, claims the highest-priority ready bead.",
		parameters: claimParams,
		approval: "write",
		loadMode: "essential",
		execute: (_id, params) => guard(() => factoryClaim(factory, params.id)),
	});

	const closeParams = type({
		"id?": type("string").describe("Bead id. Optional when exactly one bead is claimed."),
		reason: type("string").describe("What was done; stored as the close reason."),
		"claimNext?": type("boolean").describe("Also claim the next ready bead."),
	});
	pi.registerTool<typeof closeParams>({
		name: "factory_close",
		...toolCard("factory_close"),
		label: TOOL_LABELS.factory_close,
		description: "Close a claimed bead with a reason. Optionally claim the next ready bead.",
		parameters: closeParams,
		approval: "write",
		loadMode: "essential",
		execute: (_id, params) => guard(() => factoryClose(factory, params)),
	});

	const discoverParams = type({
		title: type("string").describe("Title of the newly discovered work."),
		"type?": type("string").describe("bug | feature | task | chore (default task)."),
		"priority?": type("number").describe("0 (highest) to 4."),
		"description?": "string",
		"from?": type("string").describe("Bead it was discovered from. Defaults to the claimed bead."),
	});
	pi.registerTool<typeof discoverParams>({
		name: "factory_discover",
		...toolCard("factory_discover"),
		label: TOOL_LABELS.factory_discover,
		description: "File newly discovered work as a bead linked (discovered-from) to the current bead.",
		parameters: discoverParams,
		approval: "write",
		loadMode: "essential",
		execute: (_id, params) => guard(() => factoryDiscover(factory, params)),
	});

	const planChild = type({
		title: "string",
		"type?": "string",
		"priority?": "number",
		"description?": "string",
		"dependsOn?": type("number[]").describe("Indexes (0-based) of sibling children that must finish first."),
	});
	const planParams = type({
		title: type("string").describe("Epic title."),
		"description?": "string",
		"priority?": "number",
		children: planChild.array().describe("Child beads, in order."),
	});
	pi.registerTool<typeof planParams>({
		name: "factory_plan",
		...toolCard("factory_plan"),
		label: TOOL_LABELS.factory_plan,
		description: "Create an epic with child beads and dependencies between them in one call.",
		parameters: planParams,
		approval: "write",
		execute: (_id, params) => guard(() => factoryPlan(factory, params)),
	});
}
