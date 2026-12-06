// Amends upstream/test/harness-registry.test.ts > "always holds the built-in tasks, which are not an extension" (spec
// section 7.5, amendments.json): the same registry and checks, without pinning the built-in list to upstream's three.
// Sigma's engine holds one more, the job task of a command started in the background.
import { CompactionTask, createRegistry, defineExtension, defineTask, GenerationTask, ToolTask } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";

function task(name: string, version = 1) {
	return defineTask<undefined, { phase: "run" }, null>({
		name,
		version,
		initial: () => ({ phase: "run" }),
		phases: { run: async () => {} },
		abort: async () => {},
	});
}

describe("registry", () => {
	it("always holds the built-in tasks, which are not an extension", () => {
		const registry = createRegistry();
		expect(registry.snapshot().installed()).toEqual([]);
		const builtIn = registry.snapshot().tasks();
		expect(builtIn.slice(0, 3)).toEqual([GenerationTask, ToolTask, CompactionTask]);
		const custom = task("app.custom");
		registry.install(defineExtension({ name: "custom", tasks: [custom] }));
		expect(registry.snapshot().tasks()).toEqual([...builtIn, custom]);
		expect(registry.snapshot().task("app.custom")).toBe(custom);
		registry.uninstall(defineExtension({ name: "custom" }));
		expect(registry.snapshot().task("app.custom")).toBeUndefined();
		expect(registry.snapshot().tasks()).toEqual(builtIn);
	});
});
