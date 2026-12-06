// The names pi-durable's suite uses for kinds and telemetry, as Sigma names them. upstream/ stays as pi-durable wrote
// it; vitest.config.ts passes each upstream module through `translate` as it loads against the adapter, so the suite
// runs on Sigma's names, and the reference copy runs it unchanged. Test titles keep pi-durable's words, so each row
// keeps its id.

/** pi-durable's name, then Sigma's; a name followed by `.` is renamed as a prefix too. */
const RENAMES: ReadonlyArray<readonly [string, string]> = [
	["pi.tool-result", "tool_result"],
	["pi.codemode", "codemode"],
	["pi.durable.phase.duration", "sigma.kernel.phase_duration"],
	["pi.durable.tasks.active", "sigma.kernel.tasks_active"],
	["pi.durable", "sigma.kernel"],
	["pi.ai.request", "sigma.model.request"],
	["pi.provider", "provider_session"],
	["pi.agent", "agent"],
	["pi.assistant", "assistant"],
	["pi.compaction", "compaction"],
	["pi.generation", "generation"],
	["pi.inbox", "inbox"],
	["pi.live", "live"],
	["pi.reset", "reset"],
	["pi.system", "system"],
	["pi.tool", "tool"],
	["pi.usage", "usage"],
	["pi.user", "user"],
];

/** Tests that read pi-durable's prefix as "a built-in kind", rewritten to name Sigma's built-in kinds. */
const REWRITES: ReadonlyArray<{ readonly file: string; readonly find: string; readonly replace: string }> = [
	{
		file: "upstream/test/harness-input-entries.test.ts",
		find: 'entry.kind.startsWith("pi.")',
		replace: '["user", "assistant", "system", "tool_result", "reset", "compaction"].includes(entry.kind)',
	},
	{
		file: "upstream/test/harness-nested-tools.test.ts",
		find: 'write.kind.startsWith("pi.tool.")',
		replace: 'write.kind === "nested_call"',
	},
];

/** Replaces each name of `renames` that stands whole, longest first, in one pass. */
const renamer = (renames: ReadonlyArray<readonly [string, string]>): ((text: string) => string) => {
	const to = new Map(renames);
	const names = [...to.keys()].sort((a, b) => b.length - a.length).map((name) => name.replaceAll(".", "\\."));
	const pattern = new RegExp(`(?<![A-Za-z0-9_./\\\\@-])(?:${names.join("|")})(?![A-Za-z0-9_-])`, "g");
	return (text) => text.replace(pattern, (name) => to.get(name)!);
};

const TITLE = /\b(?:describe|it|test|bench)(?:\.\w+)*\(\s*(["'`])(?:\\.|(?!\1)[^\\])*\1/g;
const HELD = /\u{0}(\d+)\u{0}/gu;

/** Renames outside test titles: a title is part of its row's id. */
const renameOutsideTitles = (rename: (text: string) => string, text: string): string => {
	const titles: string[] = [];
	const held = text.replace(TITLE, (title) => "\u{0}" + (titles.push(title) - 1) + "\u{0}");
	return rename(held).replace(HELD, (_, index: string) => titles[Number(index)]!);
};

const rename = renamer(RENAMES);

/** An upstream module, at `file` relative to this package, in Sigma's names. */
export function translate(file: string, text: string): string {
	let next = text;
	for (const rewrite of REWRITES) {
		if (rewrite.file !== file) continue;
		if (!next.includes(rewrite.find)) throw new Error(`conformance: a rewrite did not apply: ${file}: ${rewrite.find}`);
		next = next.replace(rewrite.find, () => rewrite.replace);
	}
	return renameOutsideTitles(rename, next);
}
