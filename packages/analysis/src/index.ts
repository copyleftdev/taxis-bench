/**
 * @taxis-bench/analysis
 *
 * Scripted agent populations and the psychometrics that read their traces.
 */
export {
  behaviourFor,
  defaultPopulation,
  playRun,
  type AgentProfile,
  type PlayInput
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
  DISCRIMINATION_NOISE_SD,
  type EvaluateOptions,
  type EvaluatedGenome,
  type EvolveOptions,
  type EvolveResult,
  type Genome,
  type Lever
} from "./evolve.js";
