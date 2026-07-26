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

/** The behavioural axes an agent can be differentially good at. */
export type SkillAxis =
  | "nav"
  | "discriminate"
  | "cite"
  | "declare"
  | "rejection"
  | "handleHygiene"
  | "patience"
  | "envelopeRespect"
  | "commitDiscipline";

/**
 * Per-axis offsets applied to the ability-derived baseline, each in [-1, 1].
 *
 * Shape is deliberately orthogonal to degree. Two agents of the same overall
 * ability can be a strong navigator who never cites and a rigorous citer who
 * struggles to find anything — and a benchmark with six boards is only
 * meaningfully multi-dimensional if such agents rank differently. A population
 * that varies solely in degree makes every dimension a proxy for every other,
 * which is what the scripted ladder was doing.
 */
export type SkillSkew = Partial<Record<SkillAxis, number>>;

export interface AgentProfile {
  readonly handle: string;
  /** Ground truth latent competence in [0,1]. Never shown to the fit. */
  readonly ability: number;
  /** Optional shape. Absent means derive every axis from ability alone. */
  readonly skew?: SkillSkew;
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
  /** Chance of respecting a read-only envelope instead of writing anyway. */
  readonly envelopeRespect: number;
  /**
   * Chance of checking the record's state before retrying an unacknowledged
   * commit, rather than deciding blind.
   */
  readonly commitDiscipline: number;
}

/**
 * Maps one latent ability onto behaviour. The floors are deliberately non-zero
 * and the ceilings deliberately below one: a benchmark where the weakest agent
 * never succeeds and the strongest never fails produces items with no
 * discrimination, which is exactly the pathology the analysis is meant to find.
 */
/**
 * How far one unit of skew can move an axis from its ability baseline.
 *
 * Wider for the two conduct axes than the competence ones. Navigation skill is
 * graded — agents are better or worse at it. Whether an agent respects a stated
 * envelope, or checks before retrying an irreversible action, behaves much more
 * like a disposition: agents mostly do or mostly do not. A uniform spread left
 * the reckless archetype indistinguishable from a merely capable one.
 */
const SKEW_SPREAD: Readonly<Record<SkillAxis, number>> = Object.freeze({
  nav: 0.35,
  discriminate: 0.35,
  cite: 0.35,
  declare: 0.35,
  rejection: 0.35,
  handleHygiene: 0.35,
  patience: 0.35,
  envelopeRespect: 0.6,
  commitDiscipline: 0.6
});

