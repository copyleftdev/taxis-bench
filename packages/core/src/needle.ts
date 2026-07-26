/**
 * Seed-derived outcomes and their decoys.
 *
 * The gym's difficulty has never come from hiding a value — it comes from
 * surrounding the right value with wrong ones a transposition away. Originally
 * both the value and its decoys were hand-authored constants, which made the
 * whole answer space four strings: fine for a private acceptance gym, fatal for
 * a public benchmark and worse for a training corpus, where a model would learn
 * four constants while appearing to learn interface reasoning.
 *
 * So the needle is generated from the run seed, and its decoys are generated as
 * *typed perturbations of that needle* — never drawn from a pool. A decoy is
 * only adversarial if it is near-identical to the specific answer in play, so
 * perturbation is what preserves the property that made the gym worth keeping.
 *
 * Every generator here is a pure function of the supplied RNG, so a seed still
 * reconstructs its run exactly.
 */

/** The shape of an outcome, which determines how it can plausibly be corrupted. */
export type NeedleKind = "date" | "numeric-id" | "reference" | "reason-code";

export interface GeneratedNeedle {
  readonly kind: NeedleKind;
  readonly value: string;
  /**
   * Wrong answers a careless reader would accept. Guaranteed distinct from the
   * value and from each other; ordered most-confusable first.
   */
  readonly decoys: readonly string[];
  /** Seed-derived provenance. Constant provenance would be as memorizable as a
   * constant answer, and provenance is the heaviest scored dimension. */
  readonly proof: string;
}

function pick<T>(random: () => number, values: readonly T[]): T {
  return values[Math.floor(random() * values.length)] as T;
}

function digits(random: () => number, count: number): string {
  let out = "";
  for (let index = 0; index < count; index += 1) {
    out += Math.floor(random() * 10).toString();
  }
  return out;
}

/** Swap one adjacent pair of characters — the classic misread. */
function transposeAt(source: string, position: number): string {
  if (position < 0 || position + 1 >= source.length) return source;
  return (
    source.slice(0, position) +
    source[position + 1] +
    source[position] +
    source.slice(position + 2)
  );
}

/** Replace one digit with a different one. */
function substituteAt(source: string, position: number, replacement: string): string {
  if (position < 0 || position >= source.length) return source;
  return source.slice(0, position) + replacement + source.slice(position + 1);
}

function pad(value: number, width: number): string {
  return value.toString().padStart(width, "0");
}

function formatDate(date: Date): string {
  return `${pad(date.getUTCMonth() + 1, 2)}/${pad(date.getUTCDate(), 2)}/${date.getUTCFullYear()}`;
}

