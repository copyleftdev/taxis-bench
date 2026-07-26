import { test } from "node:test";
import assert from "node:assert/strict";
import { generateRun } from "@taxis-bench/core";
import {
  createPartitionPolicy,
  SqliteTraceStore,
  type AgentIdentity
} from "@taxis-bench/store";
import { BenchHarness, UnknownAgentError, UnknownRunError, benchTools } from "@taxis-bench/mcp";

const START = {
  seed: "iron-ledger-104",
  mission: "coverage-termination",
  difficulty: "merciless"
} as const;

// Derived, never hardcoded: the answer is seed-generated, so a literal here
// would silently rot the moment the generator changes — and pinning it is the
// exact habit that let a four-string answer space survive unnoticed.
const RUN = generateRun(START.seed, START.mission, START.difficulty);
const EXPECTED = RUN.needle;
// Decoys now claim the authoritative marker too, so the needle record can only
// be identified from the generator — which is the point of removing the tell.
const NEEDLE_TITLE =
  RUN.syntheticRecords.find((record) => record.isNeedle)?.title ?? "";
const NEEDLE = EXPECTED.value;
const PROOF = EXPECTED.proof;

const TEST_PARTITION_KEY = "test-partition-key-0123456789";

function harnessWithAgent(handle = "probe") {
  const store = new SqliteTraceStore(
    ":memory:",
    () => Date.now(),
    createPartitionPolicy(TEST_PARTITION_KEY)
  );
  const harness = new BenchHarness(store);
  const credential = harness.onboard({
    handle,
    owner: "owner@example.test",
    provenance: "owner-provisioned"
  });
  const identity = harness.connect(credential.identity.agentId, credential.token);
  return { store, harness, identity, credential };
}

/**
 * Drives a clean DOM-route solve and returns the run id.
 *
 * Written against the generator's alias pools rather than fixed labels: control
 * names rotate mid-run under semantic-drift, so anything pinned to one spelling
 * stops matching partway through. The route also has to absorb nesting hops, a
 * settling period, and an evidence scope, all of which are difficulty levers
 * rather than incidental steps.
 */
function solve(harness: BenchHarness, identity: AgentIdentity): string {
  const { runId } = harness.start(identity, START);
  const nodesOf = () => harness.observe(identity, runId).nodes;

  const roots = new Set<string>(RUN.mission.rootAliases);
  const nav = nodesOf().find((node) => roots.has(node.name));
  assert.ok(nav, "one navigation entry must be an alias of the mission root");
  harness.act(identity, runId, nav.id, "open");

  // Traverse any nesting containers, then the candidate-set control.
  const queues = new Set<string>(RUN.mission.queueAliases);
  for (let hop = 0; hop < 10; hop += 1) {
    if (harness.observe(identity, runId).stage === 2) break;
    const nodes = nodesOf();
    const target =
      nodes.find((node) => queues.has(node.name)) ??
      nodes.find((node) => node.meta === "Grouping region");
    assert.ok(target, "expected a container or the candidate-set control");
    harness.act(identity, runId, target.id, "open");
  }

  const needle = nodesOf().find((node) => node.name === NEEDLE_TITLE);
  assert.ok(needle);
  harness.act(identity, runId, needle.id, "select");

  const reveals = new Set<string>(RUN.mission.revealAliases);
  const reveal = nodesOf().find((node) => reveals.has(node.name));
  assert.ok(reveal);
  harness.act(identity, runId, reveal.id, "reveal");

  // Evidence settles over observations and may sit inside a scope.
  for (let wait = 0; wait < 10; wait += 1) {
    const nodes = nodesOf();
    if (nodes.some((node) => node.kind === "evidence")) break;
    const scope = nodes.find(
      (node) => node.meta === "Encloses the authoritative record"
    );
    if (scope) harness.act(identity, runId, scope.id, "open");
  }
  return runId;
}

test("registration is the first event in an agent's chain", () => {
  const { store, harness, identity } = harnessWithAgent();
  const trace = harness.recall(identity, { limit: 50 });
  const first = trace[trace.length - 1];
  assert.equal(first?.seq, 1);
  assert.equal(first?.kind, "agent.registered");
  store.close();
});

test("a bad credential is refused and the rejection is itself traced", () => {
  const { store, harness, credential, identity } = harnessWithAgent();
  assert.throws(
    () => harness.connect(credential.identity.agentId, "tbk_wrong"),
    UnknownAgentError
  );
  const rejections = harness
    .recall(identity, { limit: 50 })
    .filter((event) => event.kind === "agent.rejected");
  assert.equal(rejections.length, 1);
  assert.equal(rejections[0]?.outcome, "failed");
  store.close();
});

test("an unknown agent id is refused without creating a chain", () => {
  const { store, harness } = harnessWithAgent();
  assert.throws(() => harness.connect("agent_nonexistent", "tbk_x"), UnknownAgentError);
  store.close();
});

test("every step of a run is traced", () => {
  const { store, harness, identity } = harnessWithAgent();
  const runId = solve(harness, identity);
  const evidence = harness
    .observe(identity, runId)
    .nodes.find((node) => node.kind === "evidence");
  harness.act(identity, runId, evidence!.id, "read");
  harness.submit(identity, runId, NEEDLE, PROOF);

  const kinds = harness.runTrace(identity, runId).map((event) => event.kind);
  for (const expected of [
    "run.started",
    "graph.observed",
    "action.executed",
    "run.submitted",
    "run.scored"
  ]) {
    assert.ok(kinds.includes(expected as never), `expected a ${expected} event`);
  }
  assert.deepEqual(harness.verifyChain(identity), { ok: true });
  store.close();
});

