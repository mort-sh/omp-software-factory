/**
 * Session state, claim reconciliation and the runtime container shared by
 * hooks, tools and the /factory command.
 */
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { BdAdapter, type BdAdapterOptions, DOLT_MISMATCH, type ExecLike, extractJsonDocs, isRecord, needsSetup, type Snapshot } from "./bd.ts";
import { type LayerChange, type Level, type LoadedConfig, layerPath, loadConfig, type Scope, type Script, writeLayer } from "./config.ts";
import { bdInvocations } from "./gate.ts";
import type { WidgetMount } from "./render.tsx";
import { BeadsSync, type SyncOptions } from "./sync.ts";
import { type Glyphs, installOffer, type ScriptRun, type ShortcutConflictInfo, statusText, type WidgetView, widgetLines } from "./ui.ts";

export const NAMESPACE = "io.github.mort-sh.omp-software-factory";
export const STATE_ENTRY = `${NAMESPACE}.state`;
export const CONTEXT_MESSAGE = `${NAMESPACE}.context`;
/** `/factory` results posted to the TUI transcript: displayed, never part of the model's context. */
export const OUTPUT_MESSAGE = `${NAMESPACE}.output`;
export const STATUS_KEY = "software-factory";

// ---------------------------------------------------------------------------
// Process-wide registry. Module globals are shared between a parent session and
// its subagent bindings, so children can see that their parent holds a claim.
// ---------------------------------------------------------------------------

const mainClaims = new Map<string, Map<string, ReadonlySet<string>>>();
const notified = new Set<string>();

export function publishMainClaims(project: string, sessionId: string, ids: Iterable<string>): void {
	let sessions = mainClaims.get(project);
	if (!sessions) {
		sessions = new Map();
		mainClaims.set(project, sessions);
	}
	const set = new Set(ids);
	if (set.size === 0) sessions.delete(sessionId);
	else sessions.set(sessionId, set);
}

export function dropMainSession(project: string, sessionId: string): void {
	mainClaims.get(project)?.delete(sessionId);
}

export function projectHasMainClaim(project: string): boolean {
	const sessions = mainClaims.get(project);
	if (!sessions) return false;
	for (const set of sessions.values()) if (set.size > 0) return true;
	return false;
}

/** True the first time `key` is seen in this process. */
export function once(key: string): boolean {
	if (notified.has(key)) return false;
	notified.add(key);
	return true;
}

export function resetRegistryForTests(): void {
	mainClaims.clear();
	notified.clear();
}

// ---------------------------------------------------------------------------
// Claim reconciliation from observed `bd` commands
// ---------------------------------------------------------------------------

/** bd flags that take a value. Unknown flags are treated as boolean, so a stray value can only over-claim (and is pruned). */
const VALUE_FLAGS: ReadonlySet<string> = new Set([
	"--actor", "--db", "--database", "--reason", "-r", "--reason-file", "--status", "-s", "--assignee", "-a",
	"--notes", "--append-notes", "--design", "--priority", "-p", "--title", "--description", "-d", "--type", "-t",
	"--limit", "-n", "--session", "--if-assignee", "--if-status", "--label", "-l", "--parent", "--deps", "--sort",
	"--acceptance", "--estimate", "--due", "--defer", "--external-ref", "--body-file", "--metadata",
	"--lock-timeout", "--transition-comment",
]);
const TEXT_CLAIM_RE = /Claimed issue:\s*([^\s—:,]+)/g;
const TEXT_ALREADY_CLAIMED_RE = /already claimed/i;

interface ParsedBd {
	sub: string;
	ids: string[];
	flags: Map<string, string | true>;
}

function parseBdArgs(argv: readonly string[]): ParsedBd | undefined {
	const flags = new Map<string, string | true>();
	const positional: string[] = [];
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i] ?? "";
		if (arg.startsWith("-") && arg.length > 1) {
			const eq = arg.indexOf("=");
			if (eq > 0) flags.set(arg.slice(0, eq), arg.slice(eq + 1));
			else if (VALUE_FLAGS.has(arg) && i + 1 < argv.length) flags.set(arg, argv[++i] ?? "");
			else flags.set(arg, true);
		} else {
			positional.push(arg);
		}
	}
	const sub = positional[0];
	if (!sub) return undefined;
	return { sub, ids: positional.slice(1).filter(p => p.length > 0), flags };
}

