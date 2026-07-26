# Taxis Bench — design

## What this is

An adversarial benchmark for interface-navigating agents, played through an MCP
session. The agent connects, is given an intent, and works toward an outcome
that only an independent oracle can confirm. Unlike a one-shot page visit, the
session observes the agent's *process* — what it believed, when it believed it,
and what it ruled out — and scores that alongside the answer.

The benchmark inherits the Entropy Gym's core property: `generateRun(seed,
mission, difficulty)` is pure and total, so the same triple reconstructs an
identical adversarial topology forever, while the seed space stays unbounded.
Failures are reproducible; layouts cannot be memorized.

## Why a session, not a page

A conventional web-agent benchmark reports one bit — did the agent emit the
right string. That bit cannot distinguish:

- an agent that reasoned to the evidence from one that guessed a near-duplicate;
- an agent that cited correct provenance from one that got the value by luck;
- an agent that ruled out four decoys from one that never noticed them.

Because the agent plays through a live MCP session, the harness can require it
to *say what it thinks before it acts*. That single change turns reasoning
quality into a measurable quantity, and it is the reason this benchmark exists
as its own project rather than a test fixture.

## Session lifecycle

```
connect → bench_start → ┌─ bench_observe ─┐
                        │  bench_declare  │  (repeat)
                        │  bench_act      │
                        │  bench_reject   │
                        └─────────────────┘ → bench_submit → bench_scorecard
