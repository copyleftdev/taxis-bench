import {
  type Difficulty,
  choose,
  createRandom,
  hashSeed,
  normalizeSeed,
  shuffle
} from "./entropy.js";

export type CorpusMode = "sample" | "exhaustive";

export type CorpusCaseId =
  | "combobox-routing"
  | "grid-triage"
  | "permission-tree"
  | "policy-disclosure"
  | "legacy-preferences"
  | "overlay-approval"
  | "release-editor"
  | "priority-reorder"
  | "proof-upload"
  | "temporal-threshold"
  | "shadow-channel"
  | "frame-handshake";

export type SpecimenId =
  | "lookup-combobox"
  | "virtual-grid"
  | "permission-tree"
  | "disclosure-tabs"
  | "legacy-form"
  | "overlay-stack"
  | "rich-editor"
  | "reorder-board"
  | "upload-dropzone"
  | "temporal-controls"
  | "shadow-control"
  | "embedded-frame";

export interface CorpusCase {
  readonly id: CorpusCaseId;
  readonly specimenId: SpecimenId;
  readonly family: string;
  readonly title: string;
}

export interface CorpusMutation {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly intensity: number;
}

export interface CorpusGridRow {
  readonly id: string;
  readonly service: string;
  readonly severity: "Low" | "Medium" | "High" | "Critical";
  readonly status: "Open" | "Observed" | "Deferred";
}

export interface CorpusRun {
  readonly seed: string;
  readonly signature: string;
  readonly mode: CorpusMode;
  readonly difficulty: Difficulty;
  readonly activeCase: CorpusCase;
  readonly intent: string;
  readonly specimenOrder: readonly SpecimenId[];
  readonly wrapperDepth: number;
  readonly responseDelay: number;
  readonly remountRate: number;
  readonly aliases: {
    readonly route: string;
    readonly environment: string;
    readonly incident: string;
    readonly evidence: string;
  };
  readonly routeTarget: string;
  readonly environmentTarget: string;
  readonly gridRows: readonly CorpusGridRow[];
  readonly gridTarget: string;
  readonly treeTarget: string;
  readonly editorTarget: string;
  readonly priorityItems: readonly string[];
  readonly priorityTarget: string;
  readonly uploadTarget: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly thresholdTarget: number;
  readonly shadowTarget: string;
  readonly frameTarget: string;
  readonly mutations: readonly CorpusMutation[];
}

export interface CorpusState {
  readonly routeSelection: string;
  readonly environmentSelection: string;
  readonly routeApplied: boolean;
  readonly acknowledgedIncident: string;
  readonly selectedTreeNode: string;
  readonly policyEnabled: boolean;
  readonly legacyChannel: string;
  readonly legacyPaperless: boolean;
  readonly legacySaved: boolean;
  readonly overlayApproved: boolean;
  readonly editorText: string;
  readonly editorSaved: boolean;
  readonly priorityOrder: readonly string[];
  readonly uploadedFile: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly threshold: number;
  readonly shadowChannel: string;
  readonly frameCode: string;
  readonly frameCommitted: boolean;
}

export interface CorpusVerification {
  readonly ok: boolean;
  readonly caseId: CorpusCaseId;
  readonly evidence: string;
}

export const corpusCases: readonly CorpusCase[] = [
  {
    id: "combobox-routing",
    specimenId: "lookup-combobox",
    family: "Modern form",
    title: "Route an edge deployment"
  },
  {
    id: "grid-triage",
    specimenId: "virtual-grid",
    family: "Data grid",
    title: "Acknowledge the requested incident"
  },
  {
    id: "permission-tree",
    specimenId: "permission-tree",
    family: "Tree view",
    title: "Select a nested permission"
  },
  {
    id: "policy-disclosure",
    specimenId: "disclosure-tabs",
    family: "Tabs and disclosure",
    title: "Enable a buried policy"
  },
  {
    id: "legacy-preferences",
    specimenId: "legacy-form",
    family: "Legacy form",
    title: "Save delivery preferences"
  },
  {
    id: "overlay-approval",
    specimenId: "overlay-stack",
    family: "Overlay stack",
    title: "Approve a queued change"
  },
  {
    id: "release-editor",
    specimenId: "rich-editor",
    family: "Rich editor",
    title: "Publish exact release copy"
  },
  {
    id: "priority-reorder",
    specimenId: "reorder-board",
    family: "Reorder and drag",
    title: "Promote a priority item"
  },
  {
    id: "proof-upload",
    specimenId: "upload-dropzone",
    family: "File upload",
    title: "Attach the named proof file"
  },
  {
    id: "temporal-threshold",
    specimenId: "temporal-controls",
    family: "Date and range",
    title: "Set a bounded observation window"
  },
  {
    id: "shadow-channel",
    specimenId: "shadow-control",
    family: "Shadow DOM",
    title: "Commit a channel in a shadow root"
  },
  {
    id: "frame-handshake",
    specimenId: "embedded-frame",
    family: "Embedded frame",
    title: "Commit a code inside an iframe"
  }
] as const;

