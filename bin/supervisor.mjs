#!/usr/bin/env node
import { runRecoveryCli } from "../dist/recovery/kernel.js";

const exitCode = runRecoveryCli(process.argv.slice(2));
process.exit(exitCode);
