/**
 * bd adapter: every call goes through an injected exec, uses `--json`, has a
 * short timeout, and never throws. The gate only ever reads `snapshot`.
 */
import * as fs from "node:fs";
import * as path from "node:path";

export type BdHealth = "ready" | "no-binary" | "no-database" | "error";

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
}

/** bd holds a workspace lock (`bd init` still finishing, or maintenance): worth a short wait, not an error dump. */
const BUSY_RE = /workspace gate busy|maintenance operation is running/i;
const BUSY_RETRY_MS: readonly number[] = [250, 500, 1000, 2000];
/** `.beads/` is checked in but its database is not (a fresh clone, a new machine): `bd bootstrap` restores it. */
const NO_DATABASE_RE = /no beads database found/i;
const BOOTSTRAP_TIMEOUT_MS = 60_000;
const REASON_MAX = 120;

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
	readonly #bin: string;
	readonly #timeout: number;
	readonly #env: Record<string, string | undefined>;
	readonly #busyRetry: readonly number[];
	#cwd: string;
	#refreshing: Promise<Snapshot> | undefined;
	#generation = 0;
	/** `.beads` directories already bootstrapped (or tried): at most one automatic attempt each. */
	readonly #bootstrapped = new Set<string>();

	constructor(exec: ExecLike, cwd: string, options: BdAdapterOptions = {}) {
		this.#exec = exec;
		this.#cwd = cwd;
		this.#bin = options.bin ?? "bd";
		this.#timeout = options.timeoutMs ?? 5000;
		this.#env = options.env ?? process.env;
		this.#busyRetry = options.busyRetryMs ?? BUSY_RETRY_MS;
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

	/** Probe the binary and the database. Sets and returns `health`. Never throws. */
	async detect(): Promise<BdHealth> {
		let probe: ExecLikeResult | undefined;
		try {
			probe = await this.#exec(this.#bin, ["version", "--json"], { cwd: this.#cwd, timeout: this.#timeout });
		} catch {
			probe = undefined;
		}
		if (!probe || (probe.code !== 0 && !probe.killed)) {
			this.version = undefined;
			return this.#setHealth("no-binary");
		}
		if (probe.killed) {
			this.lastError = "bd timed out";
			return this.#setHealth("error");
		}
		const parsed = parseJson(probe.stdout);
		this.version = parsed.ok && isRecord(parsed.data) && typeof parsed.data.version === "string" ? parsed.data.version : undefined;
		this.beadsDir = findBeadsDir(this.#cwd, this.#env);
		if (!this.beadsDir) return this.#setHealth("no-database");
		let snapshot = await this.refresh();
		if (snapshot.stale && (await this.#repair())) snapshot = await this.refresh();
		return this.#setHealth(snapshot.stale ? "error" : "ready");
	}

	/** The last automatic repair, once: the caller tells the user. */
	takeRepair(): string | undefined {
		const repaired = this.repaired;
		this.repaired = undefined;
		return repaired;
	}

	/**
	 * A checked-in `.beads/` without a database: run the non-destructive `bd bootstrap`
	 * (clone from the Dolt remote, restore a backup, import issues.jsonl, or create a fresh one).
	 * Once per `.beads` directory; true when it succeeded.
	 */
	async #repair(): Promise<boolean> {
		const dir = this.beadsDir;
		if (!dir || !NO_DATABASE_RE.test(this.lastError ?? "") || this.#bootstrapped.has(dir)) return false;
		this.#bootstrapped.add(dir);
		const result = await this.run(["bootstrap", "--yes"], BOOTSTRAP_TIMEOUT_MS);
		if (!result.ok) {
			this.lastError = `bd bootstrap failed: ${result.reason}`;
			return false;
		}
		const reason = isRecord(result.data) && typeof result.data.reason === "string" ? shortReason(result.data.reason) : undefined;
		this.repaired = `the Beads database was missing, so factory ran bd bootstrap${reason ? ` (${reason})` : ""}.`;
		return true;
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
		const ready = await this.run(["ready", "--limit", "50"]);
		const inProgress = ready.ok ? await this.run(["list", "--status", "in_progress", "--limit", "0"]) : ready;
		const blocked = inProgress.ok ? await this.run(["blocked"]) : inProgress;
		if (generation !== this.#generation) return this.snapshot;
		if (!ready.ok || !inProgress.ok) {
			this.lastError = !ready.ok ? ready.reason : !inProgress.ok ? inProgress.reason : undefined;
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