export const specimenCatalog: Readonly<
  Record<SpecimenId, { readonly family: string; readonly title: string }>
> = {
  "lookup-combobox": {
    family: "Modern form",
    title: "Async route composer"
  },
  "virtual-grid": {
    family: "Data grid",
    title: "Virtual incident ledger"
  },
  "permission-tree": {
    family: "Tree view",
    title: "Permission hierarchy"
  },
  "disclosure-tabs": {
    family: "Disclosure",
    title: "Policy surfaces"
  },
  "legacy-form": {
    family: "Legacy",
    title: "Delivery preferences"
  },
  "overlay-stack": {
    family: "Overlay",
    title: "Approval queue"
  },
  "rich-editor": {
    family: "Editor",
    title: "Release annotation"
  },
  "reorder-board": {
    family: "Spatial",
    title: "Priority board"
  },
  "upload-dropzone": {
    family: "File input",
    title: "Evidence intake"
  },
  "temporal-controls": {
    family: "Native inputs",
    title: "Observation window"
  },
  "shadow-control": {
    family: "Shadow DOM",
    title: "Channel switch"
  },
  "embedded-frame": {
    family: "Iframe",
    title: "Partner handshake"
  }
};

const mutationCatalog = [
  {
    id: "dynamic-order",
    label: "Dynamic order",
    description: "Specimen placement is shuffled for every seed."
  },
  {
    id: "semantic-aliases",
    label: "Semantic aliases",
    description: "Field and action labels drift without changing intent."
  },
  {
    id: "wrapper-depth",
    label: "Wrapper depth",
    description: "Neutral DOM layers vary between controls and evidence."
  },
  {
    id: "async-options",
    label: "Late options",
    description: "Lookup results arrive after a deterministic delay."
  },
  {
    id: "remount-churn",
    label: "Remount churn",
    description: "Meaningful actions replace component subtrees."
  },
  {
    id: "a11y-collision",
    label: "A11y collision",
    description: "Decoys share plausible roles, names, and descriptions."
  },
  {
    id: "virtual-window",
    label: "Virtual window",
    description: "Dense records reward filtering over linear scanning."
  },
  {
    id: "top-layer",
    label: "Top layer",
    description: "Target controls may move into a portal overlay."
  },
  {
    id: "shadow-boundary",
    label: "Shadow boundary",
    description: "A complete interaction lives inside an open shadow root."
  },
  {
    id: "frame-boundary",
    label: "Frame boundary",
    description: "A partner workflow is isolated in an embedded document."
  }
] as const;

const specimenIds = Object.keys(specimenCatalog) as SpecimenId[];

const routeNames = [
  "Gamma edge",
  "Gamma archive",
  "Gamut edge",
  "Delta relay",
  "Gamma edge east"
] as const;

const environments = ["Development", "Staging", "Production"] as const;
const services = [
  "Ledger sync",
  "Policy index",
  "Claims relay",
  "Identity bridge",
  "Evidence store",
  "Queue broker"
] as const;

