// Tests for scripts/release.ts, which is shared verbatim by the mort-sh omp extensions (this file too).
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	changelogNotes,
	compareVersions,
	hasVersion,
	latestTag,
	nextVersion,
	parseConfig,
	parseVersion,
	releaseChangelog,
	releaseCommit,
	setVersion,
} from "./release";

describe("versions", () => {
	test("parses plain x.y.z only", () => {
		expect(parseVersion("1.20.3")).toEqual([1, 20, 3]);
		for (const bad of ["v1.2.3", "1.2", "1.2.3-rc.1", "01.2.3", "1.2.3 "]) expect(parseVersion(bad)).toBeUndefined();
	});

	test("compares numerically, not as text", () => {
		expect(compareVersions("0.10.0", "0.9.9")).toBeGreaterThan(0);
		expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
		expect(compareVersions("1.0.0", "1.0.1")).toBeLessThan(0);
	});

	test("bumps by keyword and accepts an explicit, higher version", () => {
		expect(nextVersion("0.2.1", "patch")).toBe("0.2.2");
		expect(nextVersion("0.2.1", "minor")).toBe("0.3.0");
		expect(nextVersion("0.2.1", "major")).toBe("1.0.0");
		expect(nextVersion("0.2.1", "0.4.0")).toBe("0.4.0");
		expect(nextVersion("0.2.1", "v0.4.0")).toBe("0.4.0");
	});

	test("refuses versions that do not move forward or are malformed", () => {
		expect(() => nextVersion("0.2.1", "0.2.1")).toThrow("not above");
		expect(() => nextVersion("0.2.1", "0.1.9")).toThrow("not above");
		expect(() => nextVersion("0.2.1", "next")).toThrow("neither");
		expect(() => nextVersion("0.2", "patch")).toThrow("not x.y.z");
	});

	test("finds the highest stable tag in ls-remote output", () => {
		const out = [
			"aaa\trefs/tags/v0.9.0",
			"bbb\trefs/tags/v0.10.0",
			"ccc\trefs/tags/v0.10.0^{}",
			"ddd\trefs/tags/v1.0.0-rc.1",
			"eee\trefs/tags/latest",
		].join("\n");
		expect(latestTag(out)).toBe("0.10.0");
		expect(latestTag("")).toBeUndefined();
	});
});

describe("manifests", () => {
	const pkg = '{\n\t"name": "x",\n\t"version": "0.2.1",\n\t"dependencies": { "y": "^0.2.1" }\n}\n';

	test("replaces the one version field and keeps the formatting", () => {
		expect(setVersion(pkg, "0.2.1", "0.3.0", "package.json")).toBe(
			pkg.replace('"version": "0.2.1"', '"version": "0.3.0"'),
		);
		const inline = '{ "plugins": [{ "name": "x", "version" : "0.2.1", "keywords": ["a", "b"] }] }';
		expect(setVersion(inline, "0.2.1", "0.3.0", "m.json")).toBe(
			inline.replace('"version" : "0.2.1"', '"version" : "0.3.0"'),
		);
	});

	test("refuses a manifest with no or several matching version fields", () => {
		expect(() => setVersion(pkg, "9.9.9", "10.0.0", "package.json")).toThrow('0 "version": "9.9.9" fields');
		const twice = '{"a": {"version": "1.0.0"}, "b": {"version": "1.0.0"}}';
		expect(() => setVersion(twice, "1.0.0", "1.0.1", "m.json")).toThrow("2 ");
	});

	test("checks that a manifest carries a version", () => {
		expect(hasVersion(pkg, "0.2.1")).toBe(true);
		expect(hasVersion(pkg, "0.2.10")).toBe(false);
	});
});

