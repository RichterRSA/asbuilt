import type { Diff, DiffItem, DiffProblem } from "./diff.ts";
import { likelyRenames, type Rename } from "./renames.ts";

/**
 * What a change does to the diff, comparing the diff before it (the base) with the diff after it (the branch). Only
 * what moved is listed, so drift the base already had isn't laid at the change's door.
 */
export type Change = {
  /** In the code now and not in the design: drift the base didn't have. */
  drift: DiffItem[];
  /** Planned in the design before, in the code now. */
  built: DiffItem[];
  /** In both before, only in the design now: the code that had it is gone. */
  removed: DiffItem[];
  /** Drift before, gone now: removed from the code, or added to the design. */
  resolved: DiffItem[];
  /** Problems (misplaced routes, files in two services) the base didn't have. */
  problems: DiffProblem[];
  /** Removed endpoints and new drift that look like one endpoint under a new trigger. Both are listed above too. */
  renames: Rename[];
};

export function compareDiffs(before: Diff, after: Diff): Change {
  const states = new Map([...before.items, ...before.connections].map((item) => [item.ref, item.state]));
  const now = [...after.items, ...after.connections];
  const nowRefs = new Map(now.map((item) => [item.ref, item]));
  const problem = (p: DiffProblem) => `${p.file ?? ""}\u0000${p.message}`;
  const old = new Set(before.problems.map(problem));
  return {
    drift: now.filter((item) => item.state === "drift" && states.get(item.ref) !== "drift"),
    built: now.filter((item) => item.state === "both" && states.get(item.ref) === "planned"),
    removed: now.filter((item) => item.state === "planned" && states.get(item.ref) === "both"),
    resolved: [...before.items, ...before.connections].filter(
      (item) => item.state === "drift" && nowRefs.get(item.ref)?.state !== "drift",
    ),
    problems: after.problems.filter((p) => !old.has(problem(p))),
    renames: likelyRenames(before, after),
  };
}

/** Whether a change moved nothing. */
export function unchanged(change: Change): boolean {
  return Object.values(change).every((list) => list.length === 0);
}
