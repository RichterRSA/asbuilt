import { lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";

/** Files larger than this aren't read: no source file a person wrote is, and a generated one says nothing useful. */
export const MAX_FILE_BYTES = 4_000_000;

/** A file that isn't read: a link, something other than a file, outside the repository, or too large. */
export class NotReadable extends Error {}

/**
 * A reader for files of a repository that may hold untrusted code. It reads only regular files inside `root`: a
 * symbolic link is refused, so a link can't make the scan read, and its report repeat, a file elsewhere on the host.
 */
export async function guardedReader(root: string): Promise<(file: string) => Promise<string>> {
  const top = await realpath(root);
  return async (file) => {
    const path = join(root, file);
    const info = await lstat(path);
    if (!info.isFile()) throw new NotReadable(`${file} isn't a regular file.`);
    if (info.size > MAX_FILE_BYTES) throw new NotReadable(`${file} is larger than ${MAX_FILE_BYTES} bytes.`);
    const inside = relative(top, await realpath(path));
    if (inside.startsWith("..") || isAbsolute(inside)) throw new NotReadable(`${file} is outside the repository.`);
    return readFile(path, "utf8");
  };
}
