import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Located } from "../design/load.ts";
import { git, tryGit } from "../git.ts";
import type { ServiceBlind } from "./blind.ts";
import { type Change, compareDiffs } from "./change.ts";
import type { Diff } from "./diff.ts";
import { checkRepo, type ExtractOptions } from "./run.ts";

export type BaseChecked =
  | { ok: false; problems: Located[] }
  | {
      ok: true;
      base: { ref: string; commit: string; designed: boolean };
      diff: Diff;
      change: Change;
      /** Blind-spot diagnostics per service on the head scan. */
      blind?: Record<string, ServiceBlind>;
      /** Blind-spot diagnostics per service on the base scan, for coverage deltas. */
      baseBlind?: Record<string, ServiceBlind>;
      /** The head scan's warnings, for people. */
      warnings?: string[];
    };

const EMPTY: Diff = { items: [], connections: [], problems: [] };

/**
 * A repository's check (or a folder's in one) compared with the check of a commit before it (`ref`, such as `origin/main`): what the work
 * since then moved. The base is checked out into a temporary worktree of the same repository and removed after. A
 * base with no design, or one that doesn't load, counts as an empty design, so a change that adds or mends the design
 * isn't held to the old one. The change's own design must load.
 */
export async function checkAgainst(
  root: string,
  ref: string,
  options: { design?: string } & ExtractOptions = {},
): Promise<BaseChecked> {
  const head = await checkRepo(root, options);
  if (!head.ok) return head;
  const commit = git(root, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]).trim();
  // The folder checked may be inside the repository; the base is checked in the same folder of its worktree.
  const prefix = git(root, ["rev-parse", "--show-prefix"]).trim();
  const parent = await mkdtemp(join(tmpdir(), "asbuilt-base-"));
  const tree = join(parent, "base");
  try {
    git(root, ["worktree", "add", "--quiet", "--detach", tree, commit]);
    // A folder the change adds isn't there at the base: no design there, as for a base without one.
    const folder = join(tree, prefix);
    const there = await stat(folder).then(
      (info) => info.isDirectory(),
      () => false,
    );
    const base = there ? await checkRepo(folder, options) : undefined;
    const designed = base?.ok === true;
    const change = compareDiffs(base?.ok === true ? base.diff : EMPTY, head.diff);
    const result: BaseChecked = { ok: true, base: { ref, commit, designed }, diff: head.diff, change };
    const headBlind = collectBlind(head.scan.services);
    if (Object.keys(headBlind).length > 0) result.blind = headBlind;
    if (base?.ok === true) {
      const prevBlind = collectBlind(base.scan.services);
      if (Object.keys(prevBlind).length > 0) result.baseBlind = prevBlind;
    }
    if (head.scan.warnings !== undefined) result.warnings = head.scan.warnings;
    return result;
  } finally {
    // Cleaning up mustn't hide what went wrong: if git can't remove the worktree, the folder goes anyway and the
    // prune forgets it.
    tryGit(root, ["worktree", "remove", "--force", tree]);
    await rm(parent, { recursive: true, force: true });
    tryGit(root, ["worktree", "prune"]);
  }
}

function collectBlind(services: Readonly<Record<string, { blind?: ServiceBlind }>>): Record<string, ServiceBlind> {
  const out: Record<string, ServiceBlind> = {};
  for (const [id, svc] of Object.entries(services)) {
    if (svc.blind !== undefined) out[id] = svc.blind;
  }
  return out;
}

/** Whether a change fails the check: drift it adds, designed code it removes, problems it brings. */
export function failsCheck(change: Change): boolean {
  return change.drift.length > 0 || change.removed.length > 0 || change.problems.length > 0;
}

/** Whether a diff fails `check`: drift, in an item or a connection, or a problem. */
export function failsDiff(result: Diff): boolean {
  const drift = (item: { state: string }) => item.state === "drift";
  return result.items.some(drift) || result.connections.some(drift) || result.problems.length > 0;
}
