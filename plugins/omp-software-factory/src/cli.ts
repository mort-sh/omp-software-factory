/**
 * The `/factory` grammar: parsing, help text, argument completion and "did you mean". Pure: no I/O and
 * no host imports. Subcommands, keys and known flags are case-insensitive; values, globs and script
 * commands keep their case and their `--flags`.
 */
import {
	BUILTIN_PRESET_NAMES,
	BUILTIN_PRESETS,
	DEFAULTS,
	findSetting,
	isLevel,
	type Level,
	NAME_RE,
	parseSetting,
	readSetting,
	type Scope,
	SETTINGS,
	type SettingKey,
	type SettingValue,
} from "./config.ts";

export type Topic = "level" | "status" | "setup" | "config" | "preset" | "script" | "run" | "debug" | "help";

export type ParsedCommand =
	| { kind: "hub" }
	| { kind: "level"; level: Level; scope: Scope }
	| { kind: "reset" }
	| { kind: "status" }
	| { kind: "setup"; yes: boolean; stealth: boolean }
	| { kind: "help"; topic?: Topic }
	| { kind: "config-list" }
	| { kind: "config-get"; key: SettingKey }
	| { kind: "config-set"; key: SettingKey; value: SettingValue; scope: Scope }
	| { kind: "config-unset"; key: SettingKey; scope: Scope }
	| { kind: "config-add" | "config-remove"; key: SettingKey; item: string; scope: Scope }
	| { kind: "preset-list" }
	| { kind: "preset-apply"; name: string; scope: Scope }
	| { kind: "preset-save" | "preset-delete"; name: string }
	| { kind: "script-list" }
	| { kind: "script-add"; name: string; command: string; check: boolean; scope: Scope }
	| { kind: "script-remove"; name: string; scope: Scope }
	| { kind: "run"; name: string }
	/** `on` undefined: flip the value in effect. */
	| { kind: "debug"; on?: boolean; scope: Scope }
	| { kind: "error"; message: string; topic?: Topic };

/** Names the parser and completion need beyond the static grammar. */
export interface Catalog {
	/** Every preset, built-ins first. */
	presets: readonly string[];
	/** User presets only (the deletable ones). */
	userPresets: readonly string[];
	/** Effective script names. */
	scripts: readonly string[];
	/** Effective `strict.allowPaths`, offered by `config remove`. */
	allowPaths: readonly string[];
	/** Each script's command, shown beside its name. */
	commands?: Readonly<Record<string, string>>;
	/** Each setting's value in effect, as it would be typed (offered for keys without fixed choices). */
	current?: Readonly<Partial<Record<SettingKey, SettingValue>>>;
}

export const BASE_CATALOG: Catalog = { presets: BUILTIN_PRESET_NAMES, userPresets: [], scripts: [], allowPaths: [] };

interface Subcommand {
	name: string;
	topic: Topic;
	summary: string;
}

const SUBCOMMANDS: readonly Subcommand[] = [
	{ name: "status", topic: "status", summary: "settings, tracker health and the bead queue" },
	{ name: "off", topic: "level", summary: "level off: inert apart from /factory" },
	{ name: "nudge", topic: "level", summary: "level nudge: inject bead state, remind, never block" },
	{ name: "strict", topic: "level", summary: "level strict: block edits until a bead is claimed" },
	{ name: "reset", topic: "level", summary: "drop the project level, inherit the global one" },
	{ name: "setup", topic: "setup", summary: "set up Beads in this project" },
	{ name: "config", topic: "config", summary: "read and change settings" },
	{ name: "preset", topic: "preset", summary: "apply, save or delete a preset" },
	{ name: "script", topic: "script", summary: "list, add or remove scripts" },
	{ name: "run", topic: "run", summary: "run a script" },
	{ name: "debug", topic: "debug", summary: "pop up tracker problems as notices (toggle, or on|off)" },
	{ name: "help", topic: "help", summary: "short help, or help <topic>" },
];

