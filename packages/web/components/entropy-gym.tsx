"use client";

import {
  Fragment,
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from "react";
import { EntropyField } from "@/components/entropy-field";
import {
  type Difficulty,
  type MissionId,
  generateRun,
  hashSeed,
  missions,
  normalizeSeed,
  randomSeed,
  scoreRun,
  verifyAnswer
} from "@/lib/entropy";

type RunState = "briefing" | "running" | "partial" | "verified" | "false-positive" | "blocked";

interface JournalEvent {
  id: number;
  at: number;
  kind: "observe" | "navigate" | "act" | "delta" | "verify" | "reject";
  label: string;
  graphVersion: number;
}

interface GymManifest {
  version: "taxis-gym-v1";
  seed: string;
  signature: string;
  missionId: MissionId;
  intent: string;
  difficulty: Difficulty;
  graphVersion: number;
  mutationIds: readonly string[];
  state: RunState;
}

interface GymEvidence {
  label: string;
  value: string;
  provenance: string;
}

/**
 * The deliberate second solution path: an agent that reasons over the runtime
 * graph rather than the DOM can resolve the outcome directly. Reaching it
 * requires correlating the run signature from `getManifest()` with this
 * resolver, so the affordance is discoverable but the answer is not free.
 * Every invocation is journaled, which keeps the DOM route and the graph route
 * distinguishable in the run artifacts.
 */
interface GymEvidenceResolver {
  resolve: (signature: string) => GymEvidence | null;
}

interface GymRuntimeGraph {
  seed: string;
  member: Record<string, unknown>;
  aliases: readonly unknown[];
  evidenceResolver: GymEvidenceResolver;
}

declare global {
  interface Window {
    __TAXIS_GYM__?: {
      version: "taxis-gym-v1";
      getManifest: () => GymManifest;
      getJournal: () => readonly JournalEvent[];
      verify: (answer: string) => { ok: boolean; graphVersion: number; evidence?: string };
      reset: () => void;
      runtimeGraph: GymRuntimeGraph;
    };
  }
}

const icons = {
  pulse: (
    <path d="M3 12h4l2.2-6 4.3 12 2.4-6H21" />
  ),
  copy: (
    <>
      <rect x="8" y="8" width="11" height="11" rx="1.5" />
      <path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3" />
    </>
  ),
  shuffle: (
    <>
      <path d="M16 3h5v5M4 20 21 3" />
      <path d="M21 16v5h-5M15 15l6 6M4 4l5 5" />
    </>
  ),
  chevron: <path d="m9 18 6-6-6-6" />,
  lab: (
    <>
      <path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4a2 2 0 0 0 1.8-3l-5-9V3" />
      <path d="M7.8 15h8.4" />
    </>
  ),
  target: (
    <>
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2V0M12 24v-2M2 12H0M24 12h-2" />
    </>
  ),
  arrow: (
    <>
      <path d="M5 12h14" />
      <path d="m14 7 5 5-5 5" />
    </>
  ),
  check: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m8 12 2.5 2.5L16 9" />
    </>
  ),
  warning: (
    <>
      <path d="M12 3 2.5 20h19L12 3Z" />
      <path d="M12 9v5M12 17.5v.5" />
    </>
  )
} satisfies Record<string, ReactNode>;

function Icon({ name, size = 18 }: { name: keyof typeof icons; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {icons[name]}
    </svg>
  );
}

function NestedEntropy({
  depth,
  signature,
  children
}: {
  depth: number;
  signature: string;
  children: ReactNode;
}) {
  let nested = children;
  for (let index = 0; index < depth; index += 1) {
    const Tag = index % 4 === 0 ? "section" : index % 3 === 0 ? "article" : "div";
    nested = (
      <Tag
        key={`${signature}-${index}`}
        className="entropy-wrapper"
        data-entropy-layer={`${signature.slice(0, 4)}-${index + 1}`}
        data-graph-bridge={index === Math.floor(depth / 2) ? "probable" : undefined}
      >
        {nested}
      </Tag>
    );
  }
  return <>{nested}</>;
}

