#!/usr/bin/env node
import { isAbsolute, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { type Located, loadDesign } from "./design/load.ts";
import { acceptRenames } from "./design/rename.ts";
import { ExtractorFailed } from "./extract/program.ts";
import { GitFailed } from "./git.ts";
import { initCommand } from "./init/command.ts";
import { mapCommand } from "./map/command.ts";
import { checkAgainst, failsCheck, failsDiff } from "./scan/base.ts";
import type { ServiceBlind } from "./scan/blind.ts";
import { blindReportLines } from "./scan/blind-report.ts";
import type { Change } from "./scan/change.ts";
import { type Diff, type DiffItem, diff, type State } from "./scan/diff.ts";
import type { Rename } from "./scan/renames.ts";
import { checkouts, otherRepos } from "./scan/repos.ts";
import { extractorsFor, extractRepo, scanRepo } from "./scan/run.ts";
import type { Scan } from "./scan/scan.ts";

const USAGE = `Usage: asbuilt <command> [repo] [--design <dir>] [--repo <id>=<dir>] [--json] [--all] [--no-programs]

  facts   the facts the extractors find, as JSON Lines
  scan    the scan: what the code does, in the design's terms, as JSON
  diff    the design compared with the code
  check   the diff; exits 1 when there is drift or a problem

  check --base <ref> [--markdown]
          what the work since <ref> moved; exits 1 when it adds drift or a problem, or
          removes designed code. --markdown writes the report for a pull request or CI summary.
  rename --base <ref>
          writes the likely renames since <ref> into the design: new triggers, old ids kept.
  init [repo...] [--add]
          drafts a design from the code, so \`diff\` of it finds no drift; with --add, adds what a design lacks
          to the one that is there, and changes nothing in it. Without --add, the folder must not have a design.
          Several repos make one design, in the first: each service in its repo, the calls between them drawn.
  map [--diff] [--design-only] [--depth <n>] [--out <file>]
          renders an interactive HTML architecture map; traces flows/domains unless --design-only.

repo defaults to the current folder. --design is a folder from the current one, and defaults to
<repo>/docs/design; with --base it must be inside the repository. The extractor programs
the design declares run too; --no-programs leaves them out. The design's other repos are read
from their \`path\`; --repo <id>=<dir> (from the current folder) says where one is instead. A repo
with neither is left unchecked.`;

type Values = {
  design?: string | undefined;
  json?: boolean | undefined;
  markdown?: boolean | undefined;
  programs: boolean;
  repos: Record<string, string>;
};

/** The folders `--repo <id>=<dir>` gives, by repo id, from the current folder; or what is wrong with one. */
function repoFolders(given: readonly string[]): Record<string, string> | string {
  const folders: Record<string, string> = {};
  for (const pair of given) {
    const equals = pair.indexOf("=");
    const id = pair.slice(0, Math.max(equals, 0));
    if (equals < 1 || equals === pair.length - 1) return `--repo ${pair}: write it <id>=<dir>.`;
    if (Object.hasOwn(folders, id)) return `--repo ${id} is given twice.`;
    folders[id] = resolve(pair.slice(equals + 1));
  }
  return folders;
}

export async function main(argv: string[]): Promise<number> {
  try {
    return await command(argv);
  } catch (error) {
    if (error instanceof ExtractorFailed) {
      console.error(error.message);
      return 2;
    }
    // parseArgs refuses an option it doesn't know, or one missing its value.
    if (error instanceof TypeError && "code" in error && String(error.code).startsWith("ERR_PARSE_ARGS_")) {
      console.error(`${error.message}\n\n${USAGE}`);
      return 2;
    }
    throw error;
  }
}

async function command(argv: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    allowNegative: true,
    options: {
      programs: { type: "boolean", default: true },
      design: { type: "string" },
      json: { type: "boolean" },
      all: { type: "boolean" },
      base: { type: "string" },
      markdown: { type: "boolean" },
      add: { type: "boolean" },
      diff: { type: "boolean" },
      "design-only": { type: "boolean" },
      depth: { type: "string" },
      out: { type: "string" },
      repo: { type: "string", multiple: true },
      help: { type: "boolean" },
    },
  });
  const [command, repo = ".", ...more] = positionals;
  if (values.help === true || command === undefined) {
    console.log(USAGE);
    return command === undefined && values.help !== true ? 2 : 0;
  }
  const root = resolve(repo);
  // A --design given is from the current folder, as a shell completes it; the default is in the repository.
  const designDir = values.design === undefined ? join(root, "docs/design") : resolve(values.design);
  if (command === "facts") {
    // The default design is optional here: without one that loads, only the built-in extractors run.
    const loaded = await loadDesign(designDir);
    const missing = !loaded.ok && loaded.problems.some((p) => p.message === "system.yaml is missing.");
    if (!loaded.ok && (values.design !== undefined || (values.programs && !missing))) {
      printProblems(designDir, loaded.problems);
      if (values.design !== undefined) return 2;
      console.error("The design doesn't load, so the extractor programs it declares don't run.");
    }
    const design = loaded.ok ? loaded.design : undefined;
    const { facts, warnings } = await extractRepo(root, extractorsFor(design, { programs: values.programs }));
    for (const warning of warnings) console.error(warning);
    for (const fact of facts) console.log(JSON.stringify(fact));
    return 0;
  }
  const given = repoFolders(values.repo ?? []);
  if (typeof given === "string") {
    console.error(`${given}\n\n${USAGE}`);
    return 2;
  }
  if (command === "init") {
    const roots = [root, ...more.map((other) => resolve(other))];
    if (roots.length > 1 && (values.add === true || values.repo !== undefined)) {
      console.error(`init of several repos drafts a new design: --add and --repo take one.\n\n${USAGE}`);
      return 2;
    }
    return initCommand(roots, designDir, values.add === true, { programs: values.programs, repos: given });
  }
  if (more.length > 0) {
    console.error(`${command} takes one repo; the design names the others.\n\n${USAGE}`);
    return 2;
  }
  if (values.add === true) {
    console.error(`--add goes with init.\n\n${USAGE}`);
    return 2;
  }
  if (
    (values.diff === true ||
      values.out !== undefined ||
      values["design-only"] === true ||
      values.depth !== undefined) &&
    command !== "map"
  ) {
    console.error(`--diff, --design-only, --depth and --out go with map.\n\n${USAGE}`);
    return 2;
  }
  if (!["scan", "diff", "check", "rename", "map"].includes(command)) {
    console.error(`No command "${command}".\n\n${USAGE}`);
    return 2;
  }
  if (command === "rename" && values.base === undefined) {
    console.error(`rename needs --base.\n\n${USAGE}`);
    return 2;
  }
  if (values.base !== undefined) {
    if (command !== "check" && command !== "rename") {
      console.error(`--base goes with check or rename.\n\n${USAGE}`);
      return 2;
    }
    // The base is checked in a worktree of the repository, so its design must be in the repository too.
    const inRepo = relative(root, designDir);
    if (inRepo.startsWith("..") || isAbsolute(inRepo)) {
      console.error(`With --base, the design must be inside the repository: ${designDir} isn't in ${root}.`);
      return 2;
    }
    // The other repos are as they are now, for the base as for the change.
    const current = await loadDesign(designDir);
    const repos = current.ok ? checkouts(root, current.design, given) : {};
    const options = { ...values, design: inRepo, repos };
    return checkBase(root, values.base, options, command === "rename" ? designDir : undefined);
  }
  const loaded = await loadDesign(designDir);
  if (!loaded.ok) {
    printProblems(designDir, loaded.problems);
    return 2;
  }
  const unknown = Object.keys(given).filter((id) => !otherRepos(loaded.design).includes(id));
  if (unknown.length > 0) {
    console.error(`--repo ${unknown.join(", ")}: the design has no such other repo to scan.`);
    return 2;
  }
  if (command === "map") {
    let depth: number | undefined;
    if (values.depth !== undefined) {
      const parsed = Number(values.depth);
      if (!/^\d+$/.test(values.depth) || !Number.isInteger(parsed) || parsed < 1) {
        console.error(`--depth ${values.depth}: must be a positive integer.\n\n${USAGE}`);
        return 2;
      }
      depth = parsed;
    }
    await mapCommand(root, loaded.design, given, {
      programs: values.programs,
      diff: values.diff === true,
      designOnly: values["design-only"] === true,
      out: values.out,
      depth,
    });
    return 0;
  }
  const repos = checkouts(root, loaded.design, given);
  const scan = await scanRepo(root, loaded.design, { programs: values.programs, repos });
  for (const warning of scan.warnings ?? []) console.error(warning);
  if (command === "scan") {
    console.log(JSON.stringify(scan, null, 2));
    return 0;
  }
  const result = diff(loaded.design, scan);
  if (values.json === true) console.log(JSON.stringify(result, null, 2));
  else console.log(report(result, values.all === true, scan));
  return command === "check" && failsDiff(result) ? 1 : 0;
}

