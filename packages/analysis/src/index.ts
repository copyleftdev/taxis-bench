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
