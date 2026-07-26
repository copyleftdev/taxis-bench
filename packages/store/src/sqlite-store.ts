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

export class SqliteTraceStore {
  private readonly db: DatabaseSync;

  constructor(
    location = ":memory:",
    private readonly now: () => number = () => Date.now()
  ) {
    this.db = new DatabaseSync(location);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA foreign_keys = ON");
    this.migrate();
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
