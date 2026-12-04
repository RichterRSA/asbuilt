import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { Design } from "../design/check.ts";
import { enrichBlindCalls } from "../scan/blind-report.ts";
import { diff } from "../scan/diff.ts";
import { checkouts, otherRepos } from "../scan/repos.ts";
import { extractRepos } from "../scan/run.ts";
import { buildScan } from "../scan/scan.ts";
import { readRepoSchemas } from "./db-schema.ts";
import { codeGraph } from "./graphs.ts";
import { renderMapAsync } from "./render.ts";
import { readRepoSettings } from "./settings.ts";
import { graphUnder, joinGraphs } from "./trace-graph.ts";
import { buildSymbolTracer } from "./trace-symbols.ts";

export type MapOptions = {
  programs: boolean;
  diff: boolean;
  designOnly: boolean;
  out: string | undefined;
  depth?: number | undefined;
};

/**
 * `asbuilt map`: the design as an interactive HTML page, with the flows of every repo the design names traced from
 * their code (unless designOnly) and the diff over it (with diff). Writes it to `out`, or prints it.
 */
export async function mapCommand(
  root: string,
  design: Design,
  given: Record<string, string>,
  options: MapOptions,
): Promise<void> {
  const schemas = await readRepoSchemas(root, design);
  let html: string;
  if (options.designOnly) {
    html = await renderMapAsync(design, { schemas });
  } else {
    // Flows come from every repo the design names; the symbol tracer reads the primary repo's code.
    const repos = checkouts(root, design, given);
    const extracted = await extractRepos(root, design, { programs: options.programs, repos });
    for (const warning of extracted.warnings) console.error(warning);
    const own = (file: string) => !otherRepos(design).some((id) => file.startsWith(`${id}:`));
    const tracer = await buildSymbolTracer(
      root,
      extracted.files.filter(own),
      extracted.facts.filter((fact) => own(fact.at.file)),
    );
    // Python and AL are followed through a call graph of each repo read.
    const graphs = [await codeGraph(root, extracted.files.filter(own))];
    for (const [id, dir] of Object.entries(repos)) {
      if (extracted.absent.includes(id)) continue;
      const files = extracted.files
        .filter((file) => file.startsWith(`${id}:`))
        .map((file) => file.slice(id.length + 1));
      graphs.push(graphUnder(id, await codeGraph(dir, files)));
    }
    const graph = joinGraphs(graphs);
    const settings = await readRepoSettings([root, ...Object.values(repos)]);
    const trace = { ...(options.depth !== undefined ? { maxDepth: options.depth } : {}), settings };
    const scan = buildScan(design, extracted.files, extracted.facts, extracted.covers, extracted.lines);
    if (extracted.absent.length > 0) scan.absent = extracted.absent;
    enrichBlindCalls(scan.services, tracer);
    if (options.diff) {
      html = await renderMapAsync(design, {
        diff: diff(design, scan),
        scan,
        facts: extracted.facts,
        tracer,
        graph,
        schemas,
        trace,
      });
    } else {
      html = await renderMapAsync(design, { scan, facts: extracted.facts, tracer, graph, schemas, trace });
    }
  }
  if (options.out !== undefined) {
    const outPath = resolve(options.out);
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, html, "utf8");
  } else {
    console.log(html);
  }
}
