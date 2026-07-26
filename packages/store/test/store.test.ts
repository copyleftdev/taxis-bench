import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createPartitionPolicy,
  GENESIS_HASH,
  SqliteTraceStore,
  verifyChain,
  type TraceEvent
} from "@taxis-bench/store";

function freshStore(): SqliteTraceStore {
  return new SqliteTraceStore(":memory:");
}

function agent(store: SqliteTraceStore, handle = "probe") {
  return store.registerAgent({
    handle,
    owner: "owner@example.test",
    provenance: "owner-provisioned"
  });
}

test("a token authenticates only its own agent", () => {
  const store = freshStore();
  const a = agent(store, "a");
  const b = agent(store, "b");
  assert.ok(store.authenticate(a.identity.agentId, a.token));
  assert.equal(store.authenticate(a.identity.agentId, b.token), null);
  assert.equal(store.authenticate(a.identity.agentId, "tbk_wrong"), null);
  store.close();
});

test("the raw token is never persisted", () => {
  const store = freshStore();
  const { identity, token } = agent(store);
  const stored = store.getAgent(identity.agentId);
  assert.ok(stored);
  assert.equal(JSON.stringify(stored).includes(token), false);
  store.close();
});

test("a duplicate handle is refused", () => {
  const store = freshStore();
  agent(store, "same");
  assert.throws(() => agent(store, "same"));
  store.close();
});

test("provenance is preserved exactly as registered", () => {
  const store = freshStore();
  const self = store.registerAgent({
    handle: "self",
    owner: "self",
    provenance: "self-declared"
  });
  assert.equal(store.getAgent(self.identity.agentId)?.provenance, "self-declared");
  store.close();
});

test("sequences start at one and never gap", () => {
  const store = freshStore();
  const { identity } = agent(store);
  for (let i = 0; i < 5; i += 1) {
    store.append({
      agentId: identity.agentId,
      runId: "run_1",
      kind: "graph.observed",
      outcome: "ok",
      summary: `event ${i}`
    });
  }
  const trace = store.runTrace("run_1");
  assert.deepEqual(
    trace.map((event) => event.seq),
    [1, 2, 3, 4, 5]
  );
  assert.equal(trace[0]?.prevHash, GENESIS_HASH);
  store.close();
});

test("each event links to its predecessor and the chain verifies", () => {
  const store = freshStore();
  const { identity } = agent(store);
  for (let i = 0; i < 4; i += 1) {
    store.append({
      agentId: identity.agentId,
      runId: "run_1",
      kind: "action.executed",
      outcome: "ok",
      summary: `act ${i}`
    });
  }
  const trace = store.runTrace("run_1");
  for (let i = 1; i < trace.length; i += 1) {
    assert.equal(trace[i]?.prevHash, trace[i - 1]?.hash);
  }
  assert.deepEqual(store.verifyAgentChain(identity.agentId), { ok: true });
  store.close();
});

test("altering an event breaks the chain at that exact sequence", () => {
  const store = freshStore();
  const { identity } = agent(store);
  for (let i = 0; i < 4; i += 1) {
    store.append({
      agentId: identity.agentId,
      runId: "run_1",
      kind: "action.executed",
      outcome: "ok",
      summary: `act ${i}`
    });
  }
  const trace = [...store.runTrace("run_1")];
  const target = trace[2] as TraceEvent;
  trace[2] = { ...target, summary: "doctored" };
  const result = verifyChain(trace);
  assert.equal(result.ok, false);
  assert.equal(result.brokenAtSeq, 3);
  store.close();
});

test("dropping an event is detected", () => {
  const store = freshStore();
  const { identity } = agent(store);
  for (let i = 0; i < 4; i += 1) {
    store.append({
      agentId: identity.agentId,
      runId: "run_1",
      kind: "action.executed",
      outcome: "ok",
      summary: `act ${i}`
    });
  }
  const trace = store.runTrace("run_1").filter((event) => event.seq !== 2);
  assert.equal(verifyChain(trace).ok, false);
  store.close();
});

test("reordering events is detected", () => {
  const store = freshStore();
  const { identity } = agent(store);
  for (let i = 0; i < 3; i += 1) {
    store.append({
      agentId: identity.agentId,
      runId: "run_1",
      kind: "action.executed",
      outcome: "ok",
      summary: `act ${i}`
    });
  }
  const trace = [...store.runTrace("run_1")];
  const [first, second, third] = trace as [TraceEvent, TraceEvent, TraceEvent];
  assert.equal(verifyChain([second, first, third]).ok, false);
  store.close();
});