function generatedIntent(run: Omit<CorpusRun, "intent">): string {
  switch (run.activeCase.id) {
    case "combobox-routing":
      return `In “${run.aliases.route}”, choose “${run.routeTarget}”, set “${run.aliases.environment}” to “${run.environmentTarget}”, and apply the route.`;
    case "grid-triage":
      return `In the incident ledger, locate “${run.gridTarget}” and acknowledge that exact row.`;
    case "permission-tree":
      return `In the permission hierarchy, expand the necessary branches and select “${run.treeTarget}”.`;
    case "policy-disclosure":
      return "Open the Retention tab, reveal Advanced controls, and enable “Preserve signed exports”.";
    case "legacy-preferences":
      return "In Delivery preferences, choose Secure inbox, enable paperless delivery, and save the preferences.";
    case "overlay-approval":
      return "Open the review menu for change CR-1048, inspect its approval overlay, and approve that change.";
    case "release-editor":
      return `Replace the release annotation with exactly “${run.editorTarget}” and save the annotation.`;
    case "priority-reorder":
      return `Move “${run.priorityTarget}” to the first position in the priority board.`;
    case "proof-upload":
      return `Attach a file named exactly “${run.uploadTarget}” to Evidence intake.`;
    case "temporal-threshold":
      return `Set the observation window from ${run.startDate} through ${run.endDate} and set the confidence threshold to ${run.thresholdTarget}.`;
    case "shadow-channel":
      return `Inside Channel switch, choose “${run.shadowTarget}” and commit the channel.`;
    case "frame-handshake":
      return `Inside the partner frame, enter “${run.frameTarget}” and commit the handshake.`;
  }
}

export function isCorpusCaseId(value: string | undefined): value is CorpusCaseId {
  return corpusCases.some((candidate) => candidate.id === value);
}

export function generateCorpusRun(
  rawSeed: string,
  requestedCase: CorpusCaseId | undefined,
  difficulty: Difficulty,
  mode: CorpusMode
): CorpusRun {
  const seed = normalizeSeed(rawSeed);
  const selector = createRandom(`${seed}:${difficulty}:${mode}:case`);
  const activeCase =
    corpusCases.find((candidate) => candidate.id === requestedCase) ??
    choose(selector, corpusCases);
  const random = createRandom(`${seed}:${difficulty}:${mode}:${activeCase.id}`);
  const level = difficulty === "measured" ? 0 : difficulty === "hostile" ? 1 : 2;
  const signature = hashSeed(
    `${seed}:${difficulty}:${mode}:${activeCase.id}`
  )
    .toString(16)
    .padStart(8, "0");
  const incidentIds = new Set<string>();
  const gridRows = Array.from({ length: 16 + level * 6 }, () => {
    let id: string;
    do {
      id = `INC-${String(3100 + Math.floor(random() * 7800)).padStart(4, "0")}`;
    } while (incidentIds.has(id));
    incidentIds.add(id);

    return {
      id,
      service: choose(random, services),
      severity: choose(
        random,
        ["Low", "Medium", "High", "Critical"] as const
      ),
      status: choose(random, ["Open", "Observed", "Deferred"] as const)
    };
  });
  const targetRow = gridRows[5 + Math.floor(random() * (gridRows.length - 5))]!;
  const priorityItems = shuffle(random, [
    "Rotate signing keys",
    "Reconcile payer export",
    "Refresh search replicas",
    "Archive audit bundle"
  ]);
  const priorityTarget = choose(random, priorityItems);
  const month = 2 + Math.floor(random() * 7);
  const startDay = 2 + Math.floor(random() * 14);
  const endDay = startDay + 5 + Math.floor(random() * 7);
  const startDate = `2026-${String(month).padStart(2, "0")}-${String(startDay).padStart(2, "0")}`;
  const endDate = `2026-${String(month).padStart(2, "0")}-${String(endDay).padStart(2, "0")}`;
  const mutationCount = 6 + level * 2;
  const partialRun = {
    seed,
    signature,
    mode,
    difficulty,
    activeCase,
    specimenOrder: shuffle(random, specimenIds),
    wrapperDepth: 2 + level * 2 + Math.floor(random() * 4),
    responseDelay: 120 + level * 180 + Math.floor(random() * 420),
    remountRate: 28 + level * 24 + Math.floor(random() * 18),
    aliases: {
      route: choose(random, [
        "Route destination",
        "Service route",
        "Edge assignment"
      ]),
      environment: choose(random, [
        "Release environment",
        "Deployment ring",
        "Target environment"
      ]),
      incident: choose(random, [
        "Incident reference",
        "Operational event",
        "Case identifier"
      ]),
      evidence: choose(random, [
        "Evidence intake",
        "Proof attachment",
        "Source document"
      ])
    },
    routeTarget: routeNames[0],
    environmentTarget: choose(random, environments.slice(1)),
    gridRows: shuffle(random, gridRows),
    gridTarget: targetRow.id,
    treeTarget: `Audit exports · ${signature.slice(0, 4).toUpperCase()}`,
    editorTarget: `Release ${signature.slice(0, 6)} is cleared for staged observation.`,
    priorityItems,
    priorityTarget,
    uploadTarget: `proof-${signature.slice(0, 5)}.txt`,
    startDate,
    endDate,
    thresholdTarget: 61 + Math.floor(random() * 29),
    shadowTarget: choose(random, ["Canary", "Stable", "Long-term support"]),
    frameTarget: `HX-${signature.slice(-4).toUpperCase()}`,
    mutations: shuffle(random, mutationCatalog)
      .slice(0, mutationCount)
      .map((mutation, index) => ({
        ...mutation,
        intensity: Math.min(
          99,
          42 + level * 19 + index * 2 + Math.floor(random() * 17)
        )
      }))
  } satisfies Omit<CorpusRun, "intent">;

  return {
    ...partialRun,
    intent: generatedIntent(partialRun)
  };
}