/** A design's problems, each at its file's path from the current folder, so an editor can open it. */
function printProblems(designDir: string, problems: Located[]): void {
  for (const problem of problems) {
    const file = relative(process.cwd(), join(designDir, problem.file));
    console.error(`${file}:${problem.line ?? 1}: ${problem.message}`);
  }
}

/** `check --base`; with `rename`, the design folder to write the likely renames into. */
async function checkBase(root: string, ref: string, values: Values, rename: string | undefined): Promise<number> {
  let checked: Awaited<ReturnType<typeof checkAgainst>>;
  const options = {
    programs: values.programs,
    repos: values.repos,
    ...(values.design === undefined ? {} : { design: values.design }),
  };
  try {
    checked = await checkAgainst(root, ref, options);
  } catch (error) {
    if (!(error instanceof GitFailed)) throw error;
    console.error(`No base ${ref}: ${error.message}`);
    return 2;
  }
  if (!checked.ok) {
    printProblems(join(root, options.design ?? "docs/design"), checked.problems);
    return 2;
  }
  for (const warning of checked.warnings ?? []) console.error(warning);
  if (rename !== undefined) {
    const accepted = await acceptRenames(rename, checked.change.renames);
    if (values.json === true) console.log(JSON.stringify(accepted, null, 2));
    else console.log(renameReport(accepted));
    return 0;
  }
  if (values.json === true) console.log(JSON.stringify(checked, null, 2));
  else
    console.log(changeReport(checked.change, checked.base, values.markdown === true, checked.blind, checked.baseBlind));
  return failsCheck(checked.change) ? 1 : 0;
}

