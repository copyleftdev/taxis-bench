/**
 * Evolving run configurations toward discrimination.
 *
 * The naive objective for a benchmark is difficulty, and it is wrong. An item
 * every agent fails and an item every agent passes carry exactly the same
 * information — none — so a benchmark improves by becoming more *discriminating*,
 * not harder. Maximising difficulty walks straight into the all-fail corner and
 * calls it progress.
 *
 * Fitness is therefore the point-biserial correlation between an agent's known
 * ability and whether it solved the item. That is the classical item
 * discrimination index, it is cheap, and it self-penalises the degenerate
 * corners: an item nobody or everybody solves has zero variance and scores zero
 * without any special case.
 *
 * Search follows ACCEL rather than generating from scratch: a config is
 * *edited* one lever at a time from a parent that already sits near the
 * frontier. The eight-entry mutation catalogue is the genome, which is what
 * makes single-lever edits meaningful rather than arbitrary.
 */
import {
  createRandom,
  type Difficulty,
  type MissionId,
  type RunOverrides
} from "@taxis-bench/core";
import { createPartitionPolicy, SqliteTraceStore } from "@taxis-bench/store";
import { BenchHarness } from "@taxis-bench/mcp";
import {
  defaultPopulation,
  discriminationCeiling,
  playRun,
  type AgentProfile
} from "./agents.js";

/** Every lever the generator knows how to apply. */
export const LEVERS = [
  "dom-churn",
  "semantic-drift",
  "deep-nesting",
  "a11y-conflict",
  "late-evidence",
  "shadow-boundary",
  "stale-targets",
  "near-duplicates",
  "ambiguous-commit"
] as const;

export type Lever = (typeof LEVERS)[number];

export interface Genome {
  /** Active levers and their intensities. Absent means the lever is off. */
  readonly levers: Readonly<Partial<Record<Lever, number>>>;
  readonly decoyCount: number;
}

export interface EvaluatedGenome {
  readonly genome: Genome;
  /** Mean point-biserial correlation of ability against solved, across seeds. */
  readonly discrimination: number;
  readonly passRate: number;
  readonly runs: number;
}

export function toOverrides(genome: Genome): RunOverrides {
  return {
    mutations: (Object.entries(genome.levers) as [Lever, number][])
      .filter(([, intensity]) => intensity > 0)
      .map(([id, intensity]) => ({ id, intensity })),
    decoyCount: genome.decoyCount
  };
}

/**
 * Pearson correlation. Against a binary outcome this is the point-biserial
 * coefficient — the standard measure of how sharply an item separates able
 * respondents from less able ones.
 */
export function pearson(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length || a.length < 2) return 0;
  const mean = (values: readonly number[]) =>
    values.reduce((sum, value) => sum + value, 0) / values.length;
  const ma = mean(a);
  const mb = mean(b);
  let num = 0;
  let da = 0;
  let db = 0;
  for (let index = 0; index < a.length; index += 1) {
    const x = (a[index] ?? 0) - ma;
    const y = (b[index] ?? 0) - mb;
    num += x * y;
    da += x * x;
    db += y * y;
  }
  // Zero variance on either side means the item told us nothing.
  return da === 0 || db === 0 ? 0 : num / Math.sqrt(da * db);
}

/**
 * Seeds per evaluation, and the measurement noise that number buys.
 *
 * Measured by re-evaluating one genome across disjoint seed sets: four seeds
 * gives a standard deviation of 0.20, twelve gives 0.067, twenty-four gives
 * 0.062. Twelve is the knee. Below it a search cannot tell a real gain from
 * resampling — the first run of this evolver "improved" 0.775 to 0.811 on four
 * seeds, which is a quarter of one standard deviation and therefore nothing.
 */
export const DEFAULT_EVAL_SEEDS = Array.from(
  { length: 12 },
  (_, index) => `eval-${index}`
);