const SUBCOMMAND_NAMES = SUBCOMMANDS.map(s => s.name);
const TOPICS: readonly Topic[] = ["level", "status", "setup", "config", "preset", "script", "run", "debug", "help"];
const CONFIG_VERBS = ["unset", "add", "remove"];
const DEBUG_WORDS: Readonly<Record<string, boolean>> = { on: true, off: false, true: true, false: false };
const PRESET_VERBS = ["save", "delete"];
const SCRIPT_VERBS = ["add", "remove"];

/** Flags each topic accepts. `script add` also takes `--check`. */
const FLAGS: Record<Topic, readonly string[]> = {
	level: ["--global"],
	status: [],
	setup: ["--yes", "--stealth"],
	config: ["--global"],
	preset: ["--global"],
	script: ["--global"],
	run: [],
	debug: ["--global"],
	help: [],
};
const SCRIPT_ADD_FLAGS = ["--check", "--global"];

const FLAG_HELP: Readonly<Record<string, string>> = {
	"--global": "the global file (every project) instead of this project",
	"--yes": "no questions: run br init (or bd init)",
	"--stealth": "keep .beads/ out of git",
	"--check": "list the script to the agent as a check before closing a bead",
};

const TOPIC_HELP: Readonly<Record<Topic, string>> = {
	level: "off, nudge, strict and reset",
	status: "what /factory status shows",
	setup: "guided setup and --yes",
	config: "every setting and how to change it",
	preset: "apply, save and delete presets",
	script: "add, remove and list scripts",
	run: "run a script",
	debug: "tracker problem notices",
	help: "the short help",
};

const LEVEL_HELP: Readonly<Record<Level, string>> = {
	off: "inert apart from /factory",
	nudge: "inject bead state, remind on unclaimed edits, never block",
	strict: "block file edits until a bead is claimed",
};

/** A value as it is typed on the command line: lists as words, the empty value as `""`. */
function typedValue(value: SettingValue): string {
	if (Array.isArray(value)) return value.length > 0 ? value.join(" ") : '""';
	return value === "" ? '""' : String(value);
}

/** What `config <key> ` offers: each choice with what it means, or the value in effect and the default. */
function valueCandidates(key: SettingKey, catalog: Catalog): Candidate[] {
	const setting = findSetting(key);
	if (!setting) return [];
	if (setting.kind === "enum") return setting.choices.map(value => ({ value, description: LEVEL_HELP[value as Level] ?? setting.summary }));
	if (setting.kind === "boolean") return [{ value: "true", description: setting.summary }, { value: "false", description: "off" }];
	const fallback = typedValue(readSetting(DEFAULTS, key) as SettingValue);
	const current = catalog.current?.[key];
	const now = current === undefined ? undefined : typedValue(current);
	if (now === undefined || now === fallback) return [{ value: fallback, description: now === undefined ? "default" : "current, default" }];
	return [
		{ value: now, description: "current" },
		{ value: fallback, description: "default" },
	];
}

// ---------------------------------------------------------------------------
// Help
// ---------------------------------------------------------------------------

const USAGE: Record<Topic, readonly string[]> = {
	level: [
		"/factory off|nudge|strict [--global]   set the level for this project (--global: the global default)",
		"/factory reset                         drop the project level and inherit the global one",
	],
	status: ["/factory status   re-check the tracker, then show each layer's level, tracker health and the bead queue"],
	setup: [
		"/factory setup                     guided: find br or bd (with install help), init, pick a level or preset",
		"/factory setup --yes [--stealth]   no questions: init only (--stealth keeps .beads/ out of git)",
	],
	config: [
		"/factory config                                   every setting, its value and the layer it comes from",
		"/factory config <key>                             one setting, layer by layer",
		"/factory config <key> <value> [--global]          set it in this project (--global: the global file)",
		"/factory config unset <key> [--global]            remove it from that layer; the next layer shows through",
		"/factory config add|remove strict.allowPaths <glob> [--global]   edit the list one glob at a time",
	],
	preset: [
		"/factory preset                     list presets; * marks the one matching the current settings",
		"/factory preset <name> [--global]   apply a preset to this project (--global: the global file)",
		"/factory preset save <name>         save the current settings as a user preset (global file, every project)",
		"/factory preset delete <name>       delete a user preset",
	],
	script: [
		"/factory script                                             list scripts",
		"/factory script add [--check] [--global] <name> <command…>   add or replace a script",
		"/factory script remove <name> [--global]                    remove a script from that layer",
		"/factory run <name>                                         run a script and show its output",
	],
	run: ["/factory run <name>   run a script in the project directory and show its output and exit status"],
	debug: ["/factory debug [on|off] [--global]   pop up tracker problems as notices (no argument: toggle; --global: the global file)"],
	help: ["/factory help [<topic>]   topics: level, status, setup, config, preset, script, run, debug"],
};

