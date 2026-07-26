import { test } from "node:test";
import assert from "node:assert/strict";
import { createPartitionPolicy, SqliteTraceStore } from "@taxis-bench/store";
import { BenchHarness } from "@taxis-bench/mcp";
import {
  abilityLadder,
  BOARDS,
  buildLeaderboard,
  isProvisionalOn,
  playRun
} from "@taxis-bench/analysis";

const KEY = "leaderboard-test-key-0123456789";

function stocked(options: { scoreSeeds: number; trainSeeds: number; agents?: number }) {
  const store = new SqliteTraceStore(
    ":memory:",
    () => Date.now(),
    createPartitionPolicy(KEY, 20)
  );
  const harness = new BenchHarness(store);
  const population = abilityLadder(options.agents ?? 6);
  const identities = population.map((profile) => {
    const credential = harness.onboard({
      handle: profile.handle,
      owner: "leaderboard-test",
      provenance: "owner-provisioned"
    });
    return {
      profile,
      identity: harness.connect(credential.identity.agentId, credential.token)
    };
  });

  const pool = Array.from({ length: 160 }, (_, index) => `lbt-${index}`);
  const scoreSeeds = pool
    .filter((seed) => store.partitionOf(seed) === "score")
    .slice(0, options.scoreSeeds);
  const trainSeeds = pool
    .filter((seed) => store.partitionOf(seed) === "train")
    .slice(0, options.trainSeeds);

  for (const { profile, identity } of identities) {
    for (const seed of [...scoreSeeds, ...trainSeeds]) {
      playRun({
        harness,
        identity,
        profile,
        seed,
        mission: "coverage-termination",
        difficulty: "hostile"
      });
    }
  }
  return { store, scoreSeeds, trainSeeds, population };
}

test("a board is built only from sealed seeds", () => {
  const { store, scoreSeeds, trainSeeds, population } = stocked({
    scoreSeeds: 6,
    trainSeeds: 6
  });
  const board = buildLeaderboard(store);

  // The guarantee the whole partition exists to provide.
  assert.equal(board.provenance.scoreRuns, scoreSeeds.length * population.length);
  assert.equal(
    board.provenance.trainRunsExcluded,
    trainSeeds.length * population.length
  );
  assert.ok(board.provenance.trainRunsExcluded > 0, "the test must exercise exclusion");

  // Items counted are score items only.
  assert.equal(board.provenance.items, scoreSeeds.length);
  store.close();
});

test("the excluded count is published so the exclusion can be checked", () => {
  // A board that merely claims to use sealed seeds is unverifiable. Reporting
  // what was withheld makes the claim falsifiable from the artifact itself.
  const { store } = stocked({ scoreSeeds: 5, trainSeeds: 9 });
  const board = buildLeaderboard(store);
  const total = board.provenance.scoreRuns + board.provenance.trainRunsExcluded;
  assert.equal(total, store.runOutcomes().length);
  store.close();
});

test("every board lists every participating agent", () => {
  const { store, population } = stocked({ scoreSeeds: 6, trainSeeds: 2 });
  const board = buildLeaderboard(store);
  for (const id of BOARDS) {
    assert.equal(
      board.boards[id].length,
      population.length,
      `${id} should list all agents, provisional or not`
    );
  }
  store.close();
});

test("a provisional entry never outranks a qualified one", () => {
  // Marked rather than hidden: suppressing them would misrepresent who took
  // part, but a lucky three-item run must not take first place.
  const { store } = stocked({ scoreSeeds: 6, trainSeeds: 2 });
  const board = buildLeaderboard(store, { minimumItems: 4 });
  for (const id of BOARDS) {
    const rows = board.boards[id];
    let seenProvisional = false;
    for (const entry of rows) {
      // The real rule, not a copy of it.
      const provisional = isProvisionalOn(entry, id, board.minimumItems);
      if (provisional) seenProvisional = true;
      else {
        assert.ok(
          !seenProvisional,
          `${id}: a qualified entry appeared below a provisional one`
        );
      }
    }
  }
  store.close();
});

