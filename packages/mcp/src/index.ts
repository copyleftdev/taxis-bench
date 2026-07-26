/**
 * @taxis-bench/mcp
 *
 * The session and harness layer. MCP transport wiring lands on top of this;
 * everything below is transport-agnostic and directly testable, which keeps the
 * benchmark verifiable without standing up a server.
 */
export {
  BenchHarness,
  UnknownAgentError,
  UnknownRunError,
  type OnboardInput
} from "./harness.js";
export { BenchSession, type StartInput, type StartResult, type SubmitResult } from "./session.js";
export {
  SyntheticDriver,
  type ActOutcome,
  type BenchAction,
  type BenchDriver,
  type BenchNode,
  type BenchObservation
} from "./driver.js";
export { benchTools, type BenchTool, type BenchToolName } from "./tools.js";
export { createBenchServer, startStdioServer, type BenchServerOptions } from "./server.js";
