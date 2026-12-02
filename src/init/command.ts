import { access } from "node:fs/promises";
import { join, relative } from "node:path";
import type { Design } from "../design/check.ts";
import { loadDesign } from "../design/load.ts";
import { type Added, addDrift } from "./add.ts";
import { draftRepo } from "./run.ts";
import { writeDesign } from "./write.ts";

const exists = (file: string) =>
  access(file).then(
    () => true,
    () => false,
  );

/** `item` or `items` by count. */
const count = (n: number, singular: string, plural = `${singular}s`) => `${n} ${n === 1 ? singular : plural}`;

function counts(design: Design): string {
  const files = Object.values(design.services);
  const endpoints = files.reduce((sum, file) => sum + (file.endpoints?.length ?? 0), 0);
  const components = files.reduce((sum, file) => sum + Object.keys(file.components ?? {}).length, 0);
  const connections = files.reduce(
    (sum, file) => sum + (file.connections?.length ?? 0),
    design.system.connections?.length ?? 0,
  );
  return [
    count(Object.keys(design.system.services).length, "service"),
    count(components, "component"),
    count(endpoints, "endpoint"),
    count(Object.keys(design.system.datastores ?? {}).length, "datastore"),
    count(Object.keys(design.system.externals ?? {}).length, "external"),
    count(connections, "connection"),
  ].join(", ");
}

/** `asbuilt init`: drafts the design into `designDir`, or with `add`, adds the drift to the design that is there. */
export async function initCommand(
  root: string,
  designDir: string,
  add: boolean,
  options: { programs: boolean },
): Promise<number> {
  const shown = relative(process.cwd(), designDir) || ".";
  if (add) return addCommand(root, designDir, shown, options);
  if (await exists(join(designDir, "system.yaml"))) {
    console.error(
      `${join(shown, "system.yaml")} already exists. init drafts a design where there is none; --add adds the drift to this one.`,
    );
    return 2;
  }
  const { design, skipped } = await draftRepo(root);
  for (const id of Object.keys(design.services)) {
    const file = join(designDir, "services", `${id}.yaml`);
    if (await exists(file)) {
      console.error(`${join(shown, "services", `${id}.yaml`)} already exists, and init would overwrite it.`);
      return 2;
    }
  }
  const files = await writeDesign(designDir, design);
  console.log(`Wrote ${shown}: ${files.join(", ")}`);
  console.log(counts(design));
  report(skipped, "The draft doesn't hold");
  return 0;
}

async function addCommand(
  root: string,
  designDir: string,
  shown: string,
  options: { programs: boolean },
): Promise<number> {
  const loaded = await loadDesign(designDir);
  if (!loaded.ok) {
    for (const problem of loaded.problems) {
      console.error(`${join(shown, problem.file)}:${problem.line ?? 1}: ${problem.message}`);
    }
    console.error("--add needs a design that loads and checks.");
    return 2;
  }
  const added: Added = await addDrift(root, designDir, loaded.design, options);
  if (added.items.length === 0 && added.unplaced.length === 0) console.log(`Nothing to add: ${shown} has no drift.`);
  else
    console.log(`Added to ${shown} (${added.files.join(", ")}):\n${added.items.map((item) => `  ${item}`).join("\n")}`);
  report(added.unplaced, "Not added");
  return 0;
}

function report(lines: string[], heading: string): void {
  if (lines.length === 0) return;
  console.error(`${heading} (${lines.length}):`);
  for (const line of lines) console.error(`  ${line}`);
}
