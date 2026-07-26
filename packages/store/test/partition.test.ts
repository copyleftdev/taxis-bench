import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createPartitionPolicy,
  SqliteTraceStore,
  type Partition
} from "@taxis-bench/store";

const KEY = "partition-key-for-tests-0123456789";
const OTHER_KEY = "a-different-partition-key-9876543210";

function store(key = KEY, scorePercent = 20): SqliteTraceStore {
  return new SqliteTraceStore(
    ":memory:",
    () => Date.now(),
    createPartitionPolicy(key, scorePercent)
  );
}

function seeds(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `seed-${index}`);
}

test("a seed's partition is stable across calls and instances", () => {
  const a = createPartitionPolicy(KEY);
  const b = createPartitionPolicy(KEY);
  for (const seed of seeds(50)) {
    assert.equal(a.partitionOf(seed), b.partitionOf(seed));
    assert.equal(a.partitionOf(seed), a.partitionOf(seed));
  }
});

test("a different key produces a different split", () => {
  const a = createPartitionPolicy(KEY);
  const b = createPartitionPolicy(OTHER_KEY);
  const differing = seeds(200).filter(
    (seed) => a.partitionOf(seed) !== b.partitionOf(seed)
  );
  // Unguessability rests on this: the split must not be a property of the seed
  // alone, or anyone could enumerate the held-out set.
  assert.ok(differing.length > 20, `only ${differing.length} of 200 seeds moved`);
});

test("the split lands near the requested share", () => {
  const policy = createPartitionPolicy(KEY, 20);
  const sample = seeds(4000);
  const scored = sample.filter((seed) => policy.partitionOf(seed) === "score").length;
  const ratio = scored / sample.length;
  assert.ok(ratio > 0.16 && ratio < 0.24, `score share was ${ratio.toFixed(3)}`);
});

test("0 and 100 percent are honoured exactly", () => {
  const none = createPartitionPolicy(KEY, 0);
  const all = createPartitionPolicy(KEY, 100);
  for (const seed of seeds(100)) {
    assert.equal(none.partitionOf(seed), "train");
    assert.equal(all.partitionOf(seed), "score");
  }
});

test("a weak or malformed policy is refused", () => {
  assert.throws(() => createPartitionPolicy("too-short"), TypeError);
  assert.throws(() => createPartitionPolicy(KEY, -1), RangeError);
  assert.throws(() => createPartitionPolicy(KEY, 101), RangeError);
});

test("the key is pinned: reopening under a different key is refused", async (t) => {
  const file = `${process.env.TMPDIR ?? "/tmp"}/taxis-bench-partition-${process.pid}.db`;
  const first = new SqliteTraceStore(file, () => Date.now(), createPartitionPolicy(KEY));
  first.close();

  assert.throws(
    () => new SqliteTraceStore(file, () => Date.now(), createPartitionPolicy(OTHER_KEY)),
    /Partition key does not match/
  );

  // The original key still opens it.
  const reopened = new SqliteTraceStore(file, () => Date.now(), createPartitionPolicy(KEY));
  reopened.close();

  t.after(async () => {
    const { rm } = await import("node:fs/promises");
    for (const suffix of ["", "-wal", "-shm"]) {
      await rm(`${file}${suffix}`, { force: true });
    }
  });
});

test("a store without a policy refuses to open a run", () => {
  const bare = new SqliteTraceStore(":memory:");
  assert.throws(
    () =>
      bare.openRun({
        runId: "run_1",
        agentId: "agent_1",
        seed: "seed-0",
        mission: "coverage-termination",
        difficulty: "merciless"
      }),
    /without a partition policy/
  );
  bare.close();
});

/** Registers an agent and one run on the given seed, then traces an event. */
function runOn(db: SqliteTraceStore, seed: string, handle: string): Partition {
  const { identity } = db.registerAgent({
    handle,
    owner: "o",
    provenance: "self-declared"
  });
  const runId = `run_${handle}`;
  const partition = db.openRun({
    runId,
    agentId: identity.agentId,
    seed,
    mission: "coverage-termination",
    difficulty: "merciless"
  });
  db.append({
    agentId: identity.agentId,
    runId,
    kind: "run.started",
    outcome: "ok",
    summary: `run on ${seed}`
  });
  return partition;
}

test("a scored run's trace never appears in a training export", () => {
  const db = store();
  const sample = seeds(60);
  const scoreSeeds = sample.filter((s) => db.partitionOf(s) === "score");
  const trainSeeds = sample.filter((s) => db.partitionOf(s) === "train");
  assert.ok(scoreSeeds.length > 0 && trainSeeds.length > 0, "need both sides");

  for (const [index, seed] of scoreSeeds.slice(0, 5).entries()) {
    runOn(db, seed, `score-${index}`);
  }
  for (const [index, seed] of trainSeeds.slice(0, 5).entries()) {
    runOn(db, seed, `train-${index}`);
  }

  const exported = db.exportTrainingCorpus();
  const scoredIds = new Set(db.scoredRunIds());
  assert.ok(exported.records.length > 0, "train runs should export something");
  for (const record of exported.records) {
    assert.ok(
      record.runId !== null && !scoredIds.has(record.runId),
      `scored run ${record.runId} leaked into the training export`
    );
  }
  assert.equal(exported.withheldScoreRuns, 5);
  assert.equal(exported.trainRuns, 5);
  db.close();
});

test("identity events never reach a training export", () => {
  // They belong to no run, so the export's join cannot reach them — which also
  // means handles and owners cannot leak into a corpus.
  const db = store();
  const { identity } = db.registerAgent({
    handle: "private-handle",
    owner: "private-owner@example.test",
    provenance: "owner-provisioned"
  });
  db.append({
    agentId: identity.agentId,
    runId: null,
    kind: "agent.registered",
    outcome: "ok",
    summary: "registered private-handle"
  });
  const exported = db.exportTrainingCorpus();
  assert.equal(exported.records.length, 0);
  assert.equal(
    JSON.stringify(exported).includes("private-owner@example.test"),
    false
  );
  db.close();
});

test("an unregistered run cannot be exported", () => {
  // Fail-closed: the export is an inner join on runs, so an event whose run was
  // never registered has no partition and is therefore withheld by default
  // rather than included by oversight.
  const db = store();
  const { identity } = db.registerAgent({
    handle: "orphan",
    owner: "o",
    provenance: "self-declared"
  });
  db.append({
    agentId: identity.agentId,
    runId: "run_never_registered",
    kind: "run.started",
    outcome: "ok",
    summary: "orphaned run"
  });
  assert.equal(db.exportTrainingCorpus().records.length, 0);
  db.close();
});

test("an export reports what it withheld rather than only what it emitted", () => {
  const db = store();
  const sample = seeds(60);
  const scoreSeeds = sample.filter((s) => db.partitionOf(s) === "score").slice(0, 3);
  const trainSeeds = sample.filter((s) => db.partitionOf(s) === "train").slice(0, 7);
  scoreSeeds.forEach((seed, i) => runOn(db, seed, `s-${i}`));
  trainSeeds.forEach((seed, i) => runOn(db, seed, `t-${i}`));

  const exported = db.exportTrainingCorpus();
  assert.equal(exported.trainRuns, 7);
  assert.equal(exported.withheldScoreRuns, 3);
  db.close();
});
