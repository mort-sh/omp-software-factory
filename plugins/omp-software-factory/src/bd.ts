/**
 * bd adapter: every call goes through an injected exec, uses `--json`, has a
 * short timeout, and never throws. The gate only ever reads `snapshot`.
 */
import * as fs from "node:fs";
import * as path from "node:path";

/** `installing`: the factory is installing bd on its own (a beads-enabled project on a machine without bd). */
export type BdHealth = "ready" | "no-binary" | "no-database" | "error" | "installing";

/** No `bd` on PATH or no Beads database here: one user-facing state, fixed by `/factory setup`. */
export function needsSetup(health: BdHealth): boolean {
	return health === "no-binary" || health === "no-database";
}

export interface Bead {
	id: string;
	title: string;
	status: string;
	priority: number;
	type: string;
	assignee?: string;
}

export interface Snapshot {
	ready: Bead[];
	inProgress: Bead[];
	blockedCount: number;
	/** When the refresh that produced this snapshot started (ms). */
	startedAt: number;
	fetchedAt: number;
	stale: boolean;
}

export interface ExecLikeResult {
	stdout: string;
	stderr: string;
	code: number;
	killed?: boolean;
}
export type ExecLike = (
	command: string,
	args: string[],
	options?: { cwd?: string; timeout?: number; signal?: AbortSignal },
) => Promise<ExecLikeResult>;

export type BdResult<T = unknown> = { ok: true; data: T } | { ok: false; reason: string };

export const EMPTY_SNAPSHOT: Snapshot = {
	ready: [],
	inProgress: [],
	blockedCount: 0,
	startedAt: 0,
	fetchedAt: 0,
	stale: true,
};