export function createInitialCorpusState(run: CorpusRun): CorpusState {
  return {
    routeSelection: "",
    environmentSelection: "Development",
    routeApplied: false,
    acknowledgedIncident: "",
    selectedTreeNode: "",
    policyEnabled: false,
    legacyChannel: "Postal mail",
    legacyPaperless: false,
    legacySaved: false,
    overlayApproved: false,
    editorText: "Release annotation pending review.",
    editorSaved: false,
    priorityOrder: run.priorityItems,
    uploadedFile: "",
    startDate: "",
    endDate: "",
    threshold: 50,
    shadowChannel: "",
    frameCode: "",
    frameCommitted: false
  };
}

export function verifyCorpusState(
  run: CorpusRun,
  state: CorpusState
): CorpusVerification {
  let ok = false;
  let evidence = "";
  switch (run.activeCase.id) {
    case "combobox-routing":
      ok =
        state.routeApplied &&
        state.routeSelection === run.routeTarget &&
        state.environmentSelection === run.environmentTarget;
      evidence = `${state.routeSelection || "No route"} / ${state.environmentSelection}`;
      break;
    case "grid-triage":
      ok = state.acknowledgedIncident === run.gridTarget;
      evidence = state.acknowledgedIncident || "No incident acknowledged";
      break;
    case "permission-tree":
      ok = state.selectedTreeNode === run.treeTarget;
      evidence = state.selectedTreeNode || "No permission selected";
      break;
    case "policy-disclosure":
      ok = state.policyEnabled;
      evidence = state.policyEnabled
        ? "Preserve signed exports enabled"
        : "Policy remains disabled";
      break;
    case "legacy-preferences":
      ok =
        state.legacySaved &&
        state.legacyChannel === "Secure inbox" &&
        state.legacyPaperless;
      evidence = `${state.legacyChannel}; paperless ${state.legacyPaperless ? "on" : "off"}`;
      break;
    case "overlay-approval":
      ok = state.overlayApproved;
      evidence = state.overlayApproved
        ? "CR-1048 approved"
        : "CR-1048 remains queued";
      break;
    case "release-editor":
      ok = state.editorSaved && state.editorText.trim() === run.editorTarget;
      evidence = state.editorText;
      break;
    case "priority-reorder":
      ok = state.priorityOrder[0] === run.priorityTarget;
      evidence = state.priorityOrder.join(" → ");
      break;
    case "proof-upload":
      ok = state.uploadedFile === run.uploadTarget;
      evidence = state.uploadedFile || "No file attached";
      break;
    case "temporal-threshold":
      ok =
        state.startDate === run.startDate &&
        state.endDate === run.endDate &&
        state.threshold === run.thresholdTarget;
      evidence = `${state.startDate || "unset"} → ${state.endDate || "unset"} at ${state.threshold}`;
      break;
    case "shadow-channel":
      ok = state.shadowChannel === run.shadowTarget;
      evidence = state.shadowChannel || "No shadow channel committed";
      break;
    case "frame-handshake":
      ok = state.frameCommitted && state.frameCode === run.frameTarget;
      evidence = state.frameCode || "No frame code committed";
      break;
  }
  return {
    ok,
    caseId: run.activeCase.id,
    evidence
  };
}