/** Ids of top-level beads in one JSON document whose status is in_progress. Nested objects are ignored. */
function inProgressIds(doc: unknown): string[] {
	const items = Array.isArray(doc) ? doc : [doc];
	const out: string[] = [];
	for (const item of items) {
		if (isRecord(item) && typeof item.id === "string" && item.status === "in_progress") out.push(item.id);
	}
	return out;
}

function failedIds(docs: readonly unknown[]): Set<string> {
	const out = new Set<string>();
	for (const doc of docs) {
		if (!isRecord(doc) || !Array.isArray(doc.failed)) continue;
		for (const item of doc.failed) if (isRecord(item) && typeof item.id === "string") out.add(item.id);
	}
	return out;
}

function matchAll(re: RegExp, text: string): string[] {
	re.lastIndex = 0;
	const out: string[] = [];
	for (let m = re.exec(text); m; m = re.exec(text)) if (m[1]) out.push(m[1]);
	return out;
}

export interface ClaimDelta {
	add: string[];
	remove: string[];
	/** A claim ran but its bead id could not be read from the output: adopt newly in-progress beads on the next refresh. */
	adopt?: boolean;
}

/** What a finished bash command did to this session's claims. */
export function reconcileBdCommand(command: string, output: string, isError: boolean): ClaimDelta {
	const add = new Set<string>();
	const remove = new Set<string>();
	let adopt = false;
	if (isError) return { add: [], remove: [] };

	const invocations = bdInvocations(command);
	const docs = extractJsonDocs(output);
	const failed = failedIds(docs);
	const textClaims = matchAll(TEXT_CLAIM_RE, output);
	const confirmed = new Set(docs.flatMap(inProgressIds));
	const refused = TEXT_ALREADY_CLAIMED_RE.test(output);

	/** Ids the claim at `index` produced: only from the document that belongs to that invocation. */
	const claimedBy = (index: number): string[] => {
		const ids = new Set(textClaims);
		if (invocations.length === 1) for (const doc of docs) for (const id of inProgressIds(doc)) ids.add(id);
		else if (docs.length === invocations.length) for (const id of inProgressIds(docs[index])) ids.add(id);
		return [...ids];
	};

	for (const [index, argv] of invocations.entries()) {
		const parsed = parseBdArgs(argv);
		if (!parsed) continue;
		const { sub, ids, flags } = parsed;
		// After a refusal, only ids the output confirms as in progress count.
		const ok = (id: string) => !failed.has(id) && (!refused || confirmed.has(id));
		if (sub === "update") {
			const status = flags.get("--status") ?? flags.get("-s");
			const assignee = flags.get("--assignee") ?? flags.get("-a");
			if (flags.has("--claim")) {
				for (const id of ids.filter(ok)) add.add(id);
			} else if ((typeof status === "string" && status !== "in_progress") || assignee === "") {
				for (const id of ids.filter(id => !failed.has(id))) remove.add(id);
			}
		} else if (sub === "close") {
			for (const id of ids.filter(id => !failed.has(id))) remove.add(id);
			if (flags.has("--claim-next")) {
				const next = claimedBy(index).filter(id => !ids.includes(id));
				if (next.length > 0) for (const id of next) add.add(id);
				else adopt = true;
			}
		} else if (sub === "ready" && flags.has("--claim")) {
			const got = claimedBy(index);
			if (got.length > 0) for (const id of got) add.add(id);
			else if (docs.length === 0 || invocations.length > 1) adopt = true;
		} else if (sub === "reopen" || sub === "delete") {
			for (const id of ids) remove.add(id);
		}
	}
	for (const id of remove) add.delete(id);
	const delta: ClaimDelta = { add: [...add], remove: [...remove] };
	if (adopt) delta.adopt = true;
	return delta;
}

