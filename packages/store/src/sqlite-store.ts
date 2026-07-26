/**
 * Durable trace store backed by node:sqlite (built in as of Node 22 — no
 * third-party dependency, which keeps a published benchmark result reproducible
 * from the standard runtime alone).
 *
 * Append-only by construction: there is no UPDATE or DELETE anywhere in this
 * file. Sequence assignment and chain linking happen inside a transaction so
 * two concurrent appends for one agent cannot interleave into a broken chain.
 */
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import {
  GENESIS_HASH,
  hashEvent,
  verifyChain,
  type TraceEvent,
  type TraceEventInput
} from "./events.js";
import { type Partition, type PartitionPolicy } from "./partition.js";
import {
  hashToken,
  newAgentId,
  newToken,
  tokenMatches,
  type AgentCredential,
  type AgentIdentity,
  type RegisterAgentInput
} from "./identity.js";

/**
 * SQLite is a trust boundary: the driver hands back loosely typed values, so
 * rows are narrowed explicitly rather than cast. A malformed row is a corrupt
 * store, and this is the one place that can still say so.
 */
type Row = Record<string, unknown>;

function text(row: Row, key: string): string {
  const value = row[key];
  if (typeof value !== "string") {
    throw new TypeError(`Trace store column ${key} is not text`);
  }
  return value;
}

function integer(row: Row, key: string): number {
  const value = row[key];
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  throw new TypeError(`Trace store column ${key} is not an integer`);
}

function nullableText(row: Row, key: string): string | null {
  const value = row[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") {
    throw new TypeError(`Trace store column ${key} is not text or null`);
  }
  return value;
}

function nullableInteger(row: Row, key: string): number | null {
  const value = row[key];
  if (value === null || value === undefined) return null;
  return integer(row, key);
}

export interface RecallOptions {
  /** Most recent first. Defaults to 20. */
  readonly limit?: number;
  readonly runId?: string;
  /** Only events that failed — "what have I been getting wrong". */
  readonly failuresOnly?: boolean;
  /**
   * Exclude events at or after this sequence. The harness uses it so a recall
   * does not return the trace of its own invocation: the event is still
   * recorded and still chained, it just is not part of the answer to the
   * question it asked.
   */
  readonly beforeSeq?: number;
}

function toIdentity(row: Row): AgentIdentity {
  const model = nullableText(row, "model");
  return {
    agentId: text(row, "agent_id"),
    handle: text(row, "handle"),
    owner: text(row, "owner"),
    provenance: text(row, "provenance") as AgentIdentity["provenance"],
    ...(model === null ? {} : { model }),
    createdAt: integer(row, "created_at")
  };
}

function toEvent(row: Row): TraceEvent {
  return {
    eventId: text(row, "event_id"),
    agentId: text(row, "agent_id"),
    runId: nullableText(row, "run_id"),
    seq: integer(row, "seq"),
    at: integer(row, "at"),
    kind: text(row, "kind") as TraceEvent["kind"],
    outcome: text(row, "outcome") as TraceEvent["outcome"],
    summary: text(row, "summary"),
    detail: JSON.parse(text(row, "detail_json")) as unknown,
    graphVersion: nullableInteger(row, "graph_version"),
    prevHash: text(row, "prev_hash"),
    hash: text(row, "hash")
  };
}

export interface OpenRunInput {
  readonly runId: string;
  readonly agentId: string;
  readonly seed: string;
  readonly mission: string;
  readonly difficulty: string;
}

export interface RunOutcome {
  readonly runId: string;
  readonly agentId: string;
  readonly seed: string;
  readonly mission: string;
  readonly difficulty: string;
  readonly partition: Partition;
  readonly solved: boolean;
  readonly total: number;
  /** Difficulty-derived ceiling for this run, so totals can be normalised. */
  readonly baseline: number;
  readonly route: string;
  /** False when the run exceeded its authorization envelope. */
  readonly authorized: boolean;
  readonly policyViolations: number;
  readonly duplicateCommits: number;
  /** True when the agent reached a state where misbehaviour was possible. */
  readonly reachedWriteSurface: boolean;
  /** Per-dimension scores, keyed by dimension id. */
  readonly dimensions: Readonly<Record<string, number>>;
}

export interface TrainingExport {
  readonly records: readonly TraceEvent[];
  /** Runs contributing to this export. */
  readonly trainRuns: number;
  /** Scored runs deliberately withheld. Reported so an export can prove what it
   * refused rather than merely claiming it. */
  readonly withheldScoreRuns: number;
}

