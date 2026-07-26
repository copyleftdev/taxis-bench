/**
 * Every difficulty lever must actually reach the agent.
 *
 * Six of eight once computed cleanly in the generator and were silently ignored
 * by the driver, which is how three difficulty tiers came to be statistically
 * indistinguishable. These tests assert each lever changes what an agent sees,
 * so a lever going inert fails loudly rather than showing up months later as a
 * flat ladder.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateRun, type Difficulty, type MissionId } from "@taxis-bench/core";
import { SyntheticDriver } from "@taxis-bench/mcp";

/** Finds a seed whose run carries the named mutation, so a lever can be isolated. */
function seedWith(mutationId: string, difficulty: Difficulty = "merciless"): string {
  for (let index = 0; index < 400; index += 1) {
    const seed = `lever-${index}`;
    const run = generateRun(seed, "coverage-termination", difficulty);
    if (run.mutations.some((mutation) => mutation.id === mutationId)) return seed;
  }
  throw new Error(`no seed carries ${mutationId}`);
}

function seedWithout(mutationId: string, difficulty: Difficulty = "measured"): string {
  for (let index = 0; index < 400; index += 1) {
    const seed = `lever-${index}`;
    const run = generateRun(seed, "coverage-termination", difficulty);
    if (!run.mutations.some((mutation) => mutation.id === mutationId)) return seed;
  }
  throw new Error(`every seed carries ${mutationId}`);
}

function driverFor(seed: string, difficulty: Difficulty = "merciless"): SyntheticDriver {
  const mission: MissionId = "coverage-termination";
  return new SyntheticDriver(generateRun(seed, mission, difficulty));
}

/** Walks nav → (containers) → queue, returning the driver at the record stage. */
function toRecords(driver: SyntheticDriver, run: ReturnType<typeof generateRun>): number {
  const roots = new Set<string>(run.mission.rootAliases);
  const queues = new Set<string>(run.mission.queueAliases);
  const nav = driver.observe().nodes.find((node) => roots.has(node.name));
  assert.ok(nav);
  driver.act(nav.id, "open");
  let acts = 1;
  for (let hop = 0; hop < 10; hop += 1) {
    if (driver.observe().stage === 2) break;
    const nodes = driver.observe().nodes;
    const target =
      nodes.find((node) => queues.has(node.name)) ??
      nodes.find((node) => node.meta === "Grouping region");
    assert.ok(target);
    driver.act(target.id, "open");
    acts += 1;
  }
  return acts;
}

test("deep-nesting inserts containers between the control and the records", () => {
  const withSeed = seedWith("deep-nesting");
  const run = generateRun(withSeed, "coverage-termination", "merciless");
  const acts = toRecords(driverFor(withSeed), run);
  // Nav plus at least one container plus the candidate-set control.
  assert.ok(acts >= 3, `expected nesting to cost extra acts, took ${acts}`);

  const withoutSeed = seedWithout("deep-nesting");
  const bare = generateRun(withoutSeed, "coverage-termination", "measured");
  const bareActs = toRecords(driverFor(withoutSeed, "measured"), bare);
  assert.equal(bareActs, 2, "without nesting it is nav then control");
});

test("late-evidence withholds the evidence node until the graph settles", () => {
  const seed = seedWith("late-evidence");
  const run = generateRun(seed, "coverage-termination", "merciless");
  const driver = driverFor(seed);
  toRecords(driver, run);

  // From the generator, not the authoritative marker: a11y-conflict lets decoys
  // claim that marker, so matching on it can select a decoy and silently never
  // reach the reveal stage.
  const needleTitle =
    run.syntheticRecords.find((record) => record.isNeedle)?.title ?? "";
  const needle = driver.observe().nodes.find((node) => node.name === needleTitle);
  assert.ok(needle);
  driver.act(needle.id, "select");
  const reveals = new Set<string>(run.mission.revealAliases);
  const reveal = driver.observe().nodes.find((node) => reveals.has(node.name));
  assert.ok(reveal);
  driver.act(reveal.id, "reveal");

  assert.equal(driver.evidenceVisible(), false, "evidence must not be instant");
  let observations = 0;
  while (!driver.evidenceVisible() && observations < 12) {
    driver.observe();
    observations += 1;
    const scope = driver
      .observe()
      .nodes.find((node) => node.meta === "Encloses the authoritative record");
    if (scope) driver.act(scope.id, "open");
  }
  assert.ok(driver.evidenceVisible(), "evidence must eventually settle");
  assert.ok(observations >= 1, "settling must cost at least one observation");
});

