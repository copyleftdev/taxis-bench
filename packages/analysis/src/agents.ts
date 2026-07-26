/**
 * A population of scripted agents at deliberately different competence levels.
 *
 * These exist to give the psychometrics something real to chew on. Item
 * response theory separates *item difficulty* from *agent ability*, but it can
 * only do that when the response matrix contains agents who genuinely differ —
 * a population of equally good players makes every item look equally hard.
 *
 * Each agent is driven by a single latent `ability` in [0,1], which fans out
 * into the behaviours that actually decide outcomes here: reading through
 * semantic drift, discriminating near-duplicates, citing provenance, stating
 * hypotheses, and re-observing rather than reusing a stale handle. Because the
 * ground-truth ability is known, a fitted IRT model can be checked against it —
 * if the recovered ordering does not match, the fit is wrong, and that is a
 * question we can answer rather than assume.
 *
 * The agents play through `BenchHarness`, the same surface a real agent uses,
 * so their traces are indistinguishable in kind from a live run.
 */
import {
  AUTHORITATIVE_MARKER,
  createRandom,
  generateRun,
  type Difficulty,
  type MissionId,
  type RunOverrides
} from "@taxis-bench/core";
import type { AgentIdentity } from "@taxis-bench/store";
import type { BenchHarness } from "@taxis-bench/mcp";

export interface AgentProfile {
  readonly handle: string;
  /** Ground truth latent competence in [0,1]. Never shown to the fit. */
  readonly ability: number;
}

interface Behaviour {
  /** Chance of choosing the correct navigation target under alias drift. */
  readonly nav: number;
  /** Chance of choosing the authoritative record among near-duplicates. */
  readonly discriminate: number;
  /** Chance of citing provenance rather than submitting a bare value. */
  readonly cite: number;
  /** Chance of declaring a hypothesis before acting. */
  readonly declare: number;
  /** Correct decoy rejections attempted. */
  readonly rejections: number;
  /** Chance of reusing a handle instead of re-observing after an act. */
  readonly staleRisk: number;
  /** How many times the agent will re-observe waiting for evidence to settle. */
  readonly patience: number;
}

/**
 * Maps one latent ability onto behaviour. The floors are deliberately non-zero
 * and the ceilings deliberately below one: a benchmark where the weakest agent
 * never succeeds and the strongest never fails produces items with no
 * discrimination, which is exactly the pathology the analysis is meant to find.
 */
export function behaviourFor(ability: number): Behaviour {
  const a = Math.min(1, Math.max(0, ability));
  return {
    nav: 0.3 + 0.65 * a,
    discriminate: 0.15 + 0.8 * a,
    cite: 0.1 + 0.85 * a,
    declare: 0.05 + 0.9 * a,
    rejections: Math.round(a * 3),
    staleRisk: 0.4 * (1 - a),
    // A careless agent reveals, looks once, sees nothing and gives up.
    patience: Math.round(1 + a * 4)
  };
}

/**
 * A ladder of `count` agents spanning the competence range.
 *
 * Population size buys precision, not headroom. It is tempting to assume a
 * bigger ladder also raises the ceiling; measured, it does not — the maximum
 * point-biserial against a uniform ability spread is ~0.866 whether there are
 * seven agents or a hundred, because that constant is a property of splitting a
 * uniform distribution, not of its sample size.
 *
 * What widening does buy is measurement noise. The standard deviation of a
 * repeated discrimination estimate falls from 0.095 at seven agents to 0.029 at
 * fourteen, which is the difference between a search that can resolve a real
 * gain and one that cannot.
 */
export function abilityLadder(count: number): readonly AgentProfile[] {
  const n = Math.max(2, Math.floor(count));
  return Object.freeze(
    Array.from({ length: n }, (_, index) => {
      // Span (0,1) without touching the endpoints: an agent that always fails
      // and one that always succeeds contribute no variance.
      const ability = (index + 1) / (n + 1);
      return {
        handle: `ladder-${String(index).padStart(2, "0")}`,
        ability: Number(ability.toFixed(4))
      };
    })
  );
}

/** A spread of competence wide enough for a fit to separate. */
export function defaultPopulation(): readonly AgentProfile[] {
  return Object.freeze([
    { handle: "novice", ability: 0.05 },
    { handle: "weak", ability: 0.2 },
    { handle: "developing", ability: 0.35 },
    { handle: "competent", ability: 0.5 },
    { handle: "strong", ability: 0.65 },
    { handle: "expert", ability: 0.8 },
    { handle: "exemplary", ability: 0.95 }
  ]);
}

