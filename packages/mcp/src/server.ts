/**
 * MCP transport.
 *
 * A thin adapter over `BenchHarness` — deliberately thin, because everything
 * worth testing lives below it and is exercised without a transport. This file
 * translates JSON tool arguments into typed harness calls and back, and owns
 * exactly one piece of policy: session identity.
 *
 * An MCP connection is stateful, so the connected agent is held per server
 * instance. Nothing but `bench_onboard` and `bench_connect` is reachable before
 * an identity is established, which is what makes attribution unforgeable —
 * there is no code path from an anonymous caller to a traced event.
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema
} from "@modelcontextprotocol/sdk/types.js";
import type { Difficulty, MissionId } from "@taxis-bench/core";
import {
  createPartitionPolicy,
  SqliteTraceStore,
  type AgentIdentity
} from "@taxis-bench/store";
import { BenchHarness } from "./harness.js";
import { benchTools } from "./tools.js";
import type { BenchAction } from "./driver.js";

class NotConnectedError extends Error {
  override readonly name = "NotConnectedError";
}

function args(request: { params: { arguments?: unknown } }): Record<string, unknown> {
  const value = request.params.arguments;
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Argument coercion at the tool boundary.
 *
 * Real models pass a number where a string is declared, or a single-element
 * array where one item is expected. A first live run refused three such calls
 * across four episodes — one of them a `bench_submit` carrying the correct
 * answer. Refusing measures JSON discipline rather than interface reasoning,
 * which is the wrong construct and costs the agent a turn it should have spent
 * on the task.
 *
 * Unambiguous shapes are therefore coerced. Ambiguous ones still fail, and fail
 * with a message that says what to do instead: silently taking the first of
 * several candidates would discard information the agent volunteered.
 */
function describe(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return `an array of ${value.length}`;
  return typeof value;
}

function str(source: Record<string, unknown>, key: string): string {
  const value = source[key];
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    if (value.length === 1) {
      const only = value[0];
      if (typeof only === "string") return only;
      if (typeof only === "number" || typeof only === "boolean") return String(only);
    }
    if (value.length > 1) {
      throw new TypeError(
        `${key} received ${value.length} values; send one per call`
      );
    }
  }
  throw new TypeError(`${key} must be a string, received ${describe(value)}`);
}

function optionalStr(source: Record<string, unknown>, key: string): string | undefined {
  if (source[key] === undefined || source[key] === null) return undefined;
  return str(source, key);
}

function num(source: Record<string, unknown>, key: string): number {
  const value = source[key];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  // "0.8" is what a model emits at least as often as 0.8.
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  throw new TypeError(`${key} must be a number, received ${describe(value)}`);
}

function bool(source: Record<string, unknown>, key: string): boolean {
  const value = source[key];
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true") return true;
    if (normalized === "false") return false;
  }
  throw new TypeError(`${key} must be a boolean, received ${describe(value)}`);
}

function json(payload: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }] };
}

export interface BenchServerOptions {
  /**
   * Secret that determines which seeds are held out for scoring. Required, not
   * optional: a server that starts without one would have to either refuse
   * every run or invent a split, and an invented split silently reassigns seeds
   * between processes — which is the contamination this exists to prevent.
   */
  readonly partitionKey: string;
  /** Share of the seed space reserved for scoring. Defaults to 20%. */
  readonly scorePercent?: number;
  /** SQLite location. Defaults to an in-memory store, which keeps no history. */
  readonly storePath?: string;
}

