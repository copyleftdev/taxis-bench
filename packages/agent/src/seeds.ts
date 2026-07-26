/**
 * Choosing seeds for a live run.
 *
 * The first sweep took eight sequential seeds and discovered afterwards that
 * six of them were training seeds — so 36 of 48 billed episodes could never
 * appear on a leaderboard, by construction. The seeds were fine; the mistake
 * was not asking which side of the split they fell on before spending.
 *
 * Selection is therefore partition-aware, and the eligibility of a plan is
 * reported before any money is spent rather than inferred from the results.
 */
import { createPartitionPolicy, type Partition } from "@taxis-bench/store";

export type PartitionFilter = Partition | "any";

export interface SeedPlan {
  readonly seeds: readonly string[];
  readonly partitions: ReadonlyMap<string, Partition>;
  /** Seeds that will produce leaderboard-eligible runs. */
  readonly scoreSeeds: number;
  readonly trainSeeds: number;
}

/**
 * Picks `count` seeds matching the requested partition.
 *
 * Throws rather than silently returning fewer: a sweep that quietly runs six
 * episodes when eight were asked for produces a result whose denominator is
 * wrong in a way nobody notices.
 */
export function planSeeds(options: {
  readonly count: number;
  readonly partitionKey: string;
  readonly scorePercent?: number;
  readonly filter?: PartitionFilter;
  readonly prefix?: string;
  readonly poolSize?: number;
}): SeedPlan {
  const policy = createPartitionPolicy(
    options.partitionKey,
    options.scorePercent ?? 20
  );
  const filter = options.filter ?? "any";
  const prefix = options.prefix ?? "live";
  const pool = Array.from(
    { length: options.poolSize ?? 5000 },
    (_, index) => `${prefix}-${index}`
  );

  const chosen: string[] = [];
  const partitions = new Map<string, Partition>();
  for (const seed of pool) {
    const partition = policy.partitionOf(seed);
    if (filter !== "any" && partition !== filter) continue;
    chosen.push(seed);
    partitions.set(seed, partition);
    if (chosen.length === options.count) break;
  }

  if (chosen.length < options.count) {
    throw new RangeError(
      `Only ${chosen.length} of ${options.count} seeds matched partition "${filter}"; ` +
        "widen the pool or lower the episode count"
    );
  }

  return {
    seeds: chosen,
    partitions,
    scoreSeeds: chosen.filter((seed) => partitions.get(seed) === "score").length,
    trainSeeds: chosen.filter((seed) => partitions.get(seed) === "train").length
  };
}

export interface DesignPlan {
  /** Every distinct item in the design. */
  readonly itemPool: readonly string[];
  /** Items every model attempts, which link the models onto one scale. */
  readonly anchors: readonly string[];
  /** Per-model item assignment. */
  readonly assignment: ReadonlyMap<string, readonly string[]>;
  readonly responses: number;
  /** How many models see each item. */
  readonly exposure: ReadonlyMap<string, number>;
}

/**
 * A common-anchor incomplete design.
 *
 * A fully crossed design — every model facing every item — makes item response
 * theory ceremony: pass rate is already sufficient to rank, and the fitted
 * ordering just reproduces it. That is exactly what the first live fit showed.
 *
 * IRT earns its keep when respondents face *different* items, which requires a
 * design that links them. Every model attempts a shared anchor block; the rest
 * of its items come from a rotating pool, offset so adjacent models overlap.
 * Anchors put every model on one scale, and rotation means the item pool is
 * larger than any single model's exposure — which is the condition under which
 * a latent ability estimate says something a pass rate cannot.
 */
export function planIncompleteDesign(options: {
  readonly models: readonly string[];
  readonly anchors: number;
  readonly rotating: number;
  readonly partitionKey: string;
  readonly scorePercent?: number;
  readonly filter?: PartitionFilter;
  readonly prefix?: string;
}): DesignPlan {
  const models = options.models;
  if (models.length < 2) {
    throw new RangeError("an incomplete design needs at least two models");
  }
  // Half a block of overlap between adjacent models: enough to link without
  // collapsing back toward a fully crossed design.
  const step = Math.max(1, Math.floor(options.rotating / 2));
  const rotatingPool = step * models.length;

  const plan = planSeeds({
    count: options.anchors + rotatingPool,
    partitionKey: options.partitionKey,
    ...(options.scorePercent === undefined ? {} : { scorePercent: options.scorePercent }),
    filter: options.filter ?? "score",
    ...(options.prefix === undefined ? {} : { prefix: options.prefix })
  });

  const anchors = plan.seeds.slice(0, options.anchors);
  const rotate = plan.seeds.slice(options.anchors);

  const assignment = new Map<string, readonly string[]>();
  const exposure = new Map<string, number>();
  for (const [index, model] of models.entries()) {
    const picked: string[] = [...anchors];
    for (let offset = 0; offset < options.rotating; offset += 1) {
      const item = rotate[(index * step + offset) % rotate.length];
      if (item && !picked.includes(item)) picked.push(item);
    }
    assignment.set(model, picked);
    for (const item of picked) exposure.set(item, (exposure.get(item) ?? 0) + 1);
  }

  return {
    itemPool: plan.seeds,
    anchors,
    assignment,
    responses: [...assignment.values()].reduce((sum, items) => sum + items.length, 0),
    exposure
  };
}
