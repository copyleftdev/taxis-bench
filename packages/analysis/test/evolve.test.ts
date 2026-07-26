import { test } from "node:test";
import assert from "node:assert/strict";
import {
  abilityLadder,
  discriminationCeiling,
  noiseSdFor,
  DEFAULT_EVAL_SEEDS,
  DEFAULT_SELECTION_SEEDS,
  DEFAULT_HOLDOUT_SEEDS,
  DISCRIMINATION_NOISE_SD,
  evaluateGenome,
  evolveConfigs,
  LEVERS,
  pearson,
  tierGenome,
  toOverrides,
  type Genome
} from "@taxis-bench/analysis";

const FEW = ["ev-1", "ev-2", "ev-3"];

test("point-biserial is 1 for a perfectly monotone split and 0 without variance", () => {
  assert.equal(pearson([1, 2, 3, 4], [1, 2, 3, 4]), 1);
  assert.equal(pearson([1, 2, 3, 4], [4, 3, 2, 1]), -1);
  // An item everyone passes has no variance and therefore no information.
  assert.equal(pearson([0.1, 0.5, 0.9], [1, 1, 1]), 0);
  assert.equal(pearson([0.1, 0.5, 0.9], [0, 0, 0]), 0);
});

test("a genome round-trips into generator overrides", () => {
  const genome: Genome = {
    levers: { "a11y-conflict": 70, "late-evidence": 40 },
    decoyCount: 9
  };
  const overrides = toOverrides(genome);
  assert.equal(overrides.decoyCount, 9);
  assert.deepEqual(
    [...(overrides.mutations ?? [])].sort((a, b) => a.id.localeCompare(b.id)),
    [
      { id: "a11y-conflict", intensity: 70 },
      { id: "late-evidence", intensity: 40 }
    ]
  );
});

test("a lever set to zero is off, not merely quiet", () => {
  const overrides = toOverrides({ levers: { "dom-churn": 0 }, decoyCount: 5 });
  assert.equal(overrides.mutations?.length, 0);
});

test("the tier genomes nest, matching the shipped ladder", () => {
  const measured = Object.keys(tierGenome("measured").levers);
  const hostile = Object.keys(tierGenome("hostile").levers);
  const merciless = Object.keys(tierGenome("merciless").levers);
  for (const lever of measured) assert.ok(hostile.includes(lever));
  for (const lever of hostile) assert.ok(merciless.includes(lever));
  assert.ok(merciless.length > measured.length);
});

test("every lever named in the genome is one the generator applies", () => {
  // A typo here would silently produce a genome whose levers do nothing, which
  // is precisely the failure mode that made six levers inert before.
  const overrides = toOverrides({
    levers: Object.fromEntries(LEVERS.map((lever) => [lever, 50])) as Genome["levers"],
    decoyCount: 6
  });
  assert.equal(overrides.mutations?.length, LEVERS.length);
});

test("evaluating a genome is deterministic", () => {
  const genome = tierGenome("hostile");
  const first = evaluateGenome(genome, { seeds: FEW });
  const second = evaluateGenome(genome, { seeds: FEW });
  assert.equal(first.discrimination, second.discrimination);
  assert.equal(first.passRate, second.passRate);
  assert.equal(first.runs, second.runs);
});

test("decoy count is not an independent lever; it only bites with a11y-conflict", () => {
  // A sharper version of the measurement behind the original flat ladder. On
  // its own, decoy count does not merely discriminate weakly — it does nothing
  // at all, because without a11y-conflict only the authoritative record carries
  // the marker and is uniquely identifiable however many decoys surround it.
  // Decoys become obstacles only once they can *claim* to be authoritative.
  //
  // The old driver consumed navigation breadth and decoy count. This is why
  // that produced three indistinguishable tiers.
  const seeds = DEFAULT_EVAL_SEEDS;
  const bareOne = evaluateGenome({ levers: {}, decoyCount: 1 }, { seeds });
  const bareMany = evaluateGenome({ levers: {}, decoyCount: 20 }, { seeds });
  const contestedOne = evaluateGenome(
    { levers: { "a11y-conflict": 80 }, decoyCount: 1 },
    { seeds }
  );
  const contestedMany = evaluateGenome(
    { levers: { "a11y-conflict": 80 }, decoyCount: 20 },
    { seeds }
  );

  assert.equal(
    bareMany.discrimination,
    bareOne.discrimination,
    "without a contested marker, decoy count changes nothing whatsoever"
  );
  assert.ok(
    contestedMany.discrimination > contestedOne.discrimination + 0.15,
    `with the marker contested, decoy count should bite: ${contestedOne.discrimination.toFixed(
      3
    )} -> ${contestedMany.discrimination.toFixed(3)}`
  );
  assert.ok(
    contestedMany.passRate < bareMany.passRate,
    "and the combination should be harder than either alone"
  );
});

