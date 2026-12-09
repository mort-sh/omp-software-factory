/** Status line and widget text. Pure. */
import type { BdHealth, Bead } from "./bd.ts";
import type { Level } from "./config.ts";

export function statusText(level: Level, health: BdHealth, claimed: readonly string[], readyCount: number): string {
	if (level === "off") return "factory: off";
	if (health !== "ready") return "factory: no bd";
	const parts = [`factory: ${level}`];
	if (claimed.length > 0) parts.push(claimed.length <= 2 ? claimed.join(", ") : `${claimed[0]} +${claimed.length - 1}`);
	parts.push(`${readyCount} ready`);
	return parts.join(" · ");
}

export function widgetLines(ready: readonly Bead[], claimed: readonly string[]): string[] | undefined {
	const top = ready.filter(b => !claimed.includes(b.id)).slice(0, 3);
	if (top.length === 0) return undefined;
	return top.map(b => `◦ ${b.id} [P${b.priority}] ${b.title}`);
}
