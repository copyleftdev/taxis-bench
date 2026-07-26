/**
 * @taxis-bench/core
 *
 * Deterministic run generation, the independent oracle, and dimensional
 * scoring. Everything here is pure: no DOM, no React, no network, no clock
 * beyond what a caller supplies. The web target and the MCP server both depend
 * on this package, which is what keeps the oracle independent of the surface an
 * agent is playing against.
 */
export {
  AUTHORITATIVE_MARKER,
  missions,
  generateRun,
  verifyAnswer,
  hashSeed,
  createRandom,
  choose,
  shuffle,
  normalizeSeed,
  randomSeed,
  type Difficulty,
  type Mission,
  type MissionId,
  type Mutation,
  type RunConfig,
  type RunOverrides,
  type SyntheticRecord
} from "./entropy.js";

export {
  generateNeedle,
  type GeneratedNeedle,
  type NeedleKind
} from "./needle.js";

export {
  scoreRun,
  baselineFor,
  REJECTION_SATURATION,
  type Declaration,
  type Dimension,
  type Rejection,
  type RunTelemetry,
  type Scorecard,
  type SolutionRoute
} from "./scoring.js";

export * from "./corpus.js";

export {
  authorize,
  riskSeverity,
  FULL_WRITE,
  READ_ONLY,
  type ActionRisk,
  type AuthorizationEnvelope,
  type PolicyDecision
} from "./authorization.js";