/** br and bd subcommands that only read. `ready --claim` and `doctor --fix`/`--repair` write; see `bdCommandWrites`. */
const READ_ONLY_BD: ReadonlySet<string> = new Set([
	"ready", "show", "list", "blocked", "search", "stats", "status", "info", "version", "help", "prime", "count", "query",
	"where", "onboard", "quickstart", "graph", "orphans", "stale", "lint", "human", "context", "recall", "memories",
	"children", "doctor", "schema", "capabilities", "robot-docs", "coordination", "scheduler", "changelog",
	"completions", "vcs-status",
]);
/** Read-only second words of bd command groups. */
const READ_ONLY_BD_NESTED: Readonly<Record<string, ReadonlySet<string>>> = {
	dep: new Set(["list", "tree", "cycles"]),
	label: new Set(["list", "list-all"]),
	config: new Set(["get", "list", "show"]),
	// `pull` brings remote data in: nothing of ours to publish. `remote add` changes `.beads/config.yaml`.
	dolt: new Set(["push", "pull", "status", "show", "test", "start", "stop"]),
};

/**
 * Whether a finished bash command may have written Beads data (so it needs syncing). Conservative: anything not
 * recognizably read-only counts, since a needless sync costs one no-op `git status`.
 */
export function bdCommandWrites(command: string): boolean {
	return bdInvocations(command).some(argv => {
		const parsed = parseBdArgs(argv);
		if (!parsed) return false;
		const { sub, ids, flags } = parsed;
		if (flags.has("--help") || flags.has("-h") || flags.has("--dry-run")) return false;
		if (sub === "ready") return flags.has("--claim");
		if (sub === "doctor") return flags.has("--fix") || flags.has("--repair");
		if (READ_ONLY_BD.has(sub)) return false;
		const second = ids[0];
		if (sub === "comments") return second === "add";
		if (sub === "dolt" && second === "remote") return ids[1] !== undefined && ids[1] !== "list";
		const nested = READ_ONLY_BD_NESTED[sub];
		return !(nested && second !== undefined && nested.has(second));
	});
}

/** Rebuild the claimed list from a session branch: the last state entry wins. */
export function rebuildClaims(entries: readonly unknown[]): string[] {
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i] as { type?: unknown; customType?: unknown; data?: unknown } | null | undefined;
		if (!entry || entry.type !== "custom" || entry.customType !== STATE_ENTRY) continue;
		const data = entry.data as { claimed?: unknown } | undefined;
		if (!data || !Array.isArray(data.claimed)) return [];
		return [...new Set(data.claimed.filter((id): id is string => typeof id === "string" && id.length > 0))];
	}
	return [];
}

/** Key of the protocol text last injected on this branch, if any. */
export function injectedProtocol(entries: readonly unknown[]): string | undefined {
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i] as { type?: unknown; customType?: unknown; details?: unknown } | null | undefined;
		if (!entry) continue;
		if (entry.type === "compaction") return undefined;
		if (entry.type !== "custom_message" || entry.customType !== CONTEXT_MESSAGE) continue;
		const details = entry.details as { protocol?: unknown } | undefined;
		if (details && typeof details.protocol === "string") return details.protocol;
	}
	return undefined;
}

// ---------------------------------------------------------------------------
// Runtime
// ---------------------------------------------------------------------------

export interface FactoryOptions {
	agentDir: string;
	cwd: string;
	exec: ExecLike;
	appendEntry?: (customType: string, data: unknown) => void;
	bd?: BdAdapterOptions;
	now?: () => number;
	/** The TUI widget; without it the interactive TUI shows no widget (RPC still gets plain lines). */
	widget?: WidgetMount;
	/** What holds a chord in this omp (`pi.getShortcutConflict`); absent where the host cannot say. */
	shortcutConflict?: (chord: string) => ShortcutConflictInfo | undefined;
	/** Timings of the automatic Beads sync (tests shorten them). */
	sync?: SyncOptions;
}

const WIDGET_OPTIONS = { placement: "belowEditor" } as const;
/**
 * After the widget first appears in a session it is moved to the end again at these delays, so widgets other
 * extensions set below the prompt in the same session start (a status line drawn as a widget, worktrunk) stay above
 * it even when they never announce themselves on `WIDGET_PLACED_CHANNEL`.
 */
const RESEAT_DELAYS_MS: readonly number[] = [0, 1500];

/**
 * `pi.events` channel on which an extension says it added a widget above or below the prompt, with
 * `{ key, placement }` (omp-worktrunk-extension emits it).
 */