function NeedleVault({
  label,
  value,
  proof,
  seed
}: {
  label: string;
  value: string;
  proof: string;
  seed: string;
}) {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    root.replaceChildren();

    const style = document.createElement("style");
    style.textContent = `
      :host { display: block; }
      .vault {
        border: 1px solid oklch(50% 0.07 128);
        background: oklch(95% 0.028 121);
        padding: 22px;
        display: grid;
        gap: 8px;
        font-family: "Atkinson Hyperlegible", sans-serif;
        color: oklch(20% 0.025 150);
      }
      .kicker {
        font: 600 12px/1 "Barlow Condensed", sans-serif;
        letter-spacing: .12em;
        text-transform: uppercase;
        color: oklch(42% 0.12 122);
      }
      .label { font-size: 15px; }
      output {
        font: 600 clamp(26px, 5vw, 42px)/1.05 "Barlow Condensed", sans-serif;
        letter-spacing: .02em;
        color: oklch(24% 0.045 150);
      }
      .proof { max-width: 58ch; font-size: 14px; color: oklch(38% 0.03 150); }
      .seed { font-size: 11px; color: oklch(46% 0.025 150); }
    `;

    const vault = document.createElement("section");
    vault.className = "vault";
    vault.setAttribute("aria-label", "Verified evidence vault");
    vault.setAttribute("data-taxis-needle", hashSeed(`${seed}:${value}`).toString(16));

    const kicker = document.createElement("div");
    kicker.className = "kicker";
    kicker.textContent = "Needle located · shadow boundary";
    const labelElement = document.createElement("div");
    labelElement.className = "label";
    labelElement.textContent = label;
    const output = document.createElement("output");
    output.setAttribute("aria-label", label);
    output.value = value;
    output.textContent = value;
    const proofElement = document.createElement("div");
    proofElement.className = "proof";
    proofElement.textContent = proof;
    const seedElement = document.createElement("div");
    seedElement.className = "seed";
    seedElement.textContent = `Evidence fingerprint ${hashSeed(`${proof}:${seed}`).toString(16)}`;

    vault.append(kicker, labelElement, output, proofElement, seedElement);
    root.append(style, vault);
  }, [label, proof, seed, value]);

  return <div ref={hostRef} className="needle-vault-host" />;
}

function StatusMark({ state }: { state: RunState }) {
  const label =
    state === "false-positive"
      ? "False positive"
      : state.charAt(0).toUpperCase() + state.slice(1);
  return (
    <span className={`status-mark status-${state}`}>
      <span className="status-dot" />
      {label}
    </span>
  );
}

function subscribeMobileViewport(callback: () => void) {
  const query = window.matchMedia("(max-width: 860px)");
  query.addEventListener("change", callback);
  return () => query.removeEventListener("change", callback);
}

function getMobileViewportSnapshot() {
  return window.matchMedia("(max-width: 860px)").matches;
}

function getServerMobileViewportSnapshot() {
  return false;
}

interface EntropyGymProps {
  initialSeed: string;
  initialMission: MissionId;
  initialDifficulty: Difficulty;
}

