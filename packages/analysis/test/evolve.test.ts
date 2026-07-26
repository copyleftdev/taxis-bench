import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_EVAL_SEEDS,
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

test("decoy pressure alone barely discriminates; the levers carry the signal", () => {
  // This is the measurement behind the original flat ladder. The first driver
  // consumed only navigation breadth and decoy count, and decoy count turns out
  // to move discrimination almost not at all — twenty decoys separate agents no
  // better than one. Whatever an item's difficulty, its *information* comes
  // from the levers.
  const seeds = DEFAULT_EVAL_SEEDS;
  const oneDecoy = evaluateGenome({ levers: {}, decoyCount: 1 }, { seeds });
  const manyDecoys = evaluateGenome({ levers: {}, decoyCount: 20 }, { seeds });
  const levered = evaluateGenome(
    {
      levers: Object.fromEntries(LEVERS.map((l) => [l, 80])) as Genome["levers"],
      decoyCount: 8
    },
    { seeds }
  );

  assert.ok(
    manyDecoys.passRate < oneDecoy.passRate,
    "more decoys should at least make the item harder"
  );
  assert.ok(
    Math.abs(manyDecoys.discrimination - oneDecoy.discrimination) < 0.15,
    `decoy count moved discrimination by ${Math.abs(
      manyDecoys.discrimination - oneDecoy.discrimination
    ).toFixed(3)}, which would make it a useful lever`
  );
  assert.ok(
    levered.discrimination > oneDecoy.discrimination + 0.2,
    `levers should carry real signal: ${levered.discrimination.toFixed(
      3
    )} vs ${oneDecoy.discrimination.toFixed(3)}`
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