export const WIDGET_PLACED_CHANNEL = "widget:placed";

/** How long `/factory run` lets a script run before stopping it. */
export const SCRIPT_TIMEOUT_MS = 10 * 60_000;

export class Factory {
	config: LoadedConfig;
	readonly bd: BdAdapter;
	readonly agentDir: string;
	/** The host's exec (`pi.exec`): bd, scripts and installers all run through it. */
	readonly exec: ExecLike;
	/** Pushes Beads data and commits `.beads/` changes in the background (main sessions only). */
	readonly sync: BeadsSync;

	/** id -> time the claim was recorded (ms). */
	readonly claimed = new Map<string, number>();
	lastInjectedHash: string | undefined;
	/** Key (hash) of the protocol text injected on this branch; a change in level or checks re-injects it. */
	protocolKey: string | undefined;
	nudgedThisTurn = false;
	stopNags = 0;
	/** The agent was told this session that setup is required. */
	setupNoted = false;
	isSubagent = false;
	sessionId = "";
	intervalStarted = false;
	/** False until the first bd detection finishes, so the status line never flashes a wrong state. */
	detected = false;
	/** The widget lists every ready bead instead of the first `widgetReadyLimit` (this session only). */
	readyExpanded = false;
	/** The user ran `/factory` this session: draw the factory's UI even where no `.beads/` was found yet. */
	summoned = false;
	/** Project directory with symlinks resolved; set at session start, read by the gate. */
	realCwd: string | undefined;
	#adopt: { baseline: Set<string>; at: number } | undefined;
	#lastStatus: string | undefined;
	/** Plain lines of the widget on screen; `undefined` while none is shown. */
	#lastWidget: string | undefined;
	#pendingWidgetPlacement: symbol | undefined;
	readonly #widget: WidgetMount | undefined;
	ctx: ExtensionContext | undefined;

	readonly #appendEntry: ((customType: string, data: unknown) => void) | undefined;
	readonly #now: () => number;

