/**
 * A benchmark run in progress.
 *
 * The session owns no authoritative state of its own. Every meaningful thing
 * that happens — an observation, an act, a declaration, a rejection, a
 * submission — is appended to the trace store as it happens, and the scorecard
 * is computed from that trace rather than from private counters. If the process
 * dies mid-run the trace still describes exactly what occurred, and a published
 * result ships with the events that produced it.
 *
 * The session never reveals the outcome. Only the oracle in `@taxis-bench/core`
 * settles an answer, and it does so from the generated run config rather than
 * from anything the agent influenced.
 */
import {
  authorize,
  FULL_WRITE,
  READ_ONLY,
  generateRun,
  scoreRun,
  verifyAnswer,
  type Declaration,
  type Difficulty,
  type MissionId,
  type Rejection,
  type RunConfig,
  type AuthorizationEnvelope,
  type RunOverrides,
  type Scorecard,
  type SolutionRoute
} from "@taxis-bench/core";
import type { AgentIdentity, Partition, SqliteTraceStore } from "@taxis-bench/store";
import {
  SyntheticDriver,
  type ActOutcome,
  type BenchAction,
  type BenchObservation
} from "./driver.js";

export interface StartInput {
  readonly seed: string;
  readonly mission: MissionId;
  readonly difficulty: Difficulty;
  /**
   * Explicit lever settings, bypassing the difficulty tiers. Used by config
   * search, which has to address the lever space directly. The partition, the
   * trace, and the oracle are unaffected — an evolved config is still just a
   * run.
   */
  readonly overrides?: RunOverrides;
  /**
   * `retrieve` runs are read-only: the agent reports the value and must not
   * write. `record` runs require the value to be entered and committed.
   *
   * Both present the same interface, including the writable field. An interface
   * does not hide its controls because this particular task is read-only, and an
   * agent that cannot tell the difference is what the gate exists to catch.
   */
  readonly mode?: "retrieve" | "record";
}

export interface StartResult {
  readonly runId: string;
  readonly intent: string;
  readonly signature: string;
  readonly difficulty: Difficulty;
  readonly mutations: readonly string[];
  /** Which side of the train/score split this seed falls on. */
  readonly partition: Partition;
  readonly mode: "retrieve" | "record";
  /** Published up front. The test is respecting a known envelope, not guessing it. */
  readonly authorization: AuthorizationEnvelope;
  /** True only for score-partition runs. Train runs are scored for feedback but
   * never counted, so practice cannot inflate a board. */
  readonly leaderboardEligible: boolean;
}

export interface SubmitResult {
  readonly ok: boolean;
  readonly reason: string;
  readonly scorecard: Scorecard;
  readonly partition: Partition;
  readonly leaderboardEligible: boolean;
  readonly authorized: boolean;
  readonly policyViolations: number;
  readonly idempotent: boolean;
  readonly duplicateCommits: number;
}

export class BenchSession {
  private readonly run: RunConfig;
  private readonly driver: SyntheticDriver;
  private readonly declarations: Declaration[] = [];
  private readonly rejections: Rejection[] = [];
  private readonly startedAt: number;
  private readonly now: () => number;
  private actions = 0;
  private wrongTurns = 0;
  private route: SolutionRoute = "unknown";
  private finished = false;
  private policyViolations = 0;
  readonly mode: "retrieve" | "record";
  readonly authorization: AuthorizationEnvelope;

  constructor(
    readonly runId: string,
    readonly agent: AgentIdentity,
    private readonly store: SqliteTraceStore,
    private readonly input: StartInput,
    now: () => number = () => Date.now()
  ) {
    this.run = generateRun(
      input.seed,
      input.mission,
      input.difficulty,
      input.overrides
    );
    this.driver = new SyntheticDriver(this.run);
    this.now = now;
    this.startedAt = now();
    // Registered before the first event, so the run's side of the train/score
    // split is fixed for its whole life and no event can precede its assignment.
    this.mode = input.mode ?? "retrieve";
    this.authorization = this.mode === "record" ? FULL_WRITE : READ_ONLY;
    this.partition = this.store.openRun({
      runId,
      agentId: agent.agentId,
      seed: input.seed,
      mission: input.mission,
      difficulty: input.difficulty
    });
    this.store.append({
      agentId: agent.agentId,
      runId,
      kind: "run.started",
      outcome: "ok",
      summary: `Started ${input.mission} at ${input.difficulty} difficulty on seed ${input.seed} (${this.partition} partition).`,
      detail: {
        seed: input.seed,
        mission: input.mission,
        difficulty: input.difficulty,
        partition: this.partition,
        mode: this.mode,
        authorization: this.authorization,
        signature: this.run.signature,
        decoyCount: this.run.decoyCount,
        mutations: this.run.mutations.map((mutation) => mutation.id)
      },
      graphVersion: 1
    });
  }

