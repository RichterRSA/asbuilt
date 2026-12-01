#!/usr/bin/env node
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadDesign } from "./design/load.ts";
import { GitFailed } from "./git.ts";
import { checkAgainst, failsCheck } from "./scan/base.ts";
import type { Change } from "./scan/change.ts";
import { type Diff, type DiffItem, diff, type State } from "./scan/diff.ts";
import { extractRepo, scanRepo } from "./scan/run.ts";

const USAGE = `Usage: asbuilt <command> [repo] [--design <dir>] [--json] [--all]

  facts   the facts the extractors find, as JSON Lines
  scan    the scan: what the code does, in the design's terms, as JSON
  diff    the design compared with the code
  check   the diff; exits 1 when there is drift or a problem

  check --base <ref> [--markdown]
          what the work since <ref> moved; exits 1 when it adds drift or a problem, or
          removes designed code. --markdown writes the report for a pull request or CI summary.

repo defaults to the current folder, --design to <repo>/docs/design.`;

export async function main(argv: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      design: { type: "string" },
      json: { type: "boolean" },
      all: { type: "boolean" },
      base: { type: "string" },
      markdown: { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  const [command, repo = "."] = positionals;
  if (values.help === true || command === undefined) {
    console.log(USAGE);
    return command === undefined && values.help !== true ? 2 : 0;
  }
  const root = resolve(repo);
  if (command === "facts") {
    const { facts } = await extractRepo(root);
    for (const fact of facts) console.log(JSON.stringify(fact));
    return 0;
  }
  if (!["scan", "diff", "check"].includes(command)) {
    console.error(`No command "${command}".\n\n${USAGE}`);
    return 2;
  }
  if (values.base !== undefined) {
    if (command !== "check") {
      console.error(`--base goes with check.\n\n${USAGE}`);
      return 2;
    }
    return checkBase(root, values.base, values);
  }
  const loaded = await loadDesign(resolve(root, values.design ?? "docs/design"));
  if (!loaded.ok) {
    for (const problem of loaded.problems) console.error(`${problem.file}:${problem.line ?? 1}: ${problem.message}`);
    return 2;
  }
  const scan = await scanRepo(root, loaded.design);
  if (command === "scan") {
    console.log(JSON.stringify(scan, null, 2));
    return 0;
  }
  const result = diff(loaded.design, scan);
  if (values.json === true) console.log(JSON.stringify(result, null, 2));
  else console.log(report(result, values.all === true));
  const failed = result.items.some((item) => item.state === "drift") || result.problems.length > 0;
  return command === "check" && failed ? 1 : 0;
}

async function checkBase(
  root: string,
  ref: string,
  values: { design?: string | undefined; json?: boolean | undefined; markdown?: boolean | undefined },
): Promise<number> {
  let checked: Awaited<ReturnType<typeof checkAgainst>>;
  try {
    checked = await checkAgainst(root, ref, values.design === undefined ? {} : { design: values.design });
  } catch (error) {
    if (!(error instanceof GitFailed)) throw error;
    console.error(`No base ${ref}: ${error.message}`);
    return 2;
  }
  if (!checked.ok) {
    for (const problem of checked.problems) console.error(`${problem.file}:${problem.line ?? 1}: ${problem.message}`);
    return 2;
  }
  if (values.json === true) console.log(JSON.stringify(checked, null, 2));
  else console.log(changeReport(checked.change, checked.base, values.markdown === true));
  return failsCheck(checked.change) ? 1 : 0;
}

const MOVES: [keyof Change, string, (change: Change) => string[]][] = [
  ["drift", "New drift: in the code, not the design", (c) => c.drift.map(line)],
  ["removed", "Removed: in the design, gone from the code", (c) => c.removed.map(line)],
  ["problems", "New problems", (c) => c.problems.map(problemLine)],
  ["built", "Built: planned, now in the code", (c) => c.built.map(line)],
  ["resolved", "Drift resolved", (c) => c.resolved.map(line)],
];

/** What a change moved, for people: as text, or as Markdown for a pull request or a CI summary. */
export function changeReport(
  change: Change,
  base: { ref: string; commit: string; designed: boolean },
  markdown: boolean,
): string {
  const failed = failsCheck(change);
  const counts = MOVES.map(([key]) => `${key} ${change[key].length}`).join(", ");
  const against = `${base.ref} (${base.commit.slice(0, 7)})${base.designed ? "" : ", which has no design that loads"}`;
  const verdict = failed
    ? "This change moves the code away from the design."
    : "Nothing here moves the code away from the design.";
  const lines: string[] = markdown
    ? [
        `### asbuilt: ${failed ? "the design and the code part" : "in step with the design"}`,
        "",
        `Against ${against}: ${counts}. ${verdict}`,
      ]
    : [`Against ${against}`, counts, "", verdict];
  for (const [, heading, list] of MOVES) {
    const entries = list(change);
    if (entries.length === 0) continue;
    if (markdown) lines.push("", `**${heading}** (${entries.length})`, "", ...entries.map((entry) => `- \`${entry}\``));
    else lines.push("", `${heading} (${entries.length})`, ...entries.map((entry) => `  ${entry}`));
  }
  if (failed) {
    const fix = "Add what's new to docs/design, or take it out of the code; a removal stays until the design drops it.";
    lines.push("", markdown ? `_${fix}_` : fix);
  }
  return lines.join("\n");
}

function problemLine(problem: Diff["problems"][number]): string {
  const where =
    problem.file === undefined ? "" : `${problem.file}${problem.line === undefined ? "" : `:${problem.line}`}  `;
  return `${where}${problem.message}`;
}

const HEADINGS: [State, string][] = [
  ["drift", "In the code, not the design"],
  ["planned", "In the design, not the code"],
  ["unchecked", "Not checked: nothing looked for these"],
  ["both", "In both"],
];

/** The diff for people: drift, planned and problems in full; the rest counted unless `all`. */
export function report(result: Diff, all: boolean): string {
  const lines: string[] = [];
  const everything = [...result.items, ...result.connections];
  const count = (state: State) => everything.filter((item) => item.state === state).length;
  lines.push(HEADINGS.map(([state]) => `${state} ${count(state)}`).join(", "));
  for (const [state, heading] of HEADINGS) {
    const items = everything.filter((item) => item.state === state);
    if (items.length === 0) continue;
    lines.push("", `${heading} (${items.length})`);
    const full = all || state === "drift" || state === "planned";
    for (const item of full ? items : items.slice(0, 0)) lines.push(`  ${line(item)}`);
    if (!full) lines.push("  (--all to list)");
  }
  if (result.problems.length > 0) {
    lines.push("", `Problems (${result.problems.length})`);
    for (const problem of result.problems) lines.push(`  ${problemLine(problem)}`);
  }
  return lines.join("\n");
}

function line(item: DiffItem): string {
  const first = item.evidence?.[0];
  const more = (item.evidence?.length ?? 0) > 1 ? ` (+${(item.evidence?.length ?? 0) - 1})` : "";
  const at = first === undefined ? "" : `  ${first.file}:${first.line}${more}`;
  return `${item.ref}${item.detail === undefined ? "" : `  ${item.detail}`}${at}`;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
