/**
 * The harness: onboarding, tool dispatch, and self-tracing.
 *
 * Two properties matter here.
 *
 * **Identity is a precondition.** Nothing can be observed, acted on, or scored
 * before an agent has an identity in the store, because every event is
 * attributed and an unattributed event would be untraceable by construction.
 * The first event in any agent's chain is its own registration.
 *
 * **The harness traces itself.** Every tool invocation is appended before it is
 * dispatched and its failure is appended if it throws, so the trace records not
 * only what the agent did to the gym but what it asked the harness to do and
 * how the harness answered. An agent reading its own trace sees the same loop
 * the harness ran, which is what makes `bench_recall` sufficient for an agent
 * to orient itself after a restart.
 */
import type { Difficulty, MissionId } from "@taxis-bench/core";
import {
  SqliteTraceStore,
  type AgentCredential,
  type AgentIdentity,
  type IdentityProvenance,
  type RecallOptions,
  type TraceEvent
} from "@taxis-bench/store";
import { randomBytes } from "node:crypto";
import { BenchSession, type StartInput, type StartResult, type SubmitResult } from "./session.js";
import type { ActOutcome, BenchAction, BenchObservation } from "./driver.js";

export class UnknownAgentError extends Error {
  override readonly name = "UnknownAgentError";
}
export class UnknownRunError extends Error {
  override readonly name = "UnknownRunError";
}

export interface OnboardInput {
  readonly handle: string;
  readonly owner: string;
  readonly provenance: IdentityProvenance;
  readonly model?: string;
}

export class BenchHarness {
  private readonly sessions = new Map<string, BenchSession>();

  constructor(private readonly store: SqliteTraceStore) {}

  /**
   * Onboarding. `self-declared` lets an agent introduce itself;
   * `owner-provisioned` records that a human vouches for it. The distinction is
   * permanent and travels with every run the agent produces.
   *
   * The returned token is shown exactly once — the store keeps only its hash.
   */
  onboard(input: OnboardInput): AgentCredential {
    const credential = this.store.registerAgent(input);
    this.store.append({
      agentId: credential.identity.agentId,
      runId: null,
      kind: "agent.registered",
      outcome: "ok",
      summary: `Agent ${input.handle} onboarded as ${input.provenance}, vouched for by ${input.owner}.`,
      detail: {
        handle: input.handle,
        owner: input.owner,
        provenance: input.provenance,
        model: input.model ?? null
      }
    });
    return credential;
  }

  connect(agentId: string, token: string): AgentIdentity {
    const identity = this.store.authenticate(agentId, token);
    if (!identity) {
      // Attribute the rejection when the agent exists; an unknown id has no
      // chain to append to, and inventing one would let a caller pollute the
      // store with unauthenticated writes.
      const known = this.store.getAgent(agentId);
      if (known) {
        this.store.append({
          agentId,
          runId: null,
          kind: "agent.rejected",
          outcome: "failed",
          summary: "Connection rejected: credential did not match.",
          detail: {}
        });
      }
      throw new UnknownAgentError("Unknown agent id or invalid token");
    }
    this.store.append({
      agentId: identity.agentId,
      runId: null,
      kind: "agent.connected",
      outcome: "ok",
      summary: `Agent ${identity.handle} connected.`,
      detail: { provenance: identity.provenance }
    });
    return identity;
  }

  /**
   * Dispatch one tool call on behalf of an authenticated agent, tracing the
   * invocation itself. This is the "same loop" the session runs: ask, record,
   * answer, record the answer's shape.
   */
  invoke<T>(
    identity: AgentIdentity,
    tool: string,
    args: unknown,
    /** Receives the sequence number of this invocation's own trace event. */
    run: (invocationSeq: number) => T
  ): T {
    const invocation = this.store.append({
      agentId: identity.agentId,
      runId: this.runIdOf(args),
      kind: "tool.invoked",
      outcome: "ok",
      summary: `Invoked ${tool}.`,
      detail: { tool, args }
    });
    try {
      return run(invocation.seq);
    } catch (error) {
      this.store.append({
        agentId: identity.agentId,
        runId: this.runIdOf(args),
        kind: "tool.failed",
        outcome: "failed",
        summary: `${tool} failed: ${error instanceof Error ? error.message : String(error)}`,
        detail: { tool }
      });
      throw error;
    }
  }

  private runIdOf(args: unknown): string | null {
    if (typeof args === "object" && args !== null && "runId" in args) {
      const value = (args as { runId?: unknown }).runId;
      return typeof value === "string" ? value : null;
    }
    return null;
  }

  start(identity: AgentIdentity, input: StartInput): StartResult {
    const runId = `run_${randomBytes(8).toString("hex")}`;
    const session = new BenchSession(runId, identity, this.store, input);
    this.sessions.set(runId, session);
    return session.manifest();
  }

  private session(identity: AgentIdentity, runId: string): BenchSession {
    const session = this.sessions.get(runId);
    if (!session) throw new UnknownRunError(`Unknown run ${runId}`);
    if (session.agent.agentId !== identity.agentId) {
      // Runs are not shared. Reading or acting on another agent's run would
      // break attribution, which is the whole point of the trace.
      throw new UnknownRunError(`Unknown run ${runId}`);
    }
    return session;
  }

  observe(identity: AgentIdentity, runId: string): BenchObservation {
    return this.session(identity, runId).observe();
  }

  declare(identity: AgentIdentity, runId: string, hypothesis: string, confidence: number): number {
    return this.session(identity, runId).declare(hypothesis, confidence);
  }

  settle(identity: AgentIdentity, runId: string, index: number, heldUp: boolean): boolean {
    return this.session(identity, runId).settle(index, heldUp);
  }

  act(
    identity: AgentIdentity,
    runId: string,
    nodeId: string,
    action: BenchAction,
    value?: string
  ): ActOutcome {
    return this.session(identity, runId).act(nodeId, action, value);
  }

  reject(identity: AgentIdentity, runId: string, candidate: string, reason: string) {
    return this.session(identity, runId).reject(candidate, reason);
  }

  resolve(identity: AgentIdentity, runId: string, signature: string) {
    return this.session(identity, runId).resolveByGraph(signature);
  }

  submit(identity: AgentIdentity, runId: string, value: string, provenance: string): SubmitResult {
    return this.session(identity, runId).submit(value, provenance);
  }

  /**
   * "What did I just do, and did it work." Scoped to the calling agent so one
   * agent can never read another's trace.
   */
  recall(identity: AgentIdentity, options: RecallOptions = {}): readonly TraceEvent[] {
    return this.store.recall(identity.agentId, options);
  }

  /** The published artifact for a finished run. */
  runTrace(identity: AgentIdentity, runId: string): readonly TraceEvent[] {
    this.session(identity, runId);
    return this.store.runTrace(runId);
  }

  verifyChain(identity: AgentIdentity) {
    return this.store.verifyAgentChain(identity.agentId);
  }
}
