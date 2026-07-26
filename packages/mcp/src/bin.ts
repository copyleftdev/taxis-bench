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
const partitionKey = process.env.TAXIS_BENCH_PARTITION_KEY;

// Fail closed. Inventing a key here would give each process its own train/score
// split, so a seed scored by one run could be exported for training by the
// next — exactly the silent contamination the partition exists to prevent.
if (!partitionKey) {
  process.stderr.write(
    "TAXIS_BENCH_PARTITION_KEY is required (16+ characters). It decides which " +
      "seeds are held out for scoring, and must stay identical for the life of " +
      "a store.\n"
  );
  process.exit(2);
}

const scorePercent = process.env.TAXIS_BENCH_SCORE_PERCENT;

await startStdioServer({
  partitionKey,
  ...(storePath === undefined ? {} : { storePath }),
  ...(scorePercent === undefined ? {} : { scorePercent: Number(scorePercent) })
});