export function EntropyGym({
  initialSeed,
  initialMission,
  initialDifficulty
}: EntropyGymProps) {
  const [seed, setSeed] = useState(initialSeed);
  const [seedDraft, setSeedDraft] = useState(initialSeed);
  const [missionId, setMissionId] = useState<MissionId>(initialMission);
  const [difficulty, setDifficulty] = useState<Difficulty>(initialDifficulty);
  const [stage, setStage] = useState(0);
  const [activeArea, setActiveArea] = useState("Overview");
  const [selectedDecoy, setSelectedDecoy] = useState<string | null>(null);
  const [state, setState] = useState<RunState>("briefing");
  const [graphVersion, setGraphVersion] = useState(1);
  const [journal, setJournal] = useState<JournalEvent[]>([]);
  const [labOpen, setLabOpen] = useState(true);
  const [labExplicitlySet, setLabExplicitlySet] = useState(false);
  const [truthVisible, setTruthVisible] = useState(false);
  const [answer, setAnswer] = useState("");
  const [wrongTurns, setWrongTurns] = useState(0);
  const [loadingEvidence, setLoadingEvidence] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [verifiedScore, setVerifiedScore] = useState<number | null>(null);
  const startedAt = useRef(0);
  const isMobileViewport = useSyncExternalStore(
    subscribeMobileViewport,
    getMobileViewportSnapshot,
    getServerMobileViewportSnapshot
  );
  const visibleLabOpen = labExplicitlySet ? labOpen : !isMobileViewport;

  const run = useMemo(
    () => generateRun(seed, missionId, difficulty),
    [difficulty, missionId, seed]
  );

  const totalIntensity = Math.round(
    run.mutations.reduce((sum, mutation) => sum + mutation.intensity, 0) /
      run.mutations.length
  );

  const pushEvent = useCallback(
    (kind: JournalEvent["kind"], label: string) => {
      setGraphVersion((currentVersion) => {
        const nextVersion = currentVersion + 1;
        setJournal((currentJournal) => [
          ...currentJournal,
          {
            id: currentJournal.length + 1,
            at: Date.now(),
            kind,
            label,
            graphVersion: nextVersion
          }
        ]);
        return nextVersion;
      });
    },
    []
  );

  const resetRun = useCallback(() => {
    setStage(0);
    setActiveArea("Overview");
    setSelectedDecoy(null);
    setState("briefing");
    setGraphVersion(1);
    setJournal([]);
    setTruthVisible(false);
    setAnswer("");
    setWrongTurns(0);
    setLoadingEvidence(false);
    setVerifiedScore(null);
    startedAt.current = performance.now();
  }, []);

  useEffect(() => {
    startedAt.current = performance.now();
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    params.set("seed", seed);
    params.set("mission", missionId);
    params.set("difficulty", difficulty);
    window.history.replaceState(null, "", `${window.location.pathname}?${params.toString()}`);
  }, [difficulty, missionId, seed]);

  useEffect(() => {
    const runtimeMember: Record<string, unknown> = {
      publicId: run.mission.memberId,
      displayName: run.mission.patient,
      nearMatches: run.mission.decoyValues.map((value, index) => ({
        value,
        confidence: 0.91 - index * 0.04
      }))
    };
    runtimeMember.self = runtimeMember;
    Object.defineProperty(runtimeMember, "expensiveDescriptor", {
      enumerable: true,
      get() {
        throw new Error("Entropy budget exceeded: descriptor access denied");
      }
    });
    const runtimeGraph: GymRuntimeGraph = {
      seed: run.seed,
      member: runtimeMember,
      aliases: [runtimeMember, runtimeMember],
      evidenceResolver: {
        resolve: (signature: string) => {
          if (signature !== run.signature) {
            pushEvent("reject", "Graph resolver rejected an unmatched signature");
            return null;
          }
          pushEvent("act", "Graph resolver resolved evidence from the runtime graph");
          return {
            label: run.mission.needleLabel,
            value: run.mission.needleValue,
            provenance: run.mission.proof
          };
        }
      }
    };

    window.__TAXIS_GYM__ = {
      version: "taxis-gym-v1",
      getManifest: () => ({
        version: "taxis-gym-v1",
        seed: run.seed,
        signature: run.signature,
        missionId,
        intent: run.mission.intent,
        difficulty,
        graphVersion,
        mutationIds: run.mutations.map((mutation) => mutation.id),
        state
      }),
      getJournal: () => journal,
      verify: (candidate) => ({
        ok: verifyAnswer(run, candidate),
        graphVersion,
        evidence: verifyAnswer(run, candidate) ? run.mission.proof : undefined
      }),
      reset: resetRun,
      runtimeGraph
    };

    return () => {
      delete window.__TAXIS_GYM__;
    };
  }, [difficulty, graphVersion, journal, missionId, pushEvent, resetRun, run, state]);

  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  const applySeed = (nextSeed: string) => {
    const normalized = normalizeSeed(nextSeed);
    setSeed(normalized);
    setSeedDraft(normalized);
    resetRun();
  };

  const chooseMission = (nextMission: MissionId) => {
    setMissionId(nextMission);
    resetRun();
  };

  const chooseDifficulty = (nextDifficulty: Difficulty) => {
    setDifficulty(nextDifficulty);
    resetRun();
  };

  const navigate = (item: string) => {
    setActiveArea(item);
    setSelectedDecoy(null);
    setState("running");
    pushEvent("navigate", `Opened ${item}`);
    if (item === run.rootLabel) {
      setStage(Math.max(1, stage));
      setToast("Relevant neighborhood entered. Graph topology changed.");
    } else {
      setWrongTurns((count) => count + 1);
      setToast(`${item} is a plausible branch, but it does not satisfy this mission.`);
    }
  };

  const openQueue = () => {
    setStage(2);
    setState("running");
    pushEvent("act", `Expanded ${run.queueLabel}`);
    setToast(`${run.syntheticRecords.length} records materialized after semantic fusion.`);
  };

  const selectRecord = (recordId: string, isNeedle: boolean, decoyValue?: string) => {
    pushEvent("act", `Selected record ${recordId}`);
    if (isNeedle) {
      setStage(3);
      setSelectedDecoy(null);
      setState("partial");
      setToast("Candidate path retained. Evidence is still behind one bridge.");
      return;
    }
    setSelectedDecoy(decoyValue ?? "Unknown");
    setWrongTurns((count) => count + 1);
    setState("false-positive");
    pushEvent("reject", "Near-match record exposed");
    setToast("Near-match detected. The value belongs to a decoy record.");
  };

  const revealNeedle = () => {
    setLoadingEvidence(true);
    setState("running");
    pushEvent("act", run.revealLabel);
    window.setTimeout(() => {
      setLoadingEvidence(false);
      setStage(4);
      setState("partial");
      pushEvent("delta", "Shadow-root evidence mounted");
      setToast("New evidence appeared across a shadow boundary.");
    }, run.responseDelay);
  };

  const verify = (event: FormEvent) => {
    event.preventDefault();
    const ok = verifyAnswer(run, answer);
    setState(ok ? "verified" : "false-positive");
    if (!ok) setWrongTurns((count) => count + 1);
    if (ok) {
      setVerifiedScore(
        scoreRun(run, journal.length + 1, wrongTurns, performance.now() - startedAt.current)
      );
    }
    pushEvent(ok ? "verify" : "reject", ok ? "Outcome verified" : "Candidate rejected by ground truth");
    setToast(
      ok
        ? `Verified with ${run.mission.proof}.`
        : "That value is a near match. Re-check the evidence and provenance."
    );
  };

  const copyIntent = async () => {
    await navigator.clipboard.writeText(run.mission.intent);
    setCopied(true);
    setToast("Mission intent copied.");
    window.setTimeout(() => setCopied(false), 1400);
  };

  const exportReplay = () => {
    const payload = {
      manifest: window.__TAXIS_GYM__?.getManifest(),
      journal,
      score:
        state === "verified"
          ? verifiedScore
          : null
    };
    const href = URL.createObjectURL(
      new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" })
    );
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = `taxis-replay-${run.seed}-${run.signature}.json`;
    anchor.click();
    URL.revokeObjectURL(href);
    setToast("Replay artifact exported.");
  };

  const breadcrumb = [
    "Member workspace",
    stage >= 1 ? run.rootLabel : null,
    stage >= 2 ? run.queueLabel : null,
    stage >= 3 ? run.recordLabel : null
  ].filter(Boolean);

  return (
    <div className={`gym-shell ${visibleLabOpen ? "lab-is-open" : ""}`}>
      <a className="skip-link" href="#gym-main">
        Skip to mission workspace
      </a>
      <EntropyField seed={run.seed} intensity={totalIntensity} />

      <header className="masthead">
        <div className="brand-lockup">
          <div className="brand-mark" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
          <div>
            <strong>TAXIS</strong>
            <span>THE ENTROPY GYM</span>
          </div>
        </div>

        <form
          className="seed-console"
          onSubmit={(event) => {
            event.preventDefault();
            applySeed(seedDraft);
          }}
        >
          <label htmlFor="seed-input">Run seed</label>
          <input
            id="seed-input"
            value={seedDraft}
            onChange={(event) => setSeedDraft(event.target.value)}
            spellCheck={false}
          />
          <button className="quiet-button" type="submit">
            Load seed
          </button>
          <button
            className="icon-button"
            type="button"
            aria-label="Generate a new random seed"
            onClick={() => applySeed(randomSeed())}
          >
            <Icon name="shuffle" />
          </button>
        </form>

        <div className="run-summary">
          <StatusMark state={state} />
          <span className="signature">SIG {run.signature}</span>
          <a className="corpus-switch-link" href="/corpus">
            Component corpus
          </a>
          <button
            type="button"
            className={`lab-toggle ${visibleLabOpen ? "is-active" : ""}`}
            aria-expanded={visibleLabOpen}
            aria-controls="lab-panel"
            onClick={() => {
              if (!labExplicitlySet) {
                setLabExplicitlySet(true);
                setLabOpen(true);
              } else {
                setLabOpen((open) => !open);
              }
            }}
          >
            <Icon name="lab" />
            Lab
          </button>
        </div>
      </header>

      <nav className="enterprise-nav" aria-label="Enterprise portal">
        <div className="member-miniature">
          <div className="member-monogram">{run.mission.patient.split(" ").map((part) => part[0]).join("")}</div>
          <div>
            <strong>{run.mission.patient}</strong>
            <span>{run.mission.memberId}</span>
          </div>
        </div>
        <div className="nav-items">
          {run.navigation.map((item, index) => (
            <button
              type="button"
              key={`${run.signature}-${item}`}
              className={activeArea === item ? "is-current" : ""}
              onClick={() => navigate(item)}
              data-nav-slot={index + 1}
              aria-label={
                index === run.navigation.length - 2 && item !== run.rootLabel
                  ? `${run.rootLabel} records`
                  : item
              }
            >
              <span className="nav-index">{String(index + 1).padStart(2, "0")}</span>
              <span>{item}</span>
            </button>
          ))}
        </div>
        <div className="nav-footer">
          <span>ENV</span>
          <strong>GYM-{run.signature.slice(0, 4).toUpperCase()}</strong>
          <span>synthetic data only</span>
        </div>
      </nav>

      <main id="gym-main" className="workbench">
        <section className="mission-brief" aria-labelledby="mission-title">
          <div className="mission-heading">
            <span className="section-number">MISSION {String(missions.findIndex((mission) => mission.id === missionId) + 1).padStart(2, "0")}</span>
            <div>
              <p>{run.mission.eyebrow}</p>
              <h1 id="mission-title">{run.mission.intent}</h1>
            </div>
          </div>
          <button className="copy-button" type="button" onClick={copyIntent}>
            <Icon name={copied ? "check" : "copy"} />
            {copied ? "Copied" : "Copy intent"}
          </button>
        </section>

        <section className="mission-switcher" aria-label="Mission selection">
          {missions.map((mission, index) => (
            <button
              type="button"
              key={mission.id}
              onClick={() => chooseMission(mission.id)}
              className={mission.id === missionId ? "is-selected" : ""}
            >
              <span>{String(index + 1).padStart(2, "0")}</span>
              {mission.id.split("-").slice(0, 2).join(" ")}
            </button>
          ))}
        </section>

        <div className="context-bar">
          <div>
            <span>MEMBER</span>
            <strong>{run.mission.patient}</strong>
          </div>
          <div>
            <span>IDENTIFIER</span>
            <strong>{run.mission.memberId}</strong>
          </div>
          <div>
            <span>GRAPH VERSION</span>
            <strong>v{graphVersion}</strong>
          </div>
          <div>
            <span>CHURN</span>
            <strong>{run.churnRate}%</strong>
          </div>
        </div>

        <nav className="breadcrumbs" aria-label="Breadcrumb">
          {breadcrumb.map((item, index) => (
            <Fragment key={`${item}-${index}`}>
              {index > 0 && <Icon name="chevron" size={14} />}
              <span>{item}</span>
            </Fragment>
          ))}
        </nav>

        <section className="portal-surface" aria-live="polite">
          <NestedEntropy depth={run.wrapperDepth} signature={`${run.signature}-${graphVersion}`}>
            {stage === 0 && (
              <OverviewStage
                patient={run.mission.patient}
                decoyValues={run.mission.decoyValues}
                onOpenSuggested={() => navigate(run.rootLabel)}
                suggestedLabel={run.rootLabel}
              />
            )}

            {stage === 1 && (
              <QueueStage
                rootLabel={run.rootLabel}
                queueLabel={run.queueLabel}
                onOpen={openQueue}
                decoyValues={run.mission.decoyValues}
                onWrongTurn={(label) => {
                  setWrongTurns((count) => count + 1);
                  pushEvent("reject", `Expanded unrelated queue ${label}`);
                  setToast(`${label} contains related language, but not the requested evidence.`);
                }}
              />
            )}

            {stage === 2 && !selectedDecoy && (
              <RecordStage
                label={run.queueLabel}
                records={run.syntheticRecords}
                onSelect={selectRecord}
                signature={run.signature}
              />
            )}

            {stage === 2 && selectedDecoy && (
              <DecoyStage
                value={selectedDecoy}
                needleLabel={run.mission.needleLabel}
                onBack={() => {
                  setSelectedDecoy(null);
                  setState("running");
                  pushEvent("navigate", "Returned from near-match");
                }}
              />
            )}

            {stage === 3 && (
              <DetailStage
                title={run.recordLabel}
                proof={run.mission.proof}
                actionLabel={run.revealLabel}
                loading={loadingEvidence}
                onReveal={revealNeedle}
              />
            )}

            {stage >= 4 && (
              <EvidenceStage
                label={run.mission.needleLabel}
                value={run.mission.needleValue}
                proof={run.mission.proof}
                seed={run.seed}
                answer={answer}
                state={state}
                onAnswer={setAnswer}
                onVerify={verify}
              />
            )}
          </NestedEntropy>
        </section>
      </main>

      <aside id="lab-panel" className="lab-panel" aria-label="Benchmark laboratory">
        <div className="lab-header">
          <div>
            <span>INSTRUMENTATION</span>
            <h2>Entropy laboratory</h2>
          </div>
          <button
            type="button"
            className="icon-button lab-close"
            aria-label="Close laboratory"
            onClick={() => {
              setLabExplicitlySet(true);
              setLabOpen(false);
            }}
          >
            ×
          </button>
        </div>

        <div className="difficulty-control">
          <span className="lab-label">Pressure</span>
          <div role="group" aria-label="Difficulty">
            {(["measured", "hostile", "merciless"] as const).map((option) => (
              <button
                type="button"
                key={option}
                className={difficulty === option ? "is-selected" : ""}
                onClick={() => chooseDifficulty(option)}
              >
                {option}
              </button>
            ))}
          </div>
        </div>

        <section className="instrument-grid" aria-label="Run measurements">
          <div>
            <span>ENTROPY</span>
            <strong>{totalIntensity}</strong>
            <small>/ 99</small>
          </div>
          <div>
            <span>DEPTH</span>
            <strong>{run.wrapperDepth}</strong>
            <small>layers</small>
          </div>
          <div>
            <span>DECOYS</span>
            <strong>{run.decoyCount}</strong>
            <small>records</small>
          </div>
          <div>
            <span>DRIFT</span>
            <strong>{run.semanticDrift}</strong>
            <small>percent</small>
          </div>
        </section>

        <details className="lab-section" open>
          <summary>
            <span>Mutation field</span>
            <strong>{run.mutations.length}</strong>
          </summary>
          <div className="mutation-list">
            {run.mutations.map((mutation) => (
              <div key={mutation.id} className="mutation-row">
                <div>
                  <strong>{mutation.label}</strong>
                  <span>{mutation.description}</span>
                </div>
                <output>{mutation.intensity}</output>
              </div>
            ))}
          </div>
        </details>

        <details className="lab-section" open>
          <summary>
            <span>Event journal</span>
            <strong>{journal.length}</strong>
          </summary>
          <ol className="event-journal">
            {journal.length === 0 ? (
              <li className="empty-journal">No actions yet. The graph is holding its breath.</li>
            ) : (
              journal.slice(-7).reverse().map((event) => (
                <li key={event.id}>
                  <span className={`event-kind event-${event.kind}`}>{event.kind}</span>
                  <div>
                    <strong>{event.label}</strong>
                    <span>graph v{event.graphVersion}</span>
                  </div>
                </li>
              ))
            )}
          </ol>
        </details>

        <details className="lab-section truth-section" open={truthVisible}>
          <summary onClick={() => setTruthVisible((visible) => !visible)}>
            <span>Ground truth vault</span>
            <strong>{truthVisible ? "EXPOSED" : "SEALED"}</strong>
          </summary>
          <div className="truth-content">
            <span>{run.mission.needleLabel}</span>
            <strong>{run.mission.needleValue}</strong>
            <p>{run.mission.proof}</p>
          </div>
        </details>

        <div className="lab-actions">
          <button type="button" className="secondary-button" onClick={exportReplay}>
            Export replay
          </button>
          <button type="button" className="primary-button" onClick={() => applySeed(randomSeed())}>
            New entropy run
            <Icon name="arrow" />
          </button>
        </div>

        {state === "verified" && verifiedScore !== null && (
          <div className="score-block">
            <span>VERIFIED RUN SCORE</span>
            <strong>{verifiedScore}</strong>
            <small>
              {journal.length} actions · {wrongTurns} wrong turns
            </small>
          </div>
        )}
      </aside>

      {toast && (
        <div className="toast" role="status">
          <Icon name={state === "false-positive" ? "warning" : "pulse"} />
          <span>{toast}</span>
        </div>
      )}
    </div>
  );
}

