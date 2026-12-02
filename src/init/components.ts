import { escapeGlob } from "./glob.ts";
import { idOf, unique } from "./names.ts";

export type Components = { components: Record<string, { paths: string[] }> };

const MANIFESTS = new Set(["package.json", "requirements.txt", "pyproject.toml", "app.json"]);

/**
 * The components of a service from the files that matter to its design (those with facts, and those imported).
 * Root manifest files don't force a `main` component on their own. Files under `<root>src/` expand into one
 * component per immediate subfolder, while sibling folders under `<root>` each become a component as well.
 * Each library the service takes in is one component, named for its folder.
 */
export function componentsFor(root: string, all: readonly string[], libraries: readonly string[] = []): Components {
  const source = `${root}src/`;
  const files = all.filter((file) => {
    if (libraries.some((library) => file.startsWith(library))) return false;
    if (file.startsWith(root) && MANIFESTS.has(file.slice(root.length))) return false;
    return true;
  });

  const srcFolders = new Set<string>();
  const rootFolders = new Set<string>();
  let srcMain = false;
  let rootMain = false;

  for (const file of files) {
    if (file.startsWith(source)) {
      const rest = file.slice(source.length);
      const slash = rest.indexOf("/");
      if (slash < 0) srcMain = true;
      else srcFolders.add(rest.slice(0, slash));
    } else if (file.startsWith(root)) {
      const rest = file.slice(root.length);
      const slash = rest.indexOf("/");
      if (slash < 0) rootMain = true;
      else rootFolders.add(rest.slice(0, slash));
    }
  }

  const taken = new Set<string>();
  const components: Record<string, { paths: string[] }> = {};
  if (rootMain) components[unique("main", taken)] = { paths: [`${escapeGlob(root)}*`] };
  if (srcMain) components[unique(rootMain ? "src" : "main", taken)] = { paths: [`${escapeGlob(source)}*`] };
  for (const folder of [...srcFolders].sort()) {
    components[unique(idOf(folder, "dir"), taken)] = { paths: [`${escapeGlob(`${source}${folder}`)}/**`] };
  }
  for (const folder of [...rootFolders].sort()) {
    components[unique(idOf(folder, "dir"), taken)] = { paths: [`${escapeGlob(`${root}${folder}`)}/**`] };
  }
  for (const library of libraries) {
    const folder = library.replace(/\/$/, "").split("/").at(-1) ?? "";
    components[unique(idOf(folder, "library"), taken)] = { paths: [`${escapeGlob(library)}**`] };
  }
  return { components };
}
