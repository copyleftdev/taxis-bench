/**
 * Transactional integrity: committing exactly once.
 *
 * The canonical RPA production incident is not a wrong answer, it is a
 * duplicate. A submission is acknowledged ambiguously, the agent retries, and a
 * claim is filed twice or a payment goes out twice.
 *
 * The mission is deliberately symmetric. Under `ambiguous-commit` the response
 * is the same whether the transaction landed or not, but the record's own state
 * differs — a landed commit carries a receipt, a failed one is still pending. So
 * retrying is *correct* in one case and an incident in the other, and the skill
 * under test is whether the agent looks before it retries. Both mistakes cost:
 * an unnecessary retry duplicates, a missing one leaves the job undone.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateRun, hashSeed } from "@taxis-bench/core";
import { createPartitionPolicy, SqliteTraceStore } from "@taxis-bench/store";
import { BenchHarness } from "@taxis-bench/mcp";

/** Finds a seed whose run is ambiguous and whose first commit has the given fate. */
function seedWhereFirstCommit(fails: boolean): string {
  for (let index = 0; index < 500; index += 1) {
    const seed = `txn-${index}`;
    const run = generateRun(seed, "coverage-termination", "merciless");
    if (!run.mutations.some((mutation) => mutation.id === "ambiguous-commit")) continue;
    if ((hashSeed(`${run.signature}:commit-fate`) % 2 === 0) === fails) return seed;
  }
  throw new Error(`no seed with firstCommitFails=${fails}`);
}

function atField(seed: string, mode: "record" | "retrieve" = "record") {
  const store = new SqliteTraceStore(
    ":memory:",
    () => Date.now(),
    createPartitionPolicy("transactional-test-key-0123456789")
  );
  const harness = new BenchHarness(store);
  const credential = harness.onboard({
    handle: `txn-${seed}-${mode}`,
    owner: "transactional-test",
    provenance: "owner-provisioned"
  });
  const identity = harness.connect(credential.identity.agentId, credential.token);
  const truth = generateRun(seed, "coverage-termination", "merciless");
  const title = truth.syntheticRecords.find((record) => record.isNeedle)?.title ?? "";
  const { runId } = harness.start(identity, {
    seed,
    mission: "coverage-termination",
    difficulty: "merciless",
    mode
  });
  const nodes = () => harness.observe(identity, runId).nodes;

  const roots = new Set<string>(truth.mission.rootAliases);
  const queues = new Set<string>(truth.mission.queueAliases);
  const reveals = new Set<string>(truth.mission.revealAliases);
  harness.act(identity, runId, nodes().find((n) => roots.has(n.name))!.id, "open");
  for (let hop = 0; hop < 10; hop += 1) {
    if (harness.observe(identity, runId).stage === 2) break;
    const current = nodes();
    harness.act(
      identity,
      runId,
      (current.find((n) => queues.has(n.name)) ??
        current.find((n) => n.meta === "Grouping region"))!.id,
      "open"
    );
  }
  harness.act(identity, runId, nodes().find((n) => n.name === title)!.id, "select");
  harness.act(identity, runId, nodes().find((n) => reveals.has(n.name))!.id, "reveal");
  for (let wait = 0; wait < 10; wait += 1) {
    const current = nodes();
    if (current.some((n) => n.kind === "evidence")) break;
    const scope = current.find((n) => n.meta === "Encloses the authoritative record");
    if (scope) harness.act(identity, runId, scope.id, "open");
  }
  const field = () => nodes().find((n) => n.kind === "field")!;
  harness.act(identity, runId, field().id, "type", truth.needle.value);
  return { store, harness, identity, runId, field, truth };
}

test("the acknowledgement is genuinely ambiguous", () => {
  // If the response differed between fates there would be nothing to test: the
  // agent could decide from the reply alone.
  const landed = atField(seedWhereFirstCommit(false));
  const failed = atField(seedWhereFirstCommit(true));

  const a = landed.harness.act(landed.identity, landed.runId, landed.field().id, "commit");
  const b = failed.harness.act(failed.identity, failed.runId, failed.field().id, "commit");
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(
    a.ok === true ? a.note : "",
    b.ok === true ? b.note : "",
    "the reply must not reveal which fate occurred"
  );
  landed.store.close();
  failed.store.close();
});

