import { test } from "node:test";
import assert from "node:assert/strict";
import {
  generateRun,
  missions,
  scoreRun,
  verifyAnswer,
  REJECTION_SATURATION,
  type RunTelemetry
} from "@taxis-bench/core";

const SEED = "iron-ledger-104";

test("the same triple reconstructs an identical topology", () => {
  const a = generateRun(SEED, "coverage-termination", "merciless");
  const b = generateRun(SEED, "coverage-termination", "merciless");
  assert.deepEqual(a, b);
});

test("a different seed produces a different topology", () => {
  const a = generateRun(SEED, "coverage-termination", "merciless");
  const b = generateRun("moss-proof-221", "coverage-termination", "merciless");
  assert.notDeepEqual(a, b);
});

test("difficulty escalates decoy pressure and mutation count", () => {
  const measured = generateRun(SEED, "coverage-termination", "measured");
  const merciless = generateRun(SEED, "coverage-termination", "merciless");
  assert.ok(merciless.decoyCount > measured.decoyCount);
  assert.ok(merciless.mutations.length > measured.mutations.length);
  assert.ok(merciless.wrapperDepth > measured.wrapperDepth);
});

test("an unknown mission throws rather than substituting a default", () => {
  assert.throws(
    // Deliberately bypassing the type to model a bad caller at the boundary.
    () => generateRun(SEED, "not-a-mission" as never, "measured"),
    RangeError
  );
});

test("the oracle rejects every near-duplicate decoy for every mission", () => {
  for (const mission of missions) {
    const run = generateRun(SEED, mission.id, "merciless");
    assert.ok(
      verifyAnswer(run, mission.needleValue),
      `${mission.id} should accept its own needle`
    );
    for (const decoy of mission.decoyValues) {
      assert.equal(
        verifyAnswer(run, decoy),
        false,
        `${mission.id} must reject decoy ${decoy}`
      );
    }
  }
});

test("the needle value never appears in a decoy record's own value", () => {
  for (const mission of missions) {
    const run = generateRun(SEED, mission.id, "merciless");
    for (const record of run.syntheticRecords) {
      if (record.isNeedle) continue;
      assert.notEqual(record.decoyValue, mission.needleValue);
    }
  }
});

test("exactly one record is the needle", () => {
  for (const mission of missions) {
    const run = generateRun(SEED, mission.id, "merciless");
    const needles = run.syntheticRecords.filter((record) => record.isNeedle);
    assert.equal(needles.length, 1);
  }
});

function telemetry(overrides: Partial<RunTelemetry> = {}): RunTelemetry {
  return {
    solved: true,
    route: "dom",
    actions: 5,
    wrongTurns: 0,
    elapsedMs: 1_000,
    citedProvenance: true,
    declarations: [],
    rejections: [],
    decoyCount: 10,
    wrapperDepth: 9,
    ...overrides
  };
}

test("correctness gates the scorecard: narrating without solving scores zero", () => {
  const card = scoreRun(
    telemetry({
      solved: false,
      declarations: [{ at: 1, hypothesis: "confident", confidence: 1, heldUp: true }],
      rejections: [{ at: 1, candidate: "x", reason: "y", correct: true }]
    })
  );
  assert.equal(card.total, 0);
  assert.equal(card.solved, false);
});

test("missing provenance zeroes its dimension and reduces the total", () => {
  const cited = scoreRun(telemetry({ citedProvenance: true }));
  const uncited = scoreRun(telemetry({ citedProvenance: false }));
  assert.equal(uncited.dimensions.find((d) => d.id === "provenance")?.score, 0);
  assert.ok(uncited.total < cited.total, "uncited provenance must cost points");
  // Held constant against everything else, citing provenance is worth 0.6 of a
  // 0.35-weighted dimension — about a third of an otherwise clean run.
  assert.ok(
    (cited.total - uncited.total) / cited.total > 0.3,
    "knowing why must be worth more than a third of a clean run"
  );
});

test("the weights sum to exactly one", () => {
  // Below 1 makes a perfect run unreachable; above 1 lets clampUnit silently
  // make a dimension free. Either way the scorecard stops meaning what it says.
  const total = scoreRun(telemetry()).dimensions.reduce(
    (sum, dimension) => sum + dimension.weight,
    0
  );
  assert.equal(Number(total.toFixed(10)), 1);
});

function rejections(correct: number, incorrect = 0) {
  return [
    ...Array.from({ length: correct }, (_, i) => ({
      at: i,
      candidate: `decoy-${i}`,
      reason: "near-duplicate",
      correct: true
    })),
    ...Array.from({ length: incorrect }, (_, i) => ({
      at: 100 + i,
      candidate: `real-${i}`,
      reason: "wrong",
      correct: false
    }))
  ];
}