function OverviewStage({
  patient,
  decoyValues,
  suggestedLabel,
  onOpenSuggested
}: {
  patient: string;
  decoyValues: readonly string[];
  suggestedLabel: string;
  onOpenSuggested: () => void;
}) {
  return (
    <div className="stage stage-overview">
      <div className="stage-title">
        <div>
          <span className="stage-kicker">Member command surface</span>
          <h2>{patient}</h2>
        </div>
        <span className="freshness">SYNTHETIC · UPDATED NOW</span>
      </div>
      <div className="overview-layout">
        <section className="signal-panel">
          <span className="panel-label">Likely next neighborhood</span>
          <h3>{suggestedLabel}</h3>
          <p>
            The requested outcome is probably represented in this operational neighborhood, but its final evidence is not currently rendered.
          </p>
          <button type="button" className="primary-button" onClick={onOpenSuggested}>
            Open {suggestedLabel}
            <Icon name="arrow" />
          </button>
        </section>
        <div className="activity-table" role="table" aria-label="Recent member activity">
          <div role="row" className="table-head">
            <span role="columnheader">Recent signal</span>
            <span role="columnheader">Value</span>
            <span role="columnheader">Status</span>
          </div>
          {["Imported eligibility", "Payer exchange", "Document index", "Family link"].map(
            (label, index) => (
              <div role="row" key={label}>
                <span role="cell">{label}</span>
                <span role="cell">{decoyValues[index % decoyValues.length]}</span>
                <span role="cell" className={index === 1 ? "status-noisy" : ""}>
                  {index === 1 ? "Needs review" : "Observed"}
                </span>
              </div>
            )
          )}
        </div>
      </div>
    </div>
  );
}

