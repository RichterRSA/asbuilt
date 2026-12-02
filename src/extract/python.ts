import type { Fact } from "../facts/fact.ts";
import type { Coverage, Extracted, ExtractInput, Extractor } from "./extractor.ts";
import { BLOBS, clientFacts, QUEUES, TABLES } from "./py/clients.ts";
import { baseUrls, envFacts } from "./py/environment.ts";
import { importBindings, importFacts } from "./py/modules.ts";
import { isForeign, PY_FILE, pythonParser } from "./py/parse.ts";
import { findProjects, normalize, type Project, projectOf } from "./py/projects.ts";
import { type FileIndex, indexOf } from "./py/scope.ts";

/**
 * Python code, in any folder with `.py` files. Facts are read from a syntax tree (see spec/facts.md): imports between
 * the repository's files and of the packages a project declares, environment reads, outbound HTTP calls, and Azure
 * SDK clients for tables, blobs and queues. Nothing is run or installed, so a package the project doesn't declare
 * (`requirements*.txt`, `pyproject.toml`, `setup.cfg`, `setup.py`) isn't a `package` fact.
 */
export const python: Extractor = { id: "python", extract };

/** The distributions whose clients give `data` and `publish` facts, by the kind of fact and the package URL of its store. */
const STORES = [
  { kind: "data", dist: "azure-data-tables", store: TABLES },
  { kind: "data", dist: "azure-storage-blob", store: BLOBS },
  { kind: "publish", dist: "azure-storage-queue", store: QUEUES },
] as const;

async function extract(input: ExtractInput): Promise<Extracted> {
  const projects = await findProjects(input);
  if (projects.length === 0) return { facts: [], covers: [] };
  const parse = await pythonParser();
  const files = input.files.filter((file) => PY_FILE.test(file) && !isForeign(file));
  const known = new Set(files);
  const facts: Fact[] = [];
  const indexes = new Map<string, FileIndex>();
  const owners = new Map<string, Project>();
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
    facts.push(
      ...importFacts(index.parsed, project, known),
      ...envFacts(index.parsed),
      ...baseUrls(index),
      ...clientFacts(index),
    );
  }
  // In a repository with several projects, the root's folder is everyone's, including code that isn't Python.
  const covered = projects.length > 1 ? projects.filter((project) => project.dir !== "") : projects;
  const covers: Coverage[] = [];
  for (const project of covered) {
    for (const kind of ["import", "package", "http", "env"] as const) covers.push({ kind, root: project.dir });
    for (const { kind, dist, store } of STORES) {
      if (project.deps.has(normalize(dist))) covers.push({ kind, root: project.dir, store: { package: store } });
    }
  }
  return { facts, covers };
}
