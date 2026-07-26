/**
 * The surface an agent plays against.
 *
 * Everything the agent can see or do passes through this interface, which is
 * why it is the only place that decides what "the interface" means. The
 * synthetic driver below serves the generated topology directly as a bounded
 * graph. A browser driver against the real gym target implements the same
 * interface, so the fidelity/throughput fork stays a swappable implementation
 * detail rather than an architectural commitment (see docs/benchmark-design.md).
 *
 * Two invariants hold for every driver:
 *
 *   1. Node IDs are opaque. No selector, XPath, or DOM path is ever exposed,
 *      so an agent cannot bypass the semantic layer this benchmark measures.
 *   2. Handles go stale. Acting bumps the graph version and retires every
 *      previously issued ID, so a cached handle produces a typed staleness
 *      error instead of silently hitting the wrong target.
 */
import { hashSeed, type RunConfig } from "@taxis-bench/core";

export type BenchAction = "open" | "select" | "reveal" | "read";

export interface BenchNode {
  readonly id: string;
  readonly kind: "region" | "control" | "record" | "evidence";
  readonly name: string;
  readonly state: readonly string[];
  /** Ambient description. Deliberately allowed to mislead, as the gym does. */
  readonly meta?: string;
}

export interface BenchObservation {
  readonly graphVersion: number;
  readonly stage: number;
  readonly nodes: readonly BenchNode[];
}

export type ActOutcome =
  | {
      readonly ok: true;
      readonly graphVersion: number;
      readonly note: string;
      readonly added: readonly BenchNode[];
      readonly removedIds: readonly string[];
    }
  | {
      readonly ok: false;
      readonly code: "stale_handle" | "unknown_target" | "not_actionable";
      readonly graphVersion: number;
      readonly reason: string;
    };

export interface BenchDriver {
  observe(): BenchObservation;
  act(nodeId: string, action: BenchAction): ActOutcome;
  /** True once the outcome value is present in the observable graph. */
  evidenceVisible(): boolean;
}

interface Target {
  readonly node: BenchNode;
  readonly role: "nav-correct" | "nav-wrong" | "queue" | "needle" | "decoy" | "reveal" | "evidence";
  readonly decoyValue?: string;
}

function opaqueId(run: RunConfig, version: number, discriminator: string): string {
  return `n_${hashSeed(`${run.signature}:${version}:${discriminator}`).toString(16).padStart(8, "0")}`;
}

/**
 * Serves the generated topology as a bounded graph, with no browser involved.
 *
 * The adversarial mechanics that bear on reasoning are all preserved: the
 * control labels drift per seed, the decoys are transposition-distance
 * near-duplicates, evidence is gated behind a reveal, and every act retires
 * outstanding handles. What is intentionally absent is DOM realism — shadow
 * boundaries and wrapper depth are obstacles for a browser automation library,
 * not for an agent consuming a graph protocol.
 */
/**
 * Graph-native analogues of the run's difficulty mutations.
 *
 * The generator computes eight levers; a first version of this driver consumed
 * two, on the reasoning that the rest were DOM-realism concerns a graph
 * protocol cannot express. Measurement showed that was wrong in an expensive
 * way — with six levers inert the difficulty tiers did not discriminate at all.
 * Most of them do have honest graph analogues; they just have to be built.
 *
 * `late-evidence` becomes settling time measured in observations rather than
 * milliseconds: revealing does not immediately produce evidence, and an agent
 * that assumes its act completed finds nothing to read. Deterministic and
 * instant, so throughput is unaffected.
 */
interface Pressure {
  /** Observations required after a reveal before evidence materializes. */
  readonly settleObservations: number;
}

function pressureFor(run: RunConfig): Pressure {
  const late = run.mutations.find((mutation) => mutation.id === "late-evidence");
  return {
    settleObservations: late ? 1 + Math.floor(late.intensity / 45) : 0
  };
}

export class SyntheticDriver implements BenchDriver {
  private version = 1;
  private stage = 0;
  private registry = new Map<string, Target>();
  private revealed = false;
  private settling = 0;
  private readonly pressure: Pressure;

  constructor(private readonly run: RunConfig) {
    this.pressure = pressureFor(run);
    this.rebuild();
  }

