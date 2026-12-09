/** `/factory` command: picker when bare in a UI, argument forms everywhere. */
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { isLevel, type Level, LEVELS, nextLevel, type Scope } from "./config.ts";
import { showStatusPanel } from "./render.tsx";
import type { Factory } from "./state.ts";
import { type ReportInput, statusReport } from "./ui.ts";

export type ParsedCommand =
	| { kind: "picker" }
	| { kind: "set"; level: Level; scope: Scope }
	| { kind: "reset" }
	| { kind: "status" }
	| { kind: "init"; stealth: boolean; yes: boolean }
	| { kind: "help"; error?: string };

export const SUBCOMMANDS = ["off", "nudge", "strict", "status", "reset", "init", "help"] as const;

export function parseCommand(args: string): ParsedCommand {
	const words = args.trim().split(/\s+/).filter(Boolean);
	const flags = new Set(words.filter(w => w.startsWith("--")).map(w => w.toLowerCase()));
	const [head, ...rest] = words.filter(w => !w.startsWith("--")).map(w => w.toLowerCase());
	if (!head) return flags.size === 0 ? { kind: "picker" } : { kind: "help", error: "Missing subcommand." };
	if (rest.length > 0) return { kind: "help", error: `Unexpected argument: ${rest[0]}` };
	if (isLevel(head)) {
		const scope: Scope = flags.has("--global") ? "global" : "project";
		return { kind: "set", level: head, scope };
	}
	if (head === "reset") return { kind: "reset" };
	if (head === "status") return { kind: "status" };
	if (head === "init") return { kind: "init", stealth: flags.has("--stealth"), yes: flags.has("--yes") };
	if (head === "help") return { kind: "help" };
	return { kind: "help", error: `Unknown subcommand: ${head}` };
}

export const USAGE = [
	"/factory                         open the picker (scope, then level)",
	"/factory <off|nudge|strict>      set the level for this project",
	"/factory <level> --global        set the global default",
	"/factory reset                   drop the project override (inherit global)",
	"/factory status                  show both layers, the effective level and bd health",
	"/factory init [--stealth] [--yes]  run `bd init --skip-agents` in this project",
].join("\n");

export function reportInput(factory: Factory): ReportInput {
	const { config, bd } = factory;
	const snap = bd.snapshot;
	return {
		level: factory.level,
		source: config.project.level ? "project" : config.global.level ? "global" : "default",
		project: { path: config.projectPath, level: config.project.level },
		global: { path: config.globalPath, level: config.global.level },
		health: bd.health,
		version: bd.version,
		beadsDir: bd.beadsDir,
		lastError: bd.lastError,
		claimed: factory.claimedIds,
		readyCount: snap.ready.length,
		blockedCount: snap.blockedCount,
		stale: snap.stale,
	};
}

function say(ctx: ExtensionContext, text: string, type: "info" | "warning" | "error" = "info"): void {
	try {
		ctx.ui.notify(text, type);
	} catch {
		// ignore
	}
	// omp-lint-ignore IO003 -- print and JSON modes have no TUI to corrupt, and notify is a no-op there.
	if (ctx.mode === "print" || ctx.mode === "json") process.stderr.write(`${text}\n`);
}

const SCOPE_PROJECT = "This project";
const SCOPE_GLOBAL = "Global default";
const INHERIT = "inherit global";

async function picker(ctx: ExtensionCommandContext, factory: Factory): Promise<void> {
	if (!ctx.hasUI) {
		say(ctx, `${statusReport(reportInput(factory))}\n\n${USAGE}`);
		return;
	}
	const scopeLabel = await ctx.ui.select("Software factory: which scope?", [
		{ label: SCOPE_PROJECT, description: `now: ${factory.config.project.level ?? "inherit"}` },
		{ label: SCOPE_GLOBAL, description: `now: ${factory.config.global.level ?? "nudge (default)"}` },
	]);
	if (scopeLabel !== SCOPE_PROJECT && scopeLabel !== SCOPE_GLOBAL) return;
	const scope: Scope = scopeLabel === SCOPE_GLOBAL ? "global" : "project";
	const options = [
		{ label: "off", description: "inert apart from /factory" },
		{ label: "nudge", description: "inject bead state, remind on unclaimed edits, never block" },
		{ label: "strict", description: "block file edits until a bead is claimed" },
	];
	if (scope === "project") options.push({ label: INHERIT, description: "remove the project override" });
	// Open on the scope's current value: its level, or "inherit global" for a project without an override.
	const current = scope === "project" ? (factory.config.project.level ?? INHERIT) : (factory.config.global.level ?? "nudge");
	const choice = await ctx.ui.select(`Software factory level (${scopeLabel.toLowerCase()})`, options, {
		initialIndex: Math.max(0, options.findIndex(o => o.label === current)),
	});
	if (choice === undefined) return;
	if (choice === INHERIT && scope === "project") {
		factory.setLevel("project", undefined);
	} else if (isLevel(choice)) {
		factory.setLevel(scope, choice);
	} else {
		return;
	}
	say(ctx, `factory: ${scope} level ${choice === INHERIT ? "inherits global" : `set to ${choice}`} · effective ${factory.level}`);
}