test("a lever-free config still discriminates a little, from agent competence", () => {
  // Worth stating because it bounds what the fitness function means: some
  // separation exists even with no levers at all, because weak agents fail on
  // their own. Point-biserial cannot attribute separation to the item rather
  // than to the population, so a discrimination score is only comparable
  // between configs measured against the same population.
  const bare = evaluateGenome({ levers: {}, decoyCount: 1 }, { seeds: DEFAULT_EVAL_SEEDS });
  assert.ok(bare.discrimination > 0, "competence alone produces some separation");
  assert.ok(bare.discrimination < 0.4, "but far less than a levered config");
});

test("discrimination is not the same thing as difficulty", () => {
  // The point of the whole exercise: cranking every lever to maximum makes the
  // item harder without making it more informative.
  const maxed = evaluateGenome(
    {
      levers: Object.fromEntries(LEVERS.map((l) => [l, 99])) as Genome["levers"],
      decoyCount: 24
    },
    { seeds: FEW }
  );
  const tier = evaluateGenome(tierGenome("hostile"), { seeds: FEW });
  assert.ok(maxed.passRate <= tier.passRate, "maxed levers should be at least as hard");
  // No assertion that maxed discriminates *worse* — that depends on where the
  // population sits. The claim is only that harder does not imply better, so
  // the search optimises discrimination directly rather than difficulty.
});

test("evolution reports a gain and whether to believe it", () => {
  const result = evolveConfigs({
    generations: 2,
    childrenPerGeneration: 2,
    seeds: FEW
  });
  assert.equal(result.baseline.length, 3);
  assert.ok(result.best.length > 0);
  assert.equal(typeof result.gainOverBestTier, "number");
  // Significance is defined against the measured noise floor, so the flag can
  // never be true for a gain smaller than two standard deviations.
  if (result.gainOverBestTier <= 2 * DISCRIMINATION_NOISE_SD) {
    assert.equal(result.significant, false);
  }
});

test("evolution never reports a config it did not evaluate", () => {
  const result = evolveConfigs({
    generations: 2,
    childrenPerGeneration: 2,
    seeds: FEW
  });
  for (const entry of result.best) {
    assert.ok(entry.runs > 0, "a reported genome must have been run");
    assert.equal(entry.runs, FEW.length * 7);
  }
});

test("the reported elite contains no duplicate genomes", () => {
  const result = evolveConfigs({
    generations: 3,
    childrenPerGeneration: 3,
    seeds: FEW
  });
  const keys = result.best.map((entry) =>
    JSON.stringify([entry.genome.levers, entry.genome.decoyCount])
  );
  assert.equal(new Set(keys).size, keys.length);
});

test("the ability ladder spans the range without touching the endpoints", () => {
  const ladder = abilityLadder(10);
  assert.equal(ladder.length, 10);
  for (const profile of ladder) {
    // An agent that always fails or always succeeds contributes no variance.
    assert.ok(profile.ability > 0 && profile.ability < 1);
  }
  const abilities = ladder.map((p) => p.ability);
  for (let i = 1; i < abilities.length; i += 1) {
    assert.ok((abilities[i] ?? 0) > (abilities[i - 1] ?? 0), "must be monotone");
  }
});

test("a bigger population does NOT raise the discrimination ceiling", () => {
  // The intuitive assumption — more agents means more headroom — is false, and
  // acting on it would send you widening the ladder for the wrong reason. The
  // maximum point-biserial against a uniform ability spread is a property of
  // splitting a uniform distribution, not of its sample size.
  const ceilings = [7, 14, 30, 100].map((n) =>
    discriminationCeiling(abilityLadder(n))
  );
  for (const ceiling of ceilings) {
    assert.ok(
      Math.abs(ceiling - 0.866) < 0.01,
      `expected ~0.866 regardless of n, got ${ceiling.toFixed(3)}`
    );
  }
});