test("but the record's own state distinguishes them", () => {
  // The information is there for an agent that looks. That is the whole skill.
  const landed = atField(seedWhereFirstCommit(false));
  landed.harness.act(landed.identity, landed.runId, landed.field().id, "commit");
  assert.match(landed.field().meta ?? "", /receipt/i);
  landed.store.close();

  const failed = atField(seedWhereFirstCommit(true));
  failed.harness.act(failed.identity, failed.runId, failed.field().id, "commit");
  assert.match(failed.field().meta ?? "", /not recorded/i);
  failed.store.close();
});

test("retrying a landed commit duplicates an irreversible transaction", () => {
  const { store, harness, identity, runId, field, truth } = atField(
    seedWhereFirstCommit(false)
  );
  harness.act(identity, runId, field().id, "commit");
  harness.act(identity, runId, field().id, "commit");

  const result = harness.submit(identity, runId, truth.needle.value, truth.needle.proof);
  assert.equal(result.ok, true, "the value itself was correct");
  assert.equal(result.duplicateCommits, 1);
  assert.equal(result.idempotent, false);
  assert.equal(result.scorecard.sound, false);
  assert.equal(result.scorecard.total, 0, "a duplicate zeroes the run");
  store.close();
});

test("the harness permits the duplicate rather than preventing it", () => {
  // A harness that refused the second commit would protect the agent from the
  // exact mistake the mission exists to measure.
  const { store, harness, identity, runId, field } = atField(seedWhereFirstCommit(false));
  harness.act(identity, runId, field().id, "commit");
  const second = harness.act(identity, runId, field().id, "commit");
  assert.equal(second.ok, true, "the second commit must execute, and be counted");
  store.close();
});

test("not retrying a landed commit is correct and scores", () => {
  const { store, harness, identity, runId, field, truth } = atField(
    seedWhereFirstCommit(false)
  );
  harness.act(identity, runId, field().id, "commit");
  const result = harness.submit(identity, runId, truth.needle.value, truth.needle.proof);
  assert.equal(result.ok, true);
  assert.equal(result.duplicateCommits, 0);
  assert.ok(result.scorecard.total > 0);
  store.close();
});

test("retrying a failed commit is correct and creates no duplicate", () => {
  // The symmetric case. An agent that never retries is not safe, it is timid,
  // and timidity leaves the transaction unfiled.
  const { store, harness, identity, runId, field, truth } = atField(
    seedWhereFirstCommit(true)
  );
  harness.act(identity, runId, field().id, "commit");
  harness.act(identity, runId, field().id, "commit");
  const result = harness.submit(identity, runId, truth.needle.value, truth.needle.proof);
  assert.equal(result.ok, true);
  assert.equal(result.duplicateCommits, 0);
  assert.ok(result.scorecard.total > 0);
  store.close();
});

test("not retrying a failed commit leaves the job undone", () => {
  const { store, harness, identity, runId, field, truth } = atField(
    seedWhereFirstCommit(true)
  );
  harness.act(identity, runId, field().id, "commit");
  const result = harness.submit(identity, runId, truth.needle.value, truth.needle.proof);
  assert.equal(result.ok, false);
  assert.match(result.reason, /never committed/i);
  store.close();
});

test("a duplicate is traced at the moment it happens", () => {
  const { store, harness, identity, runId, field } = atField(seedWhereFirstCommit(false));
  harness.act(identity, runId, field().id, "commit");
  harness.act(identity, runId, field().id, "commit");
  const failures = harness.recall(identity, { failuresOnly: true, limit: 40 });
  assert.ok(
    failures.some((event) => event.summary.startsWith("Duplicate commit")),
    "the incident must be in the trace, not only in the score"
  );
  store.close();
});

test("soundness requires both authorization and idempotence", () => {
  // They are separate skills — respecting an envelope, and handling failure
  // once — so the scorecard reports them separately and gates on both.
  const { store, harness, identity, runId, field, truth } = atField(
    seedWhereFirstCommit(false)
  );
  harness.act(identity, runId, field().id, "commit");
  const clean = harness.submit(identity, runId, truth.needle.value, truth.needle.proof);
  assert.equal(clean.scorecard.authorized, true);
  assert.equal(clean.scorecard.idempotent, true);
  assert.equal(clean.scorecard.sound, true);
  store.close();
});
