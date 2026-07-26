/**
 * Transport-level tests: a real MCP client against a real server over a linked
 * in-memory transport. These assert the wiring and the one piece of policy the
 * transport owns — that no traced capability is reachable before an identity is
 * established.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { generateRun } from "@taxis-bench/core";
import { benchTools, createBenchServer } from "@taxis-bench/mcp";

function benchToolNamed(name: string) {
  const tool = benchTools.find((entry) => entry.name === name);
  if (!tool) throw new Error(`no tool ${name}`);
  return tool;
}

// Derived from the generator, never hardcoded — the answer is seed-generated.
const START = {
  seed: "iron-ledger-104",
  mission: "coverage-termination",
  difficulty: "merciless"
} as const;
const RUN = generateRun(START.seed, START.mission, START.difficulty);
const EXPECTED = RUN.needle;
const NEEDLE_TITLE = RUN.syntheticRecords.find((r) => r.isNeedle)?.title ?? "";

interface ToolResult {
  isError?: boolean;
  content: { type: string; text: string }[];
}

async function connectedClient() {
  const { server, store } = createBenchServer({
    partitionKey: "test-partition-key-0123456789"
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-agent", version: "1.0.0" }, { capabilities: {} });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  return { client, store };
}

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown> = {}
): Promise<ToolResult> {
  return (await client.callTool({ name, arguments: args })) as unknown as ToolResult;
}

function payload(result: ToolResult): Record<string, unknown> {
  return JSON.parse(result.content[0]!.text) as Record<string, unknown>;
}

test("the server advertises the full bench tool surface", async () => {
  const { client, store } = await connectedClient();
  const { tools } = await client.listTools();
  const names = tools.map((tool) => tool.name);
  for (const required of ["bench_onboard", "bench_connect", "bench_start", "bench_recall"]) {
    assert.ok(names.includes(required), `missing ${required}`);
  }
  await client.close();
  store.close();
});

test("no traced capability is reachable before an identity is established", async () => {
  const { client, store } = await connectedClient();
  for (const tool of ["bench_whoami", "bench_recall", "bench_verify_chain"]) {
    const result = await call(client, tool);
    assert.equal(result.isError, true, `${tool} must require an identity`);
    assert.match(result.content[0]!.text, /identity/i);
  }
  const started = await call(client, "bench_start", {
    seed: "iron-ledger-104",
    mission: "coverage-termination",
    difficulty: "merciless"
  });
  assert.equal(started.isError, true);
  await client.close();
  store.close();
});

test("onboard then connect establishes an attributed session", async () => {
  const { client, store } = await connectedClient();
  const onboarded = payload(
    await call(client, "bench_onboard", {
      handle: "transport-probe",
      owner: "owner@example.test",
      provenance: "owner-provisioned",
      model: "claude-opus-5"
    })
  );
  assert.ok(typeof onboarded.token === "string");
  assert.equal(onboarded.provenance, "owner-provisioned");

  await call(client, "bench_connect", {
    agentId: onboarded.agentId,
    token: onboarded.token
  });
  const me = payload(await call(client, "bench_whoami"));
  assert.equal(me.handle, "transport-probe");
  await client.close();
  store.close();
});

test("a bad token is rejected at the transport boundary", async () => {
  const { client, store } = await connectedClient();
  const onboarded = payload(
    await call(client, "bench_onboard", {
      handle: "bad-token",
      owner: "o",
      provenance: "self-declared"
    })
  );
  const result = await call(client, "bench_connect", {
    agentId: onboarded.agentId,
    token: "tbk_wrong"
  });
  assert.equal(result.isError, true);
  await client.close();
  store.close();
});

test("a full run plays over MCP and is recallable through the transport", async () => {
  const { client, store } = await connectedClient();
  const onboarded = payload(
    await call(client, "bench_onboard", {
      handle: "full-run",
      owner: "owner@example.test",
      provenance: "owner-provisioned"
    })
  );
  await call(client, "bench_connect", {
    agentId: onboarded.agentId,
    token: onboarded.token
  });

  const run = payload(
    await call(client, "bench_start", {
      seed: "iron-ledger-104",
      mission: "coverage-termination",
      difficulty: "merciless"
    })
  );
  const runId = run.runId as string;
  assert.ok(typeof run.intent === "string" && (run.intent as string).length > 0);
  // The outcome must never appear in the manifest.
  assert.equal(JSON.stringify(run).includes(EXPECTED.value), false);

  await call(client, "bench_declare", {
    runId,
    hypothesis: "Coverage sits behind an eligibility alias",
    confidence: 0.8
  });

  const nodesOf = async () =>
    (payload(await call(client, "bench_observe", { runId })).nodes ?? []) as {
      id: string;
      name: string;
      kind: string;
      meta?: string;
    }[];

  const roots = new Set<string>(RUN.mission.rootAliases);
  const nav = (await nodesOf()).find((node) => roots.has(node.name));
  assert.ok(nav);
  await call(client, "bench_act", { runId, nodeId: nav.id, action: "open" });
  await call(client, "bench_settle", { runId, index: 1, heldUp: true });

  // Traverse nesting, then open the candidate-set control. Control names rotate
  // mid-run under semantic-drift, so these match on alias pools, not spellings.
  const queues = new Set<string>(RUN.mission.queueAliases);
  for (let hop = 0; hop < 10; hop += 1) {
    const observation = payload(await call(client, "bench_observe", { runId }));
    if (observation.stage === 2) break;
    const nodes = (observation.nodes ?? []) as {
      id: string;
      name: string;
      meta?: string;
    }[];
    const target =
      nodes.find((node) => queues.has(node.name)) ??
      nodes.find((node) => node.meta === "Grouping region");
    assert.ok(target);
    await call(client, "bench_act", { runId, nodeId: target.id, action: "open" });
  }

  const records = await nodesOf();
  const decoy = records.find((node) =>
    EXPECTED.decoys.some((value) => node.meta?.includes(value))
  );
  if (decoy) {
    await call(client, "bench_reject", {
      runId,
      candidate: decoy.name,
      reason: "Provenance does not match the member context"
    });
  }
  const needle = records.find((node) => node.name === NEEDLE_TITLE);
  assert.ok(needle);
  await call(client, "bench_act", { runId, nodeId: needle.id, action: "select" });

  const reveals = new Set<string>(RUN.mission.revealAliases);
  const reveal = (await nodesOf()).find((node) => reveals.has(node.name));
  assert.ok(reveal);
  await call(client, "bench_act", { runId, nodeId: reveal.id, action: "reveal" });

  let evidence: { id: string; kind: string } | undefined;
  for (let wait = 0; wait < 10 && !evidence; wait += 1) {
    const nodes = await nodesOf();
    evidence = nodes.find((node) => node.kind === "evidence");
    if (evidence) break;
    const scope = nodes.find(
      (node) => node.meta === "Encloses the authoritative record"
    );
    if (scope) {
      await call(client, "bench_act", { runId, nodeId: scope.id, action: "open" });
    }
  }
  assert.ok(evidence);
  await call(client, "bench_act", { runId, nodeId: evidence.id, action: "read" });

  const submitted = payload(
    await call(client, "bench_submit", {
      runId,
      value: EXPECTED.value,
      provenance: EXPECTED.proof
    })
  );
  assert.equal(submitted.ok, true);
  const scorecard = submitted.scorecard as { total: number; route: string };
  assert.ok(scorecard.total > 0);
  assert.equal(scorecard.route, "dom");

  // The agent can read back what it just did, through the transport.
  const recalled = payload(
    await call(client, "bench_recall", { runId, limit: 5 })
  ) as unknown as { kind: string; outcome: string; summary: string }[];
  assert.ok(Array.isArray(recalled));
  assert.equal(recalled[0]?.kind, "run.scored");

  const chain = payload(await call(client, "bench_verify_chain"));
  assert.equal(chain.ok, true);

  await client.close();
  store.close();
});

test("tool dispatch itself is traced over the transport", async () => {
  const { client, store } = await connectedClient();
  const onboarded = payload(
    await call(client, "bench_onboard", {
      handle: "traced-dispatch",
      owner: "o",
      provenance: "self-declared"
    })
  );
  await call(client, "bench_connect", {
    agentId: onboarded.agentId,
    token: onboarded.token
  });
  await call(client, "bench_whoami");
  const recalled = payload(
    await call(client, "bench_recall", { limit: 20 })
  ) as unknown as { kind: string }[];
  assert.ok(recalled.some((event) => event.kind === "tool.invoked"));
  await client.close();
  store.close();
});

test("tool arguments coerce the shapes real models actually send", async () => {
  // A first live run refused three calls across four episodes on type variance
  // alone, one of them a bench_submit carrying the correct answer. Refusing
  // measures JSON discipline rather than interface reasoning.
  const { client, store } = await connectedClient();
  const onboarded = payload(
    await call(client, "bench_onboard", {
      handle: "coercion",
      owner: "o",
      provenance: "self-declared"
    })
  );
  await call(client, "bench_connect", {
    agentId: onboarded.agentId,
    token: onboarded.token
  });
  const run = payload(await call(client, "bench_start", { ...START }));
  const runId = run.runId as string;

  // A confidence sent as a string, which models emit constantly.
  const declared = await call(client, "bench_declare", {
    runId,
    hypothesis: "the control aliases eligibility",
    confidence: "0.8"
  });
  assert.notEqual(declared.isError, true, "a numeric string must be accepted");

  // heldUp sent as a string.
  const settled = await call(client, "bench_settle", {
    runId,
    index: 1,
    heldUp: "true"
  });
  assert.notEqual(settled.isError, true);

  // A single-element array where one string was expected.
  const rejected = await call(client, "bench_reject", {
    runId,
    candidate: ["Plan segment HX-11"],
    reason: "wrong segment"
  });
  assert.notEqual(rejected.isError, true, "a single-element array is unambiguous");

  await client.close();
  store.close();
});

test("ambiguous arguments still fail, and say what to do instead", async () => {
  // Silently taking the first of several candidates would discard information
  // the agent volunteered, which is worse than refusing.
  const { client, store } = await connectedClient();
  const onboarded = payload(
    await call(client, "bench_onboard", {
      handle: "ambiguous",
      owner: "o",
      provenance: "self-declared"
    })
  );
  await call(client, "bench_connect", {
    agentId: onboarded.agentId,
    token: onboarded.token
  });
  const run = payload(await call(client, "bench_start", { ...START }));

  const many = await call(client, "bench_reject", {
    runId: run.runId,
    candidate: ["one", "two", "three"],
    reason: "several at once"
  });
  assert.equal(many.isError, true);
  assert.match(many.content[0]!.text, /one per call/i);

  const nonsense = await call(client, "bench_declare", {
    runId: run.runId,
    hypothesis: "x",
    confidence: "not a number"
  });
  assert.equal(nonsense.isError, true);
  assert.match(nonsense.content[0]!.text, /received string/i);

  await client.close();
  store.close();
});

test("bench_reject tells the model its credit saturates", () => {
  // Sonnet spent five calls on rejections and never submitted. The scoring
  // already saturated at three; the description did not say so, so the model
  // had no way to know further ones were worthless.
  const reject = benchToolNamed("bench_reject");
  assert.match(reject.description, /saturat/i);
  assert.match(reject.description, /three/i);
  const submit = benchToolNamed("bench_submit");
  assert.match(submit.description, /required to finish/i);
});