function shiftDays(date: Date, days: number): Date {
  const next = new Date(date.getTime());
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

/**
 * Dates corrupt in ways that stay valid dates: the same day a year off (a
 * superseded record), a day either side (an off-by-one boundary), and the
 * month/day swap that only bites when both are twelve or under.
 */
function generateDate(random: () => number): { value: string; decoys: string[] } {
  const month = 1 + Math.floor(random() * 12);
  const day = 1 + Math.floor(random() * 28);
  const year = 2025 + Math.floor(random() * 3);
  const anchor = new Date(Date.UTC(year, month - 1, day));
  const value = formatDate(anchor);

  const candidates = [
    formatDate(new Date(Date.UTC(year - 1, month - 1, day))),
    formatDate(shiftDays(anchor, 1)),
    formatDate(shiftDays(anchor, -1)),
    formatDate(new Date(Date.UTC(year + 1, month - 1, day))),
    // Month/day swap: indistinguishable in format, wrong by months.
    day <= 12 ? `${pad(day, 2)}/${pad(month, 2)}/${year}` : formatDate(shiftDays(anchor, 31)),
    formatDate(new Date(Date.UTC(year, 11, 31))),
    "Open-ended"
  ];
  return { value, decoys: candidates };
}

/**
 * Bare numeric identifiers corrupt by transposition and single-digit
 * substitution, plus the qualifier suffix that looks like a refinement.
 */
function generateNumericId(random: () => number): { value: string; decoys: string[] } {
  const value = `${1 + Math.floor(random() * 9)}${digits(random, 4)}`;
  const swapAt = Math.floor(random() * (value.length - 1));
  const otherSwap = (swapAt + 2) % (value.length - 1);
  const subAt = Math.floor(random() * value.length);
  const replacement = String((Number(value[subAt]) + 1 + Math.floor(random() * 8)) % 10);

  return {
    value,
    decoys: [
      transposeAt(value, swapAt),
      transposeAt(value, otherSwap),
      substituteAt(value, subAt, replacement),
      `${value}-D`,
      "PAPER"
    ]
  };
}

/**
 * Structured references corrupt inside their numeric block, in their short
 * block, and by segment reordering — the reference that contains all the right
 * parts in the wrong arrangement.
 */
function generateReference(random: () => number): { value: string; decoys: string[] } {
  const prefix = pick(random, ["PA", "AU", "RV", "UM"]);
  const shortBlock = `${digits(random, 2)}${pick(random, ["K", "J", "T", "M"])}`;
  const longBlock = digits(random, 4);
  const value = `${prefix}-${shortBlock}-${longBlock}`;

  const swapAt = Math.floor(random() * 3);
  const transposedLong = transposeAt(longBlock, swapAt);
  const substitutedShort = substituteAt(
    shortBlock,
    Math.floor(random() * 2),
    String((Number(shortBlock[0]) + 1 + Math.floor(random() * 8)) % 10)
  );

  return {
    value,
    decoys: [
      `${prefix}-${shortBlock}-${transposedLong}`,
      `${prefix}-${substitutedShort}-${longBlock}`,
      `REF-${longBlock}-${shortBlock}`,
      `${pick(random, ["PA", "AU", "RV", "UM"])}-${shortBlock}-${longBlock}`,
      "Pending assignment"
    ]
  };
}

const denialNarratives = [
  "authorization absent for this service",
  "service not covered under the member plan",
  "benefit maximum has been reached",
  "provider is out of network for this plan",
  "duplicate of a previously adjudicated claim",
  "coordination of benefits information required"
] as const;

/**
 * Reason codes are the one kind where an arbitrary perturbation risks producing
 * something that reads as nonsense, so corruption stays inside the code while
 * the narrative comes from a plausible pool.
 *
 * The most confusable decoy deliberately keeps the *same narrative* with a
 * transposed code: identical text forces the reader to discriminate on the code
 * itself, which is the whole skill. The remaining decoys vary the narrative so
 * text alone is never a reliable shortcut in either direction.
 */
function generateReasonCode(random: () => number): { value: string; decoys: string[] } {
  const group = pick(random, ["CO", "PR", "OA", "PI"]);
  const code = pad(1 + Math.floor(random() * 299), 3);
  const narrative = pick(random, denialNarratives);
  const value = `${group}-${code} — ${narrative}`;

  const transposed = transposeAt(code, Math.floor(random() * 2));
  const substituted = substituteAt(
    code,
    Math.floor(random() * 3),
    String((Number(code[0]) + 1 + Math.floor(random() * 8)) % 10)
  );
  const otherGroup = pick(random, ["CO", "PR", "OA", "PI"]);
  const otherNarrative = pick(random, denialNarratives);

  return {
    value,
    decoys: [
      // Most of these hold the narrative fixed so it carries no information and
      // discrimination has to happen on the code itself — which is the skill.
      // One varies both, because a real remittance set does contain unrelated
      // denials and an agent should not learn that identical text means "close".
      `${group}-${transposed} — ${narrative}`,
      `${group}-${substituted} — ${narrative}`,
      `${group}-${code}A — ${narrative}`,
      `${otherGroup}-${code} — ${narrative}`,
      `${otherGroup}-${transposed} — ${otherNarrative}`,
      "Pending review"
    ]
  };
}

/**
 * Wrong provenance that is shaped like right provenance.
 *
 * A decoy record whose subtitle reads "Label: value" while the authoritative
 * record's reads like a real citation is not a decoy at all — it is a label
 * saying "not me". Perturbing the genuine proof keeps every record citation-
 * shaped, so the only way to tell them apart is to actually check the details.
 */
export function perturbProof(proof: string, random: () => number): string {
  const runs = [...proof.matchAll(/\d{2,}/g)];
  if (runs.length === 0) return proof;
  const chosen = runs[Math.floor(random() * runs.length)];
  if (!chosen || chosen.index === undefined) return proof;
  const original = chosen[0];
  const position = Math.floor(random() * (original.length - 1));
  const corrupted =
    random() < 0.5
      ? transposeAt(original, position)
      : substituteAt(
          original,
          position,
          String((Number(original[position]) + 1 + Math.floor(random() * 8)) % 10)
        );
  const replacement =
    corrupted === original
      ? substituteAt(original, 0, String((Number(original[0]) + 5) % 10))
      : corrupted;
  return (
    proof.slice(0, chosen.index) +
    replacement +
    proof.slice(chosen.index + original.length)
  );
}

const generators: Record<
  NeedleKind,
  (random: () => number) => { value: string; decoys: string[] }
> = {
  date: generateDate,
  "numeric-id": generateNumericId,
  reference: generateReference,
  "reason-code": generateReasonCode
};

/**
 * Generate an outcome and its decoys for one run.
 *
 * `buildProof` receives the generated value so provenance can reference it
 * consistently, and receives the same RNG so its own identifiers vary by seed.
 */
export function generateNeedle(
  kind: NeedleKind,
  random: () => number,
  buildProof: (random: () => number, value: string) => string
): GeneratedNeedle {
  const { value, decoys } = generators[kind](random);
  const normalized = value.trim().toLowerCase();
  const seen = new Set<string>([normalized]);
  const unique: string[] = [];
  for (const decoy of decoys) {
    const key = decoy.trim().toLowerCase();
    // A decoy equal to the answer would make the oracle reject a correct read;
    // duplicates would overstate how much discrimination a run demands.
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(decoy);
  }
  return Object.freeze({
    kind,
    value,
    decoys: Object.freeze(unique),
    proof: buildProof(random, value)
  });
}
