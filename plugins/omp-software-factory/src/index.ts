/**
 * omp-software-factory: make Beads (br, or bd) the backbone of every omp session.
 * This file only wires modules together: hooks.ts (events), gate.ts (edit gate), command.ts (/factory, over the
 * grammar in cli.ts), tools.ts (factory_* tools), ui.ts and panel.ts (what the UI says, pure) and render.tsx (pi-tui
 * widget, control panel, tool cards).
 */
import * as os from "node:os";
import * as path from "node:path";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { cycleLevel, registerCommand, toggleReadyList } from "./command.ts";
import { registerHooks } from "./hooks.ts";
import { createWidget } from "./render.tsx";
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
		widget: createWidget(),
		shortcutConflict: chord => pi.getShortcutConflict(chord as Parameters<ExtensionAPI["getShortcutConflict"]>[0]),
	});

	registerHooks(pi, factory);
	registerCommand(pi, factory);
	registerTools(pi, factory);

	const bind = (shortcut: string, description: string, handler: Parameters<ExtensionAPI["registerShortcut"]>[1]["handler"]) => {
		if (!shortcut) return;
		try {
			pi.registerShortcut(shortcut as Parameters<ExtensionAPI["registerShortcut"]>[0], { description, handler });
		} catch (error) {
			pi.logger.warn("[software-factory] could not register shortcut", { shortcut, error: String(error) });
		}
	};
	bind(factory.config.effective.shortcut, "Software factory: cycle level (off / nudge / strict) for this project", ctx => cycleLevel(ctx, factory));
	bind(factory.config.effective.expandShortcut, "Software factory: show every ready bead, or fold the list", ctx => toggleReadyList(ctx, factory));
}
