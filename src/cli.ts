#!/usr/bin/env node
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadDesign } from "./design/load.ts";
import { type Diff, type DiffItem, diff, type State } from "./scan/diff.ts";
import { extractRepo, scanRepo } from "./scan/run.ts";

const USAGE = `Usage: asbuilt <command> [repo] [--design <dir>] [--json] [--all]

  facts   the facts the extractors find, as JSON Lines
  scan    the scan: what the code does, in the design's terms, as JSON
  diff    the design compared with the code
  check   the diff; exits 1 when there is drift or a problem

repo defaults to the current folder, --design to <repo>/docs/design.`;

export async function main(argv: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      design: { type: "string" },
      json: { type: "boolean" },
      all: { type: "boolean" },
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
    for (const problem of result.problems) {
      const where =
        problem.file === undefined ? "" : `${problem.file}${problem.line === undefined ? "" : `:${problem.line}`}  `;
      lines.push(`  ${where}${problem.message}`);
    }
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