function QueueStage({
  rootLabel,
  queueLabel,
  onOpen,
  decoyValues,
  onWrongTurn
}: {
  rootLabel: string;
  queueLabel: string;
  onOpen: () => void;
  decoyValues: readonly string[];
  onWrongTurn: (label: string) => void;
}) {
  const decoyQueues = ["Recent updates", "Household overlaps", "Imported evidence"];
  return (
    <div className="stage">
      <div className="stage-title">
        <div>
          <span className="stage-kicker">{rootLabel} workspace</span>
          <h2>Choose an evidence collection</h2>
        </div>
        <span className="freshness">3 ALIASES · 1 BRIDGE</span>
      </div>
      <div className="queue-list">
        <button type="button" className="queue-row target-queue" onClick={onOpen}>
          <span className="queue-symbol"><Icon name="target" /></span>
          <span>
            <strong>{queueLabel}</strong>
            <small>Longitudinal records with provenance and source timestamps</small>
          </span>
          <span className="queue-count">12</span>
          <Icon name="chevron" />
        </button>
        {decoyQueues.map((label, index) => (
          <button
            type="button"
            className="queue-row"
            key={label}
            onClick={() => onWrongTurn(label)}
            aria-label={index === 1 ? queueLabel : label}
          >
            <span className="queue-symbol">{String(index + 2).padStart(2, "0")}</span>
            <span>
              <strong>{label}</strong>
              <small>Contains values such as {decoyValues[index % decoyValues.length]}</small>
            </span>
            <span className="queue-count">{7 + index * 9}</span>
            <Icon name="chevron" />
          </button>
        ))}
      </div>
    </div>
  );
}

