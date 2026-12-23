/** Event handlers. Every handler is wrapped so a failure degrades to "do nothing". */
import * as fs from "node:fs";
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { decide, isBdCommand } from "./gate.ts";
import { hashText, SETUP_REQUIRED_TEXT, stateBlock, staticProtocol, stopText } from "./protocol.ts";
import {
	bdCommandWrites,
	CONTEXT_MESSAGE,
	dropMainSession,
	type Factory,
	injectedProtocol,
	once,
	rebuildClaims,
	reconcileBdCommand,
	WIDGET_PLACED_CHANNEL,
} from "./state.ts";
import { bdErrorNotice } from "./ui.ts";

const REFRESH_INTERVAL_MS = 60_000;
const MAX_STOP_NAGS = 2;

function textOf(content: readonly { type: string; text?: string }[] | undefined): string {
	if (!content) return "";
	let out = "";
	for (const part of content) if (part.type === "text" && typeof part.text === "string") out += part.text;
	return out;
}

function branchOf(ctx: ExtensionContext): readonly unknown[] {
	try {
		return ctx.sessionManager.getBranch() as readonly unknown[];
	} catch {
		return [];
	}
}

export function registerHooks(pi: ExtensionAPI, factory: Factory): void {
	const log = (where: string, error: unknown) => {
		try {
			pi.logger.warn(`[software-factory] ${where} failed`, { error: error instanceof Error ? error.message : String(error) });
		} catch {
			// logging must never throw
		}
	};

	/** Bind the handler context and rebuild per-branch state. */
	const bind = (ctx: ExtensionContext, rebuild: boolean) => {
		factory.ctx = ctx;
		factory.isSubagent = ctx.agent?.kind === "sub";
		let sessionId = "";
		try {
			sessionId = ctx.sessionManager.getSessionId();
		} catch {
			sessionId = "";
		}
		if (factory.sessionId && factory.sessionId !== sessionId && !factory.isSubagent) {
			dropMainSession(factory.projectKey, factory.sessionId);
		}
		factory.sessionId = sessionId;
		if (!rebuild) return;
		const branch = branchOf(ctx);
		factory.setClaims(rebuildClaims(branch), false, 0);
		factory.protocolKey = injectedProtocol(branch);
		factory.lastInjectedHash = undefined;
		factory.setupNoted = false;
	};

	/** `fresh`: a new or switched session. The host dropped every widget, so the UI is pushed again. */
	const onSession = async (ctx: ExtensionContext, fresh: boolean) => {
		try {
			bind(ctx, true);
			if (fresh) factory.forgetUi();
			factory.reloadConfig(ctx.cwd);
			try {
				factory.realCwd = fs.realpathSync(ctx.cwd);
			} catch {
				factory.realCwd = undefined;
			}
			for (const error of factory.config.errors) {
				if (!factory.isSubagent && once(`config:${error}`)) ctx.ui.notify(`factory: ${error}`, "warning");
			}
			const keyBefore = factory.projectKey;
			if (fresh || factory.bd.health !== "ready" || factory.bd.trackerChanged) await factory.bd.detect();
			else await factory.bd.refresh();
			factory.detected = true;
			// Claims depend on projectKey, which detect() may have just resolved.
			if (factory.projectKey !== keyBefore && factory.sessionId) dropMainSession(keyBefore, factory.sessionId);
			factory.republishClaims();
			factory.pruneClaims(factory.bd.snapshot);
			factory.updateUi();
			factory.announceRepair();
			factory.offerInstall();
			factory.announceMismatch();
			if (fresh) factory.sync.start();

			// The status line always says `<tracker> error`; the popup is for /factory debug.
			if (factory.config.effective.debug && factory.bd.health === "error" && !factory.bd.mismatch && factory.level !== "off" && !factory.isSubagent && once(`error:${factory.cwd}`)) {
				ctx.ui.notify(bdErrorNotice(factory.bd.lastError, factory.bd.tracker), "warning");
			}
			if (!factory.intervalStarted) {
				factory.intervalStarted = true;
				ctx.setInterval(() => {
					void factory.refresh();
				}, REFRESH_INTERVAL_MS);
			}
		} catch (error) {
			log("session setup", error);
		}
	};

	pi.on("session_start", async (_event, ctx) => {
		await onSession(ctx, true);
		try {
			for (const key of ["shortcut", "expandShortcut"] as const) {
				const shortcut = factory.config.effective[key];
				if (!shortcut || factory.isSubagent) continue;
				const conflict = pi.getShortcutConflict(shortcut as Parameters<ExtensionAPI["getShortcutConflict"]>[0]);
				if (conflict && conflict.kind !== "extension" && once(`shortcut:${shortcut}`)) {
					ctx.ui.notify(
						`factory: shortcut ${shortcut} is ${conflict.kind === "reserved" ? "reserved" : "already bound"}; change it with /factory config ${key} <chord> (or "" to turn it off), then restart omp.`,
						"warning",
					);
				}
			}
		} catch (error) {
			log("shortcut check", error);
		}
	});
	pi.on("session_switch", async (_event, ctx) => onSession(ctx, true));
	pi.on("session_branch", async (_event, ctx) => onSession(ctx, false));
	pi.on("session_tree", async (_event, ctx) => onSession(ctx, false));
	pi.events.on(WIDGET_PLACED_CHANNEL, placed => factory.onWidgetPlaced(placed));
	pi.on("session_shutdown", () => {
		if (!factory.isSubagent && factory.sessionId) dropMainSession(factory.projectKey, factory.sessionId);
		// Shutdown clears managed timers; a later session in this process starts the refresh again.
		factory.intervalStarted = false;
		try {
			factory.sync.shutdown();
		} catch (error) {
			log("sync shutdown", error);
		}
	});

	pi.on("turn_start", () => {
		factory.nudgedThisTurn = false;
	});

	pi.on("before_agent_start", (event, ctx) => {
		try {
			if (event.reason === "revive") return;
			bind(ctx, false);
			factory.stopNags = 0;
			factory.nudgedThisTurn = false;
			if (factory.level === "off") return;

			if (factory.setupRequired) {
				if (factory.setupNoted || factory.isSubagent) return;
				factory.setupNoted = true;
				return { message: { customType: CONTEXT_MESSAGE, content: SETUP_REQUIRED_TEXT, display: false } };
			}
			if (factory.bd.health !== "ready") return;

			const parts: string[] = [];
			const protocol = staticProtocol(factory.level, factory.isSubagent, factory.checks, factory.bd.tracker);
			const protocolKey = hashText(protocol);
			if (protocolKey !== factory.protocolKey) parts.push(protocol);
			const block = stateBlock(factory.bd.snapshot, factory.claimedIds, factory.config.effective.inject.readyLimit);
			const hash = hashText(block);
			if (hash !== factory.lastInjectedHash) parts.push(block);
			if (parts.length === 0) return;
			factory.lastInjectedHash = hash;
			factory.protocolKey = protocolKey;
			return {
				message: {
					customType: CONTEXT_MESSAGE,
					content: parts.join("\n\n"),
					display: false,
					details: { protocol: protocolKey },
				},
			};
		} catch (error) {
			log("before_agent_start", error);
			return;
		}
	});

	// Fail-closed hook: synchronous, cache-only, and never throws.
	pi.on("tool_call", (event, ctx) => {
		try {
			if (factory.level === "off" || factory.bd.health !== "ready") return;
			const decision = decide({
				tracker: factory.bd.tracker,
				level: factory.level,
				health: factory.bd.health,
				toolName: event.toolName,
				input: event.input as Record<string, unknown>,
				cwd: ctx.cwd,
				realCwd: factory.realCwd,
				strict: factory.config.effective.strict,
				hasClaim: factory.hasClaim(),
				nudgedThisTurn: factory.nudgedThisTurn,
				ready: factory.bd.snapshot.ready,
			});
			if (decision.kind === "block") return { block: true, reason: decision.reason };
			if (decision.kind === "nudge") {
				factory.nudgedThisTurn = true;
				return { additionalContext: decision.text };
			}
			return;
		} catch {
			return;
		}
	});

	pi.on("tool_result", (event, ctx) => {
		try {
			if (event.toolName !== "bash") return;
			const command = (event.input as { command?: unknown }).command;
			if (typeof command !== "string" || !isBdCommand(command)) return;
			factory.ctx ??= ctx;
			factory.applyDelta(reconcileBdCommand(command, textOf(event.content), event.isError));
			if (bdCommandWrites(command)) factory.sync.markDirty();
			if (factory.setupRequired) {
				void factory.bd.detect().then(
					() => {
						factory.updateUi();
						factory.announceRepair();
					},
					() => undefined,
				);
			} else {
				void factory.refresh();
			}
		} catch (error) {
			log("tool_result", error);
		}
		return;
	});

	pi.on("session_stop", async () => {
		try {
			// The agent stopped: publish what it wrote now, in the background.
			void factory.sync.flush();
			if (!factory.config.effective.stopGate || !factory.active || factory.claimed.size === 0) return;
			if (factory.stopNags >= MAX_STOP_NAGS) return;
			await factory.refresh();
			if (!factory.active || factory.claimed.size === 0) return;
			factory.stopNags++;
			return { continue: true, additionalContext: stopText(factory.claimedIds, factory.bd.tracker) };
		} catch (error) {
			log("session_stop", error);
			return;
		}
	});

	pi.on("session.compacting", () => {
		try {
			if (!factory.active) return;
			const block = stateBlock(factory.bd.snapshot, factory.claimedIds, factory.config.effective.inject.readyLimit);
			return { context: [block], preserveData: { [`${CONTEXT_MESSAGE}.claimed`]: factory.claimedIds } };
		} catch (error) {
			log("session.compacting", error);
			return;
		}
	});

	pi.on("session_compact", () => {
		factory.lastInjectedHash = undefined;
		factory.protocolKey = undefined;
	});

	pi.on("before_subagent_spawn", () => {
		try {
			if (!factory.active) return;
			return { note: `factory: ${factory.level}` };
		} catch {
			return;
		}
	});
}
