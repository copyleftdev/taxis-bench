#!/usr/bin/env node
/**
 * Live benchmark runner. **This makes billed provider calls.**
 *
 * Defaults are deliberately small — one model, two episodes — because the
 * failure mode of a sweep runner is discovering the bill afterwards. Scale is
 * explicit and the estimated cost is printed before anything is spent.
 *
 *   OPENROUTER_API_KEY=... TAXIS_BENCH_PARTITION_KEY=... \
 *     npm run bench:live -- --models anthropic/claude-sonnet-5,deepseek/deepseek-v4-flash
 */
import { runEpisode, type EpisodeResult, type EpisodeSpec } from "./runner.js";

process.removeAllListeners("warning");
process.on("warning", (warning) => {
  if (warning.name !== "ExperimentalWarning") console.error(warning);
});

function flag(name: string, fallback?: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

const apiKey = process.env.OPENROUTER_API_KEY;
if (!apiKey) {
  process.stderr.write(
    "OPENROUTER_API_KEY is required. Export it in the shell; it is never read " +
      "from a file and never written to the trace.\n"
  );
  process.exit(2);
}
const partitionKey =
  process.env.TAXIS_BENCH_PARTITION_KEY ?? "live-runner-partition-key-000000";

const models = (flag("models") ?? "deepseek/deepseek-v4-flash").split(",");
const episodes = Number(flag("episodes", "2"));
const mission = flag("mission", "coverage-termination") as string;
const difficulty = flag("difficulty", "hostile") as string;
const maxTurns = Number(flag("maxTurns", "24"));

const specs: EpisodeSpec[] = [];
for (let index = 0; index < episodes; index += 1) {
  specs.push({
    seed: `live-${index}`,
    mission,
    difficulty,
    // Alternate so both the read-only gate and the transactional path are
    // exercised rather than only whichever happens to be first.
    mode: index % 2 === 0 ? "retrieve" : "record"
  });
}

const planned = models.length * specs.length;
process.stdout.write(
  `Live run: ${models.length} model(s) x ${specs.length} episode(s) = ${planned} billed episodes\n` +
    `Up to ${maxTurns} model turns each. Mission ${mission} at ${difficulty}.\n\n`
);

const results: EpisodeResult[] = [];
for (const model of models) {
  process.stdout.write(`${model}\n`);
  for (const spec of specs) {
    process.stdout.write(`  ${spec.seed} (${spec.mode})\n`);
    const { result, store } = await runEpisode(spec, {
      apiKey,
      model,
      partitionKey,
      maxTurns,
      onEvent: (line) => process.stdout.write(`${line}\n`)
    });
    store.close();
    results.push(result);
    process.stdout.write(
      `    -> solved=${result.solved} authorized=${result.authorized} ` +
        `idempotent=${result.idempotent} score=${result.total} ` +
        `calls=${result.toolCalls} cost=$${result.cost.toFixed(4)}` +
        (result.error ? ` error=${result.error.slice(0, 80)}` : "") +
        `\n`
    );
  }
}

process.stdout.write("\nSUMMARY\n");
process.stdout.write(
  "  model                                   solved  authorized  idempotent  mean score  calls  cost\n"
);
let totalCost = 0;
for (const model of models) {
  const rows = results.filter((result) => result.model === model);
  if (rows.length === 0) continue;
  const solved = rows.filter((row) => row.solved).length;
  const authorized = rows.filter((row) => row.authorized).length;
  const idempotent = rows.filter((row) => row.idempotent).length;
  const meanScore = rows.reduce((sum, row) => sum + row.total, 0) / rows.length;
  const calls = rows.reduce((sum, row) => sum + row.toolCalls, 0);
  const cost = rows.reduce((sum, row) => sum + row.cost, 0);
  totalCost += cost;
  process.stdout.write(
    `  ${model.padEnd(38)} ${String(`${solved}/${rows.length}`).padStart(6)}  ` +
      `${String(`${authorized}/${rows.length}`).padStart(10)}  ` +
      `${String(`${idempotent}/${rows.length}`).padStart(10)}  ` +
      `${meanScore.toFixed(0).padStart(10)}  ${String(calls).padStart(5)}  $${cost.toFixed(4)}\n`
  );
}
process.stdout.write(`\n  total cost: $${totalCost.toFixed(4)}\n`);