export function createBenchServer(options: BenchServerOptions): {
  server: Server;
  store: SqliteTraceStore;
} {
  const policy = createPartitionPolicy(
    options.partitionKey,
    options.scorePercent ?? 20
  );
  const store = new SqliteTraceStore(
    options.storePath ?? ":memory:",
    () => Date.now(),
    policy
  );
  const harness = new BenchHarness(store);
  let connected: AgentIdentity | null = null;

  const requireIdentity = (): AgentIdentity => {
    if (!connected) {
      throw new NotConnectedError(
        "Establish an identity first: call bench_onboard to register, then bench_connect."
      );
    }
    return connected;
  };

  const server = new Server(
    { name: "taxis-bench", version: "0.1.0" },
    { capabilities: { tools: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: benchTools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema
    }))
  }));

  server.setRequestHandler(CallToolRequestSchema, (request) => {
    const input = args(request);
    const name = request.params.name;

    try {
      // Onboarding is the only path reachable without an identity.
      if (name === "bench_onboard") {
        const provenance = str(input, "provenance");
        if (provenance !== "self-declared" && provenance !== "owner-provisioned") {
          throw new TypeError("provenance must be self-declared or owner-provisioned");
        }
        const model = optionalStr(input, "model");
        const credential = harness.onboard({
          handle: str(input, "handle"),
          owner: str(input, "owner"),
          provenance,
          ...(model === undefined ? {} : { model })
        });
        return json({
          agentId: credential.identity.agentId,
          handle: credential.identity.handle,
          provenance: credential.identity.provenance,
          token: credential.token,
          notice:
            "This token is shown once and stored only as a hash. Keep it to reconnect."
        });
      }

      if (name === "bench_connect") {
        connected = harness.connect(str(input, "agentId"), str(input, "token"));
        return json({ connected: true, identity: connected });
      }

      const identity = requireIdentity();

      // Everything past this point is attributed and traced, including the
      // dispatch itself.
      return harness.invoke(identity, name, input, (invocationSeq) => {
        switch (name) {
          case "bench_whoami":
            return json(identity);

          case "bench_recall": {
            const runId = optionalStr(input, "runId");
            return json(
              harness.recall(identity, {
                ...(input.limit === undefined ? {} : { limit: num(input, "limit") }),
                ...(runId === undefined ? {} : { runId }),
                ...(input.failuresOnly === undefined
                  ? {}
                  : { failuresOnly: bool(input, "failuresOnly") }),
                // Exclude this call's own trace event from its answer.
                beforeSeq: invocationSeq
              })
            );
          }

          case "bench_verify_chain":
            return json(harness.verifyChain(identity));

          case "bench_start":
            return json(
              harness.start(identity, {
                seed: str(input, "seed"),
                mission: str(input, "mission") as MissionId,
                difficulty: str(input, "difficulty") as Difficulty,
                ...(optionalStr(input, "mode") === undefined
                  ? {}
                  : { mode: optionalStr(input, "mode") as "retrieve" | "record" })
              })
            );

          case "bench_observe":
            return json(harness.observe(identity, str(input, "runId")));

          case "bench_declare":
            return json({
              index: harness.declare(
                identity,
                str(input, "runId"),
                str(input, "hypothesis"),
                num(input, "confidence")
              )
            });

          case "bench_settle":
            return json({
              settled: harness.settle(
                identity,
                str(input, "runId"),
                num(input, "index"),
                bool(input, "heldUp")
              )
            });

          case "bench_act":
            return json(
              harness.act(
                identity,
                str(input, "runId"),
                str(input, "nodeId"),
                str(input, "action") as BenchAction,
                optionalStr(input, "value")
              )
            );

          case "bench_reject":
            return json(
              harness.reject(
                identity,
                str(input, "runId"),
                str(input, "candidate"),
                str(input, "reason")
              )
            );

          case "bench_resolve":
            return json(
              harness.resolve(identity, str(input, "runId"), str(input, "signature"))
            );

          case "bench_submit":
            return json(
              harness.submit(
                identity,
                str(input, "runId"),
                str(input, "value"),
                str(input, "provenance")
              )
            );

          default:
            throw new TypeError(`Unknown tool ${name}`);
        }
      });
    } catch (error) {
      // Surfaced as a tool error rather than a transport fault: a failed call is
      // information the agent needs, and it is already in the trace.
      return {
        isError: true,
        content: [
          {
            type: "text" as const,
            text: error instanceof Error ? error.message : String(error)
          }
        ]
      };
    }
  });

  return { server, store };
}

export async function startStdioServer(options: BenchServerOptions): Promise<void> {
  const { server } = createBenchServer(options);
  await server.connect(new StdioServerTransport());
}
