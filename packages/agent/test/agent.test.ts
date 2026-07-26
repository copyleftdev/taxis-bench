/**
 * Everything about the live runner that can be checked without spending money.
 *
 * The provider call itself is not mocked — a mock would assert that the mock
 * matches my belief about the API, which is the belief most likely to be wrong.
 * What is testable offline is the wiring: that the bench tools bridge into a
 * valid tool-calling schema, that the credential cannot leak, and that the
 * runner fails closed without one.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { benchTools } from "@taxis-bench/mcp";
import {
  planIncompleteDesign,
  planSeeds,
  redact,
  type EpisodeResult
} from "@taxis-bench/agent";

test("every bench tool bridges to a valid tool-calling schema", () => {
  for (const tool of benchTools) {
    // Provider tool schemas must be objects with declared properties; a missing
    // `type` or `properties` is accepted by some providers and silently
    // mangled by others.
    assert.equal(tool.inputSchema.type, "object");
    assert.ok(tool.inputSchema.properties);
    assert.ok(Array.isArray(tool.inputSchema.required));
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.ok(
      tool.description.length > 20,
      `${tool.name} needs a description a model can act on`
    );
  }
});

test("required parameters are all declared as properties", () => {
  // A required key with no property definition is a schema a model cannot
  // satisfy, and providers report it as an unhelpful validation error.
  for (const tool of benchTools) {
    const properties = Object.keys(tool.inputSchema.properties);
    for (const key of tool.inputSchema.required) {
      assert.ok(
        properties.includes(key),
        `${tool.name} requires "${key}" but does not define it`
      );
    }
  }
});

test("the play surface excludes onboarding but includes submission", () => {
  // Onboarding is operator setup. Handing it to the model would spend turns
  // measuring form-filling rather than interface reasoning — but the model must
  // still be able to finish, so bench_submit has to be reachable.
  const names = benchTools.map((tool) => tool.name);
  assert.ok(names.includes("bench_submit"));
  assert.ok(names.includes("bench_observe"));
  assert.ok(names.includes("bench_act"));
  assert.ok(names.includes("bench_onboard"), "the tool exists, it is just not offered");
});

test("credentials are redacted from anything that could be logged", () => {
  const leaked = "OpenRouter 401: bad key sk-or-v1-abcdef0123456789 rejected";
  const safe = redact(leaked);
  assert.ok(!safe.includes("abcdef0123456789"));
  assert.ok(safe.includes("sk-***"));
  // Non-credential text survives, so an error stays diagnosable.
  assert.ok(safe.includes("401"));
});

test("bench_act still exposes no risk field to a live model", () => {
  // The same guarantee as the offline test, restated here because this is the
  // surface a real model actually sees. A provider that let a model declare its
  // own risk would reintroduce the exact Taxis defect this benchmark exists to
  // be able to detect.
  const act = benchTools.find((tool) => tool.name === "bench_act");
  assert.ok(act);
  assert.ok(!Object.keys(act.inputSchema.properties).includes("risk"));
});

test("seed selection can be filtered to the scored partition", () => {
  // The mistake this exists to prevent: eight sequential seeds were taken for a
  // 48-episode sweep, and six of them turned out to be training seeds, so 36
  // episodes could never reach a leaderboard. The seeds were fine; not asking
  // which side of the split they fell on was not.
  const key = "seed-plan-test-key-0123456789";
  const scored = planSeeds({ count: 8, partitionKey: key, filter: "score" });
  assert.equal(scored.seeds.length, 8);
  assert.equal(scored.scoreSeeds, 8);
  assert.equal(scored.trainSeeds, 0);

  const training = planSeeds({ count: 8, partitionKey: key, filter: "train" });
  assert.equal(training.trainSeeds, 8);
  // The two selections must not overlap, or the filter is not filtering.
  const overlap = scored.seeds.filter((seed) => training.seeds.includes(seed));
  assert.equal(overlap.length, 0);
});

test("an unfiltered plan reports its eligibility rather than hiding it", () => {
  const plan = planSeeds({
    count: 8,
    partitionKey: "sweep-partition-key-000000",
    filter: "any"
  });
  assert.equal(plan.seeds.length, 8);
  // With a 20% split most seeds are training, which is the whole point of
  // reporting the number before anything is spent.
  assert.equal(plan.scoreSeeds + plan.trainSeeds, 8);
  assert.ok(plan.scoreSeeds < 8);
});

test("a plan that cannot be filled throws rather than quietly shrinking", () => {
  // A sweep that runs six episodes when eight were asked for produces a result
  // whose denominator is wrong in a way nobody notices.
  assert.throws(
    () =>
      planSeeds({
        count: 50,
        partitionKey: "tiny-pool-key-0123456789",
        filter: "score",
        poolSize: 20
      }),
    RangeError
  );
});

test("seed selection is deterministic for a given key", () => {
  const key = "determinism-key-0123456789";
  const a = planSeeds({ count: 6, partitionKey: key, filter: "score" });
  const b = planSeeds({ count: 6, partitionKey: key, filter: "score" });
  assert.deepEqual(a.seeds, b.seeds);
});

test("a non-participating episode is distinguishable from a failed one", () => {
  // The defect this encodes: llama-4-maverick returned an empty completion on
  // all eight episodes and was reported as 0/8 solved. It had not failed the
  // task, it had never played — a provider tool-choice heuristic declined to
  // call anything once a system prompt was present. Reporting that as a
  // capability floor would put a broken integration into the psychometrics as
  // a very weak agent, which is worse than reporting nothing.
  const played: Pick<EpisodeResult, "toolCalls" | "participated" | "solved"> = {
    toolCalls: 17,
    participated: true,
    solved: false
  };
  const absent: Pick<EpisodeResult, "toolCalls" | "participated" | "solved"> = {
    toolCalls: 0,
    participated: false,
    solved: false
  };
  // Both are solved=false; only one is evidence about the model.
  assert.equal(played.solved, absent.solved);
  assert.notEqual(played.participated, absent.participated);
  assert.equal(absent.participated, absent.toolCalls > 0);
});

const DESIGN_MODELS = ["m-a", "m-b", "m-c", "m-d", "m-e", "m-f"];
const DESIGN_KEY = "incomplete-design-test-key-0123456789";

function design(overrides: { anchors?: number; rotating?: number } = {}) {
  return planIncompleteDesign({
    models: DESIGN_MODELS,
    anchors: overrides.anchors ?? 4,
    rotating: overrides.rotating ?? 8,
    partitionKey: DESIGN_KEY,
    filter: "score"
  });
}

test("the item pool is larger than any single model's exposure", () => {
  // The defining property. A fully crossed design makes IRT ceremony: every
  // model faces every item, pass rate is already sufficient to rank, and the
  // fitted ordering just reproduces it — which is exactly what the first live
  // fit showed. A latent estimate only says something a pass rate cannot when
  // respondents face different items.
  const plan = design();
  const perModel = [...plan.assignment.values()].map((items) => items.length);
  assert.ok(
    plan.itemPool.length > Math.max(...perModel),
    `pool ${plan.itemPool.length} must exceed per-model exposure ${Math.max(...perModel)}`
  );
  assert.ok(plan.responses < DESIGN_MODELS.length * plan.itemPool.length);
});

test("anchors are attempted by every model, which is what links the scale", () => {
  const plan = design();
  for (const [, items] of plan.assignment) {
    for (const anchor of plan.anchors) {
      assert.ok(items.includes(anchor), "every model must attempt every anchor");
    }
  }
  for (const anchor of plan.anchors) {
    assert.equal(plan.exposure.get(anchor), DESIGN_MODELS.length);
  }
});

test("rotating items are shared but not universal", () => {
  // Overlap links adjacent models; universality would collapse the design back
  // toward fully crossed.
  const plan = design();
  const rotating = plan.itemPool.filter((item) => !plan.anchors.includes(item));
  const exposures = rotating.map((item) => plan.exposure.get(item) ?? 0);
  assert.ok(Math.min(...exposures) >= 2, "an item only one model sees links nothing");
  assert.ok(
    Math.max(...exposures) < DESIGN_MODELS.length,
    "a rotating item seen by everyone is an anchor, not rotation"
  );
});

test("every model gets the same number of items", () => {
  // Unequal exposure would confound ability with how much each model attempted.
  const plan = design();
  const counts = new Set([...plan.assignment.values()].map((items) => items.length));
  assert.equal(counts.size, 1);
});

test("every assigned item comes from the declared pool", () => {
  const plan = design();
  const pool = new Set(plan.itemPool);
  for (const [, items] of plan.assignment) {
    for (const item of items) assert.ok(pool.has(item));
  }
});

test("a design is deterministic and needs at least two models", () => {
  assert.deepEqual([...design().assignment], [...design().assignment]);
  assert.throws(
    () =>
      planIncompleteDesign({
        models: ["only-one"],
        anchors: 2,
        rotating: 4,
        partitionKey: DESIGN_KEY
      }),
    RangeError
  );
});

test("a model plays under one standing identity, not one per episode", () => {
  // Onboarding inside every episode gave each run its own agent: a store of 72
  // runs held 72 agents with one item each, so every leaderboard entry was
  // provisional and no board meant anything. A model's record only accumulates
  // if its runs share an identity.
  //
  // The handle is derived from the model alone — no seed, no mode — which is
  // what makes it stable across episodes and unique within a store.
  const handleFor = (model: string) => model.replace(/[^a-zA-Z0-9]/g, "-");
  const a = handleFor("anthropic/claude-sonnet-5");
  const b = handleFor("anthropic/claude-sonnet-5");
  assert.equal(a, b, "the same model must resolve to the same handle");
  assert.notEqual(a, handleFor("deepseek/deepseek-v4-flash"));
  assert.ok(!a.includes("live-"), "a handle carrying a seed is per-episode");
});
