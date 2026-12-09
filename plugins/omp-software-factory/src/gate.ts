/**
 * Pure tool_call classification and decisions. No I/O, no host imports:
 * the tool_call hook is fail-closed, so everything here must be fast and total.
 */
import * as path from "node:path";
import type { BdHealth, Bead } from "./bd.ts";
import type { FactoryConfig } from "./config.ts";
import { blockReason, NUDGE_TEXT } from "./protocol.ts";

/** Built-in tools that mutate files. `apply_patch` is the edit tool's wire name in patch mode. */
export const MUTATING_TOOLS: ReadonlySet<string> = new Set(["edit", "write", "ast_edit", "apply_patch", "notebook_edit"]);

const HASHLINE_HEADER_RE = /^\[(?:([^]+)#[0-9A-Fa-f]{4}|([^#]+))\]$/;
const PATCH_FILE_RE = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm;
const PATCH_MOVE_RE = /^\*\*\* Move to: (.+)$/gm;

/** Same contract as omp's `unwrapHashlineHeaderPath`: `[path#TAG]` -> `path`. */
export function unwrapHashlineHeader(target: string): string {
	const match = HASHLINE_HEADER_RE.exec(target.trimEnd());
	return match ? (match[1] ?? match[2] ?? target) : target;
}

function strings(value: unknown): string[] {
	if (typeof value === "string" && value.length > 0) return [value];
	if (Array.isArray(value)) return value.filter((v): v is string => typeof v === "string" && v.length > 0);
	return [];
}

/**
 * Target paths of a file-mutating call, or `undefined` when the tool does not mutate files.
 * An empty array means "mutating, targets unknown" and is gated.
 */
export function mutationTargets(toolName: string, input: Record<string, unknown>): string[] | undefined {
	if (!MUTATING_TOOLS.has(toolName)) return undefined;
	const targets = [...strings(input.path), ...strings(input.paths), ...strings(input.file_path)];
	if (targets.length === 0) {
		const patch = typeof input.input === "string" ? input.input : typeof input.patch === "string" ? input.patch : "";
		for (const re of [PATCH_FILE_RE, PATCH_MOVE_RE]) {
			re.lastIndex = 0;
			for (let m = re.exec(patch); m; m = re.exec(patch)) {
				if (m[1]) targets.push(m[1].trim());
			}
		}
	}
	return [...new Set(targets.map(unwrapHashlineHeader))];
}

function globToRegExp(glob: string): RegExp {
	let re = "";
	for (let i = 0; i < glob.length; i++) {
		const ch = glob[i] ?? "";
		if (ch === "*") {
			if (glob[i + 1] === "*") {
				i++;
				if (glob[i + 1] === "/") {
					i++;
					re += "(?:.*/)?";
				} else {
					re += ".*";
				}
			} else {
				re += "[^/]*";
			}
		} else if (ch === "?") {
			re += "[^/]";
		} else {
			re += ch.replace(/[\\^$+.()|[\]{}]/g, "\\$&");
		}
	}
	return new RegExp(`^${re}$`);
}

/** Project-relative POSIX path, or `undefined` when the target lies outside `cwd`. */
export function relativeTarget(cwd: string, target: string): string | undefined {
	const abs = path.resolve(cwd, target.startsWith("~/") ? path.join(process.env.HOME ?? "~", target.slice(2)) : target);
	const rel = path.relative(cwd, abs);
	if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) return undefined;
	return rel.split(path.sep).join("/");
}

export function matchesAny(relPath: string, patterns: readonly string[]): boolean {
	for (const pattern of patterns) {
		const normalized = pattern.replace(/^\.\//, "");
		if (globToRegExp(normalized).test(relPath)) return true;
	}
	return false;
}

/** True when every target is either outside the project or matches an allowed pattern. */
export function allTargetsAllowed(cwd: string, targets: readonly string[], allowPaths: readonly string[]): boolean {
	if (targets.length === 0) return false;
	for (const target of targets) {
		const rel = relativeTarget(cwd, target);
		if (rel === undefined) continue;
		if (!matchesAny(rel, allowPaths)) return false;
	}
	return true;
}

// ---------------------------------------------------------------------------
// bash classification
// ---------------------------------------------------------------------------

const READONLY_COMMANDS: ReadonlySet<string> = new Set([
	"bd", "ls", "cat", "head", "tail", "grep", "rg", "fd", "find", "pwd", "echo", "printf", "wc", "which", "type",
	"file", "stat", "du", "df", "tree", "diff", "sort", "uniq", "cut", "jq", "env", "date", "true", "test", "[",
	"cd", "less", "more", "bat", "eza", "ps", "whoami", "uname", "basename", "dirname", "realpath", "sleep",
]);
const READONLY_GIT: ReadonlySet<string> = new Set([
	"status", "log", "diff", "show", "branch", "remote", "rev-parse", "ls-files", "blame", "describe", "shortlog",
	"grep", "cat-file", "config", "tag", "stash", "worktree", "reflog", "fetch",
]);
const ENV_ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const WRITE_REDIRECT_RE = /(^|[^0-9&>])>{1,2}\s*(?!\/dev\/null|&)\S/;

/** Split a command line into simple-command word lists. Quote-aware enough for classification. */
export function splitCommands(command: string): string[][] {
	const commands: string[][] = [];
	let words: string[] = [];
	let word = "";
	let inWord = false;
	let quote: string | undefined;
	const pushWord = () => {
		if (inWord) words.push(word);
		word = "";
		inWord = false;
	};
	const pushCommand = () => {
		pushWord();
		if (words.length > 0) commands.push(words);
		words = [];
	};
	const add = (text: string | undefined) => {
		word += text ?? "";
		inWord = true;
	};
	for (let i = 0; i < command.length; i++) {
		const ch = command[i] ?? "";
		if (quote) {
			if (ch === quote) quote = undefined;
			else if (ch === "\\" && quote === '"' && i + 1 < command.length) add(command[++i]);
			else add(ch);
		} else if (ch === '"' || ch === "'") {
			quote = ch;
			inWord = true;
		} else if (ch === "\\" && i + 1 < command.length) {
			add(command[++i]);
		} else if (ch === ";" || ch === "\n" || ch === "|" || ch === "&") {
			if (ch === "&" && (command[i - 1] === ">" || command[i + 1] === ">")) {
				add(ch);
				continue;
			}
			pushCommand();
		} else if (ch === " " || ch === "\t" || ch === "(" || ch === ")" || ch === "{" || ch === "}") {
			pushWord();
		} else {
			add(ch);
		}
	}
	pushCommand();
	return commands.map(c => {
		let start = 0;
		while (start < c.length && ENV_ASSIGN_RE.test(c[start] ?? "")) start++;
		return c.slice(start);
	}).filter(c => c.length > 0);
}

/** `bd` invocations inside a bash command line, as argv without the leading `bd`. */
export function bdInvocations(command: string): string[][] {
	return splitCommands(command)
		.filter(words => path.basename(words[0] ?? "") === "bd")
		.map(words => words.slice(1));
}

export function isBdCommand(command: string): boolean {
	return bdInvocations(command).length > 0;
}

/** Conservative: anything not recognizably read-only counts as mutating. */
export function bashLooksMutating(command: string): boolean {
	if (WRITE_REDIRECT_RE.test(command)) return true;
	const commands = splitCommands(command);
	if (commands.length === 0) return false;
	for (const words of commands) {
		const name = path.basename(words[0] ?? "");
		if (name === "git") {
			const sub = words.slice(1).find(w => !w.startsWith("-"));
			if (!sub || !READONLY_GIT.has(sub)) return true;
			if ((sub === "stash" || sub === "worktree" || sub === "tag" || sub === "branch" || sub === "config" || sub === "remote") && words.length > 2) {
				const rest = words.slice(words.indexOf(sub) + 1).filter(w => !w.startsWith("-"));
				if (rest.length > 0 && !(rest[0] === "list" || rest[0] === "show" || rest[0] === "get")) return true;
			}
			continue;
		}
		if (name === "sed" && !words.some(w => /^-[a-zA-Z]*i/.test(w) || w === "--in-place")) continue;
		if (name === "find" && words.some(w => w === "-delete" || w === "-exec" || w === "-execdir")) return true;
		if (!READONLY_COMMANDS.has(name)) return true;
	}
	return false;
}

// ---------------------------------------------------------------------------
// decision
// ---------------------------------------------------------------------------

export interface GateInput {
	level: FactoryConfig["level"];
	health: BdHealth;
	toolName: string;
	input: Record<string, unknown>;
	cwd: string;
	strict: FactoryConfig["strict"];
	hasClaim: boolean;
	nudgedThisTurn: boolean;
	ready: readonly Bead[];
}

export type GateDecision =
	| { kind: "pass" }
	| { kind: "nudge"; text: string }
	| { kind: "block"; reason: string };

const PASS: GateDecision = { kind: "pass" };

export function decide(g: GateInput): GateDecision {
	if (g.level === "off" || g.health !== "ready") return PASS;

	let targets: string[] | undefined;
	if (g.toolName === "bash") {
		if (!g.strict.gateBash) return PASS;
		const command = typeof g.input.command === "string" ? g.input.command : "";
		if (!bashLooksMutating(command)) return PASS;
		targets = [];
	} else {
		targets = mutationTargets(g.toolName, g.input);
		if (targets === undefined) return PASS;
	}

	if (allTargetsAllowed(g.cwd, targets, g.strict.allowPaths)) return PASS;
	if (g.hasClaim) return PASS;

	if (g.level === "nudge") return g.nudgedThisTurn ? PASS : { kind: "nudge", text: NUDGE_TEXT };
	return { kind: "block", reason: blockReason(g.ready) };
}