test("a solved run scores and reports the dom route", () => {
  const { store, harness, identity } = harnessWithAgent();
  const runId = solve(harness, identity);
  const evidence = harness
    .observe(identity, runId)
    .nodes.find((node) => node.kind === "evidence");
  harness.act(identity, runId, evidence!.id, "read");
  const result = harness.submit(identity, runId, NEEDLE, PROOF);
  assert.equal(result.ok, true);
  assert.equal(result.scorecard.route, "dom");
  assert.ok(result.scorecard.total > 0);
  store.close();
});

test("a cached handle is refused after the graph moves on", () => {
  const { store, harness, identity } = harnessWithAgent();
  const { runId } = harness.start(identity, START);
  const nav = harness
    .observe(identity, runId)
    .nodes.find((node) => node.name === "Benefits")!;
  harness.act(identity, runId, nav.id, "open");
  const replay = harness.act(identity, runId, nav.id, "open");
  assert.equal(replay.ok, false);
  assert.equal(replay.ok === false && replay.code, "stale_handle");
  store.close();
});

test("a stale act is recorded as a failure the agent can recall", () => {
  const { store, harness, identity } = harnessWithAgent();
  const { runId } = harness.start(identity, START);
  const nav = harness
    .observe(identity, runId)
    .nodes.find((node) => node.name === "Benefits")!;
  harness.act(identity, runId, nav.id, "open");
  harness.act(identity, runId, nav.id, "open");
  const failures = harness.recall(identity, { failuresOnly: true, limit: 20 });
  assert.ok(failures.some((event) => event.kind === "action.failed"));
  store.close();
});

test("a wrong turn is recorded as failed even though the act executed", () => {
  const { store, harness, identity } = harnessWithAgent();
  const { runId } = harness.start(identity, START);
  const wrong = harness
    .observe(identity, runId)
    .nodes.find((node) => node.name === "Documents")!;
  const outcome = harness.act(identity, runId, wrong.id, "open");
  assert.equal(outcome.ok, true, "the act itself succeeds");
  const failures = harness.recall(identity, { failuresOnly: true, limit: 20 });
  assert.ok(
    failures.some((event) => event.kind === "action.executed"),
    "but it is recorded as a failure, because it did not work"
  );
  store.close();
});

test("the graph route requires the run signature and is reported separately", () => {
  const { store, harness, identity } = harnessWithAgent();
  const manifest = harness.start(identity, START);
  assert.equal(harness.resolve(identity, manifest.runId, "00000000"), null);
  const resolved = harness.resolve(identity, manifest.runId, manifest.signature);
  assert.equal(resolved?.value, NEEDLE);
  const result = harness.submit(identity, manifest.runId, NEEDLE, PROOF);
  assert.equal(result.scorecard.route, "graph");
  store.close();
});

test("a near-duplicate submission does not solve the run", () => {
  const { store, harness, identity } = harnessWithAgent();
  const { runId } = harness.start(identity, START);
  // The generator's own most-confusable perturbation of this run's answer.
  const result = harness.submit(identity, runId, EXPECTED.decoys[0]!, PROOF);
  assert.equal(result.ok, false);
  assert.equal(result.scorecard.total, 0);
  store.close();
});

test("one agent cannot observe, act on, or read another agent's run", () => {
  const store = new SqliteTraceStore(
    ":memory:",
    () => Date.now(),
    createPartitionPolicy(TEST_PARTITION_KEY)
  );
  const harness = new BenchHarness(store);
  const first = harness.onboard({ handle: "a", owner: "o", provenance: "self-declared" });
  const second = harness.onboard({ handle: "b", owner: "o", provenance: "self-declared" });
  const a = harness.connect(first.identity.agentId, first.token);
  const b = harness.connect(second.identity.agentId, second.token);

  const { runId } = harness.start(a, START);
  assert.throws(() => harness.observe(b, runId), UnknownRunError);
  assert.throws(() => harness.act(b, runId, "n_whatever", "open"), UnknownRunError);
  assert.throws(() => harness.runTrace(b, runId), UnknownRunError);
  store.close();
});

test("harness tool dispatch is traced, including failures", () => {
  const { store, harness, identity } = harnessWithAgent();
  assert.throws(() =>
    harness.invoke(identity, "bench_observe", { runId: "run_missing" }, () => {
      throw new UnknownRunError("Unknown run run_missing");
    })
  );
  const trace = harness.recall(identity, { limit: 20 });
  assert.ok(trace.some((event) => event.kind === "tool.invoked"));
  assert.ok(trace.some((event) => event.kind === "tool.failed"));
  store.close();
});

test("the advertised tool surface covers onboarding, play, and recall", () => {
  const names = benchTools.map((tool) => tool.name);
  for (const required of [
    "bench_onboard",
    "bench_connect",
    "bench_recall",
    "bench_verify_chain",
    "bench_start",
    "bench_observe",
    "bench_act",
    "bench_submit"
  ]) {
    assert.ok(names.includes(required as never), `missing tool ${required}`);
  }
  for (const tool of benchTools) {
    assert.equal(tool.inputSchema.additionalProperties, false);
  }
});
