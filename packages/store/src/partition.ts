/**
 * Train/score seed partitioning.
 *
 * A benchmark that is also a training corpus has one failure mode that matters
 * more than the rest, and it fails silently: if scored seeds enter training, the
 * leaderboard quietly becomes a memorization test and nothing in the output
 * looks wrong. No amount of care at export time fixes that, because by then the
 * question "was this seed ever scored?" has to be answered from memory.
 *
 * So the partition is *derived*, not registered. Every seed belongs to exactly
 * one side, determined by an HMAC of the seed under a store-wide key:
 *
 *   - `train` — traces may be exported for training; runs never reach a board.
 *   - `score` — runs count for the leaderboard; traces are never exportable.
 *
 * Deriving rather than registering buys three things. There is no registry to
 * drift out of sync or to lose. The assignment is stable forever, so a seed
 * cannot change sides between the run that scored it and the export that would
 * have leaked it. And because the key is secret, an outside party cannot
 * enumerate which seeds are held out and train on everything else.
 *
 * The key is pinned by fingerprint in the store on first use. Rotating it would
 * silently reassign seeds already used on one side to the other, so a store
 * opened under a different key refuses to open at all.
 */
import { createHmac, createHash } from "node:crypto";

export type Partition = "train" | "score";

export interface PartitionPolicy {
  /** Share of the seed space reserved for scoring, 0-100. */
  readonly scorePercent: number;
  /** SHA-256 of the key. Pinned in the store so rotation is detectable without
   * the key itself ever being persisted. */
  readonly keyFingerprint: string;
  partitionOf(seed: string): Partition;
}

const RESOLUTION = 10_000;

export function createPartitionPolicy(
  key: string,
  scorePercent = 20
): PartitionPolicy {
  if (key.trim().length < 16) {
    throw new TypeError("Partition key must contain at least 16 characters");
  }
  if (!Number.isFinite(scorePercent) || scorePercent < 0 || scorePercent > 100) {
    throw new RangeError("scorePercent must be between 0 and 100");
  }
  const threshold = Math.round((scorePercent / 100) * RESOLUTION);
  return Object.freeze({
    scorePercent,
    keyFingerprint: createHash("sha256").update(key).digest("hex"),
    partitionOf(seed: string): Partition {
      const digest = createHmac("sha256", key)
        .update(seed.trim().toLowerCase())
        .digest();
      // First four bytes as an unsigned int, folded into the resolution. Using
      // the HMAC rather than a plain hash is what keeps the split unguessable.
      const bucket = digest.readUInt32BE(0) % RESOLUTION;
      return bucket < threshold ? "score" : "train";
    }
  });
}