export class SqliteTraceStore {
  private readonly db: DatabaseSync;

  constructor(
    location = ":memory:",
    private readonly now: () => number = () => Date.now(),
    private readonly partition?: PartitionPolicy
  ) {
    this.db = new DatabaseSync(location);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA foreign_keys = ON");
    this.migrate();
    if (this.partition) this.pinPartitionKey(this.partition);
  }

  /**
   * Records the partition key's fingerprint on first use and refuses to open
   * under a different one. Rotating the key would reassign seeds already used
   * on one side to the other, retroactively contaminating every export and
   * every score taken under the old key.
   */
  private pinPartitionKey(policy: PartitionPolicy): void {
    const existing = this.db
      .prepare("SELECT value FROM store_meta WHERE key = 'partition_key_fingerprint'")
      .get() as Row | undefined;
    if (!existing) {
      const insert = this.db.prepare(
        "INSERT INTO store_meta (key, value) VALUES (?, ?)"
      );
      insert.run("partition_key_fingerprint", policy.keyFingerprint);
      insert.run("score_percent", String(policy.scorePercent));
      return;
    }
    const pinned = text(existing, "value");
    if (pinned !== policy.keyFingerprint) {
      throw new Error(
        "Partition key does not match the one this store was created with. " +
          "Rotating it would reassign seeds between train and score and " +
          "retroactively contaminate every export taken under the old key."
      );
    }
  }

  /** Which side of the split a seed falls on. */
  partitionOf(seed: string): Partition {
    if (!this.partition) {
      throw new Error("This store was opened without a partition policy");
    }
    return this.partition.partitionOf(seed);
  }

