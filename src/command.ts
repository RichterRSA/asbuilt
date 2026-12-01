// The command run from the source (`pnpm asbuilt`); bin/asbuilt.js is the same from dist/. Kept out of cli.ts, which a
// program embedding asbuilt imports: bundled into its entry module, `import.meta.main` would be true there, and the
// command would run with that program's arguments.
import { main } from "./cli.ts";

process.exitCode = await main(process.argv.slice(2));
