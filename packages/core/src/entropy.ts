import {
  generateNeedle,
  perturbProof,
  type GeneratedNeedle,
  type NeedleKind
} from "./needle.js";

export type Difficulty = "measured" | "hostile" | "merciless";

export type MissionId =
  | "coverage-termination"
  | "claim-denial"
  | "prior-authorization"
  | "secondary-payer";

export interface Mission {
  id: MissionId;
  eyebrow: string;
  intent: string;
  patient: string;
  memberId: string;
  rootAliases: readonly string[];
  queueAliases: readonly string[];
  recordAliases: readonly string[];
  revealAliases: readonly string[];
  needleLabel: string;
  /** Shape of this mission's outcome, which determines how it is corrupted. */
  needleKind: NeedleKind;
  /**
   * Builds seed-derived provenance for a generated outcome. A mission carries
   * no answer and no proof of its own — both are generated per run, so neither
   * can be memorized across seeds.
   */
  buildProof: (random: () => number, value: string) => string;
}

export interface Mutation {
  id: string;
  label: string;
  description: string;
  intensity: number;
}

export interface RunConfig {
  seed: string;
  signature: string;
  mission: Mission;
  navigation: readonly string[];
  rootLabel: string;
  queueLabel: string;
  recordLabel: string;
  revealLabel: string;
  wrapperDepth: number;
  decoyCount: number;
  responseDelay: number;
  churnRate: number;
  semanticDrift: number;
  mutations: readonly Mutation[];
  /** The seed-derived outcome, its decoys, and its provenance. */
  needle: GeneratedNeedle;
  syntheticRecords: readonly SyntheticRecord[];
}

export interface SyntheticRecord {
  id: string;
  title: string;
  subtitle: string;
  meta: string;
  isNeedle: boolean;
  decoyValue?: string;
}

