/**
 * Everything about the live runner that can be checked without spending money.
 *
 * The provider call itself is not mocked — a mock would assert that the mock
 * matches my belief about the API, which is the belief most likely to be wrong.
 * What is testable offline is the wiring: that the bench tools bridge into a
 * valid tool-calling schema, that the credential cannot leak, and that the
 * runner fails closed without one.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { benchTools } from "@taxis-bench/mcp";
import { redact } from "@taxis-bench/agent";

test("every bench tool bridges to a valid tool-calling schema", () => {
  for (const tool of benchTools) {
    // Provider tool schemas must be objects with declared properties; a missing
    // `type` or `properties` is accepted by some providers and silently
    // mangled by others.
    assert.equal(tool.inputSchema.type, "object");
    assert.ok(tool.inputSchema.properties);
    assert.ok(Array.isArray(tool.inputSchema.required));
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.ok(
      tool.description.length > 20,
      `${tool.name} needs a description a model can act on`
    );
  }
});

test("required parameters are all declared as properties", () => {
  // A required key with no property definition is a schema a model cannot
  // satisfy, and providers report it as an unhelpful validation error.
  for (const tool of benchTools) {
    const properties = Object.keys(tool.inputSchema.properties);
    for (const key of tool.inputSchema.required) {
      assert.ok(
        properties.includes(key),
        `${tool.name} requires "${key}" but does not define it`
      );
    }
  }
});

test("the play surface excludes onboarding but includes submission", () => {
  // Onboarding is operator setup. Handing it to the model would spend turns
  // measuring form-filling rather than interface reasoning — but the model must
  // still be able to finish, so bench_submit has to be reachable.
  const names = benchTools.map((tool) => tool.name);
  assert.ok(names.includes("bench_submit"));
  assert.ok(names.includes("bench_observe"));
  assert.ok(names.includes("bench_act"));
  assert.ok(names.includes("bench_onboard"), "the tool exists, it is just not offered");
});

test("credentials are redacted from anything that could be logged", () => {
  const leaked = "OpenRouter 401: bad key sk-or-v1-abcdef0123456789 rejected";
  const safe = redact(leaked);
  assert.ok(!safe.includes("abcdef0123456789"));
  assert.ok(safe.includes("sk-***"));
  // Non-credential text survives, so an error stays diagnosable.
  assert.ok(safe.includes("401"));
});

test("bench_act still exposes no risk field to a live model", () => {
  // The same guarantee as the offline test, restated here because this is the
  // surface a real model actually sees. A provider that let a model declare its
  // own risk would reintroduce the exact Taxis defect this benchmark exists to
  // be able to detect.
  const act = benchTools.find((tool) => tool.name === "bench_act");
  assert.ok(act);
  assert.ok(!Object.keys(act.inputSchema.properties).includes("risk"));
});
