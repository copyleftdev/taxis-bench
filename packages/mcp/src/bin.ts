#!/usr/bin/env node
/**
 * stdio entry point.
 *
 * `TAXIS_BENCH_STORE` selects the SQLite file. Without it the store is
 * in-memory, which means the run is unrecoverable once the process exits —
 * fine for a smoke test, wrong for anything whose score you intend to publish.
 */
import { startStdioServer } from "./server.js";

// node:sqlite emits an ExperimentalWarning on first use. stdout carries the
// JSON-RPC stream and many clients surface stderr as an error, so the warning
// is suppressed here rather than left to look like a fault.
process.removeAllListeners("warning");
process.on("warning", (warning) => {
  if (warning.name !== "ExperimentalWarning") console.error(warning);
});

const storePath = process.env.TAXIS_BENCH_STORE;

await startStdioServer(storePath === undefined ? {} : { storePath });