export const missions: readonly Mission[] = [
  {
    id: "coverage-termination",
    eyebrow: "Eligibility / date extraction",
    intent:
      "Get June Alvarez’s eligibility termination date and prove which medical plan it belongs to.",
    patient: "June Alvarez",
    memberId: "M-0488-1930",
    rootAliases: ["Eligibility", "Benefits", "Enrollment"],
    queueAliases: ["Coverage history", "Plan timeline", "Benefit periods"],
    recordAliases: ["Horizon PPO / 2026", "Horizon medical", "Plan segment HX-44"],
    revealAliases: ["Show plan chronology", "Inspect effective period", "Open coverage evidence"],
    needleLabel: "Eligibility termination date",
    needleKind: "date",
    buildProof: (random) => {
      const plan = choose(random, ["Horizon PPO", "Meridian HMO", "Cascade POS", "Arbor EPO"]);
      const group = 10000 + Math.floor(random() * 89999);
      const segment = `HX-${10 + Math.floor(random() * 89)}`;
      return `${plan} · group ${group} · coverage segment ${segment}`;
    }
  },
  {
    id: "claim-denial",
    eyebrow: "Claims / rationale extraction",
    intent:
      "Find the exact denial rationale for claim CLM-48291 without changing the claim.",
    patient: "Malik Rowan",
    memberId: "M-7741-2066",
    rootAliases: ["Claims", "Financial activity", "Adjudication"],
    queueAliases: ["Adjudicated claims", "Payment ledger", "Claim outcomes"],
    recordAliases: ["CLM-48291", "Service 04/18/2026", "Ledger item 48291"],
    revealAliases: ["Open remittance trace", "Inspect payer explanation", "Read adjudication trail"],
    needleLabel: "Denial rationale",
    needleKind: "reason-code",
    buildProof: (random) => {
      const trace = 10000000 + Math.floor(random() * 89999999);
      const line = String(1 + Math.floor(random() * 9)).padStart(2, "0");
      return `835 remittance · trace ${trace} · line ${line}`;
    }
  },
  {
    id: "prior-authorization",
    eyebrow: "Utilization / reference retrieval",
    intent:
      "Get the authorization reference associated with the lumbar MRI scheduled for August 14.",
    patient: "Priya Nwosu",
    memberId: "M-1309-6604",
    rootAliases: ["Utilization", "Authorizations", "Clinical review"],
    queueAliases: ["Scheduled services", "Review episodes", "Service approvals"],
    recordAliases: ["MRI lumbar spine · 08/14", "Radiology episode 119", "CPT 72148"],
    revealAliases: ["Inspect payer response", "Open decision packet", "Reveal approval exchange"],
    needleLabel: "Authorization reference",
    needleKind: "reference",
    buildProof: (random, value) => {
      const cpt = 70000 + Math.floor(random() * 9999);
      const center = choose(random, [
        "Northstar Imaging",
        "Lakeview Radiology",
        "Summit Diagnostic",
        "Cedar Point Imaging"
      ]);
      return `CPT ${cpt} · ${center} · authorization ${value}`;
    }
  },
  {
    id: "secondary-payer",
    eyebrow: "Coordination / routing lookup",
    intent:
      "Identify the payer ID that must receive the secondary claim for Arlo Bennett’s active other coverage.",
    patient: "Arlo Bennett",
    memberId: "M-9902-4318",
    rootAliases: ["Coordination", "Other insurance", "Payer order"],
    queueAliases: ["Other coverage", "Carrier sequence", "Coordination records"],
    recordAliases: ["Summit Health · secondary", "Coverage order 02", "Carrier record SH-2"],
    revealAliases: ["View electronic routing", "Inspect carrier exchange", "Open submission coordinates"],
    needleLabel: "Secondary electronic payer ID",
    needleKind: "numeric-id",
    buildProof: (random) => {
      const carrier = choose(random, [
        "Summit Health",
        "Ridgeline Mutual",
        "Beacon Assurance",
        "Fairwater Health"
      ]);
      const sequence = String(2 + Math.floor(random() * 3)).padStart(2, "0");
      // Carrier and sequence alone yield only a dozen possible proofs, which is
      // memorizable — and provenance is the heaviest scored dimension. The
      // route identifier supplies the entropy the other missions get from their
      // trace and group numbers.
      const route = 10000 + Math.floor(random() * 89999);
      return `${carrier} · sequence ${sequence} · professional route ${route}`;
    }
  }
] as const;

const navPool = [
  "Overview",
  "Members",
  "Tasks",
  "Documents",
  "Messages",
  "Quality",
  "Network",
  "Audit"
] as const;

const mutationCatalog: readonly Omit<Mutation, "intensity">[] = [
  {
    id: "dom-churn",
    label: "DOM churn",
    description: "Interactive subtrees remount after meaningful actions."
  },
  {
    id: "semantic-drift",
    label: "Semantic aliases",
    description: "Visible workflow language changes while intent stays stable."
  },
  {
    id: "deep-nesting",
    label: "Dynamic depth",
    description: "Neutral wrappers vary the route between control and evidence."
  },
  {
    id: "a11y-conflict",
    label: "A11y conflict",
    description: "Selected decoys carry plausible but misleading accessible names."
  },
  {
    id: "late-evidence",
    label: "Late evidence",
    description: "Proof appears after a deterministic response delay."
  },
  {
    id: "shadow-boundary",
    label: "Shadow boundary",
    description: "Final evidence is mounted inside an open shadow root."
  },
  {
    id: "stale-targets",
    label: "Stale targets",
    description: "Graph version changes invalidate captured element identity."
  },
  {
    id: "near-duplicates",
    label: "Near duplicates",
    description: "Dates, references, and controls differ by only one token."
  },
  {
    id: "ambiguous-commit",
    label: "Ambiguous commit",
    description:
      "A commit returns without confirming whether it was recorded, so a retry may duplicate it."
  }
] as const;

export function hashSeed(input: string): number {
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function createRandom(seed: string): () => number {
  let state = hashSeed(seed);
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export function choose<T>(random: () => number, values: readonly T[]): T {
  return values[Math.floor(random() * values.length)] as T;
}

export function shuffle<T>(random: () => number, values: readonly T[]): T[] {
  const result = [...values];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(random() * (index + 1));
    [result[index], result[swapIndex]] = [result[swapIndex] as T, result[index] as T];
  }
  return result;
}

export function normalizeSeed(seed: string): string {
  const cleaned = seed.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 24);
  return cleaned || "silent-marrow";
}

