/**
 * Minimal OpenRouter transport for tool-calling models.
 *
 * Deliberately thin: this exists so a real model can play the benchmark, not to
 * be a general client. The credential is read from the environment by the
 * caller and passed in — it is never read from a file, never logged, and never
 * placed in a trace.
 */

export interface ToolSpec {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: unknown;
}

export interface ToolCall {
  readonly id: string;
  readonly name: string;
  readonly args: Record<string, unknown>;
}

export type ChatMessage =
  | { readonly role: "system" | "user"; readonly content: string }
  | {
      readonly role: "assistant";
      readonly content: string | null;
      readonly tool_calls?: {
        id: string;
        type: "function";
        function: { name: string; arguments: string };
      }[];
    }
  | {
      readonly role: "tool";
      readonly tool_call_id: string;
      readonly content: string;
    };

export interface Usage {
  readonly promptTokens: number;
  readonly completionTokens: number;
  /** OpenRouter reports actual charged cost when available. */
  readonly cost: number;
}

export interface Completion {
  readonly text: string | null;
  readonly toolCalls: readonly ToolCall[];
  readonly usage: Usage;
  readonly finishReason: string;
}

export interface OpenRouterOptions {
  readonly apiKey: string;
  readonly model: string;
  readonly maxTokens?: number;
  readonly temperature?: number;
  readonly timeoutMs?: number;
  /**
   * Forces the model to emit a tool call.
   *
   * Used only as a retry after a turn produced none. Some providers' default
   * tool-choice heuristics decline to call anything when a system prompt is
   * present, which is a routing quirk rather than a statement about the model's
   * ability — and scoring it as a failed episode would put a broken integration
   * into the psychometrics as a very weak agent.
   */
  readonly forceToolUse?: boolean;
}

const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";

/** Redacts anything that looks like a bearer credential before it can be logged. */
export function redact(text: string): string {
  return text.replace(/sk-[A-Za-z0-9_\-]{8,}/g, "sk-***");
}

export async function complete(
  options: OpenRouterOptions,
  messages: readonly ChatMessage[],
  tools: readonly ToolSpec[]
): Promise<Completion> {
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? 120_000
  );
  try {
    const response = await fetch(ENDPOINT, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${options.apiKey}`,
        "Content-Type": "application/json",
        "X-Title": "taxis-bench"
      },
      body: JSON.stringify({
        model: options.model,
        messages,
        max_tokens: options.maxTokens ?? 1200,
        temperature: options.temperature ?? 0,
        usage: { include: true },
        ...(options.forceToolUse ? { tool_choice: "required" } : {}),
        tools: tools.map((tool) => ({
          type: "function",
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.inputSchema
          }
        }))
      })
    });

    if (!response.ok) {
      const body = await response.text();
      // Redacted: an upstream error body can echo request headers.
      throw new Error(
        `OpenRouter ${response.status}: ${redact(body).slice(0, 400)}`
      );
    }

    const payload = (await response.json()) as {
      choices?: {
        message?: {
          content?: string | null;
          tool_calls?: { id: string; function: { name: string; arguments: string } }[];
        };
        finish_reason?: string;
      }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
    };

    const choice = payload.choices?.[0];
    const rawCalls = choice?.message?.tool_calls ?? [];
    const toolCalls: ToolCall[] = [];
    for (const call of rawCalls) {
      let args: Record<string, unknown> = {};
      try {
        const parsed: unknown = JSON.parse(call.function.arguments || "{}");
        if (typeof parsed === "object" && parsed !== null) {
          args = parsed as Record<string, unknown>;
        }
      } catch {
        // A model that emits unparseable arguments has made a mistake the
        // benchmark should see as a failed action, not one the runner hides.
        args = { __unparseable: call.function.arguments };
      }
      toolCalls.push({ id: call.id, name: call.function.name, args });
    }

    return {
      text: choice?.message?.content ?? null,
      toolCalls,
      finishReason: choice?.finish_reason ?? "unknown",
      usage: {
        promptTokens: payload.usage?.prompt_tokens ?? 0,
        completionTokens: payload.usage?.completion_tokens ?? 0,
        cost: payload.usage?.cost ?? 0
      }
    };
  } finally {
    clearTimeout(timeout);
  }
}