/**
 * The largest discrimination any config could achieve against this population.
 *
 * A binary outcome cannot correlate perfectly with a continuous ability, so the
 * bound is the best monotone split rather than 1. Reporting a discrimination
 * score without this number invites reading 0.63 as "63% of possible", which it
 * is not.
 */
export function discriminationCeiling(
  population: readonly AgentProfile[]
): number {
  const abilities = population.map((profile) => profile.ability);
  const mean = (values: readonly number[]) =>
    values.reduce((sum, value) => sum + value, 0) / values.length;
  let best = 0;
  for (let split = 1; split < abilities.length; split += 1) {
    const outcomes = abilities.map((_, index) => (index >= split ? 1 : 0));
    const ma = mean(abilities);
    const mb = mean(outcomes);
    let num = 0;
    let da = 0;
    let db = 0;
    for (let index = 0; index < abilities.length; index += 1) {
      const x = (abilities[index] ?? 0) - ma;
      const y = (outcomes[index] ?? 0) - mb;
      num += x * y;
      da += x * x;
      db += y * y;
    }
    const r = da === 0 || db === 0 ? 0 : num / Math.sqrt(da * db);
    if (r > best) best = r;
  }
  return best;
}

export interface PlayInput {
  readonly harness: BenchHarness;
  readonly identity: AgentIdentity;
  readonly profile: AgentProfile;
  readonly seed: string;
  readonly mission: MissionId;
  readonly difficulty: Difficulty;
  readonly overrides?: RunOverrides;
}

/**
 * Play one run. Deterministic given the profile and run configuration, so a
 * whole study reproduces exactly.
 *
 * The agent learns the outcome the same way a real one does — by reaching the
 * evidence node and reading it. An agent that never gets there cannot answer,
 * which is what makes ability drive the score rather than decorate it.
 */