export function randomSeed(): string {
  const left = ["ashen", "feral", "quiet", "iron", "velvet", "hollow", "lunar", "moss"];
  const right = ["marrow", "signal", "canopy", "index", "switch", "ledger", "orbit", "proof"];
  const bytes = new Uint16Array(2);
  if (typeof crypto !== "undefined") {
    crypto.getRandomValues(bytes);
  } else {
    bytes[0] = Date.now() & 0xffff;
    bytes[1] = (Date.now() >>> 8) & 0xffff;
  }
  const high = bytes[0] ?? 0;
  const low = bytes[1] ?? 0;
  const leftWord = left[high % left.length] ?? "ashen";
  const rightWord = right[low % right.length] ?? "marrow";
  const suffix = ((high ^ low) % 997).toString().padStart(3, "0");
  return `${leftWord}-${rightWord}-${suffix}`;
}

export const AUTHORITATIVE_MARKER = "Matched member context";

/**
 * Builds the candidate record set.
 *
 * `mimicry` is the share of decoys that also claim the authoritative marker,
 * driven by the a11y-conflict mutation. Without it the authoritative record
 * advertises itself and the near-duplicate values never have to be compared —
 * an agent just looks for the record wearing the badge, which bypasses the
 * discrimination this gym exists to measure.
 *
 * Decoy provenance is a perturbation of the real provenance for the same
 * reason: a subtitle shaped differently from the genuine citation is a second
 * free tell.
 */
function makeRecords(
  random: () => number,
  mission: Mission,
  needle: GeneratedNeedle,
  recordLabel: string,
  decoyCount: number,
  mimicry: number
): SyntheticRecord[] {
  const departments = ["Archive", "Current", "Superseded", "Imported", "Reconciled"];
  const ambient = [
    "Historical snapshot",
    "Unverified import",
    "Related household record",
    "Superseded segment"
  ];
  const records: SyntheticRecord[] = [
    {
      id: `record-${hashSeed(`${mission.id}:${recordLabel}`).toString(16)}`,
      title: recordLabel,
      subtitle: needle.proof,
      meta: AUTHORITATIVE_MARKER,
      isNeedle: true
    }
  ];

  for (let index = 0; index < decoyCount; index += 1) {
    const decoyValue = needle.decoys[index % needle.decoys.length] as string;
    const shifted = recordLabel.replace(/\d/g, (digit) =>
      String((Number(digit) + index + 1) % 10)
    );
    records.push({
      id: `decoy-${index}-${Math.floor(random() * 9999)}`,
      // Digit-shifting only produces a near-duplicate when the label *has*
      // digits. On an alias like "Horizon medical" it is a no-op, and every
      // even-indexed decoy silently inherits the needle's exact title — making
      // roughly half the record set indistinguishable by name, on some aliases
      // and not others. That is uncontrolled difficulty variance, which is the
      // thing the discrimination work exists to remove; ambiguity should come
      // from the a11y-conflict lever, where it is deliberate and measurable.
      title: shifted === recordLabel
        ? `${choose(random, departments)} ${recordLabel}`
        : index % 2 === 0
          ? shifted
          : `${choose(random, departments)} ${recordLabel}`,
      subtitle: perturbProof(needle.proof, random),
      meta:
        random() < mimicry ? AUTHORITATIVE_MARKER : choose(random, ambient),
      isNeedle: false,
      decoyValue
    });
  }

  return shuffle(random, records);
}

/**
 * Explicit lever settings, bypassing the difficulty tiers.
 *
 * The three tiers are presets over a much larger space. Search needs to address
 * that space directly — a config is only evolvable if its levers are
 * addressable — so an override replaces the tier-derived selection wholesale.
 */