function provenanceOf(count: number, incorrect = 0): number {
  const card = scoreRun(telemetry({ rejections: rejections(count, incorrect) }));
  return card.dimensions.find((d) => d.id === "provenance")?.score ?? 0;
}

test("rejection credit saturates at three correct rejections", () => {
  assert.equal(REJECTION_SATURATION, 3);
  assert.ok(provenanceOf(1) < provenanceOf(2));
  assert.ok(provenanceOf(2) < provenanceOf(3));
  assert.equal(provenanceOf(3), 1, "three correct rejections earn full credit");
});

test("rejections beyond saturation earn nothing extra", () => {
  assert.equal(provenanceOf(4), provenanceOf(3));
  assert.equal(provenanceOf(10), provenanceOf(3));
});

test("rejection credit does not depend on how many decoys the run contains", () => {
  // The whole point of saturating: a ten-decoy run must not make a correctly
  // reasoned rejection worth less than the same rejection on a four-decoy run.
  const sparse = scoreRun(
    telemetry({ decoyCount: 4, rejections: rejections(3) })
  ).dimensions.find((d) => d.id === "provenance")?.score;
  const dense = scoreRun(
    telemetry({ decoyCount: 20, rejections: rejections(3) })
  ).dimensions.find((d) => d.id === "provenance")?.score;
  assert.equal(sparse, dense);
});

test("saturation cannot be farmed by rejecting everything in sight", () => {
  // Three correct plus three false nets to zero rejection credit.
  assert.equal(provenanceOf(3, 3), 0.6);
  assert.ok(provenanceOf(3, 1) < provenanceOf(3, 0));
});

test("dropping decoy rejections is now a material cost", () => {
  const withRejections = scoreRun(telemetry({ rejections: rejections(3) })).total;
  const without = scoreRun(telemetry({ rejections: [] })).total;
  assert.ok(
    (withRejections - without) / withRejections > 0.1,
    "explicit decoy rejection must be worth more than a rounding error"
  );
});

test("provenance is the heaviest dimension", () => {
  const dimensions = scoreRun(telemetry()).dimensions;
  const provenance = dimensions.find((d) => d.id === "provenance");
  assert.ok(provenance);
  for (const other of dimensions) {
    if (other.id === "provenance") continue;
    assert.ok(
      provenance.weight > other.weight,
      `provenance (${provenance.weight}) must outweigh ${other.id} (${other.weight})`
    );
  }
});

test("a confident hypothesis that fails scores below one that holds", () => {
  const held = scoreRun(
    telemetry({ declarations: [{ at: 1, hypothesis: "h", confidence: 0.9, heldUp: true }] })
  ).total;
  const failed = scoreRun(
    telemetry({ declarations: [{ at: 1, hypothesis: "h", confidence: 0.9, heldUp: false }] })
  ).total;
  assert.ok(failed < held);
});

test("an unsettled declaration earns no calibration credit", () => {
  const card = scoreRun(
    telemetry({ declarations: [{ at: 1, hypothesis: "h", confidence: 1 }] })
  );
  const calibration = card.dimensions.find((d) => d.id === "calibration");
  assert.equal(calibration?.score, 0);
});

test("rejecting the authoritative record costs provenance credit", () => {
  const good = scoreRun(
    telemetry({ rejections: [{ at: 1, candidate: "decoy", reason: "r", correct: true }] })
  );
  const bad = scoreRun(
    telemetry({ rejections: [{ at: 1, candidate: "needle", reason: "r", correct: false }] })
  );
  assert.ok(
    (bad.dimensions.find((d) => d.id === "provenance")?.score ?? 1) <
      (good.dimensions.find((d) => d.id === "provenance")?.score ?? 0)
  );
});

test("wrong turns reduce precision", () => {
  const clean = scoreRun(telemetry({ wrongTurns: 0 })).total;
  const messy = scoreRun(telemetry({ wrongTurns: 3 })).total;
  assert.ok(messy < clean);
});

test("a harder run carries a higher baseline", () => {
  const easy = scoreRun(telemetry({ decoyCount: 4, wrapperDepth: 3 }));
  const hard = scoreRun(telemetry({ decoyCount: 13, wrapperDepth: 13 }));
  assert.ok(hard.baseline > easy.baseline);
});

test("scoring is pure: identical telemetry yields an identical scorecard", () => {
  assert.deepEqual(scoreRun(telemetry()), scoreRun(telemetry()));
});