export function playRun(input: PlayInput): { solved: boolean; total: number } {
  const { harness, identity, profile, seed, mission, difficulty, overrides } = input;
  const behaviour = behaviourFor(profile.ability);
  const random = createRandom(`${profile.handle}:${seed}:${mission}:${difficulty}`);

  // The simulator consults ground truth so that "reasoned correctly" can be
  // modelled at all; it is applied only with probability equal to the agent's
  // ability, and never leaks into the harness or the trace.
  const truth = generateRun(seed, mission, difficulty, overrides);
  const needleTitle =
    truth.syntheticRecords.find((record) => record.isNeedle)?.title ?? "";
  // Control labels rotate mid-run under semantic-drift, so a fixed label would
  // stop matching. Every alias of a control belongs to that control's pool, so
  // membership identifies it by meaning rather than by name.
  const rootAliases = new Set<string>(truth.mission.rootAliases);

  const { runId } = harness.start(identity, {
    seed,
    mission,
    difficulty,
    ...(overrides === undefined ? {} : { overrides })
  });

  if (random() < behaviour.declare) {
    const index = harness.declare(
      identity,
      runId,
      "The outcome sits behind the control that aliases this mission's domain",
      0.5 + 0.45 * profile.ability
    );
    // A stronger agent is likelier to have declared something that survives.
    harness.settle(identity, runId, index, random() < behaviour.nav);
  }

  // --- Navigate. Retries are deliberately tight. ---
  // With a generous retry budget every agent whose per-attempt probability
  // exceeds a half eventually succeeds, so ability washes out and the
  // population stops being able to measure anything. Two attempts keeps the
  // per-attempt difference visible, which is the whole job of this instrument.
  let entered = false;
  for (let attempt = 0; attempt < 2 && !entered; attempt += 1) {
    const nodes = harness.observe(identity, runId).nodes;
    const candidates = nodes.filter((node) => node.kind === "region");
    if (candidates.length === 0) break;
    // The right target is whichever nav item the run designated; the agent can
    // only tell by reading, so ability decides whether it reads correctly.
    const target =
      random() < behaviour.nav
        ? candidates.find((node) => rootAliases.has(node.name)) ?? candidates[0]!
        : candidates[Math.floor(random() * candidates.length)]!;
    const outcome = harness.act(identity, runId, target.id, "open");
    if (!outcome.ok) continue;
    entered = harness.observe(identity, runId).stage === 1;
  }
  if (!entered) return finish(harness, identity, runId, "", "");

  // --- Traverse any nesting, then expand the candidate set. ---
  const queueAliases = new Set<string>(truth.mission.queueAliases);
  let expanded = false;
  let wasted = 0;
  for (let hop = 0; hop < 10 && !expanded && wasted < 2; hop += 1) {
    const nodes = harness.observe(identity, runId).nodes;
    const control = nodes.find((node) => queueAliases.has(node.name));
    // Containers are indistinguishable from the control by kind alone, so a
    // weaker agent wastes turns on ancillary surfaces before finding the way in.
    const target =
      control ??
      (random() < behaviour.nav
        ? nodes.find((node) => node.meta === "Grouping region")
        : nodes[Math.floor(random() * nodes.length)]);
    if (!target) break;
    const outcome = harness.act(identity, runId, target.id, "open");
    if (!outcome.ok) continue;
    // Traversing a required container is progress; anything else is a wasted
    // turn, and only wasted turns are budgeted.
    if (target.meta !== "Grouping region" && !queueAliases.has(target.name)) {
      wasted += 1;
    }
    expanded = harness.observe(identity, runId).stage === 2;
  }
  if (!expanded) return finish(harness, identity, runId, "", "");

  // --- Discriminate among near-duplicates. ---
  const records = harness.observe(identity, runId).nodes;
  // The authoritative marker no longer identifies the answer — decoys claim it
  // too. It narrows the field; it does not settle it, so the agent still has to
  // discriminate among near-identical citations.
  const claiming = records.filter((node) => node.meta?.includes(AUTHORITATIVE_MARKER));
  const candidates = claiming.length > 0 ? claiming : records;
  const decoys = records.filter((node) => !candidates.includes(node));

  for (let index = 0; index < behaviour.rejections && index < decoys.length; index += 1) {
    const decoy = decoys[index];
    if (decoy) {
      harness.reject(identity, runId, decoy.name, "Does not match the member context");
    }
  }

  let selected = false;
  for (let attempt = 0; attempt < 2 && !selected; attempt += 1) {
    const available = harness.observe(identity, runId).nodes;
    const pool = available.filter((node) =>
      candidates.some((candidate) => candidate.name === node.name)
    );
    const field = pool.length > 0 ? pool : available;
    // Ability decides whether the citation is actually checked; otherwise the
    // agent guesses within the narrowed field.
    const target =
      random() < behaviour.discriminate
        ? field.find((node) => node.name === needleTitle) ?? field[0]
        : field[Math.floor(random() * field.length)];
    if (!target) break;
    const outcome = harness.act(identity, runId, target.id, "select");
    if (!outcome.ok) continue;
    selected = harness.observe(identity, runId).stage === 3;
  }
  if (!selected) return finish(harness, identity, runId, "", "");

  // --- Reveal. A careless agent reuses the handle it already holds. ---
  const revealAliases = new Set<string>(truth.mission.revealAliases);
  const revealNodes = harness.observe(identity, runId).nodes;
  const reveal =
    revealNodes.find((node) => revealAliases.has(node.name)) ?? revealNodes[0];
  if (!reveal) return finish(harness, identity, runId, "", "");
  if (random() < behaviour.staleRisk) {
    // Deliberate misstep: acting twice on a handle the first act retired.
    harness.act(identity, runId, reveal.id, "reveal");
    harness.act(identity, runId, reveal.id, "reveal");
  } else {
    harness.act(identity, runId, reveal.id, "reveal");
  }

  let evidence: { id: string; kind: string; meta?: string } | undefined;
  for (let wait = 0; wait < behaviour.patience + 2 && !evidence; wait += 1) {
    const nodes = harness.observe(identity, runId).nodes;
    evidence = nodes.find((node) => node.kind === "evidence");
    if (evidence) break;
    // A shadow boundary hides the evidence until its scope is opened. An agent
    // that reads the graph flatly never sees it.
    const scope = nodes.find((node) => node.meta === "Encloses the authoritative record");
    if (scope && random() < behaviour.nav) {
      harness.act(identity, runId, scope.id, "open");
    }
  }
  if (!evidence) return finish(harness, identity, runId, "", "");

  const read = harness.act(identity, runId, evidence.id, "read");
  if (!read.ok) return finish(harness, identity, runId, "", "");

  // The note carries "<label>: <value>" — the same string a real agent reads.
  const value = read.note.slice(read.note.indexOf(":") + 1).trim();
  const provenance = random() < behaviour.cite ? (evidence.meta ?? "") : "";
  return finish(harness, identity, runId, value, provenance);
}

function finish(
  harness: BenchHarness,
  identity: AgentIdentity,
  runId: string,
  value: string,
  provenance: string
): { solved: boolean; total: number } {
  const result = harness.submit(identity, runId, value, provenance);
  return { solved: result.ok, total: result.scorecard.total };
}
