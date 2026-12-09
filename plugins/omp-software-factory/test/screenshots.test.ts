/** The README pictures in docs/images are generated: fail when they no longer match what the script draws. */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { OUT_DIR, pictures } from "../scripts/screenshots.ts";

test("committed pictures match `bun run screenshots`", () => {
	for (const [name, svg] of pictures()) {
		const committed = readFileSync(join(OUT_DIR, name), "utf8");
		// On failure: run `bun run screenshots` in plugins/omp-software-factory and commit docs/images.
		expect({ name, svg: committed }).toEqual({ name, svg });
	}
});
