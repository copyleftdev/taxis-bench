/**
 * Runs a population against a grid of run configurations and fits IRT to the
 * result.
 *
 * The responses are read back out of the trace store rather than collected in
 * memory as the runs happen. That is deliberate: it exercises the claim that
 * the store is the analysis layer, and it means the fit sees exactly what a
 * third party auditing the traces would see.
 */
import type { Difficulty, MissionId } from "@taxis-bench/core";
import {
  createPartitionPolicy,
  SqliteTraceStore,
  type RunOutcome
} from "@taxis-bench/store";
import { BenchHarness } from "@taxis-bench/mcp";
import { defaultPopulation, playRun, type AgentProfile } from "./agents.js";
import { fitIrt, spearman, type IrtFit, type Response } from "./irt.js";

export interface StudyOptions {
  readonly population?: readonly AgentProfile[];
  readonly missions?: readonly MissionId[];
  readonly difficulties?: readonly Difficulty[];
  readonly seedsPerCell?: number;
  readonly partitionKey?: string;
  readonly storePath?: string;
}

export interface StudyResult {
  readonly fit: IrtFit;
  readonly outcomes: readonly RunOutcome[];
  /** Rank correlation between fitted ability and the population's ground truth. */
  readonly abilityRecovery: number;
  readonly population: readonly AgentProfile[];
  readonly handleByAgentId: ReadonlyMap<string, string>;
}

/** An IRT "item" is one run configuration, which every agent faces alike. */
export function itemIdOf(outcome: {
  mission: string;
  difficulty: string;
  seed: string;
}): string {
  return `${outcome.mission}/${outcome.difficulty}/${outcome.seed}`;
}

export function runStudy(options: StudyOptions = {}): StudyResult {
  const population = options.population ?? defaultPopulation();
  const missions: readonly MissionId[] = options.missions ?? [
    "coverage-termination",
    "claim-denial",
    "prior-authorization",
    "secondary-payer"
  ];
  const difficulties: readonly Difficulty[] = options.difficulties ?? [
    "measured",
    "hostile",
    "merciless"
  ];
  const seedsPerCell = options.seedsPerCell ?? 5;

  const store = new SqliteTraceStore(
    options.storePath ?? ":memory:",
    () => Date.now(),
    createPartitionPolicy(options.partitionKey ?? "study-partition-key-0123456789")
  );
  const harness = new BenchHarness(store);

  const handleByAgentId = new Map<string, string>();
  const identities = population.map((profile) => {
    const credential = harness.onboard({
      handle: profile.handle,
      owner: "taxis-bench-study",
      provenance: "owner-provisioned",
      model: `scripted-${profile.ability}`
    });
    const identity = harness.connect(credential.identity.agentId, credential.token);
    handleByAgentId.set(identity.agentId, profile.handle);
    return { profile, identity };
  });

  // Every agent faces the identical grid, so items are directly comparable.
  const seeds = Array.from({ length: seedsPerCell }, (_, index) => `study-${index}`);
  for (const { profile, identity } of identities) {
    for (const mission of missions) {
      for (const difficulty of difficulties) {
        for (const seed of seeds) {
          playRun({ harness, identity, profile, seed, mission, difficulty });
        }
      }
    }
  }

  const outcomes = store.runOutcomes();
  const responses: Response[] = outcomes.map((outcome) => ({
    agentId: outcome.agentId,
    itemId: itemIdOf(outcome),
    correct: outcome.solved
  }));

  const fit = fitIrt(responses);

  // Ground truth the fit never saw. If the recovered ordering does not match,
  // the fit is not measuring ability.
  const truthByHandle = new Map(population.map((p) => [p.handle, p.ability]));
  const paired = fit.abilities
    .map((estimate) => ({
      fitted: estimate.ability,
      truth: truthByHandle.get(handleByAgentId.get(estimate.agentId) ?? "") ?? 0
    }))
    .filter((row) => row.truth > 0);
  const abilityRecovery = spearman(
    paired.map((row) => row.fitted),
    paired.map((row) => row.truth)
  );

  store.close();
  return { fit, outcomes, abilityRecovery, population, handleByAgentId };
}
