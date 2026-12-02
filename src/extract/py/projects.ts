import { posix } from "node:path";
import type { ExtractInput } from "../extractor.ts";
import { isForeign, PY_FILE } from "./parse.ts";

/** A Python project: its folder (`""` for the root, else ending in `/`), the distributions it declares, and where its code is imported from. */
export type Project = { dir: string; deps: Set<string>; roots: string[] };

/** A distribution's name as PEP 503 compares it: lower case, with each run of `-`, `_` and `.` one `-`. */
export const normalize = (name: string): string => name.toLowerCase().replace(/[-_.]+/g, "-");

const MARKER = /^(?:pyproject\.toml|setup\.py|setup\.cfg|host\.json|requirements[^/]*\.txt)$/;

const dirOf = (file: string): string => (posix.dirname(file) === "." ? "" : `${posix.dirname(file)}/`);

/**
 * The projects with Python code. A project is a folder with a `pyproject.toml`, `setup.py`, `setup.cfg`, `host.json` or
 * `requirements*.txt`; a Python file belongs to the nearest one above it, and files with none make a project of the
 * repository's root, which declares nothing. A project's own folder, and its `src/`, are where its code is imported from.
 */
export async function findProjects(input: ExtractInput): Promise<Project[]> {
  const files = input.files.filter((file) => !isForeign(file));
  const dirs = new Set<string>();
  for (const file of files) {
    const name = posix.basename(file);
    if (!MARKER.test(name)) continue;
    const dir = dirOf(file);
    // `requirements/base.txt` declares for the folder above it.
    dirs.add(
      name.endsWith(".txt") && posix.basename(posix.dirname(file)) === "requirements" ? dirOf(dir.slice(0, -1)) : dir,
    );
  }
  const owner = (file: string): string | undefined => {
    let best: string | undefined;
    for (const dir of dirs) if (file.startsWith(dir) && (best === undefined || dir.length > best.length)) best = dir;
    return best;
  };
  const used = new Set<string>();
  for (const file of files) if (PY_FILE.test(file)) used.add(owner(file) ?? "");
  const found: Project[] = [];
  for (const dir of [...used].sort()) {
    const deps = await declared(input, files, dir);
    found.push({ dir, deps, roots: [dir, `${dir}src/`] });
  }
  return found;
}

/** The project a file belongs to: the deepest project folder above it. */
export function projectOf(projects: readonly Project[], file: string): Project | undefined {
  let best: Project | undefined;
  for (const project of projects) {
    if (file.startsWith(project.dir) && (best === undefined || project.dir.length > best.dir.length)) best = project;
  }
  return best;
}

async function declared(input: ExtractInput, files: readonly string[], dir: string): Promise<Set<string>> {
  const deps = new Set<string>();
  const own = files.filter((file) => file.startsWith(dir));
  const here = (name: string) => own.includes(`${dir}${name}`);
  const seen = new Set<string>();
  const requirements = async (file: string): Promise<void> => {
    if (seen.has(file) || !files.includes(file)) return;
    seen.add(file);
    const { names, includes } = requirementsIn(await input.read(file));
    for (const name of names) deps.add(name);
    for (const include of includes) await requirements(posix.join(posix.dirname(file), include));
  };
  for (const file of own) {
    const rest = file.slice(dir.length);
    if (/^requirements[^/]*\.txt$/.test(rest) || /^requirements\/[^/]+\.txt$/.test(rest)) await requirements(file);
  }
  if (here("pyproject.toml"))
    for (const name of pyprojectDeps(await input.read(`${dir}pyproject.toml`))) deps.add(name);
  if (here("setup.cfg")) for (const name of setupCfgDeps(await input.read(`${dir}setup.cfg`))) deps.add(name);
  if (here("setup.py")) for (const name of setupPyDeps(await input.read(`${dir}setup.py`))) deps.add(name);
  return deps;
}

/** The distribution a requirement line names (`Requests[security]>=2; python_version<"3"` is `requests`). */
function requirementName(spec: string): string | undefined {
  const match = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(spec);
  return match?.[1] === undefined ? undefined : normalize(match[1]);
}