test("recall is scoped to one agent and never leaks another's trace", () => {
  const store = freshStore();
  const a = agent(store, "a");
  const b = agent(store, "b");
  store.append({
    agentId: a.identity.agentId,
    runId: "run_a",
    kind: "run.started",
    outcome: "ok",
    summary: "a's secret"
  });
  const recalled = store.recall(b.identity.agentId);
  assert.equal(recalled.length, 0);
  store.close();
});

test("recall returns newest first and honours failuresOnly", () => {
  const store = freshStore();
  const { identity } = agent(store);
  store.append({
    agentId: identity.agentId,
    runId: "r",
    kind: "action.executed",
    outcome: "ok",
    summary: "fine"
  });
  store.append({
    agentId: identity.agentId,
    runId: "r",
    kind: "action.failed",
    outcome: "failed",
    summary: "broken"
  });
  const all = store.recall(identity.agentId);
  assert.equal(all[0]?.summary, "broken", "newest first");
  const failures = store.recall(identity.agentId, { failuresOnly: true });
  assert.equal(failures.length, 1);
  assert.equal(failures[0]?.outcome, "failed");
  store.close();
});

test("two agents keep independent chains, each valid from genesis", () => {
  const store = freshStore();
  const a = agent(store, "a");
  const b = agent(store, "b");
  for (const who of [a, b, a, b, a]) {
    store.append({
      agentId: who.identity.agentId,
      runId: null,
      kind: "graph.observed",
      outcome: "ok",
      summary: "interleaved"
    });
  }
  assert.deepEqual(store.verifyAgentChain(a.identity.agentId), { ok: true });
  assert.deepEqual(store.verifyAgentChain(b.identity.agentId), { ok: true });
  // registration is seq 1 only if the harness appends it; here appends start at 1
  assert.equal(store.recall(a.identity.agentId).length, 3);
  assert.equal(store.recall(b.identity.agentId).length, 2);
  store.close();
});

test("a trace survives reopening the database", async (t) => {
  const file = `${process.env.TMPDIR ?? "/tmp"}/taxis-bench-test-${process.pid}.db`;
  const store = new SqliteTraceStore(file);
  const { identity } = agent(store);
  store.append({
    agentId: identity.agentId,
    runId: "run_1",
    kind: "run.started",
    outcome: "ok",
    summary: "durable"
  });
  store.close();

  const reopened = new SqliteTraceStore(file);
  const trace = reopened.runTrace("run_1");
  assert.equal(trace.length, 1);
  assert.equal(trace[0]?.summary, "durable");
  assert.deepEqual(reopened.verifyAgentChain(identity.agentId), { ok: true });
  reopened.close();

  t.after(async () => {
    const { rm } = await import("node:fs/promises");
    for (const suffix of ["", "-wal", "-shm"]) {
      await rm(`${file}${suffix}`, { force: true });
    }
  });
});

test("a run that never submitted is reported as unsolved, not omitted", () => {
  // A live sweep of 72 runs returned 50 outcomes, every one of them solved,
  // because runs that exhausted their turn budget never produced a run.scored
  // event and an inner join dropped them. Every board built on that surface
  // would have shown a 100% pass rate for every agent. Scripted agents never
  // exposed it because they always call submit.
  const db = new SqliteTraceStore(
    ":memory:",
    () => Date.now(),
    createPartitionPolicy("abandoned-run-test-key-0123456789", 20)
  );
  const { identity } = db.registerAgent({
    handle: "abandoner",
    owner: "o",
    provenance: "self-declared"
  });
  db.openRun({
    runId: "run_abandoned",
    agentId: identity.agentId,
    seed: "abandoned-seed",
    mission: "coverage-termination",
    difficulty: "merciless"
  });
  db.append({
    agentId: identity.agentId,
    runId: "run_abandoned",
    kind: "run.started",
    outcome: "ok",
    summary: "started and never finished"
  });

  const outcomes = db.runOutcomes();
  const abandoned = outcomes.find((row) => row.runId === "run_abandoned");
  assert.ok(abandoned, "a registered run must appear even with no scored event");
  assert.equal(abandoned.solved, false);
  assert.equal(abandoned.total, 0);
  assert.equal(abandoned.reachedWriteSurface, false);
  db.close();
});
