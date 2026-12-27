/** Prompt text builders. Pure; kept short and stable so they cache well. */
import type { Bead, Snapshot, Tracker } from "./bd.ts";
import type { Level } from "./config.ts";

export function nudgeText(tracker: Tracker = "br"): string {
	const claimTop = tracker === "br" ? "take one from `br ready --json`" : "`bd ready --claim --json`";
	return `No bead claimed. Claim one with \`${tracker} update <id> --claim\` (or ${claimTop}) or create one with \`${tracker} create\`, then continue.`;
}

export const SETUP_REQUIRED_TEXT =
	"[software-factory] Beads work tracking is not set up in this project, so it is inactive. Ask the user to run `/factory setup` to set it up.";

export const SETUP_REQUIRED_TOOL_TEXT =
	"Beads is not set up in this project, so factory tools are unavailable. Ask the user to run `/factory setup`; until then, continue without bead tracking.";

/** Longest check command shown to the agent; the text comes from a user file. */
const CHECK_TEXT_MAX = 160;

/** A check as the agent sees it: one line, whitespace collapsed, length capped. */
function checkLine(name: string, command: string): string {
	const text = command.replace(/\s+/g, " ").trim();
	return `  ${name}: ${text.length > CHECK_TEXT_MAX ? `${text.slice(0, CHECK_TEXT_MAX - 1)}…` : text}`;
}

export function staticProtocol(level: Level, isSubagent: boolean, checks: readonly { name: string; command: string }[] = [], tracker: Tracker = "br"): string {
	const reference = tracker === "br" ? "br robot-docs guide" : "bd prime";
	const lines = [
		`[software-factory: ${level}] This project tracks all work as Beads (\`${tracker}\`). Follow this protocol:`,
		`- Pull work from \`${tracker} ready\`. Claim a bead with \`${tracker} update <id> --claim\` BEFORE editing files.`,
		`- One bead per unit of work. File anything you discover as a new bead linked to the current one (\`${tracker} create "..." --deps discovered-from:<id>\`). Never keep markdown TODO lists.`,
		`- Close with a reason when done: \`${tracker} close <id> --reason "..."\`. If you must stop early, record handoff notes: \`${tracker} update <id> --append-notes "..."\`.`,
		"- When delegating with `task`, give each subagent exactly one bead id and tell it to claim it, do the work, and close it.",
		`- Use \`--json\` on ${tracker} commands. Run \`${reference}\` if you need the full workflow reference.`,
	];
	if (isSubagent) {
		lines.push(`- You are a subagent: drive beads through \`bash\` + \`${tracker}\`. Work only the bead you were given.`);
	} else {
		lines.push(
			`- Shortcuts: tools \`factory_status\`, \`factory_claim\`, \`factory_close\`, \`factory_discover\`, \`factory_plan\` wrap the same ${tracker} operations.`,
		);
	}
	if (level === "strict") {
		lines.push("- STRICT: file edits are blocked until this session holds a claimed bead.");
	}
	if (checks.length > 0) {
		lines.push("- Before closing a bead, run these checks from the project directory and fix what fails:");
		for (const check of checks) lines.push(checkLine(check.name, check.command));
	}
	return lines.join("\n");
}

function beadLine(bead: Bead): string {
	return `  ${bead.id} [P${bead.priority}] ${bead.title}`.trimEnd();
}

/** Bead state as the agent should see it. `claimed` are the ids this session holds. */
export function stateBlock(snapshot: Snapshot, claimed: readonly string[], readyLimit: number): string {
	const byId = new Map(snapshot.inProgress.map(b => [b.id, b] as const));
	const lines = ["[software-factory] Bead state:"];
	if (claimed.length === 0) {
		lines.push("Claimed by this session: none");
	} else {
		lines.push("Claimed by this session:");
		for (const id of claimed) lines.push(beadLine(byId.get(id) ?? { id, title: "", status: "in_progress", priority: 2, type: "task" }));
	}
	const ready = snapshot.ready.filter(b => !claimed.includes(b.id));
	if (ready.length === 0) {
		lines.push("Ready: none");
	} else {
		const shown = ready.slice(0, Math.max(0, readyLimit));
		lines.push(`Ready (${ready.length}${shown.length < ready.length ? `, top ${shown.length}` : ""}):`);
		for (const bead of shown) lines.push(beadLine(bead));
	}
	lines.push(`Blocked: ${snapshot.blockedCount}`);
	return lines.join("\n");
}

/** Small stable hash (FNV-1a) so identical state is not re-injected. */
export function hashText(text: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return (h >>> 0).toString(16);
}

export function blockReason(ready: readonly Bead[], tracker: Tracker = "br"): string {
	const top = ready.slice(0, 3);
	const next =
		top.length > 0
			? `Ready beads: ${top.map(b => `${b.id} (${b.title})`).join("; ")}. Claim one with \`${tracker} update ${top[0]?.id} --claim\` (or the factory_claim tool), then retry this edit.`
			: `No beads are ready. Create one with \`${tracker} create "<title>" -t task\`, claim it with \`${tracker} update <id> --claim\`, then retry this edit.`;
	return `[software-factory: strict] Edit blocked: this session holds no claimed bead. ${next}`;
}

export function stopText(ids: readonly string[], tracker: Tracker = "br"): string {
	return `You still hold ${ids.join(", ")}. Close each with a reason (\`${tracker} close <id> --reason "..."\`), or update it with handoff notes and release it (\`${tracker} update <id> --append-notes "..." --status open --assignee ""\`). File any follow-up work as new beads.`;
}
