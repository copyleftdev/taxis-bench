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