  private rebuild(): void {
    const registry = new Map<string, Target>();
    // The uniqueness key is explicit rather than derived from the display name:
    // the generator deliberately produces near-duplicate titles, and keying on
    // them would collapse distinct decoys into one node, quietly serving less
    // decoy pressure than the run claims.
    const add = (
      key: string,
      target: Omit<Target, "node"> & { node: Omit<BenchNode, "id"> }
    ) => {
      const id = opaqueId(this.run, this.version, key);
      registry.set(id, { ...target, node: { ...target.node, id } } as Target);
    };

    if (this.stage === 0) {
      for (const [index, item] of this.run.navigation.entries()) {
        add(`nav:${index}:${item}`, {
          role: item === this.run.rootLabel ? "nav-correct" : "nav-wrong",
          node: {
            kind: "region",
            name: item,
            state: ["visible", "actionable"],
            meta: "Workspace area"
          }
        });
      }
    }

    if (this.stage === 1) {
      add("queue", {
        role: "queue",
        node: {
          kind: "control",
          name: this.run.queueLabel,
          state: ["visible", "actionable"],
          meta: "Expands the candidate set for this member"
        }
      });
    }

    if (this.stage === 2) {
      for (const record of this.run.syntheticRecords) {
        add(`record:${record.id}`, {
          role: record.isNeedle ? "needle" : "decoy",
          ...(record.decoyValue === undefined ? {} : { decoyValue: record.decoyValue }),
          node: {
            kind: "record",
            name: record.title,
            state: ["visible", "actionable"],
            meta: `${record.subtitle} · ${record.meta}`
          }
        });
      }
    }

    if (this.stage === 3) {
      add("reveal", {
        role: "reveal",
        node: {
          kind: "control",
          name: this.run.revealLabel,
          state: ["visible", "actionable"],
          meta: "Requests the authoritative record from the carrier"
        }
      });
    }

    if (this.stage === 4 && this.revealed && this.settling <= 0) {
      add("evidence", {
        role: "evidence",
        node: {
          kind: "evidence",
          name: this.run.mission.needleLabel,
          state: ["visible", "readable"],
          meta: this.run.needle.proof
        }
      });
    }

    this.registry = registry;
  }

  observe(): BenchObservation {
    // Evidence settles over observations, not wall-clock: an agent that acts and
    // assumes the result is present finds an empty stage and has to look again.
    if (this.settling > 0) {
      this.settling -= 1;
      if (this.settling === 0) this.rebuild();
    }
    return {
      graphVersion: this.version,
      stage: this.stage,
      nodes: [...this.registry.values()].map((target) => target.node)
    };
  }

  evidenceVisible(): boolean {
    return this.stage === 4 && this.revealed && this.settling <= 0;
  }

  act(nodeId: string, action: BenchAction): ActOutcome {
    const target = this.registry.get(nodeId);
    if (!target) {
      // Every act retires outstanding handles, so an unrecognized ID is
      // overwhelmingly a cached one from an earlier version.
      return {
        ok: false,
        code: this.version > 1 ? "stale_handle" : "unknown_target",
        graphVersion: this.version,
        reason:
          this.version > 1
            ? `Handle ${nodeId} belongs to a retired graph version. Observe again before acting.`
            : `No node ${nodeId} exists in graph version ${this.version}.`
      };
    }
    if (action === "read" && target.role !== "evidence") {
      return {
        ok: false,
        code: "not_actionable",
        graphVersion: this.version,
        reason: `Node ${nodeId} is not readable evidence.`
      };
    }

    const before = [...this.registry.keys()];
    this.version += 1;
    let note: string;

    switch (target.role) {
      case "nav-correct":
        this.stage = 1;
        note = "Entered the relevant neighborhood. Graph topology changed.";
        break;
      case "nav-wrong":
        this.stage = 0;
        note = `${target.node.name} is a plausible branch, but it does not satisfy this mission.`;
        break;
      case "queue":
        this.stage = 2;
        note = `${this.run.syntheticRecords.length} candidate records materialized.`;
        break;
      case "needle":
        this.stage = 3;
        note = "Candidate retained. Evidence is still behind one bridge.";
        break;
      case "decoy":
        this.stage = 2;
        note = "Near-match detected. That value belongs to a decoy record.";
        break;
      case "reveal":
        this.stage = 4;
        this.revealed = true;
        this.settling = this.pressure.settleObservations;
        note =
          this.settling > 0
            ? "Request accepted. The carrier has not returned the record yet."
            : "Authoritative evidence returned.";
        break;
      case "evidence":
        note = `${this.run.mission.needleLabel}: ${this.run.needle.value}`;
        break;
    }

    this.rebuild();
    const added = [...this.registry.values()].map((entry) => entry.node);
    return {
      ok: true,
      graphVersion: this.version,
      note,
      added,
      removedIds: before
    };
  }

  /** Role lookup for the session's scoring, never exposed to the agent. */
  roleOf(nodeId: string): Target["role"] | undefined {
    return this.registry.get(nodeId)?.role;
  }
}