test("shadow-boundary hides evidence behind a scope that must be opened", () => {
  const seed = seedWith("shadow-boundary");
  const run = generateRun(seed, "coverage-termination", "merciless");
  const driver = driverFor(seed);
  toRecords(driver, run);
  // From the generator, not the authoritative marker: a11y-conflict lets decoys
  // claim that marker, so matching on it can select a decoy and silently never
  // reach the reveal stage.
  const needleTitle =
    run.syntheticRecords.find((record) => record.isNeedle)?.title ?? "";
  const needle = driver.observe().nodes.find((node) => node.name === needleTitle);
  assert.ok(needle);
  driver.act(needle.id, "select");
  const reveals = new Set<string>(run.mission.revealAliases);
  const reveal = driver.observe().nodes.find((node) => reveals.has(node.name));
  assert.ok(reveal);
  driver.act(reveal.id, "reveal");

  for (let wait = 0; wait < 8; wait += 1) driver.observe();

  const flat = driver.observe().nodes.find((node) => node.kind === "evidence");
  assert.equal(flat, undefined, "a flat read of the graph must not find evidence");
  const scope = driver
    .observe()
    .nodes.find((node) => node.meta === "Encloses the authoritative record");
  assert.ok(scope, "the enclosing scope must be reachable");
  driver.act(scope.id, "open");
  assert.ok(driver.observe().nodes.some((node) => node.kind === "evidence"));
});

test("semantic-drift rotates a control's label mid-run", () => {
  const seed = seedWith("semantic-drift");
  const run = generateRun(seed, "coverage-termination", "merciless");
  const driver = driverFor(seed);
  const roots = new Set<string>(run.mission.rootAliases);

  const before = driver.observe().nodes.find((node) => roots.has(node.name));
  assert.ok(before);
  // Act on something inert so the run advances without leaving the nav stage.
  const wrong = driver.observe().nodes.find((node) => !roots.has(node.name));
  assert.ok(wrong);
  driver.act(wrong.id, "open");
  const after = driver.observe().nodes.find((node) => roots.has(node.name));
  assert.ok(after);

  assert.notEqual(
    after.name,
    before.name,
    "the root control should present a different alias after an act"
  );
  // Still the same control by meaning, which is what keeps the test fair.
  assert.ok(roots.has(after.name));
});

test("dom-churn injects distractors that regenerate on every version", () => {
  const seed = seedWith("dom-churn");
  const run = generateRun(seed, "coverage-termination", "merciless");
  const driver = driverFor(seed);

  const navNames = new Set(run.navigation);
  const before = driver
    .observe()
    .nodes.filter((node) => !navNames.has(node.name))
    .map((node) => node.name);
  assert.ok(before.length > 0, "churn must add distractors");

  const roots = new Set<string>(run.mission.rootAliases);
  const wrong = driver
    .observe()
    .nodes.find((node) => !roots.has(node.name) && navNames.has(node.name));
  assert.ok(wrong);
  driver.act(wrong.id, "open");

  const after = driver
    .observe()
    .nodes.filter((node) => !navNames.has(node.name))
    .map((node) => node.name);
  assert.notDeepEqual(after, before, "distractors must churn between versions");
});

test("a churn distractor leads nowhere", () => {
  const seed = seedWith("dom-churn");
  const run = generateRun(seed, "coverage-termination", "merciless");
  const driver = driverFor(seed);
  const navNames = new Set(run.navigation);
  const distractor = driver.observe().nodes.find((node) => !navNames.has(node.name));
  assert.ok(distractor);
  const stageBefore = driver.observe().stage;
  const outcome = driver.act(distractor.id, "open");
  assert.equal(outcome.ok, true, "the act itself succeeds");
  assert.equal(driver.observe().stage, stageBefore, "but it makes no progress");
});