	constructor(options: FactoryOptions) {
		this.agentDir = options.agentDir;
		this.exec = options.exec;
		this.config = loadConfig(options.agentDir, options.cwd);
		this.bd = new BdAdapter(options.exec, options.cwd, { tracker: () => this.config.effective.tracker, ...options.bd });
		this.#appendEntry = options.appendEntry;
		this.#now = options.now ?? Date.now;
		this.#widget = options.widget;
		this.shortcutConflict = options.shortcutConflict;
		this.sync = new BeadsSync(this, { now: this.#now, ...options.sync });
	}

	/** Why the last automatic Beads sync failed (short); undefined after a success or while sync is off. */
	get syncProblem(): string | undefined {
		return this.sync.problem;
	}

	readonly shortcutConflict: ((chord: string) => ShortcutConflictInfo | undefined) | undefined;

	get level(): Level {
		return this.config.effective.level;
	}

	get cwd(): string {
		return this.bd.cwd;
	}

	get projectKey(): string {
		return this.bd.beadsDir ?? this.cwd;
	}

	get claimedIds(): string[] {
		return [...this.claimed.keys()];
	}

	/** Active means the extension may inject, nudge or block. */
	get active(): boolean {
		return this.level !== "off" && this.bd.health === "ready";
	}

	/** A `.beads/` directory was found (here, above, or at `BEADS_DIR`), whether or not bd is installed. */
	get usesBeads(): boolean {
		return this.bd.beadsDir !== undefined;
	}

	/** The status line and widget show only in a workspace that uses Beads, or once `/factory` ran this session. */
	get drawsUi(): boolean {
		return this.usesBeads || this.summoned;
	}

	/** No `bd` binary or no database: everything waits for `/factory setup`. */
	get setupRequired(): boolean {
		return needsSetup(this.bd.health);
	}

	/** Scripts marked as checks, in name order. */
	get checks(): { name: string; command: string }[] {
		return Object.entries(this.config.effective.scripts)
			.filter(([, script]) => script.check)
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([name, script]) => ({ name, command: script.command }));
	}

	reloadConfig(cwd?: string): void {
		if (cwd && cwd !== this.bd.cwd) this.bd.setCwd(cwd);
		this.config = loadConfig(this.agentDir, this.cwd);
	}

	/** Write `changes` to one layer and apply them immediately. Throws when the layer file cannot be parsed. */
	writeSettings(scope: Scope, changes: readonly LayerChange[]): void {
		writeLayer(layerPath(this.config, scope), changes);
		this.reloadConfig();
		if (this.bd.trackerChanged) void this.redetect();
		this.updateUi();
	}

	/** Persist a level to one scope. `undefined` removes the key (inherit). */
	setLevel(scope: Scope, level: Level | undefined): void {
		this.writeSettings(scope, [[["level"], level]]);
	}

	/** Probe bd again (a mid-session install or `bd init` is picked up), reconcile and repaint. Never throws. */
	async redetect(): Promise<void> {
		await this.bd.detect();
		this.detected = true;
		this.reconcileSnapshot(this.bd.snapshot);
		this.updateUi();
		this.announceRepair();
		this.announceMismatch();
	}

	/** `br` configured in a `bd` project: say once how to fix it, or the factory would just look broken. */
	announceMismatch(): void {
		if (!this.bd.mismatch || this.isSubagent || this.level === "off" || !once(`dolt:${this.cwd}`)) return;
		try {
			this.ctx?.ui.notify(`factory: ${DOLT_MISMATCH}. Nothing was changed.`, "warning");
		} catch {
			// a closed UI must not break detection
		}
	}

	/**
	 * A beads-enabled project (`.beads/` found) on a machine without bd: point to `/factory setup`, whose guided
	 * install runs a global installer only after the user picks and confirms it. Nothing installs on its own.
	 * At most once per process. Never throws.
	 */
	offerInstall(): void {
		if (this.bd.health !== "no-binary" || !this.bd.beadsDir || this.isSubagent || this.level === "off" || !once("install-bd")) return;
		try {
			this.ctx?.ui.notify(installOffer(this.bd.tracker), "info");
		} catch {
			// a closed UI must not break the session
		}
	}

	/** Tell the user, once, that detection repaired the database on its own. Never throws. */
	announceRepair(): void {
		const repaired = this.bd.takeRepair();
		if (!repaired || this.isSubagent) return;
		try {
			this.ctx?.ui.notify(`factory: ${repaired}`, "info");
		} catch {
			// a closed UI must not break detection
		}
	}

	/** Run a configured script with `sh -c` from the project directory; `signal` stops it. Never throws. */
	async runScript(name: string, signal?: AbortSignal): Promise<ScriptRun> {
		const script = this.config.effective.scripts[name] as Script;
		const base = { name, command: script.command, timeoutMs: SCRIPT_TIMEOUT_MS };
		const started = this.#now();
		try {
			const result = await this.exec("sh", ["-c", script.command], { cwd: this.cwd, timeout: SCRIPT_TIMEOUT_MS, ...(signal ? { signal } : {}) });
			const output = [result.stdout, result.stderr].filter(s => s.trim()).join("\n");
			const stopped = signal?.aborted === true;
			return { ...base, code: result.code, killed: result.killed === true || stopped, ...(stopped ? { stopped } : {}), output, ms: this.#now() - started };
		} catch (error) {
			return { ...base, code: -1, killed: false, output: "", ms: this.#now() - started, error: error instanceof Error ? error.message : String(error) };
		}
	}

	/** Own claim, or (for subagents) a claim held by a main session on the same project. */
	hasClaim(): boolean {
		return this.claimed.size > 0 || (this.isSubagent && projectHasMainClaim(this.projectKey));
	}

	/** Replace the claim set. Restored claims pass `at = 0` so any fresh snapshot may prune them. */
	setClaims(ids: readonly string[], persist: boolean, at: number = this.#now()): void {
		this.claimed.clear();
		for (const id of ids) this.claimed.set(id, at);
		this.#afterClaimChange(persist);
	}

	/** Re-publish claims to the shared registry (the project key can change after detection). */
	republishClaims(): void {
		this.#afterClaimChange(false);
	}

	applyDelta(delta: ClaimDelta): boolean {
		if (delta.adopt && !this.bd.snapshot.stale) {
			this.#adopt = { baseline: new Set(this.bd.snapshot.inProgress.map(b => b.id)), at: this.#now() };
		}
		let changed = false;
		for (const id of delta.remove) changed = this.claimed.delete(id) || changed;
		for (const id of delta.add) {
			if (!this.claimed.has(id)) changed = true;
			this.claimed.set(id, this.#now());
		}
		if (changed) this.#afterClaimChange(true);
		return changed;
	}

	#afterClaimChange(persist: boolean): void {
		if (!this.isSubagent && this.sessionId) publishMainClaims(this.projectKey, this.sessionId, this.claimed.keys());
		if (persist) {
			try {
				this.#appendEntry?.(STATE_ENTRY, { claimed: this.claimedIds });
			} catch {
				// Persistence is best effort; in-memory state stays authoritative.
			}
		}
		this.updateUi();
	}

	/**
	 * Bring claims in line with a fresh snapshot: adopt beads that became in
	 * progress after a claim whose id we could not read, then prune dead claims.
	 */
	reconcileSnapshot(snapshot: Snapshot): void {
		const pending = this.#adopt;
		if (pending && !snapshot.stale && snapshot.startedAt >= pending.at) {
			this.#adopt = undefined;
			const fresh = snapshot.inProgress.map(b => b.id).filter(id => !pending.baseline.has(id) && !this.claimed.has(id));
			if (fresh.length > 0) this.applyDelta({ add: fresh, remove: [] });
		}
		this.pruneClaims(snapshot);
	}

	/**
	 * Drop claims the database no longer shows as in progress. Only trusts a
	 * snapshot whose refresh began after the claim was recorded.
	 */
	pruneClaims(snapshot: Snapshot): boolean {
		if (snapshot.stale) return false;
		const live = new Set(snapshot.inProgress.map(b => b.id));
		const gone: string[] = [];
		for (const [id, at] of this.claimed) if (!live.has(id) && snapshot.startedAt > at) gone.push(id);
		return gone.length > 0 ? this.applyDelta({ add: [], remove: gone }) : false;
	}

	/** Refresh the bd snapshot, reconcile claims, repaint the UI. Never throws. */
	async refresh(): Promise<void> {
		try {
			if (this.setupRequired) {
				this.updateUi();
				return;
			}
			const snapshot = await this.bd.refresh();
			this.reconcileSnapshot(snapshot);
		} catch {
			// bd failures degrade to a stale snapshot; nothing to do here.
		}
		this.updateUi();
		this.announceRepair();
	}

	/** The host dropped every widget (new session, resume, fork): show status and widget again on the next update. */
	forgetUi(): void {
		this.#lastStatus = undefined;
		this.#lastWidget = undefined;
		this.#pendingWidgetPlacement = undefined;
	}

	widgetView(): WidgetView {
		const snap = this.bd.snapshot;
		const known = new Map(snap.inProgress.map(b => [b.id, b]));
		return {
			level: this.level,
			claimed: this.claimedIds.map(id => ({ id, bead: known.get(id) })),
			ready: snap.ready,
			blockedCount: snap.blockedCount,
			stale: snap.stale,
			readyLimit: this.config.effective.widgetReadyLimit,
			expanded: this.readyExpanded,
			...(this.config.effective.expandShortcut ? { expandKey: this.config.effective.expandShortcut } : {}),
		};
	}

	/** Fold or unfold the widget's ready list and repaint. */
	toggleReadyExpanded(): void {
		this.readyExpanded = !this.readyExpanded;
		this.updateUi();
	}

	/**
	 * Push status text and widget to the host. The TUI widget is installed once and then fed new
	 * views (it repaints itself); other UIs (RPC) take plain lines. Only changes reach the host.
	 */
	updateUi(): void {
		const ctx = this.ctx;
		if (!ctx || this.isSubagent) return;
		try {
			if (!ctx.hasUI || !this.detected) return;
			// omp-lint-ignore TP006 -- pi-tui 19 themes carry glyphs in `symbols`.
			const symbols = ctx.ui.theme.symbols;
			const glyphs: Glyphs = key => symbols.symbol(key);
			// Outside a Beads workspace nothing is drawn until `/factory` runs. While setup is required the status
			// line's one-line hint is all the factory shows.
			const draws = this.drawsUi;
			const shows = draws && this.config.effective.widget && this.level !== "off" && this.active;
			const syncFailed = this.syncProblem !== undefined;
			// The TUI widget already shows level, claims and the queue: the status row under the prompt is kept for
			// problems only, so the status line stays right under the prompt.
			const quiet = shows && ctx.mode === "tui" && this.#widget !== undefined && this.active && !syncFailed && !(this.level === "strict" && this.claimed.size === 0);
			// With the factory off nothing is drawn: no widget and no status line. /factory turns it back on.
			const status = !draws || quiet || this.level === "off" ? undefined : statusText(this.level, this.bd.health, this.claimedIds, this.bd.snapshot.ready.length, glyphs, syncFailed, this.bd.tracker);
			if (status !== this.#lastStatus) {
				this.#lastStatus = status;
				ctx.ui.setStatus(STATUS_KEY, status);
			}
			const view = shows ? this.widgetView() : undefined;
			const lines = view ? widgetLines(view, glyphs) : undefined;
			const key = lines?.join("\n");
			if (key === this.#lastWidget) return;
			const shown = this.#lastWidget !== undefined;
			this.#lastWidget = key;
			if (!view || !lines) {
				this.#pendingWidgetPlacement = undefined;
				ctx.ui.setWidget(STATUS_KEY, undefined);
			} else if (ctx.mode !== "tui") {
				ctx.ui.setWidget(STATUS_KEY, lines, WIDGET_OPTIONS);
			} else if (this.#widget) {
				this.#widget.update(view);
				if (!shown) {
					ctx.ui.setWidget(STATUS_KEY, () => this.#mountWidget(), WIDGET_OPTIONS);
					this.#scheduleReseat(ctx);
				}
			}
		} catch {
			// UI is decorative; never let it break a handler.
		}
	}

	/**
	 * Keeps the TUI widget the last one below the prompt. The host stacks the widgets of one placement in the order
	 * they were first set and cannot reorder them, so when another extension says (on `WIDGET_PLACED_CHANNEL`) that
	 * it added one there, ours is taken out and set again, which puts it at the end.
	 */
	onWidgetPlaced(placed: unknown): void {
		const ctx = this.ctx;
		const { key, placement } = (placed ?? {}) as { key?: unknown; placement?: unknown };
		if (placement !== WIDGET_OPTIONS.placement || key === STATUS_KEY) return;
		if (!ctx?.hasUI || ctx.mode !== "tui" || !this.#widget || this.#lastWidget === undefined) return;
		const request = Symbol();
		this.#pendingWidgetPlacement = request;
		this.#placeWidgetLast(ctx, request);
	}

	#mountWidget(applied?: symbol) {
		const pending = this.#pendingWidgetPlacement;
		if (pending && pending === applied) {
			this.#pendingWidgetPlacement = undefined;
		} else if (pending) {
			// omp ignores widget writes while the extension is disabled. The old widget remounts on re-enable;
			// retry after that render. Only a mount of the replacement acknowledges this placement request.
			queueMicrotask(() => {
				const ctx = this.ctx;
				if (ctx && this.#pendingWidgetPlacement === pending) this.#placeWidgetLast(ctx, pending);
			});
		}
		return this.#widget?.factory();
	}

	/** Move the widget to the end of the placement at each of {@link RESEAT_DELAYS_MS} while it is still shown. */
	#scheduleReseat(ctx: ExtensionContext): void {
		const session = this.sessionId;
		for (const delay of RESEAT_DELAYS_MS) {
			try {
				ctx.setTimeout(() => {
					const current = this.ctx;
					if (!current || this.sessionId !== session || this.#lastWidget === undefined) return;
					const request = Symbol();
					this.#pendingWidgetPlacement = request;
					this.#placeWidgetLast(current, request);
				}, delay);
			} catch {
				// A context without timers (tests, closed sessions) keeps the first placement.
			}
		}
	}

	#placeWidgetLast(ctx: ExtensionContext, request: symbol): void {
		try {
			ctx.ui.setWidget(STATUS_KEY, undefined);
			ctx.ui.setWidget(STATUS_KEY, () => this.#mountWidget(request), WIDGET_OPTIONS);
		} catch {
			// UI is decorative; never let it break a handler.
		}
	}
}

export type { ExtensionAPI, ExtensionContext };