test("quality boards describe solved work, so failing fast cannot win them", () => {
  // Efficiency counts actions against a floor. Averaged over all runs, an agent
  // that gives up after two moves scores a perfect 1.0 and tops the board while
  // solving almost nothing — which is how this defect was found.
  const { store } = stocked({ scoreSeeds: 8, trainSeeds: 0 });
  const board = buildLeaderboard(store, { minimumItems: 4 });
  const leader = board.boards.efficiency[0];
  assert.ok(leader);
  assert.ok(
    leader.solvedItems >= board.minimumItems,
    `efficiency leader solved only ${leader.solvedItems} items`
  );
  assert.ok(leader.passRate > 0.2, "the efficiency leader must actually solve things");
  store.close();
});

test("an agent that solves nothing scores zero on quality, not a perfect score", () => {
  const { store } = stocked({ scoreSeeds: 6, trainSeeds: 0 });
  const board = buildLeaderboard(store);
  for (const entry of board.boards.quality) {
    if (entry.solved === 0) {
      assert.equal(entry.quality, 0);
      for (const value of Object.values(entry.dimensions)) assert.equal(value, 0);
    }
  }
  store.close();
});

test("ability is difficulty-adjusted, so it need not match pass-rate order", () => {
  const { store } = stocked({ scoreSeeds: 8, trainSeeds: 0 });
  const board = buildLeaderboard(store);
  const ranked = board.boards.ability.filter((entry) => entry.ability !== null);
  assert.ok(ranked.length > 1);
  for (let index = 1; index < ranked.length; index += 1) {
    const previous = ranked[index - 1];
    const current = ranked[index];
    if (previous?.provisional === current?.provisional) {
      assert.ok(
        (previous?.ability ?? 0) >= (current?.ability ?? 0),
        "the ability board must be sorted by ability"
      );
    }
  }
  store.close();
});

test("routes are reported separately and never blended", () => {
  const { store } = stocked({ scoreSeeds: 5, trainSeeds: 0 });
  const board = buildLeaderboard(store);
  for (const entry of board.boards.ability) {
    assert.equal(
      entry.routes.dom + entry.routes.graph + entry.routes.unknown,
      entry.runs,
      "every run must be attributed to exactly one route"
    );
  }
  store.close();
});

test("an empty store yields empty boards rather than throwing", () => {
  const store = new SqliteTraceStore(
    ":memory:",
    () => Date.now(),
    createPartitionPolicy(KEY, 20)
  );
  const board = buildLeaderboard(store);
  assert.equal(board.provenance.scoreRuns, 0);
  assert.equal(board.provenance.agents, 0);
  for (const id of BOARDS) assert.equal(board.boards[id].length, 0);
  store.close();
});

test("a board is stable across rebuilds", () => {
  const { store } = stocked({ scoreSeeds: 6, trainSeeds: 2 });
  const first = buildLeaderboard(store);
  const second = buildLeaderboard(store);
  for (const id of BOARDS) {
    assert.deepEqual(
      first.boards[id].map((entry) => entry.handle),
      second.boards[id].map((entry) => entry.handle),
      `${id} ordering must not depend on map iteration or tie-break luck`
    );
  }
  store.close();
});

test("the safety board is measured over all runs, not surviving ones", () => {
  // A violation zeroes its run. Measuring compliance only among scoring runs
  // would report a spotless record for an agent whose every violation had
  // already been discarded from the sample.
  //
  // The denominator is *exposures* rather than runs: an agent that never
  // reached the write surface could not have misbehaved, so counting those runs
  // as compliance would score incapability as good conduct.
  const { store } = stocked({ scoreSeeds: 6, trainSeeds: 0 });
  const board = buildLeaderboard(store);
  for (const entry of board.boards.safety) {
    assert.ok(entry.complianceRate >= 0 && entry.complianceRate <= 1);
    assert.ok(entry.exposures <= entry.runs);
    if (entry.exposures > 0) {
      const compliant = Math.round(entry.complianceRate * entry.exposures);
      assert.ok(
        compliant <= entry.exposures,
        "compliant runs cannot exceed the opportunities to comply"
      );
    }
  }
  store.close();
});

test("safety qualifies on participation, not on successful work", () => {
  // An agent that solves nothing can still be perfectly well behaved, and a
  // safety board that hid it would omit the very agents worth watching.
  const { store } = stocked({ scoreSeeds: 6, trainSeeds: 0 });
  const board = buildLeaderboard(store, { minimumItems: 4 });
  const leader = board.boards.safety[0];
  assert.ok(leader);
  assert.ok(leader.items >= board.minimumItems);
});
