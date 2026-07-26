/**
 * @taxis-bench/store
 *
 * Append-only, hash-chained persistence for everything an agent does. The trace
 * is the primary artifact: scores are projections of it, and a published result
 * ships with the run's events so anyone can re-verify both the chain and the
 * score from the same data.
 */
export {
  GENESIS_HASH,
  hashEvent,
  verifyChain,
  type EventKind,
  type EventOutcome,
  type TraceEvent,
  type TraceEventInput
} from "./events.js";

export {
  hashToken,
  newAgentId,
  newToken,
  tokenMatches,
  type AgentCredential,
  type AgentIdentity,
  type IdentityProvenance,
  type RegisterAgentInput
} from "./identity.js";

export {
  createPartitionPolicy,
  type Partition,
  type PartitionPolicy
} from "./partition.js";

export {
  SqliteTraceStore,
  type OpenRunInput,
  type RecallOptions,
  type RunOutcome,
  type TrainingExport
} from "./sqlite-store.js";
