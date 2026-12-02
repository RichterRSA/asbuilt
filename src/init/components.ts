import { escapeGlob } from "./glob.ts";
import { idOf, unique } from "./names.ts";

export type Components = { components: Record<string, { paths: string[] }> };

/**
 * The components of a service from the files that matter to its design (those with facts, and those imported): one for
 * each folder directly under its source root, `paths: ["<folder>/**"]`, and `main` for the files at the source root,
 * `paths: ["<root>*"]`. The source root is the service's `src/` folder when every such file is in it, else the
 * service's root. `root` is the service's folder, ending in `/`, or `""`. Each library the service takes in is one
 * component, named for its folder: `packages/data-schemas/` is `data-schemas`.
 */
export function componentsFor(root: string, all: readonly string[], libraries: readonly string[] = []): Components {
  const files = all.filter((file) => !libraries.some((library) => file.startsWith(library)));
  const source = `${root}src/`;
  const base = files.length > 0 && files.every((file) => file.startsWith(source)) ? source : root;
  const folders = new Set<string>();
  let main = false;
  for (const file of files) {
    const rest = file.slice(base.length);
    const slash = rest.indexOf("/");
    if (slash < 0) main = true;
    else folders.add(rest.slice(0, slash));
  }
  const taken = new Set<string>();
  const components: Record<string, { paths: string[] }> = {};
  if (main) components[unique("main", taken)] = { paths: [`${escapeGlob(base)}*`] };
  for (const folder of [...folders].sort()) {
    components[unique(idOf(folder, "dir"), taken)] = { paths: [`${escapeGlob(`${base}${folder}`)}/**`] };
  }
  for (const library of libraries) {
    const folder = library.replace(/\/$/, "").split("/").at(-1) ?? "";
    components[unique(idOf(folder, "library"), taken)] = { paths: [`${escapeGlob(library)}**`] };
  }
  return { components };
}