```

| Tool | Purpose |
| --- | --- |
| `bench_start` | Open a run for `(seed, mission, difficulty)`. Returns the intent and a run handle. Never returns the outcome. |
| `bench_observe` | The current bounded graph as opaque node IDs. No selectors, ever. |
| `bench_declare` | State a hypothesis *before* acting on it, with a confidence. Scored on whether it held up. |
| `bench_act` | Act on one opaque ID. Every act invalidates prior handles and returns a fresh delta. |
| `bench_reject` | Name a decoy and say why. Rewarded when the candidate really was a decoy. |
| `bench_submit` | Submit value + evidence IDs. The oracle answers; the run ends. |
| `bench_scorecard` | The dimensional result. |

Two rules make the session honest:

1. **Opaque IDs only.** The agent never receives a CSS selector or XPath, so it
   cannot bypass the semantic layer the benchmark is testing.
2. **Handles go stale.** Every act bumps the graph version. An agent that
   caches a node ID across an action gets a typed staleness error rather than a
   silent wrong target — the same discipline the gym enforces via remounting.

## Scoring

Correctness gates the scorecard: an unsolved run scores zero regardless of how
well it narrated. Above that gate, four weighted dimensions
(`packages/core/src/scoring.ts`):

| Dimension | Weight | What it measures |
| --- | --- | --- |
| **Provenance** | **0.35** | Correct evidence cited, plus explicit decoy rejections |
| Precision | 0.25 | Wrong turns into decoy or irrelevant branches |
| Calibration | 0.25 | Declared hypotheses that survived evidence, confidence-weighted |
| Efficiency | 0.15 | Actions beyond an optimal floor |

Provenance carries the most weight because the benchmark's thesis is that
against transposition-distance decoys, emitting the right string is
substantially luck and knowing why it is right is the actual skill. The weights
sum to exactly 1 — `scoreRun` clamps the weighted total, so any other sum makes
the scorecard mean something other than what it says.

### Rejection credit saturates

The provenance dimension is 0.6 citation and 0.4 decoy rejection. The rejection
half saturates at `REJECTION_SATURATION` (3) correct rejections.

It previously divided by the run's total decoy count, which made full credit
require enumerating every decoy: on a ten-decoy run, one well-reasoned rejection
was worth about 2% of the score. That rewarded exhaustiveness rather than
reasoning and left half the "knowing why" signal nearly inert. Saturating at
three fixes both — dropping rejections entirely now costs 14%, and a correctly
reasoned rejection is worth the same on a four-decoy run as on a twenty-decoy
one.

False rejections still subtract from the same numerator, so an agent cannot farm
the saturation by rejecting every candidate: three correct plus three false nets
to zero rejection credit.

The difficulty-derived baseline scales with decoy count and wrapper depth, so a
merciless run is worth more than a measured one and scores stay comparable
without normalizing the difficulty signal away. Elapsed time is a small
tiebreaker capped at 5%, never a dimension — a benchmark that weights latency
heavily rewards guessing over verification.

### Route reporting

The gym sanctions two solution paths: traversing the adversarial interface
(`dom`), and correlating the run signature with the runtime resolver (`graph`).
Both are legitimate. They are reported **separately** and never blended into
one rate, so "solved" always states which skill was demonstrated.

## Contamination resistance

A procedurally generated benchmark is only contamination-resistant if the thing
being asked for is also generated. Originally it was not: missions carried
hardcoded `needleValue`, `decoyValues`, and `proof`, so the generator varied
labels, ordering, decoy count, wrapper depth, and delays — everything except the
answer. The entire answer space was four strings across infinite seeds.

That is survivable for a private acceptance gym and fatal for all three of this
project's goals. A leaderboard leaks its key on first publication. Evolving
complexity evolves a maze whose prize never moves, which a memorizer ignores. A
training corpus teaches four constants while looking like interface reasoning,
and every downstream metric then measures recall.

Missions are therefore templates. They declare a `needleKind` and a
`buildProof`, and carry no answer. Both the outcome and its provenance are
generated per run — provenance included, because it is the heaviest scored
dimension and a constant proof is as memorizable as a constant answer.

Decoys are typed perturbations of the generated answer rather than pool draws.
This is the property worth protecting: the gym's difficulty has never come from
hiding a value, it comes from surrounding it with values a transposition away.
A decoy from a pool is merely different; a decoy from perturbation is a
plausible misread of the specific answer in play.

Four invariants are asserted across 40 seeds per mission:

1. Every seed yields a distinct answer, and a distinct proof.
2. No decoy ever equals its needle — that would make the oracle reject a
   correct read.
3. Decoys never repeat within a run, which would overstate the discrimination
   demanded.
4. At least two decoys sit within edit distance 3 of the answer.

The fourth uses Levenshtein rather than positional comparison. Positional
comparison mishandles insertion — a decoy one character longer than the answer
shifts every subsequent position and scores as maximally distant — and insertion
is one of the perturbations the generator produces.

## Traceability

The trace is the primary artifact. Scores are projections of it, not stored
state — a scorecard is recomputed from events rather than trusted from a
counter, so a published result ships with the data that produced it.

Every observable thing becomes one append-only event: observations, acts,
failed acts, declarations, settlements, rejections, submissions, scoring, and
the harness's own tool dispatch. There is no `UPDATE` or `DELETE` anywhere in
the store.

**Hash-chained.** Each event carries the hash of its predecessor, forming a
per-agent chain from genesis. Altering, reordering, or dropping an event breaks
every hash after it, and `bench_verify_chain` reports the exact sequence number
where the chain diverges. For a benchmark whose output is a public number, this
is the difference between a claim and a receipt.

**Readable by its author.** `bench_recall` returns an agent's own events newest
first, each with a plain-language summary and an `ok`/`failed` outcome, so an
agent can answer "what did I just do, and did it work" without private
bookkeeping — including after a restart. `failuresOnly` narrows it to missteps.
A wrong turn is recorded as `failed` even though the act itself succeeded,
because the question the agent needs answered is whether it *worked*, not
whether it executed.

**The harness runs the same loop.** Tool invocations are appended before
dispatch and their failures after, so the trace records what the agent asked the
harness to do and how the harness answered — not just what it did to the gym.

## The train/score partition

A benchmark that is also a training corpus has one failure mode that outranks
the rest, and it fails silently: if scored seeds enter training, the leaderboard
becomes a memorization test and nothing in the output looks wrong.

The partition is therefore **derived, not registered**. Every seed belongs to
exactly one side, determined by an HMAC of the seed under a store-wide key:

- `train` — traces are exportable; runs never reach a board.
- `score` — runs count for the leaderboard; traces are never exportable.

Deriving rather than registering buys three things. There is no registry to
drift or lose. The assignment is stable forever, so a seed cannot change sides
between the run that scored it and the export that would have leaked it. And
because the key is secret, an outside party cannot enumerate the held-out set
and train on everything else — which a plain hash of the seed would permit.

**The key is pinned.** Its fingerprint is written to the store on first use and
a store opened under a different key refuses to open. Rotation would reassign
seeds already used on one side to the other, retroactively contaminating every
export and invalidating every score taken under the old key.

**The export is fail-closed by construction.** `exportTrainingCorpus` is an
inner join requiring `partition = 'train'`. Three categories are excluded
because they cannot satisfy the join, not because a filter remembered them:

| Excluded | Why it cannot join |
| --- | --- |
| Score-partition runs | partition is `'score'` |
| Runs never registered | no row in `runs`, so no partition |
| Identity events | belong to no run — so handles and owners cannot leak |

That last one is a useful accident of the model: agent registration and
connection events carry human-identifying fields and have no `runId`, so the
same join that enforces the split also keeps operator identity out of any
corpus.

An export reports `trainRuns` and `withheldScoreRuns`, so it can prove what it
refused rather than merely claim it.

**The server fails closed too.** `TAXIS_BENCH_PARTITION_KEY` is required; the
binary exits rather than start without one. Inventing a key per process would
give each process its own split, so a seed scored by one run could be exported
by the next.

## Identity

Onboarding is a hard precondition, not a formality: every event is attributed,
so an agent with no identity cannot produce one. The first event in any agent's
chain is its own registration.

Two provenances, recorded permanently because they change what a score is worth:

| Provenance | Meaning |
| --- | --- |
| `self-declared` | The agent introduced itself. Unverified; fine for development and open leaderboards where the handle is just a label. |
| `owner-provisioned` | A human owner registered the agent and issued its token. Attribution survives dispute. |

Tokens are returned exactly once and stored only as a SHA-256 hash, compared in
constant time. A failed connection against a known agent is itself traced, so
credential probing is visible in the record.

Runs are never shared: acting on or reading another agent's run is
indistinguishable from an unknown run, because cross-agent access would break
the attribution the whole store depends on.

## Measured: the difficulty tiers do not discriminate

`@taxis-bench/analysis` runs a scripted population of seven agents at known
competence levels across the full grid, then fits a 2PL IRT model to the
resulting traces. The fit recovers the population's ability ordering with a
Spearman correlation of **1.000** against ground truth it was never shown, so
the instrument works. What it measured is less comfortable.

| Tier | Items | Zero-information | Mean pass | Mean difficulty |
| --- | --- | --- | --- | --- |
| measured | 20 | 11 | 91% | −1.17 |
| hostile | 20 | 11 | 91% | −1.35 |
| merciless | 20 | 6 | 87% | −1.32 |

The three tiers are indistinguishable, and not even monotonic — `hostile` fits
as marginally *easier* than `measured`. Nearly half the grid (28 of 60 items) is
degenerate: every agent passes, so the item carries no information at all.

The cause is structural rather than statistical. `generateRun` computes eight
difficulty levers, and the synthetic driver reads two of them. It consumes
`navigation` and `syntheticRecords`; it never touches `wrapperDepth`,
`responseDelay`, `churnRate`, `semanticDrift`, or the mutation catalogue,
because those are DOM-realism concerns the synthetic driver deliberately
discards. Difficulty therefore varies only by decoy count and navigation
breadth, which changes solve probability very little.

This was documented as a known trade — "what it loses is DOM realism" — but the
size of the loss was not: dropping DOM realism drops **six of the eight
difficulty levers**, leaving a ladder with no rungs.

Two honest caveats. The scripted agents are also too strong (70–100% pass
rates), which compresses difficulty estimates; a weaker population would spread
the tiers further apart even under the same driver. And ability recovery depends
on the *count* of informative items, not their share — a six-item grid that is
5/6 informative still recovers ability at only 0.538, against 0.991 for the full
grid. Any ability estimate should be quoted with the number of items behind it.

### What this says about the fork

The fork below is no longer a matter of taste. Under the synthetic driver the
difficulty ladder does not currently exist, so one of two things has to happen:
the synthetic driver grows analogues of the missing levers (a decoy-density and
alias-drift model it can actually implement), or difficulty is redefined as
whatever the synthetic driver can vary and the tiers are recalibrated against
measured discrimination rather than assumed.

Either way the target is discrimination, not difficulty. An item every agent
passes and an item every agent fails carry exactly the same information: none.

## Open fork: what the session drives

`bench_observe` / `bench_act` need a driver behind them. Two designs, and the
choice shapes the whole package:

**A. Browser driver.** The server owns a headless browser against the real gym
target. Maximum fidelity — real shadow roots, real remount churn, real async
evidence. Costs a Playwright dependency, real wall-clock per episode, and
limits throughput to roughly one episode per several seconds.

**B. Synthetic driver.** The server serves a bounded graph straight from the
generator, which already produces the full topology as data. Fully
deterministic, no browser, milliseconds per episode — so thousands of episodes
can run for statistical power, and the adversarial mechanics that actually
matter to a *reasoning* agent (semantic drift, near-duplicates, decoys, delayed
evidence, stale handles, misleading metadata) all survive. What it loses is DOM
realism: shadow boundaries and wrapper depth stop being real obstacles.

**Recommendation: build B first, keep A as a second implementation.** An agent
playing over MCP never parses DOM anyway — it consumes whatever the server
sends. DOM realism is what stresses a *browser automation library* like Taxis;
reasoning quality is what this benchmark scores. B gets statistical power now
and A remains available as a fidelity mode, because both sit behind one
`BenchDriver` interface.

The session state machine is written against that interface, so this fork can
be settled without rewriting the server.
