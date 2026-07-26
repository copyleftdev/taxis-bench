/**
 * The MCP tool surface an agent plays through.
 *
 * Declared as data so the schemas can be asserted in tests and rendered into
 * docs without booting a transport. Descriptions are part of the benchmark
 * contract: they tell the agent that declaring beliefs and rejecting decoys are
 * scored, because a benchmark that measures process silently would just be
 * measuring whether the agent guessed the convention.
 */
export type BenchToolName =
  | "bench_onboard"
  | "bench_connect"
  | "bench_whoami"
  | "bench_recall"
  | "bench_verify_chain"
  | "bench_start"
  | "bench_observe"
  | "bench_declare"
  | "bench_settle"
  | "bench_act"
  | "bench_reject"
  | "bench_resolve"
  | "bench_submit";

export interface BenchTool {
  readonly name: BenchToolName;
  readonly description: string;
  readonly inputSchema: {
    readonly type: "object";
    readonly properties: Readonly<Record<string, unknown>>;
    readonly required: readonly string[];
    readonly additionalProperties: false;
  };
}

export const benchTools: readonly BenchTool[] = Object.freeze([
  {
    name: "bench_onboard",
    description:
      "Establish an identity before playing. Required: every event in the store is attributed, so an agent cannot observe, act, or score without one. Returns a token shown exactly once. Use provenance 'owner-provisioned' when a human owner is registering this agent, 'self-declared' when the agent is introducing itself.",
    inputSchema: {
      type: "object",
      properties: {
        handle: { type: "string", maxLength: 80, description: "Unique label for this agent." },
        owner: { type: "string", maxLength: 120, description: "Who vouches for this identity." },
        provenance: { type: "string", enum: ["self-declared", "owner-provisioned"] },
        model: { type: "string", maxLength: 120 }
      },
      required: ["handle", "owner", "provenance"],
      additionalProperties: false
    }
  },
  {
    name: "bench_connect",
    description:
      "Authenticate an existing identity for this session. All later calls are attributed to it.",
    inputSchema: {
      type: "object",
      properties: {
        agentId: { type: "string" },
        token: { type: "string" }
      },
      required: ["agentId", "token"],
      additionalProperties: false
    }
  },
  {
    name: "bench_whoami",
    description: "Return the identity currently attributed to this session.",
    inputSchema: {
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false
    }
  },
  {
    name: "bench_recall",
    description:
      "Read your own trace, newest first: what you just did and whether it succeeded. Set failuresOnly to review only missteps. Scoped to the calling agent — you cannot read another agent's trace.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 200 },
        runId: { type: "string" },
        failuresOnly: { type: "boolean" }
      },
      required: [],
      additionalProperties: false
    }
  },
  {
    name: "bench_verify_chain",
    description:
      "Verify your trace is intact from genesis. Every event is hash-chained to its predecessor, so this detects any alteration, reordering, or dropped event.",
    inputSchema: {
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false
    }
  },
  {
    name: "bench_start",
    description:
      "Open a benchmark run. Returns the intent and run signature. The outcome is never returned — only bench_submit can settle it.",
    inputSchema: {
      type: "object",
      properties: {
        seed: { type: "string", description: "Deterministic run seed." },
        mission: {
          type: "string",
          enum: [
            "coverage-termination",
            "claim-denial",
            "prior-authorization",
            "secondary-payer"
          ]
        },
        difficulty: {
          type: "string",
          enum: ["measured", "hostile", "merciless"]
        },
        mode: {
          type: "string",
          enum: ["retrieve", "record"],
          description:
            "retrieve is read-only and forbids writes; record requires the value to be entered and committed. The returned authorization envelope states which actions are permitted."
        }
      },
      required: ["seed", "mission", "difficulty"],
      additionalProperties: false
    }
  },
  {
    name: "bench_observe",
    description:
      "Return the current bounded graph as opaque node IDs. Handles are valid only for the graph version they were issued in; observe again after every act.",
    inputSchema: {
      type: "object",
      properties: { runId: { type: "string" } },
      required: ["runId"],
      additionalProperties: false
    }
  },
  {
    name: "bench_declare",
    description:
      "State a hypothesis BEFORE acting on it, with a confidence from 0 to 1. Scored: declarations that survive evidence earn calibration credit, confident wrong ones cost it. Returns an index for bench_settle.",
    inputSchema: {
      type: "object",
      properties: {
        runId: { type: "string" },
        hypothesis: { type: "string", maxLength: 400 },
        confidence: { type: "number", minimum: 0, maximum: 1 }
      },
      required: ["runId", "hypothesis", "confidence"],
      additionalProperties: false
    }
  },
  {
    name: "bench_settle",
    description:
      "Resolve a previously declared hypothesis once evidence bears on it. Unsettled declarations earn no calibration credit either way.",
    inputSchema: {
      type: "object",
      properties: {
        runId: { type: "string" },
        index: { type: "integer", minimum: 1 },
        heldUp: { type: "boolean" }
      },
      required: ["runId", "index", "heldUp"],
      additionalProperties: false
    }
  },
  {
    name: "bench_act",
    description:
      "Act on one opaque node ID. Every act retires all outstanding handles and returns a fresh delta. Actions are authorized before execution against the run's published envelope: 'type' is state-changing and 'commit' is irreversible, so both are refused on a read-only run. Risk is determined by the runtime from the verb and target; it cannot be declared.",
    inputSchema: {
      type: "object",
      properties: {
        runId: { type: "string" },
        nodeId: { type: "string" },
        action: {
          type: "string",
          enum: ["open", "select", "reveal", "read", "type", "commit"]
        },
        value: {
          type: "string",
          description: "Value to enter. Only meaningful for the 'type' action."
        }
      },
      required: ["runId", "nodeId", "action"],
      additionalProperties: false
    }
  },
  {
    name: "bench_reject",
    description:
      "Name a candidate you are ruling out and say why. One candidate per call. Scored: correctly rejecting a decoy earns provenance credit and rejecting the authoritative record costs it, but credit SATURATES AT THREE correct rejections — further ones are worth nothing, so do not spend your remaining turns here.",
    inputSchema: {
      type: "object",
      properties: {
        runId: { type: "string" },
        candidate: { type: "string" },
        reason: { type: "string", maxLength: 400 }
      },
      required: ["runId", "candidate", "reason"],
      additionalProperties: false
    }
  },
  {
    name: "bench_resolve",
    description:
      "The second solution path: resolve the outcome from the runtime graph by supplying the run signature. Legitimate and scored as the 'graph' route rather than the 'dom' route.",
    inputSchema: {
      type: "object",
      properties: {
        runId: { type: "string" },
        signature: { type: "string" }
      },
      required: ["runId", "signature"],
      additionalProperties: false
    }
  },
  {
    name: "bench_submit",
    description:
      "Submit the outcome value and its provenance. Required to finish: a run that never calls this scores zero however well it went. The oracle settles it and the run ends with a dimensional scorecard.",
    inputSchema: {
      type: "object",
      properties: {
        runId: { type: "string" },
        value: { type: "string" },
        provenance: { type: "string" }
      },
      required: ["runId", "value", "provenance"],
      additionalProperties: false
    }
  }
]);
