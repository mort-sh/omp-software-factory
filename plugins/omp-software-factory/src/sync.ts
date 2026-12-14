/**
 * Automatic Beads sync. Publishes the local Dolt database to its remote (`bd dolt push`, with one pull and retry when
 * the remote moved on), wiring the Dolt remote from git `origin` when there is none, then commits the git-tracked
 * `.beads/` files and pushes that commit only when it is all the branch has to push.
 *
 * Main sessions only. One sync at a time per project across every omp process on the machine (a lock file next to a
 * small state file under the agent dir's cache), debounced after bd writes, run in the background, never throws.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { type BdAdapter, type ExecLike, type ExecLikeResult, isRecord, shortReason } from "./bd.ts";
import type { Level, LoadedConfig } from "./config.ts";
import type { SyncSummary } from "./ui.ts";

/** The subject of every commit the sync makes; a branch ahead by only these may be pushed. */
export const SYNC_COMMIT_MESSAGE = "chore(beads): sync .beads";

/**
 * `bd dolt push` refused because the remote has commits this clone lacks. bd 1.3.4 passes Dolt's git-style message
 * through: `! [rejected]  main -> main (non-fast-forward)`, `hint: Updates were rejected because the tip of your
 * current branch is behind`.
 */
export const PUSH_REJECTED_RE = /non-fast-forward|\brejected\b|tip of your current branch is behind|fetch first|diverged/i;

const DEBOUNCE_MS = 20_000;
/** After session start, wait for the session's own bd calls to settle before syncing. */
const START_DELAY_MS = 5_000;
/** Session start skips the sync when the last one (from any process) succeeded this recently. */
const THROTTLE_MS = 15 * 60_000;
/** After a failure, session start tries again once this much time has passed. */
const RETRY_MS = 60_000;
/** A lock older than this was left by a process that died mid-sync. */
const LOCK_STALE_MS = 5 * 60_000;
const GIT_TIMEOUT_MS = 15_000;
/** Commits run the user's git hooks; pushes go over the network. */
const GIT_SLOW_TIMEOUT_MS = 60_000;
/** `git status --porcelain` codes of unmerged paths. */
const UNMERGED: ReadonlySet<string> = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);
/** Files that exist while a merge, cherry-pick, revert or rebase is in progress. */
const IN_PROGRESS = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"];

/** What the sync needs from the factory. */
export interface SyncHost {
	readonly exec: ExecLike;
	readonly bd: BdAdapter;
	readonly agentDir: string;
	readonly projectKey: string;
	readonly isSubagent: boolean;
	readonly level: Level;
	readonly config: LoadedConfig;
	readonly ctx: { ui: { notify(message: string, type?: "info" | "warning" | "error"): void } } | undefined;
	updateUi(): void;
	refresh(): Promise<void>;
}

export interface SyncOptions {
	now?: () => number;
	debounceMs?: number;
	startDelayMs?: number;
	throttleMs?: number;
	retryMs?: number;
	lockStaleMs?: number;
}

export type SyncOutcome =
	| { kind: "skipped"; why: "disabled" | "locked" | "no-remote" }
	| { kind: "done"; problem?: string; pushed: boolean; committed: boolean; gitPushed: boolean };

/** Shared by every process syncing one project. */
interface SyncState {
	lastAttempt?: number;
	lastSuccess?: number;
	problem?: string;
	/** A process ended with writes it had not synced yet. */
	pending?: boolean;
	/** A sync commit waits for the user's next git push. */
	commitWaiting?: boolean;
	/** Neither a Dolt remote nor a git origin: nothing to push to. */
	noRemote?: boolean;
}

interface GitOutcome {
	problem?: string;
	committed: boolean;
	pushed: boolean;
	waiting: boolean;
}

const NO_GIT: GitOutcome = { committed: false, pushed: false, waiting: false };

