/** Characters a glob would read as syntax, in a folder name that has them (`(marketing)`, `[id]`). */
export function escapeGlob(path: string): string {
  return path.replace(/[\\()[\]{}*?!+@|]/g, "\\$&");
}