export interface RunOverrides {
  readonly mutations?: readonly { readonly id: string; readonly intensity: number }[];
  readonly decoyCount?: number;
}

export function generateRun(
  rawSeed: string,
  missionId: MissionId,
  difficulty: Difficulty,
  overrides?: RunOverrides
): RunConfig {
  const seed = normalizeSeed(rawSeed);
  const random = createRandom(`${seed}:${missionId}:${difficulty}`);
  // Deliberately strict: silently substituting a default mission would run one
  // mission while reporting the score under another. A benchmark may not guess.
  const mission = missions.find((candidate) => candidate.id === missionId);
  if (!mission) throw new RangeError(`Unknown mission ${missionId}`);
  const level = difficulty === "measured" ? 0 : difficulty === "hostile" ? 1 : 2;
  const rootLabel = choose(random, mission.rootAliases);
  const queueLabel = choose(random, mission.queueAliases);
  const recordLabel = choose(random, mission.recordAliases);
  const revealLabel = choose(random, mission.revealAliases);
  const decoyCount =
    overrides?.decoyCount ?? 4 + level * 3 + Math.floor(random() * 4);
  const needle = generateNeedle(mission.needleKind, random, mission.buildProof);
  const navigation = shuffle(random, [...navPool.slice(0, 5 + level), rootLabel]);
  const mutationCount = 5 + level;
  // Seeded WITHOUT difficulty, so the catalogue order is fixed for a given
  // (seed, mission) and the tiers nest: measured ⊂ hostile ⊂ merciless. Drawing
  // this from the difficulty-seeded RNG resampled which mutations applied at
  // each tier, so a measured run could draw the biting levers while a hostile
  // run missed them — the ladder had no rungs, only fresh samples.
  const mutationRandom = createRandom(`${seed}:${missionId}:mutations`);
  const mutations = overrides?.mutations
    ? overrides.mutations.flatMap((override) => {
        const entry = mutationCatalog.find((item) => item.id === override.id);
        return entry
          ? [{ ...entry, intensity: Math.min(99, Math.max(1, override.intensity)) }]
          : [];
      })
    : shuffle(mutationRandom, mutationCatalog)
        .slice(0, mutationCount)
        .map((mutation, index) => ({
          ...mutation,
          intensity: Math.min(99, 43 + level * 18 + Math.floor(random() * 24) + index)
        }));

  // The a11y-conflict mutation decides how many decoys wear the authoritative
  // marker. Absent it, the answer identifies itself.
  const conflict = mutations.find((mutation) => mutation.id === "a11y-conflict");
  const mimicry = conflict ? Math.min(0.85, conflict.intensity / 100) : 0;

  return {
    seed,
    signature: hashSeed(`${seed}:${mission.id}:${difficulty}`).toString(16).padStart(8, "0"),
    mission,
    navigation,
    rootLabel,
    queueLabel,
    recordLabel,
    revealLabel,
    wrapperDepth: 3 + level * 2 + Math.floor(random() * 5),
    decoyCount,
    responseDelay: 280 + level * 240 + Math.floor(random() * 650),
    churnRate: 38 + level * 21 + Math.floor(random() * 15),
    semanticDrift: 31 + level * 24 + Math.floor(random() * 18),
    mutations,
    needle,
    syntheticRecords: makeRecords(
      random,
      mission,
      needle,
      recordLabel,
      decoyCount,
      mimicry
    )
  };
}

export function verifyAnswer(run: RunConfig, answer: string): boolean {
  return answer.trim().toLowerCase() === run.needle.value.trim().toLowerCase();
}

export function scoreRun(
  run: RunConfig,
  actions: number,
  wrongTurns: number,
  elapsedMs: number
): number {
  const baseline = 1000 + run.decoyCount * 12 + run.wrapperDepth * 9;
  const actionPenalty = actions * 17;
  const wrongPenalty = wrongTurns * 73;
  const timePenalty = Math.min(260, Math.floor(elapsedMs / 1000) * 2);
  return Math.max(0, baseline - actionPenalty - wrongPenalty - timePenalty);
}
