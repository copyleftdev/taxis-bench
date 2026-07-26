/**
 * Agent identity.
 *
 * Nothing may be traced to "an agent" in the abstract — every event in the
 * store is attributed to a registered identity, so onboarding is a hard
 * precondition for playing, not a convenience.
 *
 * Two provenances are supported, and the distinction is recorded permanently
 * because it changes how much a score is worth:
 *
 *   - `self-declared`: the agent introduced itself. Cheap, unverified. Fine for
 *     development and for open leaderboards where the identity is just a label.
 *   - `owner-provisioned`: a human owner registered the agent ahead of time and
 *     handed it a token. The owner vouches for the identity, so results carry
 *     attribution that survives dispute.
 *
 * A benchmark that cannot say who produced a number cannot defend it, which is
 * why provenance travels with every run rather than living in a side table.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export type IdentityProvenance = "self-declared" | "owner-provisioned";

export interface AgentIdentity {
  readonly agentId: string;
  /** Human-facing label. Unique across the store. */
  readonly handle: string;
  /** Who vouches for this identity. Self-declared agents vouch for themselves. */
  readonly owner: string;
  readonly provenance: IdentityProvenance;
  readonly model?: string;
  readonly createdAt: number;
}

export interface RegisterAgentInput {
  readonly handle: string;
  readonly owner: string;
  readonly provenance: IdentityProvenance;
  readonly model?: string;
}

/**
 * Returned exactly once, at registration. The store keeps only a hash, so a
 * lost token cannot be recovered — it can only be re-issued by the owner.
 */
export interface AgentCredential {
  readonly identity: AgentIdentity;
  readonly token: string;
}

export function newAgentId(): string {
  return `agent_${randomBytes(8).toString("hex")}`;
}

export function newToken(): string {
  return `tbk_${randomBytes(24).toString("base64url")}`;
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Constant-time compare so token checks do not leak length or prefix. */
export function tokenMatches(token: string, expectedHash: string): boolean {
  const actual = Buffer.from(hashToken(token), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}
