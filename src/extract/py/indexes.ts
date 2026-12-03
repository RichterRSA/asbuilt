import type { ExtractInput } from "../extractor.ts";
import { importBindings } from "./modules.ts";
import { isForeign, PY_FILE, pythonParser } from "./parse.ts";
import { findProjects, type Project, projectOf } from "./projects.ts";
import { type FileIndex, indexOf } from "./scope.ts";

/** A repository's Python files, each indexed and linked to the files its imports name, with its project. */
export type PythonIndexes = { projects: Project[]; indexes: Map<string, FileIndex>; owners: Map<string, Project> };

/** Indexes the Python files of the repository's projects; none when it has no Python project. */
export async function pythonIndexes(input: ExtractInput): Promise<PythonIndexes> {
  const projects = await findProjects(input);
  const indexes = new Map<string, FileIndex>();
  const owners = new Map<string, Project>();
  if (projects.length === 0) return { projects, indexes, owners };
  const parse = await pythonParser();
  const files = input.files.filter((file) => PY_FILE.test(file) && !isForeign(file));
  const known = new Set(files);
  for (const file of files) {
    const project = projectOf(projects, file);
    if (project === undefined) continue;
    const index = indexOf(parse(file, await input.read(file)));
    index.files = indexes;
    indexes.set(file, index);
    owners.set(file, project);
  }
  // Links need every file indexed first.
  for (const [file, index] of indexes) {
    const project = owners.get(file);
    if (project === undefined) continue;
    for (const [local, link] of importBindings(index.parsed, project, known)) {
      index.links.set(local, { file: link.file, name: link.name });
    }
  }
  return { projects, indexes, owners };
}