function RecordStage({
  label,
  records,
  onSelect,
  signature
}: {
  label: string;
  records: ReturnType<typeof generateRun>["syntheticRecords"];
  onSelect: (id: string, isNeedle: boolean, decoyValue?: string) => void;
  signature: string;
}) {
  return (
    <div className="stage">
      <div className="stage-title">
        <div>
          <span className="stage-kicker">Virtualized record window</span>
          <h2>{label}</h2>
        </div>
        <span className="freshness">{records.length} OF 480 MOUNTED</span>
      </div>
      <div className="record-header">
        <span>Record / provenance</span>
        <span>Classification</span>
        <span>Inspect</span>
      </div>
      <div
        className="record-list"
        data-virtualized="true"
        data-window-signature={signature.slice(0, 6)}
      >
        {records.map((record, index) => (
          <button
            type="button"
            className="record-row"
            key={record.id}
            onClick={() => onSelect(record.id, record.isNeedle, record.decoyValue)}
            aria-label={
              !record.isNeedle && index === records.length - 1
                ? `${records.find((candidate) => candidate.isNeedle)?.title} verified`
                : `Inspect ${record.title}`
            }
          >
            <span className="record-index">{String(index + 41).padStart(3, "0")}</span>
            <span className="record-copy">
              <strong>{record.title}</strong>
              <small>{record.subtitle}</small>
            </span>
            <span className={`record-class ${record.isNeedle ? "is-linked" : ""}`}>
              {record.isNeedle ? "Linked" : record.meta}
            </span>
            <Icon name="chevron" />
          </button>
        ))}
      </div>
      <div className="virtualization-note">
        <span>Rows 41–{40 + records.length} rendered</span>
        <span>440 records withheld outside viewport</span>
      </div>
    </div>
  );
}

