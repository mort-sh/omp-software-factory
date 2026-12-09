/**
 * omp-software-factory: make Beads (bd) the backbone of every omp session.
 * This file only wires modules together; see hooks.ts, gate.ts, command.ts, tools.ts.
 */
import * as os from "node:os";
import * as path from "node:path";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { cycleLevel, registerCommand } from "./command.ts";
import { registerHooks } from "./hooks.ts";
import { Factory } from "./state.ts";
import { registerTools } from "./tools.ts";

function resolveAgentDir(pi: ExtensionAPI): string {
	try {
		const dir = pi.pi.getAgentDir();
		if (typeof dir === "string" && dir.length > 0) return dir;
	} catch {
		// fall through to the documented defaults
	}
	return process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".omp", "agent");
}

export default function softwareFactory(pi: ExtensionAPI): void {
	const factory = new Factory({
		agentDir: resolveAgentDir(pi),
		cwd: process.cwd(),
		exec: (command, args, options) => pi.exec(command, args, options),
		appendEntry: (customType, data) => pi.appendEntry(customType, data),
	});

	registerHooks(pi, factory);
	registerCommand(pi, factory);
	registerTools(pi, factory);

	const shortcut = factory.config.effective.shortcut;
	if (shortcut) {
		try {
			pi.registerShortcut(shortcut as Parameters<ExtensionAPI["registerShortcut"]>[0], {
				description: "Software factory: cycle level (off / nudge / strict) for this project",
				handler: ctx => cycleLevel(ctx, factory),
			});
		} catch (error) {
			pi.logger.warn("[software-factory] could not register shortcut", { shortcut, error: String(error) });
		}
	}
}