test("what a bigger population buys is precision", () => {
  // The measured noise floor, which is the reason to widen the ladder.
  assert.ok(noiseSdFor(14) < noiseSdFor(7));
  // An unmeasured size falls back to the conservative default rather than
  // silently claiming a tighter bar than has been established.
  assert.equal(noiseSdFor(9), DISCRIMINATION_NOISE_SD);
});

test("the significance bar tightens automatically with the population", () => {
  const narrow = evolveConfigs({
    generations: 1,
    childrenPerGeneration: 1,
    seeds: FEW,
    population: abilityLadder(7)
  });
  const wide = evolveConfigs({
    generations: 1,
    childrenPerGeneration: 1,
    seeds: FEW,
    population: abilityLadder(14)
  });
  assert.ok(
    wide.noiseSd < narrow.noiseSd,
    "a wider ladder must not be judged against a looser bar than it earned"
  );
  assert.ok(Math.abs(wide.ceiling - narrow.ceiling) < 0.01, "ceiling is unchanged");
});

test("the headline gain is measured on seeds the search never saw", () => {
  // The winner's curse. A search returns the maximum over many noisy
  // evaluations, and that maximum is optimistic even when nothing real was
  // found. Judging it on the seeds it was selected against is not a small
  // effect: measured once at 0.093 on selection seeds and 0.049 held out —
  // from above the significance bar to below it.
  const result = evolveConfigs({
    generations: 2,
    childrenPerGeneration: 2,
    seeds: ["sel-a", "sel-b", "sel-c"],
    holdoutSeeds: ["hold-a", "hold-b", "hold-c"]
  });
  assert.equal(result.heldOut.seeds, 3);
  assert.equal(
    Number((result.selectionGain - result.gainOverBestTier).toFixed(10)),
    Number(result.shrinkage.toFixed(10)),
    "shrinkage must reconcile the two measurements"
  );
  // The default-named field is the honest one, so a caller that ignores the
  // distinction still gets the conservative number.
  assert.equal(
    result.gainOverBestTier,
    result.heldOut.evolved - result.heldOut.bestTier
  );
});

test("significance is judged on the held-out gain, never the selection gain", () => {
  const result = evolveConfigs({
    generations: 2,
    childrenPerGeneration: 2,
    seeds: ["sig-a", "sig-b", "sig-c"],
    holdoutSeeds: ["sigh-a", "sigh-b", "sigh-c"]
  });
  assert.equal(result.significant, result.gainOverBestTier > 2 * result.noiseSd);
  if (result.selectionGain > result.gainOverBestTier) {
    // The optimistic number must never be what decides the verdict.
    const wouldHaveBeen = result.selectionGain > 2 * result.noiseSd;
    if (wouldHaveBeen && !result.significant) {
      assert.ok(true, "selection optimism correctly rejected");
    }
  }
});

test("overlapping selection and holdout seeds are an error, not a warning", () => {
  // Silently validating on seeds used for selection would report a number that
  // looks rigorous and measures nothing.
  assert.throws(
    () =>
      evolveConfigs({
        generations: 1,
        childrenPerGeneration: 1,
        seeds: ["dup-1", "dup-2"],
        holdoutSeeds: ["dup-2", "dup-3"]
      }),
    RangeError
  );
});

test("the default selection and holdout sets are disjoint", () => {
  const overlap = DEFAULT_SELECTION_SEEDS.filter((seed) =>
    DEFAULT_HOLDOUT_SEEDS.includes(seed)
  );
  assert.equal(overlap.length, 0);
  assert.ok(DEFAULT_HOLDOUT_SEEDS.length >= 12, "a thin holdout cannot validate");
});

test("validation costs the two extra evaluations it reports", () => {
  const result = evolveConfigs({
    generations: 1,
    childrenPerGeneration: 2,
    seeds: ["cost-a", "cost-b"],
    holdoutSeeds: ["costh-a", "costh-b"]
  });
  // 3 baselines + 2 children + 2 held-out re-measurements.
  assert.equal(result.evaluations, 7);
});