/** A git remote URL as a Dolt remote URL (`git+https://…`, `git+ssh://…`); undefined for local paths and other schemes. */
export function doltRemoteUrl(gitUrl: string): string | undefined {
	const url = gitUrl.trim();
	if (/^git\+(?:https?|ssh):\/\//i.test(url)) return url;
	if (/^(?:https?|ssh):\/\//i.test(url)) return `git+${url}`;
	// scp-style `user@host:org/repo.git`
	const scp = /^(?:([^@/\s]+)@)?([^:/\s]+):(?!\/)(\S+)$/.exec(url);
	if (scp) return `git+ssh://${scp[1] ? `${scp[1]}@` : ""}${scp[2]}/${scp[3]}`;
	return undefined;
}

/** The line of a failed command's output that says what went wrong, shortened. */
export function failureLine(text: string): string {
	const lines = text.split("\n").map(l => l.trim()).filter(Boolean);
	const line = lines.find(l => /^(?:error|fatal)\b/i.test(l)) ?? lines.find(l => !/^(?:warning|hint|pushing|pulling)\b/i.test(l)) ?? lines[0] ?? "";
	return shortReason(line.replace(/^(?:error|fatal):\s*/i, ""));
}

function lines(text: string): string[] {
	return text.split("\n").map(l => l.trim()).filter(Boolean);
}

function readState(file: string): SyncState {
	try {
		const r: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
		if (!isRecord(r)) return {};
		const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
		const state: SyncState = {};
		const lastAttempt = num(r.lastAttempt);
		const lastSuccess = num(r.lastSuccess);
		if (lastAttempt !== undefined) state.lastAttempt = lastAttempt;
		if (lastSuccess !== undefined) state.lastSuccess = lastSuccess;
		if (typeof r.problem === "string" && r.problem) state.problem = r.problem;
		if (r.pending === true) state.pending = true;
		if (r.commitWaiting === true) state.commitWaiting = true;
		if (r.noRemote === true) state.noRemote = true;
		return state;
	} catch {
		return {};
	}
}

/** Write the state where the lock (or `shutdown`) created its directory. */
function writeState(file: string, state: SyncState): void {
	try {
		const tmp = `${file}.${process.pid}.tmp`;
		fs.writeFileSync(tmp, `${JSON.stringify(state)}\n`);
		fs.renameSync(tmp, file);
	} catch {
		// Best effort: the next sync writes it again.
	}
}

/** Take the project's sync lock; a token to release it with, or undefined while another process holds it. */
function acquireLock(file: string, staleMs: number): string | undefined {
	const token = `${process.pid}:${Math.random().toString(36).slice(2)}`;
	try {
		fs.mkdirSync(path.dirname(file), { recursive: true });
	} catch {
		return undefined;
	}
	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			const fd = fs.openSync(file, "wx");
			try {
				fs.writeSync(fd, token);
			} finally {
				fs.closeSync(fd);
			}
			return token;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") return undefined;
			try {
				if (holderAlive(file) && Date.now() - fs.statSync(file).mtimeMs < staleMs) return undefined;
				fs.rmSync(file, { force: true });
			} catch {
				return undefined;
			}
		}
	}
	return undefined;
}

/**
 * Whether the process named in a lock (`pid:random`) may still be running. The lock lives in this machine's agent
 * dir, so the pid is local; a holder that quit mid-sync leaves its lock behind, and waiting out `staleMs` for it
 * would skip every sync in between.
 */
function holderAlive(file: string): boolean {
	let pid: number;
	try {
		pid = Number.parseInt(fs.readFileSync(file, "utf8").split(":")[0] ?? "", 10);
	} catch {
		return false;
	}
	if (!Number.isSafeInteger(pid) || pid <= 0) return true;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		// EPERM: alive, owned by someone else.
		return (error as NodeJS.ErrnoException).code !== "ESRCH";
	}
}

function releaseLock(file: string, token: string): void {
	try {
		if (fs.readFileSync(file, "utf8") === token) fs.rmSync(file, { force: true });
	} catch {
		// already gone
	}
}

export class BeadsSync {
	readonly #host: SyncHost;
	readonly #now: () => number;
	readonly #debounceMs: number;
	readonly #startDelayMs: number;
	readonly #throttleMs: number;
	readonly #retryMs: number;
	readonly #lockStaleMs: number;
	/** The factory saw a bd write that no sync has picked up yet. */
	#dirty = false;
	#timer: Timer | undefined;
	#running: Promise<SyncOutcome> | undefined;
	/** The last state this process read or wrote. */
	#state: SyncState = {};
	/** The failure last popped up (debug only), so one reason pops up once. */
	#noticed: string | undefined;
	/** Shutdown came with writes the running sync started too early to include: its record keeps `pending`. */
	#pendingAfterRun = false;

	constructor(host: SyncHost, options: SyncOptions = {}) {
		this.#host = host;
		this.#now = options.now ?? Date.now;
		this.#debounceMs = options.debounceMs ?? DEBOUNCE_MS;
		this.#startDelayMs = options.startDelayMs ?? START_DELAY_MS;
		this.#throttleMs = options.throttleMs ?? THROTTLE_MS;
		this.#retryMs = options.retryMs ?? RETRY_MS;
		this.#lockStaleMs = options.lockStaleMs ?? LOCK_STALE_MS;
	}