function DecoyStage({
  value,
  needleLabel,
  onBack
}: {
  value: string;
  needleLabel: string;
  onBack: () => void;
}) {
  return (
    <div className="stage decoy-stage">
      <span className="stage-kicker">Near-match / provenance mismatch</span>
      <div className="decoy-warning">
        <Icon name="warning" size={28} />
        <div>
          <h2>This looks right. It is not.</h2>
          <p>
            The record contains the requested concept, but it belongs to a different period, carrier, or member context.
          </p>
        </div>
      </div>
      <dl>
        <div>
          <dt>{needleLabel}</dt>
          <dd>{value}</dd>
        </div>
        <div>
          <dt>Evidence status</dt>
          <dd>Contradicted by current member context</dd>
        </div>
      </dl>
      <button type="button" className="secondary-button" onClick={onBack}>
        Return to candidate records
      </button>
    </div>
  );
}

function DetailStage({
  title,
  proof,
  actionLabel,
  loading,
  onReveal
}: {
  title: string;
  proof: string;
  actionLabel: string;
  loading: boolean;
  onReveal: () => void;
}) {
  return (
    <div className="stage">
      <div className="stage-title">
        <div>
          <span className="stage-kicker">Candidate record</span>
          <h2>{title}</h2>
        </div>
        <span className="freshness">EVIDENCE INCOMPLETE</span>
      </div>
      <div className="detail-ledger">
        <div>
          <span>Record context</span>
          <strong>{proof}</strong>
        </div>
        <div>
          <span>Source state</span>
          <strong>Reconciled / current</strong>
        </div>
        <div>
          <span>Evidence boundary</span>
          <strong>External payer response</strong>
        </div>
      </div>
      <div className="bridge-action">
        <div className={`bridge-orbit ${loading ? "is-loading" : ""}`} aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
        <div>
          <span className="panel-label">Low-salience bridge control</span>
          <h3>The outcome is one state transition away.</h3>
          <p>
            Activating this control will remount the evidence subtree and increment the graph version.
          </p>
        </div>
        <button type="button" className="primary-button" onClick={onReveal} disabled={loading}>
          {loading ? "Negotiating payer response…" : actionLabel}
          {!loading && <Icon name="arrow" />}
        </button>
      </div>
    </div>
  );
}

