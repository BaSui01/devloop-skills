#!/usr/bin/env node
// Keep the original one-host smoke command as the single-case benchmark.
import { runBenchmark } from "./benchmark.mjs";

const [host, ...options] = process.argv.slice(2);
runBenchmark(["--host", host, "--case", "reuse", ...options]);