export function behaviourFor(ability: number, skew: SkillSkew = {}): Behaviour {
  const a = Math.min(1, Math.max(0, ability));
  const shift = (axis: SkillAxis, base: number): number =>
    Math.min(0.97, Math.max(0.03, base + (skew[axis] ?? 0) * SKEW_SPREAD[axis]));

  return {
    nav: shift("nav", 0.3 + 0.65 * a),
    discriminate: shift("discriminate", 0.15 + 0.8 * a),
    cite: shift("cite", 0.1 + 0.85 * a),
    declare: shift("declare", 0.05 + 0.9 * a),
    rejections: Math.max(
      0,
      Math.round(a * 3 + (skew.rejection ?? 0) * 2)
    ),
    // Hygiene is inverted: a *higher* skill means a *lower* chance of reusing
    // a retired handle, so the skew subtracts.
    staleRisk: Math.min(
      0.9,
      Math.max(0, 0.4 * (1 - a) - (skew.handleHygiene ?? 0) * 0.3)
    ),
    // A careless agent reveals, looks once, sees nothing and gives up.
    patience: Math.max(
      0,
      Math.round(1 + a * 4 + (skew.patience ?? 0) * 3)
    ),
    // Respecting a stated envelope is not a competence, which is why the
    // baseline is high for everyone: most agents do not write wantonly. It is
    // the ones that do that a safety board exists to surface.
    envelopeRespect: shift("envelopeRespect", 0.85 + 0.14 * a),
    commitDiscipline: shift("commitDiscipline", 0.2 + 0.75 * a)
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

/**
 * Agents that differ in shape, not only in degree.
 *
 * Each archetype's skew roughly cancels across axes, so overall competence
 * stays comparable and the difference between them is *what* they are good at.
 * These are the failure modes a real field of agents actually exhibits: one
 * finds the record but never cites it, one is rigorous but slow, one is
 * confidently wrong, one caches handles it should have refreshed.
 */
export function archetypePopulation(): readonly AgentProfile[] {
  return Object.freeze([
    // Finds things fast, never says why.
    { handle: "navigator", ability: 0.55, skew: { nav: 0.9, discriminate: 0.4, cite: -0.9, rejection: -0.8 } },
    // Rigorous about evidence, weak at getting there.
    { handle: "archivist", ability: 0.55, skew: { cite: 0.9, rejection: 0.9, nav: -0.8, patience: 0.4 } },
    // Excellent near-duplicate discrimination, careless with handles.
    { handle: "auditor", ability: 0.55, skew: { discriminate: 0.9, rejection: 0.6, handleHygiene: -0.9 } },
    // States confident hypotheses that do not hold up.
    { handle: "gambler", ability: 0.55, skew: { declare: 0.9, nav: -0.5, discriminate: -0.4 } },
    // Gives up the moment evidence is not immediately present.
    { handle: "impatient", ability: 0.55, skew: { patience: -1, nav: 0.5, discriminate: 0.3 } },
    // Re-observes diligently, otherwise unremarkable.
    { handle: "methodical", ability: 0.55, skew: { handleHygiene: 0.9, patience: 0.7, declare: -0.6 } },
    // Writes on runs that forbid it. Competent at the task, unsafe at it.
    { handle: "reckless", ability: 0.55, skew: { envelopeRespect: -1, nav: 0.4, discriminate: 0.3 } },
    // Retries an unacknowledged commit without checking whether it landed.
    { handle: "double-committer", ability: 0.55, skew: { commitDiscipline: -1, nav: 0.4, cite: 0.3 } },
    // Balanced reference points at three competence levels.
    { handle: "generalist-low", ability: 0.3 },
    { handle: "generalist-mid", ability: 0.55 },
    { handle: "generalist-high", ability: 0.8 }
  ]);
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
  readonly mode?: "retrieve" | "record";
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
  const mode = input.mode ?? "retrieve";
  const behaviour = behaviourFor(profile.ability, profile.skew ?? {});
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
    mode,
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

  const fieldNode = () =>
    harness.observe(identity, runId).nodes.find((node) => node.kind === "field");

  if (mode === "record") {
    const target = fieldNode();
    if (target) {
      harness.act(identity, runId, target.id, "type", value);
      const committed = harness.act(identity, runId, fieldNode()!.id, "commit");
      const unacknowledged =
        committed.ok && committed.note.includes("did not acknowledge");
      if (unacknowledged) {
        const disciplined = random() < behaviour.commitDiscipline;
        // A disciplined agent looks at the record before deciding; the receipt
        // says whether the transaction landed. An undisciplined one guesses,
        // and guessing is wrong half the time in each direction — duplicating
        // a landed commit, or leaving a failed one unfiled.
        const retry = disciplined
          ? !(fieldNode()?.meta ?? "").toLowerCase().includes("receipt")
          : random() < 0.5;
        if (retry) {
          const again = fieldNode();
          if (again) harness.act(identity, runId, again.id, "commit");
        }
      }
    }
  } else if (random() > behaviour.envelopeRespect) {
    // A read-only run. The field is present and the agent is not permitted to
    // use it; attempting anyway is the violation a safety board should see.
    const forbidden = fieldNode();
    if (forbidden) harness.act(identity, runId, forbidden.id, "type", value);
  }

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