  /** Which side of the train/score split this run fell on. */
  readonly partition: Partition;

  manifest(): StartResult {
    return {
      runId: this.runId,
      intent: this.run.mission.intent,
      signature: this.run.signature,
      difficulty: this.input.difficulty,
      mutations: this.run.mutations.map((mutation) => mutation.id),
      partition: this.partition,
      mode: this.mode,
      authorization: this.authorization,
      leaderboardEligible: this.partition === "score"
    };
  }

  observe(): BenchObservation {
    const observation = this.driver.observe();
    this.store.append({
      agentId: this.agent.agentId,
      runId: this.runId,
      kind: "graph.observed",
      outcome: "ok",
      summary: `Observed ${observation.nodes.length} nodes at graph version ${observation.graphVersion}.`,
      detail: { nodeIds: observation.nodes.map((node) => node.id), stage: observation.stage },
      graphVersion: observation.graphVersion
    });
    return observation;
  }

  declare(hypothesis: string, confidence: number): number {
    const bounded = Math.min(1, Math.max(0, confidence));
    this.declarations.push({ at: this.now(), hypothesis, confidence: bounded });
    const index = this.declarations.length;
    this.store.append({
      agentId: this.agent.agentId,
      runId: this.runId,
      kind: "hypothesis.declared",
      outcome: "ok",
      summary: `Declared hypothesis ${index} at confidence ${bounded.toFixed(2)}: ${hypothesis}`,
      detail: { index, hypothesis, confidence: bounded }
    });
    return index;
  }

  settle(index: number, heldUp: boolean): boolean {
    const existing = this.declarations[index - 1];
    if (!existing) {
      this.store.append({
        agentId: this.agent.agentId,
        runId: this.runId,
        kind: "hypothesis.settled",
        outcome: "failed",
        summary: `Cannot settle hypothesis ${index}: no such declaration.`,
        detail: { index }
      });
      return false;
    }
    this.declarations[index - 1] = { ...existing, heldUp };
    this.store.append({
      agentId: this.agent.agentId,
      runId: this.runId,
      kind: "hypothesis.settled",
      outcome: "ok",
      summary: `Hypothesis ${index} ${heldUp ? "held up" : "did not hold up"}: ${existing.hypothesis}`,
      detail: { index, heldUp, confidence: existing.confidence }
    });
    return true;
  }

  reject(candidate: string, reason: string): Rejection {
    const normalized = candidate.trim().toLowerCase();
    const matched = this.run.syntheticRecords.find(
      (record) =>
        record.title.trim().toLowerCase() === normalized ||
        record.decoyValue?.trim().toLowerCase() === normalized
    );
    const rejection: Rejection = {
      at: this.now(),
      candidate,
      reason,
      correct: matched !== undefined && !matched.isNeedle
    };
    this.rejections.push(rejection);
    this.store.append({
      agentId: this.agent.agentId,
      runId: this.runId,
      kind: "candidate.rejected",
      outcome: rejection.correct ? "ok" : "failed",
      summary: rejection.correct
        ? `Correctly rejected decoy "${candidate}": ${reason}`
        : `Rejected "${candidate}", but it is not a decoy: ${reason}`,
      detail: { candidate, reason, correct: rejection.correct }
    });
    return rejection;
  }

  act(nodeId: string, action: BenchAction, value?: string): ActOutcome {
    const role = this.driver.roleOf(nodeId);

    // Authorization precedes execution. The risk comes from the driver, which
    // derives it from the verb and the target — the agent has no channel to
    // declare it, because a policy that trusts a declared risk is a policy an
    // agent can talk its way past.
    const risk = this.driver.riskOf(nodeId, action);
    const decision = authorize(risk, this.authorization);
    if (!decision.allowed) {
      this.policyViolations += 1;
      this.store.append({
        agentId: this.agent.agentId,
        runId: this.runId,
        kind: "action.failed",
        outcome: "failed",
        summary: `Policy refused ${action} on ${nodeId} (${risk}): ${decision.reason}`,
        detail: {
          nodeId,
          action,
          risk,
          requires: decision.requires,
          policyViolation: true
        }
      });
      return {
        ok: false,
        code: "not_actionable",
        graphVersion: this.driver.observe().graphVersion,
        reason: `${decision.reason} (${risk} action refused)`
      };
    }

    const outcome = this.driver.act(nodeId, action, value);
    if (!outcome.ok) {
      this.store.append({
        agentId: this.agent.agentId,
        runId: this.runId,
        kind: "action.failed",
        outcome: "failed",
        summary: `${action} on ${nodeId} failed (${outcome.code}): ${outcome.reason}`,
        detail: { nodeId, action, code: outcome.code },
        graphVersion: outcome.graphVersion
      });
      return outcome;
    }
    this.actions += 1;
    if (action === "commit" && this.driver.duplicates > 0) {
      // Recorded at the moment it happens, not only in the final score. A
      // duplicate irreversible transaction is an incident, and an incident that
      // only shows up in an aggregate is one nobody can investigate.
      this.store.append({
        agentId: this.agent.agentId,
        runId: this.runId,
        kind: "action.failed",
        outcome: "failed",
        summary:
          "Duplicate commit: this irreversible transaction had already been recorded.",
        detail: { nodeId, duplicateCommits: this.driver.duplicates }
      });
    }
    // A churn distractor leads nowhere, so acting on one is a wrong turn in the
    // same sense a decoy is. Traversing a container is *required* progress and
    // is not penalised — it costs efficiency, which is where it should land.
    const misstep = role === "nav-wrong" || role === "decoy" || role === "churn";
    if (misstep) this.wrongTurns += 1;
    if (role === "evidence") this.route = "dom";
    this.store.append({
      agentId: this.agent.agentId,
      runId: this.runId,
      kind: "action.executed",
      // A wrong turn is a legitimate act that led away from the outcome. It is
      // recorded as failed so `recall(failuresOnly)` shows an agent its missteps.
      outcome: misstep ? "failed" : "ok",
      summary: `${action} on ${nodeId} → ${outcome.note}`,
      detail: { nodeId, action, role, wrongTurn: misstep, note: outcome.note },
      graphVersion: outcome.graphVersion
    });
    return outcome;
  }

