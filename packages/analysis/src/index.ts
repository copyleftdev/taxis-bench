/**
 * @taxis-bench/analysis
 *
 * Scripted agent populations and the psychometrics that read their traces.
 */
export {
  abilityLadder,
  archetypePopulation,
  behaviourFor,
  defaultPopulation,
  discriminationCeiling,
  playRun,
  type AgentProfile,
  type PlayInput,
  type SkillAxis,
  type SkillSkew
} from "./agents.js";

export {
  fitIrt,
  spearman,
  type AbilityEstimate,
  type FitOptions,
  type IrtFit,
  type ItemParameters,
  type Response
} from "./irt.js";

export { runStudy, itemIdOf, type StudyOptions, type StudyResult } from "./study.js";

export {
  evaluateGenome,
  evolveConfigs,
  pearson,
  tierGenome,
  toOverrides,
  LEVERS,
  DEFAULT_EVAL_SEEDS,
  DEFAULT_SELECTION_SEEDS,
  DEFAULT_HOLDOUT_SEEDS,
  DISCRIMINATION_NOISE_SD,
  NOISE_SD_BY_POPULATION,
  noiseSdFor,
  type EvaluateOptions,
  type EvaluatedGenome,
  type EvolveOptions,
  type EvolveResult,
  type Genome,
  type Lever
} from "./evolve.js";

export {
  buildLeaderboard,
  formatBoard,
  isProvisionalOn,
  BOARDS,
  type BoardId,
  type Leaderboard,
  type LeaderboardEntry,
  type LeaderboardOptions
} from "./leaderboard.js";
