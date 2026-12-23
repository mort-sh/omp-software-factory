/**
 * Pure tool_call classification and decisions. No I/O, no host imports:
 * the tool_call hook is fail-closed, so everything here must be fast and total.
 */
import * as path from "node:path";
import type { BdHealth, Bead, Tracker } from "./bd.ts";
import type { FactoryConfig } from "./config.ts";
import { blockReason, nudgeText } from "./protocol.ts";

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
	// Patch headers are always unioned in: an explicit `path` must not hide the real targets.
	const patch = typeof input.input === "string" ? input.input : typeof input.patch === "string" ? input.patch : "";
	for (const re of [PATCH_FILE_RE, PATCH_MOVE_RE]) {
		re.lastIndex = 0;
		for (let m = re.exec(patch); m; m = re.exec(patch)) {
			if (m[1]) targets.push(m[1].trim());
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

/**
 * Project-relative POSIX path (`""` for the root itself), or `undefined` when
 * the target lies outside `root`. Lexical only: no filesystem access.
 */
function absoluteTarget(base: string, target: string): string {
	return path.resolve(base, target.startsWith("~/") ? path.join(process.env.HOME ?? "~", target.slice(2)) : target);
}

export function relativeTarget(root: string, target: string): string | undefined {
	const abs = absoluteTarget(root, target);
	const rel = path.relative(root, abs);
	if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return undefined;
	return rel.split(path.sep).join("/");
}

export function matchesAny(relPath: string, patterns: readonly string[]): boolean {
	for (const pattern of patterns) {
		const normalized = pattern.replace(/^\.\//, "");
		const dir = normalized.replace(/\/+$/, "");
		if (normalized.endsWith("/")) {
			if (globToRegExp(`${dir}/**`).test(relPath)) return true;
			continue;
		}
		if (globToRegExp(normalized).test(relPath)) return true;
		// A bare name without glob characters also covers a directory of that name.
		if (!/[*?]/.test(normalized) && relPath.startsWith(`${dir}/`)) return true;
	}
	return false;
}

/**
 * True when every target is either outside the project or matches an allowed pattern.
 * `roots` lists the project directory in every spelling to compare against
 * (as given, and symlink-resolved); a target inside any of them is in-project.
 */
export function allTargetsAllowed(roots: string | readonly string[], targets: readonly string[], allowPaths: readonly string[]): boolean {
	if (targets.length === 0) return false;
	const rootList = typeof roots === "string" ? [roots] : roots;
	const primary = rootList[0] ?? "/";
	for (const target of targets) {
		let rel: string | undefined;
		for (const root of rootList) {
			// Relative targets resolve against the primary root only.
			rel = relativeTarget(root, absoluteTarget(primary, target));
			if (rel !== undefined) break;
		}
		if (rel === undefined) continue;
		if (rel === "" || !matchesAny(rel, allowPaths)) return false;
	}
	return true;
}

// ---------------------------------------------------------------------------
// bash classification
// ---------------------------------------------------------------------------

const READONLY_COMMANDS: ReadonlySet<string> = new Set([
	"br", "bd", "ls", "cat", "head", "tail", "grep", "rg", "fd", "find", "pwd", "echo", "printf", "wc", "which", "type",
	"file", "stat", "du", "df", "tree", "diff", "sort", "uniq", "cut", "jq", "date", "true", "false", "test", "[",
	"cd", "less", "more", "bat", "eza", "ps", "whoami", "uname", "basename", "dirname", "realpath", "sleep", "sed",
	"fi", "done", "esac",
]);
const READONLY_GIT: ReadonlySet<string> = new Set([
	"status", "log", "diff", "show", "rev-parse", "ls-files", "blame", "describe", "shortlog", "grep", "cat-file",
	"reflog", "fetch",
]);
/** git subcommands that are read-only only in their listing forms. */
const GIT_LISTING: ReadonlySet<string> = new Set(["branch", "tag", "remote", "stash", "worktree"]);
const GIT_LIST_WORDS: ReadonlySet<string> = new Set(["list", "show", "get-url"]);
const GIT_VALUE_OPTS: ReadonlySet<string> = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace"]);
const SHELL_PREFIXES: ReadonlySet<string> = new Set([
	"if", "then", "else", "elif", "do", "while", "until", "!", "time", "command", "exec", "nohup", "builtin",
]);
const ENV_ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;

export interface ShellParse {
	/** Simple commands as word lists, with wrappers (`env`, `timeout`, `if`, assignments) stripped. */
	commands: string[][];
	/** True when the line redirects output to a real file or uses command substitution. */
	writes: boolean;
}

function stripWrappers(words: string[]): string[] {
	let i = 0;
	for (;;) {
		const word = words[i];
		if (word === undefined) break;
		if (ENV_ASSIGN_RE.test(word) || SHELL_PREFIXES.has(word)) {
			i++;
		} else if (word === "env") {
			i++;
			while (i < words.length && (words[i]?.startsWith("-") || ENV_ASSIGN_RE.test(words[i] ?? ""))) i++;
		} else if (word === "timeout") {
			i++;
			while (i < words.length && words[i]?.startsWith("-")) i++;
			i++; // duration
		} else {
			break;
		}
	}
	return words.slice(i);
}

/** Quote-aware split of a bash command line. Good enough to classify; not a full parser. */
export function parseShell(command: string): ShellParse {
	const commands: string[][] = [];
	let writes = false;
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
	const isBreak = (c: string | undefined) => c === undefined || /[\s;|&()<>]/.test(c);

	for (let i = 0; i < command.length; i++) {
		const ch = command[i] ?? "";
		if (quote) {
			if (ch === quote) quote = undefined;
			else if (quote === '"' && (ch === "`" || (ch === "$" && command[i + 1] === "("))) {
				writes = true;
				add(ch);
			} else if (ch === "\\" && quote === '"' && i + 1 < command.length) add(command[++i]);
			else add(ch);
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			inWord = true;
		} else if (ch === "\\" && i + 1 < command.length) {
			add(command[++i]);
		} else if (ch === "#" && !inWord) {
			while (i + 1 < command.length && command[i + 1] !== "\n") i++;
		} else if (ch === "`" || (ch === "$" && command[i + 1] === "(")) {
			writes = true;
			add(ch);
		} else if (ch === ">" || (ch === "&" && command[i + 1] === ">")) {
			// Redirect. A numeric word right before it is the fd, not an argument.
			if (inWord && /^[0-9]+$/.test(word)) {
				word = "";
				inWord = false;
			} else {
				pushWord();
			}
			if (ch === "&") i++;
			if (command[i + 1] === ">") i++;
			if (command[i + 1] === "&") {
				i++;
				let fd = "";
				while (!isBreak(command[i + 1])) fd += command[++i];
				if (!/^[0-9]+$|^-$/.test(fd)) writes = true;
				continue;
			}
			while (command[i + 1] === " " || command[i + 1] === "\t") i++;
			let target = "";
			let q: string | undefined;
			while (i + 1 < command.length) {
				const c = command[i + 1] ?? "";
				if (q) {
					if (c === q) q = undefined;
					else target += c;
				} else if (c === '"' || c === "'") q = c;
				else if (isBreak(c)) break;
				else target += c;
				i++;
			}
			if (target !== "/dev/null") writes = true;
		} else if (ch === ";" || ch === "\n" || ch === "|" || ch === "&") {
			pushCommand();
		} else if (ch === " " || ch === "\t" || ch === "\r" || ch === "(" || ch === ")" || ch === "{" || ch === "}" || ch === "<") {
			pushWord();
		} else {
			add(ch);
		}
	}
	pushCommand();
	return { commands: commands.map(stripWrappers).filter(c => c.length > 0), writes };
}

export function splitCommands(command: string): string[][] {
	return parseShell(command).commands;
}

/** `br` and `bd` invocations inside a bash command line, as argv without the command itself. */
export function bdInvocations(command: string): string[][] {
	return splitCommands(command)
		.filter(words => /^(?:br|bd)$/.test(path.basename(words[0] ?? "")))
		.map(words => words.slice(1));
}

export function isBdCommand(command: string): boolean {
	return bdInvocations(command).length > 0;
}

function gitLooksMutating(words: readonly string[]): boolean {
	let i = 1;
	while (i < words.length && words[i]?.startsWith("-")) i += GIT_VALUE_OPTS.has(words[i] ?? "") ? 2 : 1;
	const sub = words[i];
	if (!sub) return false;
	const rest = words.slice(i + 1);
	const positionals = rest.filter(w => !w.startsWith("-"));
	if (READONLY_GIT.has(sub)) return false;
	if (sub === "config") {
		if (rest.some(w => /^--(get|list)|^-l$/.test(w)) || positionals[0] === "get" || positionals[0] === "list") return false;
		return positionals.length !== 1;
	}
	if (GIT_LISTING.has(sub)) {
		if (positionals.length === 0) return sub === "stash" || sub === "worktree" || rest.some(w => /^-[dDmMcC]$|^--(delete|move|copy|force)$/.test(w));
		return !GIT_LIST_WORDS.has(positionals[0] ?? "");
	}
	return true;
}

/** Conservative: anything not recognizably read-only counts as mutating. */
export function bashLooksMutating(command: string): boolean {
	const parsed = parseShell(command);
	if (parsed.writes) return true;
	for (const words of parsed.commands) {
		const name = path.basename(words[0] ?? "");
		if (words.some(w => w.startsWith("--output"))) return true;
		if (name === "git") {
			if (gitLooksMutating(words)) return true;
			continue;
		}
		if (name === "sed" && words.some(w => /^-[a-zA-Z]*i/.test(w) || w.startsWith("--in-place"))) return true;
		if (name === "find" && words.some(w => /^-(delete|exec|execdir|ok|fprint)/.test(w))) return true;
		if (name === "sort" && words.some(w => /^-[a-zA-Z]*o/.test(w))) return true;
		if (!READONLY_COMMANDS.has(name)) return true;
	}
	return false;
}

// ---------------------------------------------------------------------------
// decision
// ---------------------------------------------------------------------------

export interface GateInput {
	/** Names the command in the nudge and block texts; `br` when unset. */
	tracker?: Tracker;
	level: FactoryConfig["level"];
	health: BdHealth;
	toolName: string;
	input: Record<string, unknown>;
	cwd: string;
	/** Symlink-resolved project directory, when it differs from `cwd`. */
	realCwd?: string;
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

	if (allTargetsAllowed(g.realCwd && g.realCwd !== g.cwd ? [g.cwd, g.realCwd] : [g.cwd], targets, g.strict.allowPaths)) return PASS;
	if (g.hasClaim) return PASS;

	if (g.level === "nudge") return g.nudgedThisTurn ? PASS : { kind: "nudge", text: nudgeText(g.tracker) };
	return { kind: "block", reason: blockReason(g.ready, g.tracker) };
}