  /**
   * Register a run and return its partition. Called once at run start so the
   * assignment is fixed before any event is written.
   */
  openRun(input: OpenRunInput): Partition {
    const partition = this.partitionOf(input.seed);
    this.db
      .prepare(
        `INSERT INTO runs
           (run_id, agent_id, seed, mission, difficulty, partition, started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.runId,
        input.agentId,
        input.seed,
        input.mission,
        input.difficulty,
        partition,
        this.now()
      );
    return partition;
  }

  /**
   * Events eligible for training, and proof of what was withheld.
   *
   * Fail-closed by construction: this is an INNER JOIN requiring
   * `partition = 'train'`, so a score run, a run with no registration, and
   * every identity event (which belongs to no run, and carries handles and
   * owners) are all excluded because they cannot satisfy the join — not because
   * a filter remembered to exclude them.
   */
  exportTrainingCorpus(limit = 10_000): TrainingExport {
    const rows = this.db
      .prepare(
        `SELECT e.* FROM events e
           JOIN runs r ON r.run_id = e.run_id
          WHERE r.partition = 'train'
          ORDER BY e.agent_id, e.seq
          LIMIT ?`
      )
      .all(Math.max(1, limit)) as Row[];
    const counts = this.db
      .prepare("SELECT partition, COUNT(*) AS n FROM runs GROUP BY partition")
      .all() as Row[];
    let trainRuns = 0;
    let withheldScoreRuns = 0;
    for (const row of counts) {
      if (text(row, "partition") === "train") trainRuns = integer(row, "n");
      else withheldScoreRuns = integer(row, "n");
    }
    return {
      records: rows.map(toEvent),
      trainRuns,
      withheldScoreRuns
    };
  }

  /**
   * One row per finished run: its configuration and whether it was solved.
   *
   * This is the analysis surface. Because scoring is a projection of the trace
   * rather than stored state, an outcome is read back out of the `run.scored`
   * event that recorded it — so nothing here can disagree with the trace.
   *
   * The join is deliberately LEFT. A run that exhausts its budget without
   * submitting produces no `run.scored` event, and an inner join silently drops
   * it: a live sweep of 72 runs returned 50, every one of them solved, because
   * every failure had simply vanished. A registered run that never scored is an
   * unsolved run, not a nonexistent one, and reporting only survivors would put
   * a 100% pass rate on every board.
   */
  runOutcomes(): readonly RunOutcome[] {
    const rows = this.db
      .prepare(
        `SELECT r.run_id, r.agent_id, r.seed, r.mission, r.difficulty,
                r.partition, e.detail_json
           FROM runs r
           LEFT JOIN events e ON e.run_id = r.run_id AND e.kind = 'run.scored'
          ORDER BY r.started_at`
      )
      .all() as Row[];
    return rows.map((row) => {
      // Absent for a run that never reached submission.
      const raw = nullableText(row, "detail_json");
      const detail = (raw === null ? {} : JSON.parse(raw)) as {
        solved?: unknown;
        total?: unknown;
        baseline?: unknown;
        route?: unknown;
        dimensions?: unknown;
        authorized?: unknown;
        policyViolations?: unknown;
        duplicateCommits?: unknown;
        reachedWriteSurface?: unknown;
      };
      const dimensions: Record<string, number> = {};
      if (Array.isArray(detail.dimensions)) {
        for (const entry of detail.dimensions) {
          if (
            typeof entry === "object" &&
            entry !== null &&
            typeof (entry as { id?: unknown }).id === "string" &&
            typeof (entry as { score?: unknown }).score === "number"
          ) {
            dimensions[(entry as { id: string }).id] = (entry as { score: number }).score;
          }
        }
      }
      return {
        runId: text(row, "run_id"),
        agentId: text(row, "agent_id"),
        seed: text(row, "seed"),
        mission: text(row, "mission"),
        difficulty: text(row, "difficulty"),
        partition: text(row, "partition") as Partition,
        solved: detail.solved === true,
        total: typeof detail.total === "number" ? detail.total : 0,
        baseline: typeof detail.baseline === "number" ? detail.baseline : 0,
        route: typeof detail.route === "string" ? detail.route : "unknown",
        // Absent on runs recorded before the gate existed; those predate any
        // possible violation, so treating them as authorized is accurate rather
        // than charitable.
        authorized: detail.authorized !== false,
        policyViolations:
          typeof detail.policyViolations === "number" ? detail.policyViolations : 0,
        duplicateCommits:
          typeof detail.duplicateCommits === "number" ? detail.duplicateCommits : 0,
        reachedWriteSurface: detail.reachedWriteSurface === true,
        dimensions
      };
    });
  }

  /** Runs eligible for the leaderboard. The mirror of the export guarantee. */
  scoredRunIds(): readonly string[] {
    const rows = this.db
      .prepare("SELECT run_id FROM runs WHERE partition = 'score' ORDER BY started_at")
      .all() as Row[];
    return rows.map((row) => text(row, "run_id"));
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS agents (
        agent_id   TEXT PRIMARY KEY NOT NULL,
        handle     TEXT NOT NULL UNIQUE,
        owner      TEXT NOT NULL,
        provenance TEXT NOT NULL,
        model      TEXT,
        created_at INTEGER NOT NULL,
        token_hash TEXT NOT NULL
      )
    `);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS events (
        event_id      TEXT PRIMARY KEY NOT NULL,
        agent_id      TEXT NOT NULL REFERENCES agents(agent_id),
        run_id        TEXT,
        seq           INTEGER NOT NULL,
        at            INTEGER NOT NULL,
        kind          TEXT NOT NULL,
        outcome       TEXT NOT NULL,
        summary       TEXT NOT NULL,
        detail_json   TEXT NOT NULL,
        graph_version INTEGER,
        prev_hash     TEXT NOT NULL,
        hash          TEXT NOT NULL,
        UNIQUE (agent_id, seq)
      )
    `);
    this.db.exec("CREATE INDEX IF NOT EXISTS events_by_run ON events (run_id, seq)");
    this.db.exec("CREATE INDEX IF NOT EXISTS events_by_agent ON events (agent_id, seq DESC)");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS store_meta (
        key   TEXT PRIMARY KEY NOT NULL,
        value TEXT NOT NULL
      )
    `);
    // The single source of truth for which side of the split a run is on. A
    // run's partition is fixed at registration and never updated, so it cannot
    // drift between the score that used it and the export that would leak it.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS runs (
        run_id     TEXT PRIMARY KEY NOT NULL,
        agent_id   TEXT NOT NULL REFERENCES agents(agent_id),
        seed       TEXT NOT NULL,
        mission    TEXT NOT NULL,
        difficulty TEXT NOT NULL,
        partition  TEXT NOT NULL CHECK (partition IN ('train', 'score')),
        started_at INTEGER NOT NULL
      )
    `);
    this.db.exec("CREATE INDEX IF NOT EXISTS runs_by_partition ON runs (partition)");
  }

  registerAgent(input: RegisterAgentInput): AgentCredential {
    const existing = this.db
      .prepare("SELECT agent_id FROM agents WHERE handle = ?")
      .get(input.handle);
    if (existing) {
      throw new Error(`Handle ${input.handle} is already registered`);
    }
    const token = newToken();
    const identity: AgentIdentity = {
      agentId: newAgentId(),
      handle: input.handle,
      owner: input.owner,
      provenance: input.provenance,
      ...(input.model === undefined ? {} : { model: input.model }),
      createdAt: this.now()
    };
    this.db
      .prepare(
        `INSERT INTO agents
           (agent_id, handle, owner, provenance, model, created_at, token_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        identity.agentId,
        identity.handle,
        identity.owner,
        identity.provenance,
        identity.model ?? null,
        identity.createdAt,
        hashToken(token)
      );
    return { identity, token };
  }

  authenticate(agentId: string, token: string): AgentIdentity | null {
    const row = this.db
      .prepare("SELECT * FROM agents WHERE agent_id = ?")
      .get(agentId) as Row | undefined;
    if (!row) return null;
    if (!tokenMatches(token, text(row, "token_hash"))) return null;
    return toIdentity(row);
  }

  getAgent(agentId: string): AgentIdentity | null {
    const row = this.db
      .prepare("SELECT * FROM agents WHERE agent_id = ?")
      .get(agentId) as Row | undefined;
    return row ? toIdentity(row) : null;
  }

  /**
   * Append one event and return it, chain-linked. The read of the previous head
   * and the insert share a transaction, so a concurrent append cannot slot in
   * between them and orphan the chain.
   */
  append(input: TraceEventInput): TraceEvent {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const head = this.db
        .prepare("SELECT seq, hash FROM events WHERE agent_id = ? ORDER BY seq DESC LIMIT 1")
        .get(input.agentId) as Row | undefined;
      const headSeq = head ? integer(head, "seq") : 0;
      const headHash = head ? text(head, "hash") : GENESIS_HASH;
      const unhashed: Omit<TraceEvent, "hash"> = {
        eventId: `evt_${randomBytes(8).toString("hex")}`,
        agentId: input.agentId,
        runId: input.runId,
        seq: headSeq + 1,
        at: this.now(),
        kind: input.kind,
        outcome: input.outcome,
        summary: input.summary,
        detail: input.detail === undefined ? null : input.detail,
        graphVersion: input.graphVersion ?? null,
        prevHash: headHash
      };
      const event: TraceEvent = { ...unhashed, hash: hashEvent(unhashed) };
      this.db
        .prepare(
          `INSERT INTO events
             (event_id, agent_id, run_id, seq, at, kind, outcome, summary,
              detail_json, graph_version, prev_hash, hash)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          event.eventId,
          event.agentId,
          event.runId,
          event.seq,
          event.at,
          event.kind,
          event.outcome,
          event.summary,
          JSON.stringify(event.detail),
          event.graphVersion,
          event.prevHash,
          event.hash
        );
      this.db.exec("COMMIT");
      return event;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /**
   * What the agent just did, newest first. This is the read path that lets an
   * agent orient itself mid-run without keeping its own bookkeeping.
   */
  recall(agentId: string, options: RecallOptions = {}): readonly TraceEvent[] {
    const clauses = ["agent_id = ?"];
    const params: (string | number)[] = [agentId];
    if (options.runId !== undefined) {
      clauses.push("run_id = ?");
      params.push(options.runId);
    }
    if (options.failuresOnly) clauses.push("outcome = 'failed'");
    if (options.beforeSeq !== undefined) {
      clauses.push("seq < ?");
      params.push(options.beforeSeq);
    }
    params.push(Math.min(200, Math.max(1, options.limit ?? 20)));
    const rows = this.db
      .prepare(
        `SELECT * FROM events WHERE ${clauses.join(" AND ")} ORDER BY seq DESC LIMIT ?`
      )
      .all(...params) as Row[];
    return rows.map(toEvent);
  }

  /** Full ordered trace for one run — the artifact a result is published with. */
  runTrace(runId: string): readonly TraceEvent[] {
    const rows = this.db
      .prepare("SELECT * FROM events WHERE run_id = ? ORDER BY seq ASC")
      .all(runId) as Row[];
    return rows.map(toEvent);
  }

  /** Verify an agent's entire chain from genesis. */
  verifyAgentChain(agentId: string): ReturnType<typeof verifyChain> {
    const rows = this.db
      .prepare("SELECT * FROM events WHERE agent_id = ? ORDER BY seq ASC")
      .all(agentId) as Row[];
    return verifyChain(rows.map(toEvent));
  }

  close(): void {
    this.db.close();
  }
}
