import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ExecLike } from "../src/bd.ts";

export const FAKE_BD = path.join(import.meta.dir, "fixtures", "fake-bd");

/** Exec with pi.exec semantics: resolves with code/killed, kills on timeout. */
export function spawnExec(env: Record<string, string | undefined> = {}): ExecLike {
	return async (command, args, options) => {
		const proc = Bun.spawn([command, ...args], {
			cwd: options?.cwd,
			env: { ...process.env, ...env },
			stdout: "pipe",
			stderr: "pipe",
			// Its own process group, so a kill reaches the whole tree as the host's exec (ptree) does: killing only
			// `sh -c` leaves the command it forked holding the output pipes open until that command ends.
			detached: true,
		});
		let killed = false;
		const kill = () => {
			killed = true;
			try {
				process.kill(-proc.pid, "SIGKILL");
			} catch {
				proc.kill("SIGKILL");
			}
		};
		const timer = options?.timeout ? setTimeout(kill, options.timeout) : undefined;
		// A stop request kills the process tree, as the host's exec does with its signal.
		options?.signal?.addEventListener("abort", kill);
		const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
		if (timer) clearTimeout(timer);
		return { stdout, stderr, code: killed ? -1 : code, killed };
	};
}

export function tempDir(prefix: string): string {
	return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

export const bead = (id: string, extra: Record<string, unknown> = {}) => ({
	id,
	title: `Title ${id}`,
	status: "open",
	priority: 1,
	issue_type: "task",
	...extra,
});

export function writeJson(dir: string, name: string, data: unknown): void {
	fs.writeFileSync(path.join(dir, name), JSON.stringify(data));
}