const DETAILS: Record<Topic, readonly string[]> = {
	level: [
		"  off     inert apart from /factory (default)",
		"  nudge   inject bead state, remind once per turn on unclaimed edits, never block",
		"  strict  block file edits until this session holds a claimed bead",
		`The shortcut (${DEFAULTS.shortcut} unless changed) cycles the project level.`,
	],
	status: [],
	setup: [
		"Setup never installs br or bd on its own: the guided flow shows the install commands and runs one only after you confirm.",
		"Running it again on a set-up project changes nothing.",
	],
	config: ["Keys:", ...SETTINGS.map(s => `  ${s.key.padEnd(18)} ${s.accepts}; ${s.summary}${s.restart ? " (restart omp to apply)" : ""}`), 'add/remove start from the inherited list when the layer has none. "" sets an empty list.'],
	preset: [
		`Built-in: ${BUILTIN_PRESETS.map(p => `${p.name} (${p.summary})`).join("; ")}.`,
		"A preset sets level, strict.gateBash, stopGate and widget, nothing else; applying one says what changed.",
		"User presets capture those four keys and live in the global file, so every project sees them.",
	],
	script: [
		"Options go before the name; everything after the name is the command, exactly as typed (run with sh -c).",
		"Names: lowercase letters, digits, - and _. A project script replaces a global one of the same name.",
		"--check marks a check: the agent is told to run checks before closing a bead.",
	],
	run: ["Runs from the project directory with a 10 minute timeout. Scripts: /factory script."],
	debug: [
		"Off (default): tracker problems show only in the status line (factory: br error); /factory status has the detail.",
		"On: they also pop up as warnings, with the tracker's error message. Same as /factory config debug true|false.",
	],
	help: [],
};

/** `/factory help`: short and grouped. */
export function overviewText(): string {
	return [
		"software factory: Beads work tracking for omp. /factory alone opens the control panel.",
		"  level     /factory off|nudge|strict [--global] · /factory reset",
		"  status    /factory status",
		"  setup     /factory setup [--yes] [--stealth]",
		"  settings  /factory config [<key> [<value>]] [--global]",
		"  presets   /factory preset [<name>] [--global]",
		"  scripts   /factory script · /factory run <name>",
		"  debug     /factory debug [on|off] [--global]",
		"Details: /factory help <level|status|setup|config|preset|script|run|debug>",
	].join("\n");
}

/** `/factory help <topic>`: every form of one subcommand, with details. */
export function topicText(topic: Topic): string {
	return [...USAGE[topic], ...DETAILS[topic]].join("\n");
}

/** An error in one line (`factory: …`), then where to read more. */
export function errorText(message: string, topic?: Topic): string {
	return `factory: ${message}\nsee /factory help${topic && topic !== "help" ? ` ${topic}` : ""}`;
}

// ---------------------------------------------------------------------------
// Did you mean
// ---------------------------------------------------------------------------

