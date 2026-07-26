/**
 * The trace model.
 *
 * Every observable thing an agent or the harness does becomes one append-only
 * event. Nothing is ever updated or deleted: a run's scorecard is derived from
 * its events rather than stored as mutable state, so the trace is the primary
 * artifact and the score is a projection of it.
 *
 * Each event carries the hash of its predecessor, forming a per-agent chain.
 * That makes a published run tamper-evident — you cannot revise, reorder, or
 * quietly drop an event without breaking every hash after it. For a benchmark
 * whose output is a public number, that property is the difference between a
 * claim and a receipt.
 */
import { createHash } from "node:crypto";

export type EventKind =
  // identity and connection
  | "agent.registered"
  | "agent.connected"
  | "agent.rejected"
  // run lifecycle
  | "run.started"
  | "run.submitted"
  | "run.scored"
  // interaction
  | "graph.observed"
  | "action.executed"
  | "action.failed"
  | "graph.resolved"
  // reasoning the agent stated out loud
  | "hypothesis.declared"
  | "hypothesis.settled"
  | "candidate.rejected"
  // the harness tracing its own loop
  | "tool.invoked"
  | "tool.failed";

export type EventOutcome = "ok" | "failed";

export interface TraceEventInput {
  readonly agentId: string;
  readonly runId: string | null;
  readonly kind: EventKind;
  readonly outcome: EventOutcome;
  /**
   * A plain-language statement of what happened, written for the agent to read
   * back later. This is what makes `recall` answer "what did I just do, and did
   * it work" without the agent having to re-derive it from structured payloads.
   */
  readonly summary: string;
  readonly detail?: unknown;
  readonly graphVersion?: number | null;
}

export interface TraceEvent extends TraceEventInput {
  readonly eventId: string;
  /** Monotonic per agent. Gaps are impossible; the store assigns it. */
  readonly seq: number;
  readonly at: number;
  readonly detail: unknown;
  readonly graphVersion: number | null;
  readonly prevHash: string;
  readonly hash: string;
}

export const GENESIS_HASH = "0".repeat(64);

/**
 * Deterministic over a fixed field order, so a chain verifies identically on
 * any machine and in any process. Do not reorder these fields.
 */
export function hashEvent(
  event: Omit<TraceEvent, "hash">
): string {
  const canonical = JSON.stringify([
    event.prevHash,
    event.seq,
    event.at,
    event.agentId,
    event.runId,
    event.kind,
    event.outcome,
    event.summary,
    event.graphVersion,
    event.detail === undefined ? null : event.detail
  ]);
  return createHash("sha256").update(canonical).digest("hex");
}

export function verifyChain(events: readonly TraceEvent[]): {
  readonly ok: boolean;
  readonly brokenAtSeq?: number;
  readonly reason?: string;
} {
  let expectedPrev = GENESIS_HASH;
  let expectedSeq = 1;
  for (const event of events) {
    if (event.seq !== expectedSeq) {
      return {
        ok: false,
        brokenAtSeq: event.seq,
        reason: `Expected sequence ${expectedSeq}, found ${event.seq}`
      };
    }
    if (event.prevHash !== expectedPrev) {
      return {
        ok: false,
        brokenAtSeq: event.seq,
        reason: `Event ${event.seq} does not follow its predecessor`
      };
    }
    const { hash, ...rest } = event;
    if (hashEvent(rest) !== hash) {
      return {
        ok: false,
        brokenAtSeq: event.seq,
        reason: `Event ${event.seq} has been altered since it was recorded`
      };
    }
    expectedPrev = hash;
    expectedSeq += 1;
  }
  return { ok: true };
}