/** A `requirements.txt`: the names it lists, and the files it includes with `-r`. */
function requirementsIn(text: string): { names: string[]; includes: string[] } {
  const names: string[] = [];
  const includes: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/(?:^|\s)#.*$/, "").trim();
    if (line === "") continue;
    const include = /^(?:-r|--requirement)[\s=]*(\S+)/.exec(line);
    if (include?.[1] !== undefined) includes.push(include[1]);
    if (line.startsWith("-") || /^[a-z]+:\/\//i.test(line)) continue;
    const name = requirementName(line);
    if (name !== undefined) names.push(name);
  }
  return { names, includes };
}

/** The quoted strings of a TOML array that starts at `from` in `lines`, and the line after it. */
function arrayStrings(lines: readonly string[], from: number, first: string): { values: string[]; next: number } {
  let text = first;
  let next = from + 1;
  while (!/\]\s*(?:#.*)?$/.test(text.trim()) && next < lines.length) text += `\n${lines[next++] ?? ""}`;
  const values = [...text.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map((match) => match[1] ?? match[2] ?? "");
  return { values, next };
}

/**
 * The names `[project].dependencies`, `[project.optional-dependencies]`, `[dependency-groups]` and Poetry's dependency
 * tables list. It reads those tables line by line, not TOML in general.
 */
function pyprojectDeps(text: string): string[] {
  const names: string[] = [];
  const lines = text.split(/\r?\n/);
  let table = "";
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? "").trim();
    const header = /^\[\s*([^\]]+?)\s*\]$/.exec(line);
    if (header?.[1] !== undefined) {
      table = header[1];
      continue;
    }
    const poetry = /^tool\.poetry(?:\.group\.[^.]+)?\.(?:dev-)?dependencies$/.test(table);
    const key = /^([A-Za-z0-9._"'-]+)\s*=\s*(.*)$/.exec(line);
    if (key?.[1] === undefined) continue;
    const name = key[1].replace(/["']/g, "");
    if (poetry) {
      if (name !== "python") names.push(normalize(name));
    } else if (
      (table === "project" && name === "dependencies") ||
      table === "project.optional-dependencies" ||
      table === "dependency-groups"
    ) {
      const { values, next } = arrayStrings(lines, i, key[2] ?? "");
      i = next - 1;
      for (const value of values) {
        const dep = requirementName(value);
        if (dep !== undefined) names.push(dep);
      }
    }
  }
  return names;
}

/** `install_requires` and `[options.extras_require]` of a `setup.cfg`. */
function setupCfgDeps(text: string): string[] {
  const names: string[] = [];
  let section = "";
  let listing = false;
  for (const raw of text.split(/\r?\n/)) {
    const header = /^\[([^\]]+)\]/.exec(raw);
    if (header?.[1] !== undefined) {
      section = header[1];
      listing = false;
      continue;
    }
    if (/^\s/.test(raw) && raw.trim() !== "") {
      if (listing) addName(names, raw);
      continue;
    }
    const key = /^([^=:\s]+)\s*[=:]\s*(.*)$/.exec(raw);
    listing = section === "options.extras_require" || (section === "options" && key?.[1] === "install_requires");
    if (listing && key?.[2] !== undefined && section === "options") addName(names, key[2]);
  }
  return names;
}

function addName(names: string[], spec: string): void {
  const name = spec.trim().startsWith("#") ? undefined : requirementName(spec);
  if (name !== undefined) names.push(name);
}

/** The strings of a `setup.py`'s `install_requires=[…]`, when it is a list written in the call. */
function setupPyDeps(text: string): string[] {
  const list = /install_requires\s*=\s*\[([^\]]*)\]/.exec(text)?.[1] ?? "";
  return [...list.matchAll(/["']([^"']+)["']/g)].flatMap((match) => {
    const name = requirementName(match[1] ?? "");
    return name === undefined ? [] : [name];
  });
}