function renameReport(accepted: Awaited<ReturnType<typeof acceptRenames>>): string {
  if (accepted.written.length + accepted.skipped.length === 0) return "No likely renames.";
  const lines = [`Renamed ${accepted.written.length}`, ...accepted.written.map((r) => `  ${renameLine(r)}`)];
  if (accepted.skipped.length > 0) {
    lines.push("", `Not renamed ${accepted.skipped.length}`);
    for (const { rename, reason } of accepted.skipped) lines.push(`  ${rename.from}  ${reason}`);
  }
  return lines.join("\n");
}

function renameLine(rename: Rename): string {
  const by = "handler" in rename.by ? `same handler ${rename.by.handler}` : `only pair in ${rename.by.file}`;
  return `${rename.from}  now ${rename.trigger} ${rename.value} (${rename.to}; ${by})`;
}

/** A rename is listed once, as a rename, not again as its removal and its drift. */
const renamed = (change: Change) => new Set(change.renames.flatMap((rename) => [rename.from, rename.to]));

const MOVES: [Exclude<keyof Change, "renames">, string, (change: Change) => string[]][] = [
  ["drift", "New drift: in the code, not the design", (c) => c.drift.filter((i) => !renamed(c).has(i.ref)).map(line)],
  [
    "removed",
    "Removed: in the design, gone from the code",
    (c) => c.removed.filter((i) => !renamed(c).has(i.ref)).map(line),
  ],
  ["problems", "New problems", (c) => c.problems.map(problemLine)],
  ["built", "Built: planned, now in the code", (c) => c.built.map(line)],
  ["resolved", "Drift resolved", (c) => c.resolved.map(line)],
];