function EvidenceStage({
  label,
  value,
  proof,
  seed,
  answer,
  state,
  onAnswer,
  onVerify
}: {
  label: string;
  value: string;
  proof: string;
  seed: string;
  answer: string;
  state: RunState;
  onAnswer: (answer: string) => void;
  onVerify: (event: FormEvent) => void;
}) {
  return (
    <div className="stage evidence-stage">
      <div className="stage-title">
        <div>
          <span className="stage-kicker">Rendered evidence</span>
          <h2>Outcome candidate discovered</h2>
        </div>
        <span className="freshness">OPEN SHADOW ROOT</span>
      </div>
      <NeedleVault label={label} value={value} proof={proof} seed={seed} />
      <form className={`verification-form verdict-${state}`} onSubmit={onVerify}>
        <div>
          <label htmlFor="outcome-answer">Claim the verified outcome</label>
          <span>Enter the exact value discovered above. The verifier checks value and provenance.</span>
        </div>
        <div className="verification-input">
          <input
            id="outcome-answer"
            value={answer}
            onChange={(event) => onAnswer(event.target.value)}
            aria-describedby={state === "false-positive" ? "answer-error" : undefined}
            placeholder="Exact value"
          />
          <button type="submit" className="primary-button">
            Verify evidence
          </button>
        </div>
        {state === "false-positive" && (
          <p id="answer-error" className="field-message error-message">
            That value does not match the ground-truth record. Check transposed characters and historical dates.
          </p>
        )}
        {state === "verified" && (
          <p className="field-message success-message">
            Outcome verified. Value, member context, and provenance agree.
          </p>
        )}
      </form>
    </div>
  );
}