describe("changelog", () => {
	const log = [
		"# Changelog",
		"",
		"## Unreleased",
		"",
		"- New thing.",
		"- Fixed thing.",
		"",
		"## 0.2.1 - 2026-12-01",
		"",
		"- Old fix.",
		"",
	].join("\n");

	test("moves the unreleased notes under a dated version heading", () => {
		expect(releaseChangelog(log, "0.3.0", "2026-12-11")).toBe(
			[
				"# Changelog",
				"",
				"## Unreleased",
				"",
				"## 0.3.0 - 2026-12-11",
				"",
				"- New thing.",
				"- Fixed thing.",
				"",
				"## 0.2.1 - 2026-12-01",
				"",
				"- Old fix.",
				"",
			].join("\n"),
		);
	});

	test("works when the unreleased section is the last one", () => {
		const first = "# Changelog\n\n## Unreleased\n\n- Initial release.\n";
		expect(releaseChangelog(first, "0.1.0", "2026-12-11")).toBe(
			"# Changelog\n\n## Unreleased\n\n## 0.1.0 - 2026-12-11\n\n- Initial release.\n",
		);
	});

	test("refuses an empty or missing unreleased section and a version that is already there", () => {
		const released = releaseChangelog(log, "0.3.0", "2026-12-11");
		expect(() => releaseChangelog(released, "0.3.1", "2026-12-12")).toThrow("is empty");
		expect(() => releaseChangelog("# Changelog\n", "0.3.0", "2026-12-11")).toThrow('no "## Unreleased"');
		expect(() => releaseChangelog(log, "0.2.1", "2026-12-11")).toThrow("already has");
	});

	test("reads a version's notes without its neighbours", () => {
		const released = releaseChangelog(log, "0.3.0", "2026-12-11");
		expect(changelogNotes(released, "0.3.0")).toBe("- New thing.\n- Fixed thing.");
		expect(changelogNotes(released, "0.2.1")).toBe("- Old fix.");
		expect(() => changelogNotes(released, "0.2.10")).toThrow('no "## 0.2.10');
		expect(() => changelogNotes("## 1.0.0 - 2026-01-01\n\n", "1.0.0")).toThrow("is empty");
	});
});

describe("config", () => {
	const valid = { name: "omp-x", packageDir: ".", versionFiles: [], checks: ["bun run verify"] };

	test("accepts a complete config", () => {
		expect(parseConfig(JSON.stringify(valid))).toEqual(valid);
	});

	test("names what is wrong", () => {
		expect(() => parseConfig(JSON.stringify({ ...valid, name: "Omp X" }))).toThrow('"name"');
		expect(() => parseConfig(JSON.stringify({ ...valid, checks: [] }))).toThrow('"checks"');
		expect(() => parseConfig(JSON.stringify({ ...valid, versionFiles: "a.json" }))).toThrow('"versionFiles"');
	});
});

describe("release commit", () => {
	/** A throwaway repository; each step writes package.json at a version and commits, and returns the commit. */
	function history(versions: string[]): { root: string; commits: string[] } {
		const root = mkdtempSync(join(tmpdir(), "release-commit-"));
		const git = (...args: string[]): string => {
			const proc = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: root });
			if (proc.exitCode !== 0) throw new Error(proc.stderr.toString());
			return proc.stdout.toString().trim();
		};
		git("init", "-q", "-b", "main");
		const commits = versions.map((version, i) => {
			writeFileSync(join(root, "package.json"), `{ "version": "${version}" }\n`);
			writeFileSync(join(root, "file.txt"), String(i));
			git("add", "-A");
			git("commit", "-q", "-m", `c${i}`);
			return git("rev-parse", "HEAD");
		});
		return { root, commits };
	}

	test("is the commit that bumped the version, not HEAD", () => {
		const { root, commits } = history(["0.1.0", "0.1.0", "0.2.0", "0.2.0", "0.2.0"]);
		try {
			expect(releaseCommit(root, "package.json", "0.2.0")).toBe(commits[2]);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("is undefined for a first version that was never bumped, or a version HEAD does not carry", () => {
		const { root } = history(["0.1.0", "0.1.0"]);
		try {
			expect(releaseCommit(root, "package.json", "0.1.0")).toBeUndefined();
			expect(releaseCommit(root, "package.json", "0.2.0")).toBeUndefined();
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});