/** What a change moved, for people: as text, or as Markdown for a pull request or a CI summary. */
export function changeReport(
  change: Change,
  base: { ref: string; commit: string; designed: boolean },
  markdown: boolean,
  blind?: Readonly<Record<string, ServiceBlind>>,
  baseBlind?: Readonly<Record<string, ServiceBlind>>,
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
  const sections: [string, string[]][] = [
    ["Likely renames: the design's endpoint, under a new trigger", change.renames.map(renameLine)],
    ...MOVES.map(([, heading, list]): [string, string[]] => [heading, list(change)]),
  ];
  for (const [heading, entries] of sections) {
    if (entries.length === 0) continue;
    if (markdown) lines.push("", `**${heading}** (${entries.length})`, "", ...entries.map((entry) => `- \`${entry}\``));
    else lines.push("", `${heading} (${entries.length})`, ...entries.map((entry) => `  ${entry}`));
  }
  if (failed) {
    const fix = "Add what's new to docs/design, or take it out of the code; a removal stays until the design drops it.";
    lines.push("", markdown ? `_${fix}_` : fix);
  }
  if (change.renames.length > 0) {
    const how = `\`asbuilt rename --base ${base.ref}\` writes the likely renames into the design.`;
    lines.push("", markdown ? `_${how}_` : how);
  }
  const blindLines = blindReportLines(blind ?? {}, baseBlind);
  if (blindLines.length > 0) {
    if (markdown) {
      lines.push("", "**What asbuilt couldn't see** (warning only)", "", ...blindLines.map((l) => `- \`${l}\``));
    } else {
      lines.push("", "What asbuilt couldn't see (warning only)", ...blindLines.map((l) => `  ${l}`));
    }
  }
  return lines.join("\n");
}

function problemLine(problem: Diff["problems"][number]): string {
  const where =
    problem.file === undefined ? "" : `${problem.file}${problem.line === undefined ? "" : `:${problem.line}`}  `;
  const sides = problem.contract?.sides.map((side) => {
    const at = side.file === undefined ? "" : ` ${side.file}${side.line === undefined ? "" : `:${side.line}`}`;
    return `${side.side}${at}`;
  });
  return `${where}${problem.message}${sides === undefined ? "" : ` (${sides.join("; ")})`}`;
}

const HEADINGS: [State, string][] = [
  ["drift", "In the code, not the design"],
  ["planned", "In the design, not the code"],
  ["unchecked", "Not checked: nothing looked for these"],
  ["outside", "Outside: callers from outside, which the code can't show"],
  ["both", "In both"],
];

/** The diff for people: drift, planned and problems in full; the rest counted unless `all`. */
export function report(result: Diff, all: boolean, scan?: Scan): string {
  const lines: string[] = [];
  const everything = [...result.items, ...result.connections];
  const count = (state: State) => everything.filter((item) => item.state === state).length;
  // `outside` is counted only when there are some, so a system without callers from outside reads as before.
  const counted = HEADINGS.filter(([state]) => state !== "outside" || count(state) > 0);
  lines.push(counted.map(([state]) => `${state} ${count(state)}`).join(", "));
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
  if (scan !== undefined) {
    const blind: Record<string, ServiceBlind> = {};
    for (const [id, svc] of Object.entries(scan.services)) {
      if (svc.blind !== undefined) blind[id] = svc.blind;
    }
    const blindLines = blindReportLines(blind);
    if (blindLines.length > 0) {
      lines.push("", "What asbuilt couldn't see (warning only)", ...blindLines.map((l) => `  ${l}`));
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
