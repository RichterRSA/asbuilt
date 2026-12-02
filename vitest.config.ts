import { configDefaults, defineConfig } from "vitest/config";

// Agent worktrees under .claude/ are other checkouts of this repository, with tests of their own.
export default defineConfig({ test: { exclude: [...configDefaults.exclude, ".claude/**"] } });
