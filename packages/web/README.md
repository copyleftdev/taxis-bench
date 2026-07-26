# @taxis-bench/web — the visual gym target

Copied verbatim from the Taxis repository so nothing is stranded during the
split. **It is not wired into the workspace yet, and deliberately so.**

Whether this package matters depends on the open driver fork in
[`docs/benchmark-design.md`](../../docs/benchmark-design.md):

- Under the **synthetic driver** (recommended first), the MCP session serves the
  generated topology directly and this target is not on the benchmark path. It
  stays useful as the human-facing demonstration of what the gym is.
- Under the **browser driver** (fidelity mode), this becomes the live target the
  session drives headlessly, and it needs its own `package.json`, Next.js
  dependencies, and a rewrite of its imports to consume `@taxis-bench/core`
  instead of the local `lib/` it currently expects.

Do not wire it up before that decision is made — the import rewrite is the
expensive part and it differs between the two designs.

The components still import from a local `lib/entropy` and `lib/corpus`. Those
generators now live in `@taxis-bench/core`, with two intentional divergences
already applied there: `generateRun` throws on an unknown mission instead of
silently substituting one, and `randomSeed` is index-safe.