function editDistance(a: string, b: string): number {
	const row = Array.from({ length: b.length + 1 }, (_, j) => j);
	for (let i = 1; i <= a.length; i++) {
		let diagonal = row[0] as number;
		row[0] = i;
		for (let j = 1; j <= b.length; j++) {
			const above = row[j] as number;
			row[j] = Math.min(above + 1, (row[j - 1] as number) + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
			diagonal = above;
		}
	}
	return row[b.length] as number;
}

/** The candidate closest to `input` (case-insensitive; a dotted key also matches by its last part), if close enough. */
export function closest(input: string, candidates: readonly string[]): string | undefined {
	const needle = input.toLowerCase();
	let best: string | undefined;
	let bestScore = Number.POSITIVE_INFINITY;
	for (const candidate of candidates) {
		const forms = [candidate.toLowerCase(), candidate.toLowerCase().split(".").pop() ?? ""];
		for (const form of forms) {
			const score = needle.length > 0 && form.startsWith(needle) ? 0 : editDistance(needle, form);
			if (score < bestScore) {
				best = candidate;
				bestScore = score;
			}
		}
	}
	return bestScore <= Math.max(2, Math.floor(needle.length / 3)) ? best : undefined;
}

function unknown(what: string, input: string, candidates: readonly string[]): string {
	const match = closest(input, candidates);
	if (match) return `unknown ${what} "${input}". Did you mean "${match}"?`;
	return candidates.length > 0 ? `unknown ${what} "${input}". Expected one of: ${candidates.join(", ")}.` : `unknown ${what} "${input}".`;
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

interface Token {
	text: string;
	/** Offset just past the token in the input. */
	end: number;
	/** An unquoted `--word`. */
	flag: boolean;
}

/** Split on whitespace; `"…"` and `'…'` group words (no escapes), so `""` is an empty value. */
function tokenize(input: string): Token[] {
	const tokens: Token[] = [];
	let i = 0;
	while (i < input.length) {
		if (/\s/.test(input[i] as string)) {
			i++;
			continue;
		}
		let text = "";
		let quoted = false;
		while (i < input.length && !/\s/.test(input[i] as string)) {
			const ch = input[i] as string;
			if (ch === '"' || ch === "'") {
				const close = input.indexOf(ch, i + 1);
				const stop = close < 0 ? input.length : close;
				text += input.slice(i + 1, stop);
				i = close < 0 ? input.length : close + 1;
				quoted = true;
			} else {
				text += ch;
				i++;
			}
		}
		tokens.push({ text, end: i, flag: !quoted && text.startsWith("--") });
	}
	return tokens;
}

const error = (message: string, topic?: Topic): ParsedCommand => ({ kind: "error", message, topic });

function unexpected(word: string | undefined, topic: Topic): ParsedCommand | undefined {
	return word === undefined ? undefined : error(`unexpected argument "${word}".`, topic);
}

/** `script add [--check] [--global] <name> <command…>`: the command is the raw text after the name. */
function parseScriptAdd(args: string, tokens: readonly Token[]): ParsedCommand {
	const flags: string[] = [];
	const positional: Token[] = [];
	for (const token of tokens) {
		if (positional.length === 3) break;
		if (token.flag) flags.push(token.text.toLowerCase());
		else positional.push(token);
	}
	const bad = flags.find(f => !SCRIPT_ADD_FLAGS.includes(f));
	if (bad) return error(unknown("option", bad, SCRIPT_ADD_FLAGS), "script");
	const nameToken = positional[2];
	if (!nameToken) return error("missing script name.", "script");
	const name = nameToken.text.toLowerCase();
	if (!NAME_RE.test(name)) return error(`script names use lowercase letters, digits, - and _ (got "${nameToken.text}").`, "script");
	const command = args.slice(nameToken.end).trim();
	if (!command) return error(`missing the command for script "${name}".`, "script");
	return { kind: "script-add", name, command, check: flags.includes("--check"), scope: flags.includes("--global") ? "global" : "project" };
}

function parseConfig(rest: readonly string[], scope: Scope): ParsedCommand {
	const keys = SETTINGS.map(s => s.key);
	const [first, ...more] = rest;
	if (first === undefined) return { kind: "config-list" };
	const verb = first.toLowerCase();
	if (CONFIG_VERBS.includes(verb)) {
		const [keyWord, item, extra] = more;
		if (keyWord === undefined) return error(`missing key after "${verb}".`, "config");
		const setting = findSetting(keyWord);
		if (!setting) return error(unknown("key", keyWord, keys), "config");
		if (verb === "unset") return unexpected(item, "config") ?? { kind: "config-unset", key: setting.key, scope };
		if (setting.kind !== "list") return error(`${setting.key} is not a list; set it with /factory config ${setting.key} <value>.`, "config");
		if (item === undefined || item === "") return error(`missing the glob to ${verb}.`, "config");
		return unexpected(extra, "config") ?? { kind: verb === "add" ? "config-add" : "config-remove", key: setting.key, item, scope };
	}
	const setting = findSetting(first);
	if (!setting) return error(unknown("key", first, [...keys, ...CONFIG_VERBS]), "config");
	if (more.length === 0) return { kind: "config-get", key: setting.key };
	const parsed = parseSetting(setting, more);
	return parsed.ok ? { kind: "config-set", key: setting.key, value: parsed.value, scope } : error(parsed.error, "config");
}

function parsePreset(rest: readonly string[], scope: Scope, catalog: Catalog): ParsedCommand {
	const [first, second, extra] = rest;
	if (first === undefined) return { kind: "preset-list" };
	const verb = first.toLowerCase();
	if (PRESET_VERBS.includes(verb)) {
		if (second === undefined) return error(`missing the preset name to ${verb}.`, "preset");
		const tooMany = unexpected(extra, "preset");
		if (tooMany) return tooMany;
		const name = second.toLowerCase();
		const builtin = BUILTIN_PRESET_NAMES.includes(name);
		if (verb === "save") {
			if (!NAME_RE.test(name)) return error(`preset names use lowercase letters, digits, - and _ (got "${second}").`, "preset");
			if (builtin) return error(`"${name}" is a built-in preset and cannot be overwritten; pick another name.`, "preset");
			// The name as typed: saving normalises it and says the name it saved under.
			return { kind: "preset-save", name: second };
		}
		if (builtin) return error(`"${name}" is a built-in preset and cannot be deleted.`, "preset");
		if (!catalog.userPresets.includes(name)) {
			return error(catalog.userPresets.length > 0 ? unknown("user preset", second, catalog.userPresets) : "there are no user presets to delete", "preset");
		}
		return { kind: "preset-delete", name };
	}
	const tooMany = unexpected(second, "preset");
	if (tooMany) return tooMany;
	if (!catalog.presets.includes(verb)) return error(unknown("preset", first, [...catalog.presets, ...PRESET_VERBS]), "preset");
	return { kind: "preset-apply", name: verb, scope };
}

function scriptName(word: string | undefined, catalog: Catalog, topic: Topic): ParsedCommand | string {
	if (word === undefined) return error(catalog.scripts.length > 0 ? `missing script name. Scripts: ${catalog.scripts.join(", ")}.` : "missing script name; there are no scripts yet.", topic);
	const name = word.toLowerCase();
	if (catalog.scripts.includes(name)) return name;
	return error(catalog.scripts.length > 0 ? unknown("script", word, catalog.scripts) : `unknown script "${word}"; there are no scripts yet. Add one with /factory script add.`, topic);
}

export function parseCommand(args: string, catalog: Catalog = BASE_CATALOG): ParsedCommand {
	const tokens = tokenize(args);
	const words = tokens.filter(t => !t.flag).map(t => t.text);
	const [headWord, ...rest] = words;
	if (headWord === undefined) return tokens.length === 0 ? { kind: "hub" } : error(`missing subcommand before ${tokens[0]?.text}.`);
	const head = headWord.toLowerCase();
	const sub = SUBCOMMANDS.find(s => s.name === head);
	if (!sub) return error(unknown("subcommand", headWord, SUBCOMMAND_NAMES));
	if (head === "script" && rest[0]?.toLowerCase() === "add") return parseScriptAdd(args, tokens);

	const flags = tokens.filter(t => t.flag).map(t => t.text.toLowerCase());
	const allowed = FLAGS[sub.topic];
	const bad = flags.find(f => !allowed.includes(f));
	if (bad) return error(allowed.length > 0 ? unknown("option", bad, allowed) : `/factory ${head} takes no options (got ${bad}).`, sub.topic);
	const scope: Scope = flags.includes("--global") ? "global" : "project";

	switch (sub.topic) {
		case "level":
			if (head === "reset") return unexpected(rest[0], "level") ?? (flags.length > 0 ? error("reset always drops the project level; it takes no options.", "level") : { kind: "reset" });
			return unexpected(rest[0], "level") ?? { kind: "level", level: head as Level, scope };
		case "status":
			return unexpected(rest[0], "status") ?? { kind: "status" };
		case "setup":
			return unexpected(rest[0], "setup") ?? { kind: "setup", yes: flags.includes("--yes"), stealth: flags.includes("--stealth") };
		case "help": {
			const [word, extra] = rest;
			if (word === undefined) return { kind: "help" };
			const topic = TOPICS.find(t => t === word.toLowerCase()) ?? SUBCOMMANDS.find(s => s.name === word.toLowerCase())?.topic;
			if (!topic) return error(unknown("help topic", word, TOPICS), "help");
			return unexpected(extra, "help") ?? { kind: "help", topic };
		}
		case "config":
			return parseConfig(rest, scope);
		case "preset":
			return parsePreset(rest, scope, catalog);
		case "script": {
			const [verb, word, extra] = rest;
			if (verb === undefined) return { kind: "script-list" };
			if (verb.toLowerCase() !== "remove") return error(unknown("script action", verb, SCRIPT_VERBS), "script");
			const name = scriptName(word, catalog, "script");
			if (typeof name !== "string") return name;
			return unexpected(extra, "script") ?? { kind: "script-remove", name, scope };
		}
		case "run": {
			const name = scriptName(rest[0], catalog, "run");
			if (typeof name !== "string") return name;
			return unexpected(rest[1], "run") ?? { kind: "run", name };
		}
		case "debug": {
			const [word, extra] = rest;
			if (word === undefined) return { kind: "debug", scope };
			const lower = word.toLowerCase();
			// Typed text: `constructor` and friends must not read through the prototype.
			const on = Object.hasOwn(DEBUG_WORDS, lower) ? DEBUG_WORDS[lower] : undefined;
			if (on === undefined) return error(unknown("debug value", word, ["on", "off"]), "debug");
			return unexpected(extra, "debug") ?? { kind: "debug", on, scope };
		}
	}
}

// ---------------------------------------------------------------------------
// Completion
// ---------------------------------------------------------------------------

export interface Completion {
	/** The whole argument text after accepting it (the host replaces everything typed after `/factory `). */
	value: string;
	label: string;
	description?: string;
}

interface Candidate {
	value: string;
	description?: string;
}

const plainCandidates = (values: readonly string[]): Candidate[] => values.map(value => ({ value }));

/** Script names with their commands. */
const scriptCandidates = (catalog: Catalog): Candidate[] =>
	catalog.scripts.map(value => ({ value, ...(catalog.commands?.[value] ? { description: catalog.commands[value] } : {}) }));

/** What may come next after `words` (lowercased, flags removed), and which flags apply there. */
function candidates(words: readonly string[], catalog: Catalog): { values: Candidate[]; flags: readonly string[] } {
	const none = { values: [], flags: [] };
	const [head, second, third] = words;
	if (head === undefined) return { values: SUBCOMMANDS.map(s => ({ value: s.name, description: s.summary })), flags: [] };
	const keyCandidates = (filter: (kind: string) => boolean) =>
		SETTINGS.filter(s => filter(s.kind)).map(s => ({ value: s.key, description: s.summary }));
	if (isLevel(head)) return words.length === 1 ? { values: [], flags: FLAGS.level } : none;
	switch (head) {
		case "setup":
			return words.length === 1 ? { values: [], flags: FLAGS.setup } : none;
		case "help":
			return words.length === 1 ? { values: TOPICS.map(value => ({ value, description: TOPIC_HELP[value] })), flags: [] } : none;
		case "config": {
			if (second === undefined) return { values: [...keyCandidates(() => true), ...CONFIG_VERBS.map(v => ({ value: v, description: v === "unset" ? "remove a key from a layer" : `${v} one glob in a list` }))], flags: [] };
			if (second === "unset") return third === undefined ? { values: keyCandidates(() => true), flags: [] } : { values: [], flags: FLAGS.config };
			if (second === "add" || second === "remove") {
				if (third === undefined) return { values: keyCandidates(kind => kind === "list"), flags: [] };
				return words.length === 3 && second === "remove" ? { values: plainCandidates(catalog.allowPaths), flags: [] } : { values: [], flags: FLAGS.config };
			}
			const setting = findSetting(second);
			if (!setting) return none;
			// A key's values come first; flags only once a value is typed.
			return words.length === 2 ? { values: valueCandidates(setting.key, catalog), flags: [] } : { values: [], flags: FLAGS.config };
		}
		case "preset": {
			if (second === undefined) {
				return {
					values: [
						...catalog.presets.map(name => ({ value: name, description: BUILTIN_PRESETS.find(p => p.name === name)?.summary ?? "user preset" })),
						{ value: "save", description: "save the current settings as a user preset (global file)" },
						{ value: "delete", description: "delete a user preset" },
					],
					flags: [],
				};
			}
			if (second === "save" || second === "delete") return words.length === 2 ? { values: plainCandidates(catalog.userPresets), flags: [] } : none;
			return words.length === 2 ? { values: [], flags: FLAGS.preset } : none;
		}
		case "script":
			if (second === undefined) return { values: [{ value: "add", description: "add or replace a script" }, { value: "remove", description: "remove a script" }], flags: [] };
			// After `add <name>` comes the command, which is free text.
			if (second === "add") return words.length === 2 ? { values: plainCandidates(catalog.scripts), flags: SCRIPT_ADD_FLAGS } : none;
			if (second === "remove") return words.length === 2 ? { values: scriptCandidates(catalog), flags: FLAGS.script } : { values: [], flags: FLAGS.script };
			return none;
		case "run":
			return words.length === 1 ? { values: scriptCandidates(catalog), flags: [] } : none;
		case "debug":
			if (words.length === 1) {
				return {
					values: [
						{ value: "on", description: "pop up tracker problems as notices" },
						{ value: "off", description: "tracker problems only in the status line" },
					],
					flags: FLAGS.debug,
				};
			}
			return words.length === 2 ? { values: [], flags: FLAGS.debug } : none;
		default:
			return none;
	}
}

/** Argument completion for `/factory`: every subcommand, key, value, preset, script and flag at every position. */
export function completeArgs(prefix: string, catalog: Catalog): Completion[] | null {
	const tokens = prefix.split(/\s+/).filter(Boolean);
	const partial = /\s$/.test(prefix) || prefix.length === 0 ? "" : (tokens.pop() ?? "");
	const before = prefix.slice(0, prefix.length - partial.length);
	const used = new Set(tokens.filter(t => t.startsWith("--")).map(t => t.toLowerCase()));
	const words = tokens.filter(t => !t.startsWith("--")).map(t => t.toLowerCase());
	const { values, flags } = candidates(words, catalog);
	const needle = partial.toLowerCase();
	const pool = [...values, ...flags.filter(f => !used.has(f)).map(value => ({ value, description: FLAG_HELP[value] }) as Candidate)];
	const items = pool
		.filter(c => c.value.toLowerCase().startsWith(needle))
		.map(c => ({ value: `${before}${c.value} `, label: c.value, ...(c.description ? { description: c.description } : {}) }));
	return items.length > 0 ? items : null;
}
