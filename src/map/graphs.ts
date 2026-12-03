import { guardedReader } from "../files.ts";
import { alGraph } from "./graph-al.ts";
import { pythonGraph } from "./graph-python.ts";
import { type CodeGraph, joinGraphs } from "./trace-graph.ts";

/** The call graph of a repository's Python and AL code, read as the extractors read it. */
export async function codeGraph(root: string, files: readonly string[]): Promise<CodeGraph> {
  const guarded = await guardedReader(root);
  const input = { root, files: [...files], read: guarded };
  return joinGraphs([await pythonGraph(input), await alGraph(input)]);
}