/** The package's one object guard: a non-null, non-array object. */
export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parse bd JSON from stdout, tolerating leading warnings or trailing noise. */
export function parseJson(text: string): BdResult {
	const trimmed = text.trim();
	if (trimmed.length === 0) return { ok: false, reason: "empty output" };
	try {
		return { ok: true, data: JSON.parse(trimmed) };
	} catch {
		// Fall through: look for the first line that opens a JSON document.
	}
	const match = /^[[{]/m.exec(trimmed);
	if (match) {
		try {
			return { ok: true, data: JSON.parse(trimmed.slice(match.index)) };
		} catch {
			// Trailing text after the document (`bd bootstrap` prints progress lines after its plan).
		}
		const [first] = extractJsonDocs(trimmed.slice(match.index));
		if (first !== undefined) return { ok: true, data: first };
	}
	return { ok: false, reason: "unparseable bd output" };
}

/** Every top-level JSON document found in `text`, in order. Tolerates interleaved non-JSON noise. */
export function extractJsonDocs(text: string): unknown[] {
	const docs: unknown[] = [];
	let i = 0;
	while (i < text.length) {
		const ch = text[i];
		if (ch !== "[" && ch !== "{") {
			i++;
			continue;
		}
		let depth = 0;
		let inString = false;
		let end = -1;
		for (let j = i; j < text.length; j++) {
			const c = text[j];
			if (inString) {
				if (c === "\\") j++;
				else if (c === '"') inString = false;
			} else if (c === '"') inString = true;
			else if (c === "[" || c === "{") depth++;
			else if (c === "]" || c === "}") {
				depth--;
				if (depth === 0) {
					end = j;
					break;
				}
			}
		}
		if (end < 0) {
			i++;
			continue;
		}
		try {
			docs.push(JSON.parse(text.slice(i, end + 1)));
			i = end + 1;
		} catch {
			i++;
		}
	}
	return docs;
}

export function toBead(raw: unknown): Bead | undefined {
	if (!isRecord(raw) || typeof raw.id !== "string" || raw.id.length === 0) return undefined;
	const bead: Bead = {
		id: raw.id,
		title: typeof raw.title === "string" ? raw.title : "",
		status: typeof raw.status === "string" ? raw.status : "open",
		priority: typeof raw.priority === "number" ? raw.priority : 2,
		type: typeof raw.issue_type === "string" ? raw.issue_type : "task",
	};
	if (typeof raw.assignee === "string" && raw.assignee.length > 0) bead.assignee = raw.assignee;
	return bead;
}

/** Accepts a bead array, a single bead object, or `{ issues: [...] }`. Unknown shapes yield []. */
export function toBeads(data: unknown): Bead[] {
	const list = Array.isArray(data) ? data : isRecord(data) && Array.isArray(data.issues) ? data.issues : [data];
	const out: Bead[] = [];
	for (const item of list) {
		const bead = toBead(item);
		if (bead) out.push(bead);
	}
	return out;
}

function errorOf(data: unknown): string | undefined {
	if (!isRecord(data) || typeof data.error !== "string") return undefined;
	const failed = Array.isArray(data.failed) ? data.failed.find(isRecord) : undefined;
	return failed && typeof failed.error === "string" ? failed.error : data.error;
}

/** Find the `.beads` directory for `cwd`: `BEADS_DIR` wins, else walk up to the filesystem root. */
export function findBeadsDir(cwd: string, env: Record<string, string | undefined> = process.env): string | undefined {
	const fromEnv = env.BEADS_DIR;
	if (fromEnv) return fs.existsSync(fromEnv) ? fromEnv : undefined;
	let dir = path.resolve(cwd);
	for (; ;) {
		const candidate = path.join(dir, ".beads");
		try {
			if (fs.statSync(candidate).isDirectory()) return candidate;
		} catch {
			// keep walking
		}
		const parent = path.dirname(dir);
		if (parent === dir) return undefined;
		dir = parent;
	}
}

export interface BdAdapterOptions {
	bin?: string;
	timeoutMs?: number;
	env?: Record<string, string | undefined>;
	/** Waits before each retry while bd reports its workspace busy (right after `bd init`, during maintenance). */
	busyRetryMs?: readonly number[];
	/** Wait after a failed automatic `bd bootstrap` before trying again. */
	repairRetryMs?: number;
}

/** One way to install bd, tried in this order by `BdAdapter.install()` and offered by `/factory setup`. */
export interface Installer {
	label: string;
	command: string;
	args: string[];
}

export const INSTALLERS: readonly Installer[] = [
	{ label: "Install with Homebrew", command: "brew", args: ["install", "beads"] },
	{ label: "Install with npm", command: "npm", args: ["install", "-g", "@beads/bd"] },
	{ label: "Install with Go", command: "go", args: ["install", "github.com/steveyegge/beads/cmd/bd@latest"] },
];
export const INSTALL_TIMEOUT_MS = 10 * 60_000;

/** The command line an installer runs, by its label; installers put bd on PATH for every project. */
export function installCommand(label: string): string | undefined {
	const installer = INSTALLERS.find(i => i.label === label);
	return installer ? [installer.command, ...installer.args].join(" ") : undefined;
}

/**
 * Where `name` lives when omp's PATH misses it: omp started from a GUI or a non-login shell,
 * or bd was just installed by Homebrew, npm or `go install`. Existing files only, in search order.
 */
export function fallbackPaths(name: string, env: Record<string, string | undefined>): string[] {
	const home = env.HOME;
	const dirs = [
		env.GOBIN,
		env.GOPATH ? path.join(env.GOPATH, "bin") : undefined,
		home ? path.join(home, "go", "bin") : undefined,
		home ? path.join(home, ".local", "bin") : undefined,
		env.npm_config_prefix ? path.join(env.npm_config_prefix, "bin") : undefined,
		home ? path.join(home, ".npm-global", "bin") : undefined,
		"/opt/homebrew/bin",
		"/usr/local/bin",
		"/home/linuxbrew/.linuxbrew/bin",
	];
	const found: string[] = [];
	for (const dir of dirs) {
		if (!dir) continue;
		const file = path.join(dir, name);
		if (!found.includes(file) && fs.existsSync(file)) found.push(file);
	}
	return found;
}

/** The `issue-prefix` a project declares in `.beads/config.yaml`, if any. */
export function declaredPrefix(beadsDir: string): string | undefined {
	let text: string;
	try {
		text = fs.readFileSync(path.join(beadsDir, "config.yaml"), "utf8");
	} catch {
		return undefined;
	}
	const match = /^issue-prefix:\s*["']?([A-Za-z0-9][A-Za-z0-9_-]*?)["']?\s*(?:#.*)?$/m.exec(text);
	return match?.[1];
}

/** bd holds a workspace lock (`bd init` still finishing, or maintenance): worth a short wait, not an error dump. */
const BUSY_RE = /workspace gate busy|maintenance operation is running/i;
const BUSY_RETRY_MS: readonly number[] = [250, 500, 1000, 2000];
/** `.beads/` is checked in but its database is not (a fresh clone, a new machine): `bd bootstrap` restores it. */
const NO_DATABASE_RE = /no beads database found/i;
const BOOTSTRAP_TIMEOUT_MS = 60_000;
/** After a failed `bd bootstrap`, the next automatic attempt waits this long (one refresh interval). */
const REPAIR_RETRY_MS = 60_000;
const REASON_MAX = 120;
/** `bd dolt push` and `pull` go over the network. */
export const DOLT_NETWORK_TIMEOUT_MS = 60_000;

/** A configured Dolt remote. */
export interface DoltRemote {
	name: string;
	url: string;
}

/** A bd failure as one short line for people: bd's own messages can span lines and carry lock details. */
export function shortReason(text: string): string {
	if (BUSY_RE.test(text)) return "bd is busy (bd init or maintenance still running); try again in a moment";
	const first = text.trim().split("\n")[0]?.trim() ?? "";
	return first.length > REASON_MAX ? `${first.slice(0, REASON_MAX - 1)}…` : first;
}

export class BdAdapter {
	health: BdHealth = "error";
	version: string | undefined;
	beadsDir: string | undefined;
	snapshot: Snapshot = EMPTY_SNAPSHOT;
	lastError: string | undefined;
	/** What the last automatic `bd bootstrap` did, until `takeRepair()` reports it. */
	repaired: string | undefined;

	readonly #exec: ExecLike;
	/** `bd`, or the absolute path found by `fallbackPaths` when PATH misses it. */
	#bin: string;
	readonly #searchFallbacks: boolean;
	#installing: Promise<BdResult<string>> | undefined;
	readonly #timeout: number;
	readonly #env: Record<string, string | undefined>;
	readonly #busyRetry: readonly number[];
	#cwd: string;
	#refreshing: Promise<Snapshot> | undefined;
	#generation = 0;
	readonly #repairRetryMs: number;
	/** The `bd bootstrap` in flight: every caller that finds the database missing waits for this one. */
	#repairing: Promise<string | undefined> | undefined;
	/** Per `.beads` directory, the last failed bootstrap: when, and why. Cleared by a success. */
	readonly #repairFailures = new Map<string, { at: number; reason: string }>();

	constructor(exec: ExecLike, cwd: string, options: BdAdapterOptions = {}) {
		this.#exec = exec;
		this.#cwd = cwd;
		this.#bin = options.bin ?? "bd";
		this.#searchFallbacks = options.bin === undefined;
		this.#timeout = options.timeoutMs ?? 15_000;
		this.#env = options.env ?? process.env;
		this.#busyRetry = options.busyRetryMs ?? BUSY_RETRY_MS;
		this.#repairRetryMs = options.repairRetryMs ?? REPAIR_RETRY_MS;
	}

	get cwd(): string {
		return this.#cwd;
	}

	/** Point at another project. Any in-flight refresh for the old one is discarded. */
	setCwd(cwd: string): void {
		if (cwd === this.#cwd) return;
		this.#cwd = cwd;
		this.#generation++;
		this.#refreshing = undefined;
		this.snapshot = EMPTY_SNAPSHOT;
		this.repaired = undefined;
	}

	/** Run `bd <args> --json`, waiting out a busy workspace for a few seconds at most. Never throws. */
	async run(args: string[], timeoutMs?: number): Promise<BdResult> {
		for (let attempt = 0; ; attempt++) {
			const result = await this.#runOnce(args, timeoutMs);
			const wait = this.#busyRetry[attempt];
			if (result.ok || !("busy" in result) || wait === undefined) return result.ok ? result : { ok: false, reason: shortReason(result.reason) };
			await Bun.sleep(wait);
		}
	}

	async #runOnce(args: string[], timeoutMs?: number): Promise<BdResult | { ok: false; reason: string; busy: true }> {
		let result: ExecLikeResult;
		try {
			result = await this.#exec(this.#bin, [...args, "--json"], { cwd: this.#cwd, timeout: timeoutMs ?? this.#timeout });
		} catch (error) {
			return { ok: false, reason: error instanceof Error ? error.message : String(error) };
		}
		if (result.killed) return { ok: false, reason: "bd timed out" };
		const parsed = parseJson(result.stdout);
		const fromErr = parsed.ok ? undefined : parseJson(result.stderr);
		const data = parsed.ok ? parsed.data : fromErr?.ok ? fromErr.data : undefined;
		const reported = errorOf(data);
		if ((reported || result.code !== 0) && BUSY_RE.test(`${result.stdout}\n${result.stderr}`)) return { ok: false, reason: `${result.stderr}\n${result.stdout}`, busy: true };
		if (reported) return { ok: false, reason: reported };
		if (result.code !== 0) {
			const line = result.stderr.trim().split("\n").find(l => /error/i.test(l)) ?? result.stderr.trim().split("\n").pop();
			return { ok: false, reason: line || `bd exited with code ${result.code}` };
		}
		return parsed.ok ? parsed : { ok: false, reason: parsed.reason };
	}

	get bin(): string {
		return this.#bin;
	}

	/** `bd version` with `bin`; undefined when it cannot run at all. */
	async #probe(bin: string): Promise<ExecLikeResult | undefined> {
		try {
			const probe = await this.#exec(bin, ["version", "--json"], { cwd: this.#cwd, timeout: this.#timeout });
			return probe.code !== 0 && !probe.killed ? undefined : probe;
		} catch {
			return undefined;
		}
	}

	/** Probe the binary and the database. Sets and returns `health`. Never throws. While installing, reports that. */
	async detect(): Promise<BdHealth> {
		if (this.#installing) return this.health;
		this.beadsDir = findBeadsDir(this.#cwd, this.#env);
		let probe = await this.#probe(this.#bin);
		if (!probe && this.#searchFallbacks) {
			for (const candidate of fallbackPaths("bd", this.#env)) {
				probe = await this.#probe(candidate);
				if (probe) {
					this.#bin = candidate;
					break;
				}
			}
		}
		if (!probe) {
			this.version = undefined;
			return this.#setHealth("no-binary");
		}
		if (probe.killed) {
			this.lastError = "bd timed out";
			return this.#setHealth("error");
		}
		const parsed = parseJson(probe.stdout);
		this.version = parsed.ok && isRecord(parsed.data) && typeof parsed.data.version === "string" ? parsed.data.version : undefined;
		if (!this.beadsDir) return this.#setHealth("no-database");
		const snapshot = await this.refresh();
		return this.#setHealth(snapshot.stale ? "error" : "ready");
	}

	/**
	 * Install bd with the first installer present here (Homebrew, npm, Go), then detect again.
	 * Concurrent calls share one run; `health` reads `installing` meanwhile. Ok with the installer's label.
	 */
	install(): Promise<BdResult<string>> {
		this.#installing ??= this.#doInstall().finally(() => {
			this.#installing = undefined;
		});
		return this.#installing;
	}

	async #doInstall(): Promise<BdResult<string>> {
		this.#setHealth("installing");
		const failures: string[] = [];
		let used: string | undefined;
		for (const installer of INSTALLERS) {
			const tool = await this.#findTool(installer.command);
			if (!tool) continue;
			try {
				const run = await this.#exec(tool, installer.args, { cwd: this.#cwd, timeout: INSTALL_TIMEOUT_MS });
				if (run.code === 0 && !run.killed) {
					used = installer.label;
					break;
				}
				failures.push(`${installer.command}: ${run.killed ? "timed out" : shortReason(run.stderr) || `exit ${run.code}`}`);
			} catch (error) {
				failures.push(`${installer.command}: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
		this.#installing = undefined;
		const health = await this.detect();
		if (used && health === "no-binary") return { ok: false, reason: `${used.toLowerCase()} finished, but bd is still not found` };
		if (used) return { ok: true, data: used };
		return {
			ok: false,
			reason: failures.length > 0 ? failures.join("; ") : "no installer found (Homebrew, npm or Go)",
		};
	}

	/** `name` on PATH, else its first fallback location. */
	async #findTool(name: string): Promise<string | undefined> {
		for (const candidate of [name, ...fallbackPaths(name, this.#env)]) {
			try {
				if ((await this.#exec(candidate, ["--version"], { cwd: this.#cwd, timeout: 5000 })).code === 0) return candidate;
			} catch {
				// not here
			}
		}
		return undefined;
	}

	/** The last automatic repair, once: the caller tells the user. */
	takeRepair(): string | undefined {
		const repaired = this.repaired;
		this.repaired = undefined;
		return repaired;
	}

	/**
	 * bd found no database for a project that has a `.beads/` directory: set one up with the non-destructive
	 * `bd bootstrap` (clone from the Dolt remote, restore a backup, import issues.jsonl, or create a fresh one).
	 * Concurrent callers share one run; after a failure the next attempt waits `repairRetryMs`.
	 * Undefined when the database is there now, else why it is not (never bd's raw "no beads database found").
	 */
	#repair(): Promise<string | undefined> {
		this.#repairing ??= this.#doRepair().finally(() => {
			this.#repairing = undefined;
		});
		return this.#repairing;
	}

	async #doRepair(): Promise<string | undefined> {
		const dir = findBeadsDir(this.#cwd, this.#env);
		if (!dir) return "no .beads directory here; run /factory setup";
		this.beadsDir = dir;
		const failed = this.#repairFailures.get(dir);
		if (failed && Date.now() - failed.at < this.#repairRetryMs) return failed.reason;
		const result = await this.run(["bootstrap", "--yes"], BOOTSTRAP_TIMEOUT_MS);
		if (!result.ok) {
			const reason = `bd bootstrap failed: ${result.reason}`;
			this.#repairFailures.set(dir, { at: Date.now(), reason });
			return reason;
		}
		this.#repairFailures.delete(dir);
		const reason = isRecord(result.data) && typeof result.data.reason === "string" ? shortReason(result.data.reason) : undefined;
		this.repaired = `the Beads database was missing, so factory ran bd bootstrap${reason ? ` (${reason})` : ""}.`;
		// A fresh database takes its prefix from the database name (`my_project-…`); keep the one the project declares.
		const prefix = isRecord(result.data) && result.data.action === "init" ? declaredPrefix(dir) : undefined;
		if (prefix) {
			// bd 1.3.4 answers an empty rename in plain text even with --json: the exit code is the result.
			let failure: string | undefined;
			try {
				const renamed = await this.#exec(this.#bin, ["rename-prefix", prefix], { cwd: this.#cwd, timeout: this.#timeout });
				if (renamed.code !== 0 || renamed.killed) failure = renamed.killed ? "bd timed out" : shortReason(renamed.stderr) || `exit ${renamed.code}`;
			} catch (error) {
				failure = error instanceof Error ? error.message : String(error);
			}
			this.repaired += failure ? ` Could not set the issue prefix to ${prefix}: ${failure}.` : ` Issue prefix: ${prefix}.`;
		}
		return undefined;
	}

	#setHealth(health: BdHealth): BdHealth {
		this.health = health;
		if (health !== "ready") this.snapshot = { ...this.snapshot, stale: true };
		if (health === "ready") this.lastError = undefined;
		return health;
	}

	/** Refresh the cached snapshot. Concurrent calls share one run. A failure marks it stale; never throws. */
	refresh(): Promise<Snapshot> {
		if (this.#refreshing) return this.#refreshing;
		const run: Promise<Snapshot> = this.#doRefresh().finally(() => {
			if (this.#refreshing === run) this.#refreshing = undefined;
		});
		this.#refreshing = run;
		return run;
	}

	async #doRefresh(): Promise<Snapshot> {
		const startedAt = Date.now();
		const generation = this.#generation;
		// Sequential on purpose: embedded-mode bd is single-writer and dislikes concurrent opens.
		let ready = await this.run(["ready", "--limit", "50"]);
		// Whichever path notices a missing database (session start, the refresh timer, a bd command) repairs it.
		let repairFailure: string | undefined;
		if (!ready.ok && NO_DATABASE_RE.test(ready.reason)) {
			repairFailure = await this.#repair();
			if (repairFailure === undefined) ready = await this.run(["ready", "--limit", "50"]);
			if (!ready.ok && NO_DATABASE_RE.test(ready.reason)) repairFailure ??= `bd bootstrap ran, but bd still finds no database for ${this.beadsDir ?? this.#cwd}`;
		}
		const inProgress = ready.ok ? await this.run(["list", "--status", "in_progress", "--limit", "0"]) : ready;
		const blocked = inProgress.ok ? await this.run(["blocked"]) : inProgress;
		if (generation !== this.#generation) return this.snapshot;
		if (!ready.ok || !inProgress.ok) {
			this.lastError = !ready.ok ? (repairFailure ?? ready.reason) : !inProgress.ok ? inProgress.reason : undefined;
			this.snapshot = { ...this.snapshot, stale: true };
			if (this.health === "ready") this.health = "error";
			return this.snapshot;
		}
		this.snapshot = {
			ready: toBeads(ready.data),
			inProgress: toBeads(inProgress.data),
			blockedCount: blocked.ok ? toBeads(blocked.data).length : this.snapshot.blockedCount,
			startedAt,
			fetchedAt: Date.now(),
			stale: false,
		};
		this.lastError = undefined;
		if (this.health === "error" && this.beadsDir) this.health = "ready";
		return this.snapshot;
	}

	/** Claim `id`, or the top ready bead when omitted. */
	async claim(id?: string): Promise<BdResult<Bead>> {
		const result = await this.run(id ? ["update", id, "--claim"] : ["ready", "--claim"]);
		if (!result.ok) return result;
		const bead = toBeads(result.data)[0];
		if (!bead) return { ok: false, reason: id ? `bd returned no bead for ${id}` : "no ready beads to claim" };
		return { ok: true, data: bead };
	}

	async close(id: string, reason: string): Promise<BdResult<Bead>> {
		const result = await this.run(["close", id, "--reason", reason]);
		if (!result.ok) return result;
		return { ok: true, data: toBeads(result.data)[0] ?? { id, title: "", status: "closed", priority: 2, type: "task" } };
	}

	async create(input: {
		title: string;
		type?: string;
		priority?: number;
		description?: string;
		parent?: string;
		deps?: string[];
	}): Promise<BdResult<Bead>> {
		const args = ["create", input.title];
		if (input.type) args.push("-t", input.type);
		if (input.priority !== undefined) args.push("-p", String(input.priority));
		if (input.description) args.push("-d", input.description);
		if (input.parent) args.push("--parent", input.parent);
		if (input.deps && input.deps.length > 0) args.push("--deps", input.deps.join(","));
		const result = await this.run(args);
		if (!result.ok) return result;
		const bead = toBeads(result.data)[0];
		return bead ? { ok: true, data: bead } : { ok: false, reason: "bd create returned no bead" };
	}

	/** `child` depends on (is blocked by) `blocker`. */
	async addDep(child: string, blocker: string): Promise<BdResult> {
		return this.run(["dep", "add", child, blocker]);
	}

	/** The Dolt remotes `bd dolt remote list` reports (name and URL). */
	async doltRemotes(): Promise<BdResult<DoltRemote[]>> {
		const result = await this.run(["dolt", "remote", "list"]);
		if (!result.ok) return result;
		const list = Array.isArray(result.data) ? result.data : isRecord(result.data) && Array.isArray(result.data.remotes) ? result.data.remotes : [];
		const remotes = list.filter(isRecord).flatMap(r => (typeof r.name === "string" && r.name ? [{ name: r.name, url: typeof r.url === "string" ? r.url : "" }] : []));
		return { ok: true, data: remotes };
	}

	/**
	 * Where bd's auto-export writes the issues (`export.path`, relative to the Beads dir), or undefined while
	 * `export.auto` is off: then the project keeps no JSONL and the sync writes none.
	 */
	async autoExportPath(): Promise<BdResult<string | undefined>> {
		const value = async (key: string): Promise<BdResult<string>> => {
			const result = await this.run(["config", "get", key]);
			if (!result.ok) return result;
			return { ok: true, data: isRecord(result.data) && typeof result.data.value === "string" ? result.data.value.trim() : "" };
		};
		const auto = await value("export.auto");
		if (!auto.ok) return auto;
		if (auto.data !== "true") return { ok: true, data: undefined };
		const file = await value("export.path");
		if (!file.ok) return file;
		return { ok: true, data: file.data || "issues.jsonl" };
	}

	/**
	 * `bd export -o <file>`: the issues as JSONL, the same content bd's auto-export writes. bd throttles that
	 * auto-export (`export.interval`, 60s by default), so a file written by it can miss the latest writes.
	 */
	async exportTo(file: string): Promise<BdResult> {
		try {
			const result = await this.#exec(this.#bin, ["export", "-o", file], { cwd: this.#cwd, timeout: this.#timeout });
			if (result.killed) return { ok: false, reason: "bd export timed out" };
			if (result.code !== 0) return { ok: false, reason: shortReason(`${result.stderr}\n${result.stdout}`.trim()) || `bd export exited with code ${result.code}` };
			return { ok: true, data: undefined };
		} catch (error) {
			return { ok: false, reason: error instanceof Error ? error.message : String(error) };
		}
	}

	/** `bd dolt remote add <name> <url>`: bd also records it as `sync.remote` in `.beads/config.yaml`. */
	async doltAddRemote(name: string, url: string): Promise<BdResult> {
		return this.run(["dolt", "remote", "add", name, url]);
	}

	/**
	 * `bd dolt push` or `bd dolt pull` (both print text, not JSON) with a network-sized timeout. A failure carries bd's
	 * whole output, so the caller can tell a push the remote rejected (it moved on) from any other failure.
	 */
	async dolt(sub: "push" | "pull", timeoutMs: number = DOLT_NETWORK_TIMEOUT_MS): Promise<BdResult<string>> {
		try {
			const result = await this.#exec(this.#bin, ["dolt", sub], { cwd: this.#cwd, timeout: timeoutMs });
			const text = `${result.stderr}\n${result.stdout}`.trim();
			if (result.killed) return { ok: false, reason: `bd dolt ${sub} timed out` };
			if (result.code !== 0) return { ok: false, reason: text || `bd dolt ${sub} exited with code ${result.code}` };
			return { ok: true, data: result.stdout.trim() };
		} catch (error) {
			return { ok: false, reason: error instanceof Error ? error.message : String(error) };
		}
	}

	async init(options: { stealth?: boolean } = {}): Promise<BdResult<string>> {
		const args = ["init", "--skip-agents", "--quiet", "--non-interactive"];
		if (options.stealth) args.push("--stealth");
		try {
			const result = await this.#exec(this.#bin, args, { cwd: this.#cwd, timeout: 60_000 });
			if (result.code !== 0) return { ok: false, reason: shortReason(result.stderr) || `bd init exited with code ${result.code}` };
			return { ok: true, data: result.stdout.trim() };
		} catch (error) {
			return { ok: false, reason: error instanceof Error ? error.message : String(error) };
		}
	}
}