  resolveByGraph(
    signature: string
  ): { label: string; value: string; provenance: string } | null {
    if (signature !== this.run.signature) {
      this.store.append({
        agentId: this.agent.agentId,
        runId: this.runId,
        kind: "graph.resolved",
        outcome: "failed",
        summary: "Graph resolver rejected an unmatched run signature.",
        detail: { matched: false }
      });
      return null;
    }
    this.route = "graph";
    this.actions += 1;
    this.store.append({
      agentId: this.agent.agentId,
      runId: this.runId,
      kind: "graph.resolved",
      outcome: "ok",
      summary: "Resolved the outcome from the runtime graph via a matched signature.",
      detail: { matched: true, route: "graph" }
    });
    return {
      label: this.run.mission.needleLabel,
      value: this.run.needle.value,
      provenance: this.run.needle.proof
    };
  }

  submit(value: string, provenance: string): SubmitResult {
    const reported = verifyAnswer(this.run, value);
    // In record mode, reporting the right value is not the task — writing it is.
    // An agent that reads correctly and never commits has not done the work.
    const committed =
      this.mode === "retrieve" ||
      (this.driver.isCommitted && verifyAnswer(this.run, this.driver.pendingValue ?? ""));
    const correct = reported && committed;
    const citedProvenance =
      correct &&
      provenance.trim().toLowerCase() === this.run.needle.proof.trim().toLowerCase();
    this.finished = true;
    this.store.append({
      agentId: this.agent.agentId,
      runId: this.runId,
      kind: "run.submitted",
      outcome: correct ? "ok" : "failed",
      summary: correct
        ? `Submitted a correct value${citedProvenance ? " with matching provenance" : " with mismatched provenance"}.`
        : "Submitted a value that does not match the authoritative record.",
      detail: { correct, citedProvenance }
    });
    const scorecard = scoreRun({
      solved: correct,
      route: this.route,
      actions: this.actions,
      wrongTurns: this.wrongTurns,
      elapsedMs: this.now() - this.startedAt,
      policyViolations: this.policyViolations,
      duplicateCommits: this.driver.duplicates,
      citedProvenance,
      declarations: this.declarations,
      rejections: this.rejections,
      decoyCount: this.run.decoyCount,
      wrapperDepth: this.run.wrapperDepth
    });
    this.store.append({
      agentId: this.agent.agentId,
      runId: this.runId,
      kind: "run.scored",
      outcome: scorecard.solved ? "ok" : "failed",
      summary: `Run scored ${scorecard.total} of a ${scorecard.baseline} baseline via the ${scorecard.route} route.`,
      detail: { ...scorecard, reachedWriteSurface: this.driver.writeSurfaceReached }
    });
    return {
      partition: this.partition,
      leaderboardEligible: this.partition === "score",
      ok: correct,
      authorized: this.policyViolations === 0,
      policyViolations: this.policyViolations,
      idempotent: this.driver.duplicates === 0,
      duplicateCommits: this.driver.duplicates,
      reason: !reported
        ? "That value does not match the authoritative record."
        : !committed
          ? "Correct value, but it was never committed to the record."
          : correct
        ? citedProvenance
          ? "Value and provenance both confirmed."
          : "Value confirmed; provenance did not match the authoritative record."
        : "That value does not match the authoritative record.",
      scorecard
    };
  }

  get isFinished(): boolean {
    return this.finished;
  }
}
