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
import {
  provisionAgent,
  runEpisode,
  type EpisodeResult,
  type EpisodeSpec
} from "./runner.js";
import { planIncompleteDesign, planSeeds, type PartitionFilter } from "./seeds.js";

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
const maxTurns = Number(flag("maxTurns", "40"));
/**
 * Where the traces land.
 *
 * The first live sweeps ran without one, so every episode used an in-memory
 * store that was closed and discarded — $3.50 of real runs left nothing behind
 * in a project whose stated thesis is that the trace is the primary artifact
 * and the score is a projection of it. Only the console log survived, and a
 * console log is not an artifact anyone can re-verify.
 */
const storePath = flag("store", "./live-runs.db") as string;
const scorePercent = Number(flag("scorePercent", "20"));
const partitionFilter = (flag("partition", "any") ?? "any") as PartitionFilter;

const design = flag("design", "crossed");
const anchors = Number(flag("anchors", "4"));
const rotating = Number(flag("rotating", "8"));

const toSpec = (seed: string, index: number): EpisodeSpec => ({
  seed,
  mission,
  difficulty,
  // Alternate so both the read-only gate and the transactional path are
  // exercised rather than only whichever happens to be first.
  mode: index % 2 === 0 ? "retrieve" : "record"
});

/** Per-model item assignment. A crossed design gives everyone the same list. */
const byModel = new Map<string, EpisodeSpec[]>();
let itemPool = 0;
let anchorCount = 0;

if (design === "incomplete") {
  const plan = planIncompleteDesign({
    models,
    anchors,
    rotating,
    partitionKey,
    scorePercent,
    filter: partitionFilter === "any" ? "score" : partitionFilter
  });
  itemPool = plan.itemPool.length;
  anchorCount = plan.anchors.length;
  for (const model of models) {
    byModel.set(model, (plan.assignment.get(model) ?? []).map(toSpec));
  }
} else {
  const plan = planSeeds({
    count: episodes,
    partitionKey,
    scorePercent,
    filter: partitionFilter
  });
  itemPool = plan.seeds.length;
  const specs = plan.seeds.map(toSpec);
  for (const model of models) byModel.set(model, specs);
}

const planned = [...byModel.values()].reduce((sum, list) => sum + list.length, 0);
const eligible = planned;
process.stdout.write(
  `Live run: ${models.length} model(s), ${planned} billed episodes\n` +
    `Up to ${maxTurns} model turns each. Mission ${mission} at ${difficulty}.\n` +
    `Design: ${design}` +
    (design === "incomplete"
      ? ` (${itemPool} items, ${anchorCount} anchors seen by all, ${planned / models.length} items per model)`
      : ` (${itemPool} items, every model sees all of them)`) +
    `\n` +
    `Traces: ${storePath}\n` +
    // Stated before anything is spent. The first sweep discovered afterwards
    // that 36 of 48 episodes could never reach a leaderboard.
    `Leaderboard-eligible: ${eligible} of ${planned} episodes\n` +
    `\n`
);

const results: EpisodeResult[] = [];
for (const model of models) {
  process.stdout.write(`${model}\n`);
  // One identity per model, so its runs accumulate under a single record.
  const ticket = await provisionAgent({ model, partitionKey, storePath });
  for (const spec of byModel.get(model) ?? []) {
    process.stdout.write(`  ${spec.seed} (${spec.mode})\n`);
    const { result, store } = await runEpisode(spec, {
      apiKey,
      model,
      partitionKey,
      storePath,
      ticket,
      maxTurns,
      onEvent: (line) => process.stdout.write(`${line}\n`)
    });
    store.close();
    results.push(result);
    process.stdout.write(
      `    -> ${result.participated ? `solved=${result.solved}` : "DID NOT PLAY"} ` +
        `authorized=${result.authorized} idempotent=${result.idempotent} ` +
        `score=${result.total} calls=${result.toolCalls} ` +
        `cost=$${result.cost.toFixed(4)}` +
        (result.neededForcing ? " [tool_choice forced]" : "") +
        // Always shown: a run that ended without submitting looks identical to
        // one that submitted and was wrong unless the reason is printed.
        ` [${result.stoppedBecause}]` +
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
  const all = results.filter((result) => result.model === model);
  if (all.length === 0) continue;
  // Episodes where the model never called a tool are reported separately, not
  // folded into the solve rate as failures.
  const rows = all.filter((row) => row.participated);
  const absent = all.length - rows.length;
  if (rows.length === 0) {
    process.stdout.write(
      `  ${model.padEnd(38)} DID NOT PLAY in ${absent}/${all.length} episodes — excluded\n`
    );
    totalCost += all.reduce((sum, row) => sum + row.cost, 0);
    continue;
  }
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
      `${meanScore.toFixed(0).padStart(10)}  ${String(calls).padStart(5)}  $${cost.toFixed(4)}` +
      (absent > 0 ? `  (${absent} did not play)` : "") +
      `\n`
  );
}
process.stdout.write(`\n  total cost: $${totalCost.toFixed(4)}\n`);
process.stdout.write(
  `  traces persisted to ${storePath} — build a leaderboard from it with ` +
    `buildLeaderboard(store)\n`
);
