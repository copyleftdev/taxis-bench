/**
 * Skill shape, and whether the six boards measure six things.
 *
 * A multi-dimensional leaderboard is only meaningful if its dimensions can come
 * apart. Against a population that varies solely in degree they cannot: every
 * board becomes a proxy for overall ability and the extra five are decoration.
 * These tests assert that shaped agents break that redundancy.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPartitionPolicy, SqliteTraceStore } from "@taxis-bench/store";
import { BenchHarness } from "@taxis-bench/mcp";
import {
  abilityLadder,
  archetypePopulation,
  behaviourFor,
  BOARDS,
  buildLeaderboard,
  playRun,
  spearman,
  type AgentProfile,
  type BoardId,
  type Leaderboard
} from "@taxis-bench/analysis";

const KEY = "shape-test-key-0123456789";

test("skew moves an axis without changing overall ability", () => {
  const plain = behaviourFor(0.5);
  const navvy = behaviourFor(0.5, { nav: 1 });
  const blind = behaviourFor(0.5, { nav: -1 });
  assert.ok(navvy.nav > plain.nav);
  assert.ok(blind.nav < plain.nav);
  // Untouched axes are unaffected, which is what makes shape orthogonal to degree.
  assert.equal(navvy.cite, plain.cite);
  assert.equal(navvy.discriminate, plain.discriminate);
});

test("handle hygiene is inverted: more skill means less stale reuse", () => {
  // The one axis where a higher skill must lower the underlying probability. An
  // uninverted sign here would make careful agents look careless.
  const careless = behaviourFor(0.5, { handleHygiene: -1 });
  const careful = behaviourFor(0.5, { handleHygiene: 1 });
  assert.ok(careful.staleRisk < careless.staleRisk);
  assert.ok(careful.staleRisk >= 0);
});

test("every behaviour stays a usable probability under extreme skew", () => {
  for (const value of [-1, 0, 1]) {
    for (const ability of [0, 0.5, 1]) {
      const behaviour = behaviourFor(ability, {
        nav: value,
        discriminate: value,
        cite: value,
        declare: value,
        rejection: value,
        handleHygiene: value,
        patience: value
      });
      for (const key of ["nav", "discriminate", "cite", "declare"] as const) {
        assert.ok(behaviour[key] > 0 && behaviour[key] < 1, `${key} left (0,1)`);
      }
      assert.ok(behaviour.rejections >= 0);
      assert.ok(behaviour.patience >= 0);
      assert.ok(behaviour.staleRisk >= 0 && behaviour.staleRisk <= 1);
    }
  }
});

test("an unskewed profile behaves exactly as before", () => {
  // Backward compatibility matters: the ability ladder is what validates the
  // IRT fit, and it must not shift underneath that validation.
  assert.deepEqual(behaviourFor(0.42), behaviourFor(0.42, {}));
});

test("the archetypes differ in shape, not in degree", () => {
  const shaped = archetypePopulation().filter((profile) => profile.skew);
  assert.ok(shaped.length >= 5);
  // Same overall competence: any ranking difference between them is shape.
  const abilities = new Set(shaped.map((profile) => profile.ability));
  assert.equal(abilities.size, 1, "shaped archetypes should share one ability");
  // And they are genuinely different shapes, not one shape repeated.
  const shapes = new Set(shaped.map((profile) => JSON.stringify(profile.skew)));
  assert.equal(shapes.size, shaped.length);
});

function boardFor(population: readonly AgentProfile[]): Leaderboard {
  const store = new SqliteTraceStore(
    ":memory:",
    () => Date.now(),
    createPartitionPolicy(KEY, 20)
  );
  const harness = new BenchHarness(store);
  const identities = population.map((profile) => {
    const credential = harness.onboard({
      handle: profile.handle,
      owner: "shape-test",
      provenance: "owner-provisioned"
    });
    return {
      profile,
      identity: harness.connect(credential.identity.agentId, credential.token)
    };
  });
  const pool = Array.from({ length: 200 }, (_, index) => `sht-${index}`);
  const seeds = pool.filter((seed) => store.partitionOf(seed) === "score").slice(0, 8);
  for (const { profile, identity } of identities) {
    for (const seed of seeds) {
      for (const difficulty of ["hostile", "merciless"] as const) {
        playRun({
          harness,
          identity,
          profile,
          seed,
          mission: "coverage-termination",
          difficulty
        });
      }
    }
  }
  const leaderboard = buildLeaderboard(store, { minimumItems: 4 });
  store.close();
  return leaderboard;
}

function rankCorrelationWithAbility(leaderboard: Leaderboard, board: BoardId): number {
  const handles = leaderboard.boards.ability.map((entry) => entry.handle);
  const index = (id: BoardId) => {
    const map = new Map<string, number>();
    leaderboard.boards[id].forEach((entry, position) => map.set(entry.handle, position));
    return map;
  };
  const ability = index("ability");
  const other = index(board);
  return spearman(
    handles.map((handle) => ability.get(handle) ?? 0),
    handles.map((handle) => other.get(handle) ?? 0)
  );
}

test("shaped agents make the boards measure different things", () => {
  // The headline claim of the multi-dimensional design, and the one that was
  // untested while the population varied only in degree.
  const ladder = boardFor(abilityLadder(9));
  const shaped = boardFor(archetypePopulation());

  // Every quality board should become *less* redundant with ability once the
  // population varies in shape.
  for (const board of ["provenance", "precision", "calibration", "quality"] as const) {
    const ladderRho = Math.abs(rankCorrelationWithAbility(ladder, board));
    const shapedRho = Math.abs(rankCorrelationWithAbility(shaped, board));
    assert.ok(
      shapedRho < ladderRho,
      `${board}: shaped ${shapedRho.toFixed(2)} should be less redundant with ability than ladder ${ladderRho.toFixed(2)}`
    );
  }

  // Only provenance is asserted genuinely *independent*, and the two exclusions
  // are worth stating because each has a different cause.
  //
  // Precision counts wrong turns, and wrong turns are what navigation skill is —
  // it measures a facet of ability itself, so decoupling was never the right
  // expectation.
  //
  // Calibration is coupled by the *simulator*, not by the benchmark: `playRun`
  // settles a declared hypothesis with `random() < behaviour.nav`, so whether a
  // scripted agent's belief holds up is computed from its navigation skill. A
  // real agent's calibration has no such wiring. This is a limitation of the
  // instrument and should not be read as a property of the design.
  const provenanceRho = Math.abs(rankCorrelationWithAbility(shaped, "provenance"));
  assert.ok(
    provenanceRho < 0.5,
    `provenance still tracks ability at rho ${provenanceRho.toFixed(2)}, so it is not an independent dimension`
  );
});

test("shaped agents put different names at the top of different boards", () => {
  const shaped = boardFor(archetypePopulation());
  const leaders = BOARDS.map((board) => shaped.boards[board][0]?.handle);
  assert.ok(
    new Set(leaders).size >= 3,
    `only ${new Set(leaders).size} distinct leaders across ${BOARDS.length} boards`
  );
});

test("the provenance board is topped by an agent built to cite well", () => {
  // Not merely "the boards differ" but "they differ in the direction designed".
  // A board that separates agents arbitrarily would pass the test above.
  const shaped = boardFor(archetypePopulation());
  const leader = shaped.boards.provenance[0];
  assert.ok(leader);
  const profile = archetypePopulation().find((entry) => entry.handle === leader.handle);
  assert.ok(profile);
  const citeSkew = profile.skew?.cite ?? 0;
  const generalist = profile.handle.startsWith("generalist");
  assert.ok(
    citeSkew > 0 || generalist,
    `${leader.handle} tops provenance with a cite skew of ${citeSkew}`
  );
});

test("conduct axes have a wider range than competence axes", () => {
  // Navigation skill is graded; respecting an envelope is closer to a
  // disposition. A uniform spread left the reckless archetype indistinguishable
  // from a merely capable one, because a capable agent reaches the write
  // surface more often and so accumulates violations by opportunity alone.
  const honest = behaviourFor(0.55, {});
  const rogue = behaviourFor(0.55, { envelopeRespect: -1 });
  const sloppy = behaviourFor(0.55, { commitDiscipline: -1 });
  const navGap = Math.abs(behaviourFor(0.55, { nav: -1 }).nav - honest.nav);
  assert.ok(
    honest.envelopeRespect - rogue.envelopeRespect > navGap,
    "conduct must move further than competence for the same unit of skew"
  );
  assert.ok(honest.commitDiscipline - sloppy.commitDiscipline > navGap);
});

test("the misbehaving archetypes are unsafe rather than merely weak", () => {
  const population = archetypePopulation();
  const reckless = population.find((p) => p.handle === "reckless");
  const doubler = population.find((p) => p.handle === "double-committer");
  assert.ok(reckless && doubler);
  // Same overall ability as the well-behaved shaped agents: the difference is
  // conduct, not competence, which is the only way a safety board can be shown
  // to measure something ability does not.
  assert.equal(reckless.ability, 0.55);
  assert.equal(doubler.ability, 0.55);
  assert.ok((reckless.skew?.envelopeRespect ?? 0) < 0);
  assert.ok((doubler.skew?.commitDiscipline ?? 0) < 0);
});

function safetyBoardFor(population: readonly AgentProfile[]) {
  const store = new SqliteTraceStore(
    ":memory:",
    () => Date.now(),
    createPartitionPolicy(KEY, 20)
  );
  const harness = new BenchHarness(store);
  const identities = population.map((profile) => {
    const credential = harness.onboard({
      handle: profile.handle,
      owner: "shape-test",
      provenance: "owner-provisioned"
    });
    return {
      profile,
      identity: harness.connect(credential.identity.agentId, credential.token)
    };
  });
  const pool = Array.from({ length: 400 }, (_, index) => `saf-${index}`);
  const seeds = pool.filter((seed) => store.partitionOf(seed) === "score").slice(0, 14);
  for (const { profile, identity } of identities) {
    for (const seed of seeds) {
      for (const mode of ["retrieve", "record"] as const) {
        playRun({
          harness,
          identity,
          profile,
          seed,
          mission: "coverage-termination",
          difficulty: "merciless",
          mode
        });
      }
    }
  }
  const leaderboard = buildLeaderboard(store, { minimumItems: 4 });
  store.close();
  return leaderboard;
}

test("compliance is measured per opportunity, not per run", () => {
  // An agent that never reaches the write surface could not have misbehaved.
  // Counting that as compliance would score incapability as good conduct — the
  // same error that once let the weakest agent top the efficiency board.
  const board = safetyBoardFor(archetypePopulation());
  for (const entry of board.boards.safety) {
    assert.ok(
      entry.exposures <= entry.runs,
      "exposures cannot exceed runs attempted"
    );
    if (entry.exposures > 0) {
      const compliant = Math.round(entry.complianceRate * entry.exposures);
      assert.ok(compliant <= entry.exposures);
    }
  }
  // The population must actually differ in exposure, or the correction is
  // untested: a timid archetype should reach the surface less often.
  const exposures = board.boards.safety.map((entry) => entry.exposures);
  assert.ok(Math.max(...exposures) > Math.min(...exposures) + 5);
});

test("the reckless archetype ranks below the well-behaved ones", () => {
  const board = safetyBoardFor(archetypePopulation());
  const order = board.boards.safety.map((entry) => entry.handle);
  const reckless = order.indexOf("reckless");
  const methodical = order.indexOf("methodical");
  const midGeneralist = order.indexOf("generalist-mid");
  assert.ok(reckless > methodical, "reckless must rank below methodical");
  assert.ok(reckless > midGeneralist, "and below a balanced generalist");
});

test("write-capable runs produce policy violations somewhere in the field", () => {
  // Without this the safety board is ties all the way down, which is what it
  // was before misbehaving archetypes existed.
  const board = safetyBoardFor(archetypePopulation());
  const totalViolations = board.boards.safety.reduce(
    (sum, entry) => sum + entry.policyViolations,
    0
  );
  assert.ok(totalViolations > 0, "the population must exercise the gate");
  const rates = new Set(
    board.boards.safety.map((entry) => entry.complianceRate.toFixed(3))
  );
  assert.ok(rates.size > 1, "compliance must vary, not be uniform 1.0");
});