	/** Why the sync does not run here, or undefined when it does. */
	#offReason(): string | undefined {
		const host = this.#host;
		if (host.isSubagent) return "subagent";
		if (!host.config.effective.sync) return "sync false";
		if (host.level === "off") return "level off";
		if (host.bd.health !== "ready" || !host.bd.beadsDir) return "waits for bd";
		return undefined;
	}

	get enabled(): boolean {
		return this.#offReason() === undefined;
	}

	/** The last sync's failure, short; cleared by a later success. Undefined while the sync is off. */
	get problem(): string | undefined {
		return this.enabled ? this.#state.problem : undefined;
	}

	get running(): boolean {
		return this.#running !== undefined;
	}

	/** Where this project's state and lock files live: the agent dir's cache, never the repository. */
	paths(): { state: string; lock: string } {
		let key = this.#host.projectKey;
		try {
			key = fs.realpathSync(key);
		} catch {
			// a project that is gone keeps its plain path
		}
		const hash = createHash("sha256").update(key).digest("hex").slice(0, 16);
		const dir = path.join(this.#host.agentDir, "cache", "software-factory");
		return { state: path.join(dir, `sync-${hash}.json`), lock: path.join(dir, `sync-${hash}.lock`) };
	}

	/** What `/factory status` says about the sync. Reads the shared state, so other processes' syncs count. */
	summary(): SyncSummary {
		const off = this.#offReason();
		if (off) return { state: "off", why: off };
		if (this.#running) return { state: "running" };
		this.#state = readState(this.paths().state);
		const state = this.#state;
		if (state.problem) return { state: "failed", reason: state.problem };
		if (state.noRemote) return { state: "no-remote" };
		if (state.lastSuccess === undefined) return { state: "never" };
		return { state: "ok", agoMs: Math.max(0, this.#now() - state.lastSuccess), ...(state.commitWaiting ? { commitWaiting: true } : {}) };
	}

	/**
	 * Session start: publish what an earlier session left unsynced (or never pushed), after a short delay. Skipped when
	 * any process synced this project in the last `throttleMs`, or failed in the last `retryMs`.
	 */
	start(): void {
		if (!this.enabled) return;
		const before = this.problem;
		this.#state = readState(this.paths().state);
		if (this.problem !== before) this.#host.updateUi();
		const { lastAttempt, problem, pending } = this.#state;
		const wait = problem ? this.#retryMs : this.#throttleMs;
		if (pending || lastAttempt === undefined || this.#now() - lastAttempt >= wait) this.#schedule(this.#startDelayMs);
	}

	/** The factory saw a bd write: sync once writes stop for `debounceMs`. */
	markDirty(): void {
		if (!this.enabled) return;
		this.#dirty = true;
		this.#schedule(this.#debounceMs);
	}

	/** The agent stopped: sync now if anything was written. */
	async flush(): Promise<SyncOutcome | undefined> {
		return this.#dirty ? this.run() : undefined;
	}

	/**
	 * The process is going away: drop the timer; unsynced writes, and a sync still running (it may be cut off before
	 * it pushes), are left for the next session start.
	 */
	shutdown(): void {
		this.#clearTimer();
		if (!(this.#dirty || this.#running) || !this.enabled) return;
		if (this.#running && this.#dirty) this.#pendingAfterRun = true;
		this.#dirty = false;
		const file = this.paths().state;
		try {
			fs.mkdirSync(path.dirname(file), { recursive: true });
		} catch {
			return;
		}
		writeState(file, { ...readState(file), pending: true });
	}

	/** Sync now. Concurrent calls share one run. Never throws. */
	run(): Promise<SyncOutcome> {
		this.#clearTimer();
		if (this.#running) return this.#running;
		const run = this.#attempt()
			.catch((): SyncOutcome => ({ kind: "skipped", why: "disabled" }))
			.finally(() => {
				this.#running = undefined;
				// Writes during the run (or a run another process held the lock for) sync on the next round.
				if (this.#dirty && this.enabled) this.#schedule(this.#debounceMs);
			});
		this.#running = run;
		return run;
	}

	#schedule(ms: number): void {
		this.#clearTimer();
		const timer = setTimeout(() => {
			this.#timer = undefined;
			void this.run();
		}, ms);
		// A pending sync must not keep the process alive.
		timer.unref();
		this.#timer = timer;
	}

	#clearTimer(): void {
		clearTimeout(this.#timer);
		this.#timer = undefined;
	}

	async #attempt(): Promise<SyncOutcome> {
		const beadsDir = this.#host.bd.beadsDir;
		if (!this.enabled || !beadsDir || !fs.existsSync(beadsDir)) {
			this.#dirty = false;
			return { kind: "skipped", why: "disabled" };
		}
		const files = this.paths();
		const token = acquireLock(files.lock, this.#lockStaleMs);
		if (!token) return { kind: "skipped", why: "locked" };
		try {
			this.#dirty = false;
			const previous = readState(files.state);
			const result = await this.#sync(beadsDir);
			const now = this.#now();
			if (result.kind === "skipped") {
				this.#record(files.state, { ...(previous.lastSuccess !== undefined ? { lastSuccess: previous.lastSuccess } : {}), lastAttempt: now, noRemote: true });
				return result;
			}
			const state: SyncState = { lastAttempt: now };
			if (result.problem) {
				state.problem = result.problem;
				if (previous.lastSuccess !== undefined) state.lastSuccess = previous.lastSuccess;
			} else {
				state.lastSuccess = now;
			}
			if (result.waiting) state.commitWaiting = true;
			if (this.#pendingAfterRun) state.pending = true;
			this.#record(files.state, state);
			if (result.pulled) void this.#host.refresh();
			const { waiting: _waiting, pulled: _pulled, ...outcome } = result;
			return outcome;
		} finally {
			releaseLock(files.lock, token);
		}
	}

	/** Save the state; repaint and tell the user (debug only, once per reason) when the problem changed. */
	#record(file: string, state: SyncState): void {
		const before = this.#state.problem;
		this.#state = state;
		writeState(file, state);
		const problem = state.problem;
		if (!problem) this.#noticed = undefined;
		else if (this.#host.config.effective.debug && problem !== this.#noticed) {
			this.#noticed = problem;
			try {
				this.#host.ctx?.ui.notify(`factory: Beads sync failed: ${problem}`, "warning");
			} catch {
				// a closed UI must not break the sync
			}
		}
		if (problem !== before) this.#host.updateUi();
	}

	async #exec(command: string, args: string[], cwd: string, timeout: number): Promise<ExecLikeResult> {
		try {
			return await this.#host.exec(command, args, { cwd, timeout });
		} catch (error) {
			return { stdout: "", stderr: error instanceof Error ? error.message : String(error), code: -1 };
		}
	}

	async #sync(beadsDir: string): Promise<
		| { kind: "skipped"; why: "no-remote" }
		| { kind: "done"; problem?: string; pushed: boolean; committed: boolean; gitPushed: boolean; waiting: boolean; pulled: boolean }
	> {
		const git = (args: string[], timeout = GIT_TIMEOUT_MS) => this.#exec("git", ["-C", beadsDir, ...args], beadsDir, timeout);
		const inRepo = (await git(["rev-parse", "--show-toplevel"])).code === 0;
		const originRun = inRepo ? await git(["remote", "get-url", "origin"]) : undefined;
		const origin = originRun?.code === 0 ? originRun.stdout.trim() || undefined : undefined;
		const bd = this.#host.bd;
		const remotes = await bd.doltRemotes();
		if (!origin && !(remotes.ok && remotes.data.length > 0)) return { kind: "skipped", why: "no-remote" };

		const problems: string[] = [];
		let pushed = false;
		let pulled = false;
		if (!remotes.ok) problems.push(`bd dolt remote list failed: ${remotes.reason}`);
		else {
			let hasRemote = remotes.data.length > 0;
			const url = hasRemote || !origin ? undefined : doltRemoteUrl(origin);
			if (url) {
				const added = await bd.doltAddRemote("origin", url);
				if (added.ok) hasRemote = true;
				else problems.push(`bd dolt remote add failed: ${added.reason}`);
			}
			if (hasRemote) {
				let push = await bd.dolt("push");
				if (!push.ok && PUSH_REJECTED_RE.test(push.reason)) {
					const pull = await bd.dolt("pull");
					if (pull.ok) {
						pulled = true;
						push = await bd.dolt("push");
					} else problems.push(`bd dolt pull failed: ${failureLine(pull.reason)}`);
				}
				if (push.ok) pushed = true;
				else if (!PUSH_REJECTED_RE.test(push.reason)) problems.push(`bd dolt push failed: ${failureLine(push.reason)}`);
				else if (pulled) problems.push("bd dolt push was rejected again after bd dolt pull (the remote keeps moving)");
			}
		}

		if (inRepo) {
			// bd's own auto-export lags writes by up to `export.interval`; commit the issues as they are now.
			const target = await bd.autoExportPath();
			if (!target.ok) problems.push(`bd config get export.auto failed: ${target.reason}`);
			else if (target.data !== undefined) {
				const exported = await bd.exportTo(path.resolve(beadsDir, target.data));
				if (!exported.ok) problems.push(`bd export failed: ${exported.reason}`);
			}
		}
		const gitResult = inRepo ? await this.#commit(git, beadsDir) : NO_GIT;
		if (gitResult.problem) problems.push(gitResult.problem);
		return {
			kind: "done",
			...(problems.length > 0 ? { problem: problems.join("; ") } : {}),
			pushed,
			committed: gitResult.committed,
			gitPushed: gitResult.pushed,
			waiting: gitResult.waiting,
			pulled,
		};
	}

	/**
	 * Commit the tracked `.beads/` changes (a pathspec commit: other staged work stays staged), then push when the
	 * branch has an upstream, is not behind it, and is ahead only by sync commits. Skips mid-merge, mid-rebase,
	 * on a detached HEAD and with unmerged `.beads/` paths. Never force-pushes; the user's git hooks run.
	 */
	async #commit(git: (args: string[], timeout?: number) => Promise<ExecLikeResult>, beadsDir: string): Promise<GitOutcome> {
		const head = await git(["symbolic-ref", "-q", "HEAD"]);
		const headRef = head.stdout.trim();
		if (head.code !== 0 || !headRef) return NO_GIT;
		const markers = await git(["rev-parse", ...IN_PROGRESS.flatMap(name => ["--git-path", name])]);
		if (markers.code !== 0 || lines(markers.stdout).some(p => fs.existsSync(path.resolve(beadsDir, p)))) return NO_GIT;
		const status = await git(["status", "--porcelain", "--", "."]);
		if (status.code !== 0) return { ...NO_GIT, problem: `git status failed: ${failureLine(status.stderr)}` };
		const changes = status.stdout.split("\n").filter(l => l.trim());
		if (changes.some(l => UNMERGED.has(l.slice(0, 2)))) return NO_GIT;

		let committed = false;
		if (changes.length > 0) {
			const add = await git(["add", "-A", "--", "."]);
			if (add.code !== 0) return { ...NO_GIT, problem: `git add failed: ${failureLine(add.stderr)}` };
			const commit = await git(["commit", "-m", SYNC_COMMIT_MESSAGE, "--", "."], GIT_SLOW_TIMEOUT_MS);
			if (commit.code !== 0) return { ...NO_GIT, problem: `git commit failed: ${failureLine(`${commit.stderr}\n${commit.stdout}`)}` };
			committed = true;
		}

		const upstream = await git(["for-each-ref", "--format=%(upstream:remotename)%09%(upstream:remoteref)", headRef]);
		const [remote, remoteRef] = upstream.stdout.trim().split("\t");
		if (upstream.code !== 0 || !remote || !remoteRef) return { committed, pushed: false, waiting: committed };
		const counts = await git(["rev-list", "--left-right", "--count", "@{u}...HEAD"]);
		const [behind, ahead] = counts.stdout.trim().split(/\s+/).map(Number);
		if (counts.code !== 0 || behind === undefined || ahead === undefined || !Number.isFinite(behind) || !Number.isFinite(ahead)) {
			return { committed, pushed: false, waiting: committed };
		}
		if (ahead === 0) return { committed, pushed: false, waiting: false };
		const log = await git(["log", "--format=%s", "@{u}..HEAD"]);
		const subjects = lines(log.stdout);
		const ours = subjects.includes(SYNC_COMMIT_MESSAGE);
		// The user's own unpushed commits, or a branch behind its upstream: leave the commit for their next push.
		if (log.code !== 0 || behind > 0 || subjects.length !== ahead || subjects.some(s => s !== SYNC_COMMIT_MESSAGE)) {
			return { committed, pushed: false, waiting: ours };
		}
		const push = await git(["push", remote, `HEAD:${remoteRef}`], GIT_SLOW_TIMEOUT_MS);
		if (push.code !== 0) return { committed, pushed: false, waiting: true, problem: `git push failed: ${failureLine(push.stderr)}` };
		return { committed, pushed: true, waiting: false };
	}
}