/** Seeds the search optimises against. */
export const DEFAULT_SELECTION_SEEDS = DEFAULT_EVAL_SEEDS;

/**
 * Seeds held back from the search, used only to report the result.
 *
 * A search returns the maximum over many evaluations, and the maximum of many
 * noisy draws is optimistic even when nothing real was found. Judging that
 * maximum on the seeds it was selected against is the winner's curse, and it is
 * not a small effect here: measured, a gain of 0.093 on selection seeds became
 * 0.049 on held-out ones — from above the significance bar to below it.
 *
 * So the headline number is always the held-out one, and the two are reported
 * side by side so the shrinkage is visible rather than implied.
 */
export const DEFAULT_HOLDOUT_SEEDS = Array.from(
  { length: 12 },
  (_, index) => `holdout-${index}`
);

/**
 * Standard deviation of a 12-seed discrimination estimate, by population size.
 *
 * Measured by re-evaluating one genome across disjoint seed sets. Widening the
 * agent ladder is the cheapest way to sharpen the instrument: it does not raise
 * the ceiling — that is ~0.866 for any uniform ability spread — but it cuts the
 * noise by roughly a factor of three, which is what decides whether a search
 * can resolve a real gain at all.
 */
export const NOISE_SD_BY_POPULATION: Readonly<Record<number, number>> =
  Object.freeze({ 7: 0.095, 14: 0.029, 24: 0.035 });

/** Default noise floor, for the seven-agent population. */
export const DISCRIMINATION_NOISE_SD = 0.067;

/** Best-known noise floor for a population size, falling back conservatively. */
export function noiseSdFor(populationSize: number): number {
  return NOISE_SD_BY_POPULATION[populationSize] ?? DISCRIMINATION_NOISE_SD;
}

export interface EvaluateOptions {
  readonly population?: readonly AgentProfile[];
  readonly mission?: MissionId;
  readonly difficulty?: Difficulty;
  readonly seeds?: readonly string[];
}

/**
 * Run a whole population against one config and score how well it separated
 * them. Each seed is a separate item; discrimination is averaged across them so
 * a single lucky topology cannot carry a genome.
 */
export function evaluateGenome(
  genome: Genome,
  options: EvaluateOptions = {}
): EvaluatedGenome {
  const population = options.population ?? defaultPopulation();
  const mission = options.mission ?? "coverage-termination";
  const difficulty = options.difficulty ?? "merciless";
  const seeds = options.seeds ?? DEFAULT_EVAL_SEEDS;
  const overrides = toOverrides(genome);

  const store = new SqliteTraceStore(
    ":memory:",
    () => Date.now(),
    createPartitionPolicy("evolution-partition-key-0123456789")
  );
  const harness = new BenchHarness(store);
  const identities = population.map((profile) => {
    const credential = harness.onboard({
      handle: profile.handle,
      owner: "evolution",
      provenance: "owner-provisioned"
    });
    return {
      profile,
      identity: harness.connect(credential.identity.agentId, credential.token)
    };
  });

  // Every (agent, seed) pair is one point in a single correlation, rather than
  // averaging a correlation per seed. A seven-point correlation is wildly
  // unstable — measured across disjoint seed sets, per-seed averaging gave the
  // *same* genome scores from 0.03 to 0.78 (sd 0.26), which is far larger than
  // any effect a search could find. Pooling costs nothing and collapses that.
  const abilities: number[] = [];
  const outcomes: number[] = [];

  for (const seed of seeds) {
    for (const { profile, identity } of identities) {
      const result = playRun({
        harness,
        identity,
        profile,
        seed,
        mission,
        difficulty,
        overrides
      });
      abilities.push(profile.ability);
      outcomes.push(result.solved ? 1 : 0);
    }
  }

  store.close();
  const solvedTotal = outcomes.reduce((sum, value) => sum + value, 0);
  return {
    genome,
    discrimination: pearson(abilities, outcomes),
    passRate: solvedTotal / Math.max(1, outcomes.length),
    runs: outcomes.length
  };
}

