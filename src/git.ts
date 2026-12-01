import { execFileSync } from "node:child_process";

/** Thrown when git refuses or fails: its own message, as it gave it. */
export class GitFailed extends Error {}

/**
 * Runs git in a folder and returns what it printed. A repository's own config can name programs for git to run
 * (core.fsmonitor, hooks); none of them is wanted here.
 */
export function git(cwd: string, args: string[]): string {
  try {
    return execFileSync("git", ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 1 << 28,
    });
  } catch (error) {
    const stderr = error instanceof Error && "stderr" in error ? String(error.stderr).trim() : "";
    throw new GitFailed(stderr || `git ${args[0] ?? ""} failed`);
  }
}

/** The same, or undefined where git fails, as outside a repository. */
export function tryGit(cwd: string, args: string[]): string | undefined {
  try {
    return git(cwd, args);
  } catch (error) {
    if (error instanceof GitFailed) return undefined;
    throw error;
  }
}
