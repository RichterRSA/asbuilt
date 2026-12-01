#!/usr/bin/env node
// The command, kept outside dist/ so npm always finds it, whatever state the build is in when it reads package.json.
import { main } from "../dist/cli.js";

process.exitCode = await main(process.argv.slice(2));