async function init(ctx: ExtensionCommandContext, factory: Factory, stealth: boolean, yes: boolean): Promise<void> {
	await factory.bd.detect();
	factory.detected = true;
	if (factory.bd.health === "no-binary") {
		say(ctx, "factory: `bd` is not installed. Install Beads first (brew install beads, or npm install -g @beads/bd).", "error");
		return;
	}
	if (factory.bd.health === "ready" || factory.bd.beadsDir) {
		say(ctx, `factory: already initialized (${factory.bd.beadsDir}).`);
		factory.updateUi();
		return;
	}
	let useStealth = stealth;
	if (!yes) {
		if (!ctx.hasUI) {
			say(ctx, "factory: pass --yes to run `bd init` without a confirmation dialog.", "warning");
			return;
		}
		if (!(await ctx.ui.confirm("Initialize Beads here?", `Run \`bd init --skip-agents\` in ${factory.cwd}`))) return;
		if (!useStealth) {
			useStealth = await ctx.ui.confirm("Stealth mode?", "Keep .beads/ out of git (adds it to .git/info/exclude).");
		}
	}
	const result = await factory.bd.init({ stealth: useStealth });
	if (!result.ok) {
		say(ctx, `factory: bd init failed: ${result.reason}`, "error");
		return;
	}
	await factory.bd.detect();
	factory.noDatabaseNoted = false;
	factory.lastInjectedHash = undefined;
	factory.updateUi();
	say(ctx, `factory: Beads initialized${useStealth ? " (stealth)" : ""} · bd ${factory.bd.health}`);
}

export function registerCommand(pi: ExtensionAPI, factory: Factory): void {
	pi.registerCommand("factory", {
		description: "Software factory: set the Beads enforcement level (off / nudge / strict)",
		getArgumentCompletions: prefix => {
			const words = prefix.split(/\s+/);
			const last = (words[words.length - 1] ?? "").toLowerCase();
			const first = words.length <= 1;
			const pool: string[] = first ? [...SUBCOMMANDS] : isLevel(words[0]?.toLowerCase()) ? ["--global"] : words[0]?.toLowerCase() === "init" ? ["--stealth", "--yes"] : [];
			const items = pool.filter(c => c.startsWith(last)).map(c => ({ value: c, label: c }));
			return items.length > 0 ? items : null;
		},
		handler: async (args, ctx) => {
			try {
				factory.ctx = ctx;
				const parsed = parseCommand(args);
				switch (parsed.kind) {
					case "picker":
						await picker(ctx, factory);
						break;
					case "set":
						factory.setLevel(parsed.scope, parsed.level);
						say(ctx, `factory: ${parsed.scope} level set to ${parsed.level} · effective ${factory.level}`);
						break;
					case "reset":
						factory.setLevel("project", undefined);
						say(ctx, `factory: project override removed · effective ${factory.level}`);
						break;
					case "status":
						// Always re-detect: this is how a mid-session `brew install beads` gets picked up.
						await factory.bd.detect();
						factory.detected = true;
						factory.reconcileSnapshot(factory.bd.snapshot);
						factory.updateUi();
						// The card is a terminal overlay; RPC, ACP and print mode get the same facts as text.
						if (ctx.mode === "tui") await showStatusPanel(ctx, reportInput(factory));
						else say(ctx, statusReport(reportInput(factory)));
						break;
					case "init":
						await init(ctx, factory, parsed.stealth, parsed.yes);
						break;
					case "help":
						say(ctx, parsed.error ? `${parsed.error}\n${USAGE}` : USAGE, parsed.error ? "warning" : "info");
						break;
				}
			} catch (error) {
				say(ctx, `factory: ${error instanceof Error ? error.message : String(error)}`, "error");
			}
		},
	});
}

/** Shortcut handler: cycle off -> nudge -> strict for the project scope. */
export function cycleLevel(ctx: ExtensionContext, factory: Factory): void {
	try {
		factory.ctx = ctx;
		factory.setLevel("project", nextLevel(factory.level));
		ctx.ui.notify(`factory: ${factory.level} (project)`, "info");
	} catch {
		// never throw from a key handler
	}
}

export { LEVELS };