/** The three shipped difficulty tiers, expressed as genomes for comparison. */
export function tierGenome(difficulty: Difficulty): Genome {
  const level = difficulty === "measured" ? 0 : difficulty === "hostile" ? 1 : 2;
  const active = LEVERS.slice(0, 5 + level);
  const levers: Partial<Record<Lever, number>> = {};
  for (const [index, lever] of active.entries()) {
    levers[lever] = Math.min(99, 43 + level * 18 + index);
  }
  return { levers, decoyCount: 4 + level * 3 };
}

function mutate(genome: Genome, random: () => number): Genome {
  const levers: Partial<Record<Lever, number>> = { ...genome.levers };
  const roll = random();

  if (roll < 0.25) {
    // Toggle one lever. Turning things *off* has to be reachable — a
    // discriminating config is not necessarily a maximal one.
    const lever = LEVERS[Math.floor(random() * LEVERS.length)] as Lever;
    if (levers[lever] === undefined) {
      levers[lever] = 20 + Math.floor(random() * 70);
    } else {
      delete levers[lever];
    }
    return { levers, decoyCount: genome.decoyCount };
  }

  if (roll < 0.8) {
    // Nudge one intensity.
    const active = (Object.keys(levers) as Lever[]).filter(
      (lever) => levers[lever] !== undefined
    );
    if (active.length > 0) {
      const lever = active[Math.floor(random() * active.length)] as Lever;
      const delta = Math.round((random() - 0.5) * 40);
      levers[lever] = Math.min(99, Math.max(1, (levers[lever] ?? 50) + delta));
    }
    return { levers, decoyCount: genome.decoyCount };
  }

  // Nudge decoy pressure.
  const delta = Math.round((random() - 0.5) * 8);
  return {
    levers,
    decoyCount: Math.min(24, Math.max(2, genome.decoyCount + delta))
  };
}

export interface EvolveOptions extends EvaluateOptions {
  readonly generations?: number;
  readonly childrenPerGeneration?: number;
  readonly elite?: number;
  readonly rngSeed?: string;
  /**
   * Seeds reserved for validating the winner. Must be disjoint from the search
   * seeds — overlapping sets make the validation meaningless, so that is an
   * error rather than a silent weakening.
   */
  readonly holdoutSeeds?: readonly string[];
  /**
   * Measurement noise to judge significance against. Defaults to the value
   * measured for the population's size, so a wider ladder automatically tightens
   * the bar rather than flattering the result.
   */
  readonly noiseSd?: number;
}

export interface EvolveResult {
  readonly best: readonly EvaluatedGenome[];
  readonly baseline: readonly { tier: Difficulty; evaluated: EvaluatedGenome }[];
  /**
   * The honest gain: best evolved minus best shipped tier, both re-measured on
   * seeds the search never saw. This is the number to quote.
   */
  readonly gainOverBestTier: number;
  /**
   * The same comparison on the seeds the winner was selected against. Always
   * the more flattering of the two, and reported only so the difference can be
   * seen.
   */
  readonly selectionGain: number;
  /** How much the gain shrank under held-out measurement. */
  readonly shrinkage: number;
  /**
   * True only when the *held-out* gain exceeds two standard deviations. A
   * search will always report some improvement; this says whether to believe it
   * after the selection optimism is removed.
   */
  readonly significant: boolean;
  readonly heldOut: {
    readonly bestTier: number;
    readonly evolved: number;
    readonly seeds: number;
  };
  /** The noise floor the significance verdict was judged against. */
  readonly noiseSd: number;
  /** Largest discrimination this population could award any config. */
  readonly ceiling: number;
  readonly history: readonly {
    readonly generation: number;
    readonly bestDiscrimination: number;
    readonly bestPassRate: number;
  }[];
  readonly evaluations: number;
}

export function evolveConfigs(options: EvolveOptions = {}): EvolveResult {
  const generations = options.generations ?? 6;
  const children = options.childrenPerGeneration ?? 6;
  const elite = options.elite ?? 3;
  const random = createRandom(options.rngSeed ?? "evolution");
  const population = options.population ?? defaultPopulation();
  const noiseSd = options.noiseSd ?? noiseSdFor(population.length);
  const ceiling = discriminationCeiling(population);

  const selectionSeeds = options.seeds ?? DEFAULT_SELECTION_SEEDS;
  const holdoutSeeds = options.holdoutSeeds ?? DEFAULT_HOLDOUT_SEEDS;
  const overlap = selectionSeeds.filter((seed) => holdoutSeeds.includes(seed));
  if (overlap.length > 0) {
    throw new RangeError(
      `Selection and holdout seeds overlap on ${overlap.length} seed(s); ` +
        "validating a winner on seeds it was selected against measures nothing."
    );
  }
  const searchOptions: EvaluateOptions = { ...options, seeds: selectionSeeds };

  const baseline = (["measured", "hostile", "merciless"] as const).map((tier) => ({
    tier,
    evaluated: evaluateGenome(tierGenome(tier), searchOptions)
  }));
  let evaluations = baseline.length;

  // Seed the search from the shipped tiers rather than from noise: they are
  // known-viable configs, which is what ACCEL-style editing assumes.
  let pool: EvaluatedGenome[] = baseline
    .map((entry) => entry.evaluated)
    .sort((a, b) => b.discrimination - a.discrimination);

  const history: {
    generation: number;
    bestDiscrimination: number;
    bestPassRate: number;
  }[] = [];

  for (let generation = 1; generation <= generations; generation += 1) {
    const parents = pool.slice(0, elite);
    const offspring: EvaluatedGenome[] = [];
    for (let child = 0; child < children; child += 1) {
      const parent = parents[child % parents.length];
      if (!parent) continue;
      offspring.push(evaluateGenome(mutate(parent.genome, random), searchOptions));
      evaluations += 1;
    }
    pool = [...parents, ...offspring].sort(
      (a, b) => b.discrimination - a.discrimination
    );
    const best = pool[0];
    history.push({
      generation,
      bestDiscrimination: best?.discrimination ?? 0,
      bestPassRate: best?.passRate ?? 0
    });
  }

  // Deduplicate before reporting: carrying elites forward unchanged fills the
  // pool with copies of one genome and makes the result look more converged
  // than it is.
  const seen = new Set<string>();
  const distinct = pool.filter((entry) => {
    const key = JSON.stringify([entry.genome.levers, entry.genome.decoyCount]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const bestTierEntry = baseline.reduce((left, right) =>
    left.evaluated.discrimination >= right.evaluated.discrimination ? left : right
  );
  const selectionGain =
    (distinct[0]?.discrimination ?? 0) - bestTierEntry.evaluated.discrimination;

  // Re-measure both ends of the comparison on seeds the search never saw.
  const holdoutOptions: EvaluateOptions = { ...options, seeds: holdoutSeeds };
  const tierHeldOut = evaluateGenome(tierGenome(bestTierEntry.tier), holdoutOptions);
  const winner = distinct[0];
  const evolvedHeldOut = winner
    ? evaluateGenome(winner.genome, holdoutOptions)
    : tierHeldOut;
  evaluations += 2;

  const gainOverBestTier =
    evolvedHeldOut.discrimination - tierHeldOut.discrimination;

  return {
    best: distinct.slice(0, elite),
    baseline,
    gainOverBestTier,
    selectionGain,
    shrinkage: selectionGain - gainOverBestTier,
    significant: gainOverBestTier > 2 * noiseSd,
    heldOut: {
      bestTier: tierHeldOut.discrimination,
      evolved: evolvedHeldOut.discrimination,
      seeds: holdoutSeeds.length
    },
    noiseSd,
    ceiling,
    history,
    evaluations
  };
}
