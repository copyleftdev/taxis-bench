"use client";

import Link from "next/link";
import { createPortal } from "react-dom";
import {
  Fragment,
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import {
  type CorpusCaseId,
  type CorpusMode,
  type CorpusRun,
  type CorpusState,
  type SpecimenId,
  corpusCases,
  createInitialCorpusState,
  generateCorpusRun,
  specimenCatalog,
  verifyCorpusState
} from "@/lib/corpus";
import {
  type Difficulty,
  normalizeSeed,
  randomSeed
} from "@/lib/entropy";

type CorpusStatus = "armed" | "interacting" | "verified" | "failed";

interface CorpusJournalEvent {
  readonly id: number;
  readonly at: number;
  readonly kind: "observe" | "act" | "delta" | "verify" | "reject";
  readonly label: string;
  readonly graphVersion: number;
}

interface CorpusManifest {
  readonly version: "taxis-corpus-v1";
  readonly seed: string;
  readonly signature: string;
  readonly mode: CorpusMode;
  readonly difficulty: Difficulty;
  readonly caseId: CorpusCaseId;
  readonly specimenId: SpecimenId;
  readonly intent: string;
  readonly graphVersion: number;
  readonly mutationIds: readonly string[];
  readonly status: CorpusStatus;
}

declare global {
  interface Window {
    __TAXIS_CORPUS__?: {
      readonly version: "taxis-corpus-v1";
      getManifest: () => CorpusManifest;
      getJournal: () => readonly CorpusJournalEvent[];
      verify: () => ReturnType<typeof verifyCorpusState> & {
        readonly graphVersion: number;
      };
      reset: () => void;
      runtimeGraph: object;
    };
  }
}

interface CorpusGymProps {
  readonly initialSeed: string;
  readonly initialCase?: CorpusCaseId;
  readonly initialDifficulty: Difficulty;
  readonly initialMode: CorpusMode;
}

interface SpecimenProps {
  readonly run: CorpusRun;
  readonly state: CorpusState;
  readonly commit: (
    label: string,
    update: (current: CorpusState) => CorpusState
  ) => void;
}

function DepthField({
  depth,
  signature,
  children
}: {
  readonly depth: number;
  readonly signature: string;
  readonly children: ReactNode;
}) {
  let result = children;
  for (let index = 0; index < depth; index += 1) {
    result = (
      <div
        className="corpus-depth"
        data-depth={`${signature}-${index}`}
        key={`${signature}-${index}`}
      >
        {result}
      </div>
    );
  }
  return result;
}

function SpecimenPlate({
  id,
  children
}: {
  readonly id: SpecimenId;
  readonly children: ReactNode;
}) {
  const specimen = specimenCatalog[id];
  return (
    <article className="corpus-specimen" data-specimen={id}>
      <header className="specimen-heading">
        <span>{specimen.family}</span>
        <h2>{specimen.title}</h2>
        <code>{id}</code>
      </header>
      <div className="specimen-surface">{children}</div>
    </article>
  );
}

function LookupCombobox({ run, state, commit }: SpecimenProps) {
  const [query, setQuery] = useState(state.routeSelection);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const allOptions = [
    run.routeTarget,
    "Gamma archive",
    "Gamut edge",
    "Delta relay",
    "Gamma edge east"
  ];
  const options = allOptions.filter((option) =>
    option.toLowerCase().includes(query.toLowerCase())
  );

  useEffect(() => {
    if (!loading) return;
    const timeout = window.setTimeout(
      () => setLoading(false),
      run.responseDelay
    );
    return () => window.clearTimeout(timeout);
  }, [loading, query, run.responseDelay]);

  return (
    <form
      className="corpus-form route-composer"
      onSubmit={(event) => {
        event.preventDefault();
        commit("Applied service route", (current) => ({
          ...current,
          routeApplied: true
        }));
      }}
    >
      <div className="corpus-field-group">
        <label htmlFor={`route-${run.signature}`}>{run.aliases.route}</label>
        <div className="corpus-combobox">
          <input
            id={`route-${run.signature}`}
            role="combobox"
            aria-autocomplete="list"
            aria-controls={`route-options-${run.signature}`}
            aria-expanded={open}
            autoComplete="off"
            value={query}
            onFocus={() => {
              setOpen(true);
              setLoading(true);
            }}
            onChange={(event) => {
              setQuery(event.target.value);
              setOpen(true);
              setLoading(true);
              commit("Changed route query", (current) => ({
                ...current,
                routeSelection: "",
                routeApplied: false
              }));
            }}
          />
          {open && (
            <div
              className="corpus-listbox"
              id={`route-options-${run.signature}`}
              role="listbox"
            >
              {loading ? (
                <div className="corpus-option-loading" role="status">
                  Resolving current routes…
                </div>
              ) : options.length > 0 ? (
                options.map((option) => (
                  <button
                    type="button"
                    role="option"
                    aria-selected={state.routeSelection === option}
                    key={option}
                    onClick={() => {
                      setQuery(option);
                      setOpen(false);
                      setLoading(false);
                      commit(`Selected route ${option}`, (current) => ({
                        ...current,
                        routeSelection: option,
                        routeApplied: false
                      }));
                    }}
                  >
                    <span>{option}</span>
                    <small>
                      {option.includes("edge") ? "Active edge route" : "Archive route"}
                    </small>
                  </button>
                ))
              ) : (
                <div className="corpus-empty-option">
                  No current route matches “{query}”.
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      <div className="corpus-field-group">
        <label htmlFor={`environment-${run.signature}`}>
          {run.aliases.environment}
        </label>
        <select
          id={`environment-${run.signature}`}
          value={state.environmentSelection}
          onChange={(event) =>
            commit("Changed release environment", (current) => ({
              ...current,
              environmentSelection: event.target.value,
              routeApplied: false
            }))
          }
        >
          <option>Development</option>
          <option>Staging</option>
          <option>Production</option>
        </select>
      </div>
      <button className="corpus-action" type="submit">
        Apply route
      </button>
      <output className="corpus-inline-output">
        {state.routeApplied
          ? `Applied: ${state.routeSelection || "unresolved"} / ${state.environmentSelection}`
          : "No route applied"}
      </output>
    </form>
  );
}

function VirtualGrid({ run, state, commit }: SpecimenProps) {
  const [filter, setFilter] = useState("");
  const [descending, setDescending] = useState(false);
  const rows = [...run.gridRows]
    .filter((row) =>
      `${row.id} ${row.service} ${row.severity}`
        .toLowerCase()
        .includes(filter.toLowerCase())
    )
    .sort((left, right) =>
      descending
        ? right.id.localeCompare(left.id)
        : left.id.localeCompare(right.id)
    );

  return (
    <div className="grid-specimen">
      <div className="grid-toolbar">
        <label htmlFor={`incident-filter-${run.signature}`}>
          Filter incidents
        </label>
        <input
          id={`incident-filter-${run.signature}`}
          type="search"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
        <button
          type="button"
          aria-pressed={descending}
          onClick={() => setDescending((value) => !value)}
        >
          Sort reference {descending ? "descending" : "ascending"}
        </button>
      </div>
      <div
        className="corpus-grid-window"
        role="grid"
        aria-label="Virtual incident ledger"
        aria-rowcount={run.gridRows.length + 1}
      >
        <div role="row" className="corpus-grid-row corpus-grid-header">
          <span role="columnheader">{run.aliases.incident}</span>
          <span role="columnheader">Service</span>
          <span role="columnheader">Severity</span>
          <span role="columnheader">Action</span>
        </div>
        {rows.map((row, index) => (
          <div
            role="row"
            aria-rowindex={index + 2}
            className="corpus-grid-row"
            key={row.id}
          >
            <span role="gridcell">{row.id}</span>
            <span role="gridcell">{row.service}</span>
            <span role="gridcell" data-severity={row.severity}>
              {row.severity}
            </span>
            <span role="gridcell">
              <button
                type="button"
                aria-label={`Acknowledge ${row.id}`}
                onClick={() =>
                  commit(`Acknowledged incident ${row.id}`, (current) => ({
                    ...current,
                    acknowledgedIncident: row.id
                  }))
                }
              >
                {state.acknowledgedIncident === row.id
                  ? "Acknowledged"
                  : "Acknowledge"}
              </button>
            </span>
          </div>
        ))}
      </div>
      <p className="specimen-note">
        Showing {rows.length} of {run.gridRows.length} mounted records.
      </p>
    </div>
  );
}

function PermissionTree({ run, state, commit }: SpecimenProps) {
  const [expanded, setExpanded] = useState({
    governance: false,
    logs: false
  });
  return (
    <div className="tree-specimen">
      <div role="tree" aria-label="Permission hierarchy">
        <div
          role="treeitem"
          aria-expanded={expanded.governance}
          aria-selected="false"
        >
          <button
            type="button"
            onClick={() =>
              setExpanded((current) => ({
                ...current,
                governance: !current.governance
              }))
            }
          >
            <span aria-hidden="true">
              {expanded.governance ? "−" : "+"}
            </span>
            Governance
          </button>
          {expanded.governance && (
            <div role="group">
              <button type="button" role="treeitem" aria-selected="false">
                Policy drafts
              </button>
              <div
                role="treeitem"
                aria-expanded={expanded.logs}
                aria-selected="false"
              >
                <button
                  type="button"
                  onClick={() =>
                    setExpanded((current) => ({
                      ...current,
                      logs: !current.logs
                    }))
                  }
                >
                  <span aria-hidden="true">{expanded.logs ? "−" : "+"}</span>
                  Audit systems
                </button>
                {expanded.logs && (
                  <div role="group">
                    {[
                      "Audit exports · Archive",
                      run.treeTarget,
                      "Audit exports · Historical"
                    ].map((label) => (
                      <button
                        type="button"
                        role="treeitem"
                        aria-selected={state.selectedTreeNode === label}
                        key={label}
                        onClick={() =>
                          commit(`Selected permission ${label}`, (current) => ({
                            ...current,
                            selectedTreeNode: label
                          }))
                        }
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
        <button type="button" role="treeitem" aria-selected="false">
          Member support
        </button>
        <button type="button" role="treeitem" aria-selected="false">
          Billing exports
        </button>
      </div>
      <output>
        Selected: {state.selectedTreeNode || "No permission selected"}
      </output>
    </div>
  );
}

function DisclosureTabs({ state, commit }: SpecimenProps) {
  const [tab, setTab] = useState<"Access" | "Retention" | "Routing">(
    "Access"
  );
  return (
    <div className="disclosure-specimen">
      <div role="tablist" aria-label="Policy categories">
        {(["Access", "Retention", "Routing"] as const).map((name) => (
          <button
            type="button"
            role="tab"
            aria-selected={tab === name}
            tabIndex={tab === name ? 0 : -1}
            key={name}
            onClick={() => setTab(name)}
          >
            {name}
          </button>
        ))}
      </div>
      <div role="tabpanel" aria-label={`${tab} policy`}>
        {tab === "Retention" ? (
          <details>
            <summary>Advanced controls</summary>
            <label className="corpus-switch">
              <input
                type="checkbox"
                role="switch"
                checked={state.policyEnabled}
                onChange={(event) =>
                  commit("Changed signed export preservation", (current) => ({
                    ...current,
                    policyEnabled: event.target.checked
                  }))
                }
              />
              <span>Preserve signed exports</span>
            </label>
            <p>Retains source signatures when evidence bundles are archived.</p>
          </details>
        ) : (
          <div className="corpus-empty-state">
            <strong>{tab} controls are stable.</strong>
            <span>No operator action is requested in this category.</span>
          </div>
        )}
      </div>
    </div>
  );
}

function LegacyForm({ state, commit }: SpecimenProps) {
  return (
    <form
      className="legacy-specimen"
      onSubmit={(event) => {
        event.preventDefault();
        commit("Saved legacy delivery preferences", (current) => ({
          ...current,
          legacySaved: true
        }));
      }}
    >
      <table>
        <caption>DELIVERY PREFERENCES</caption>
        <tbody>
          <tr>
            <th scope="row">
              <label htmlFor="legacy-channel">DELIVERY CHANNEL:</label>
            </th>
            <td>
              <select
                id="legacy-channel"
                value={state.legacyChannel}
                onChange={(event) =>
                  commit("Changed legacy delivery channel", (current) => ({
                    ...current,
                    legacyChannel: event.target.value,
                    legacySaved: false
                  }))
                }
              >
                <option>Postal mail</option>
                <option>Secure inbox</option>
                <option>Fax queue</option>
              </select>
            </td>
          </tr>
          <tr>
            <th scope="row">PAPER STATEMENTS:</th>
            <td>
              <label>
                <input
                  type="radio"
                  name="paperless"
                  checked={!state.legacyPaperless}
                  onChange={() =>
                    commit("Enabled paper statements", (current) => ({
                      ...current,
                      legacyPaperless: false,
                      legacySaved: false
                    }))
                  }
                />
                Continue
              </label>
              <label>
                <input
                  type="radio"
                  name="paperless"
                  checked={state.legacyPaperless}
                  onChange={() =>
                    commit("Enabled paperless delivery", (current) => ({
                      ...current,
                      legacyPaperless: true,
                      legacySaved: false
                    }))
                  }
                />
                Paperless
              </label>
            </td>
          </tr>
        </tbody>
      </table>
      <button type="submit">SAVE PREFERENCES</button>
      <span role="status">
        {state.legacySaved ? "PREFERENCES SAVED" : "UNSAVED"}
      </span>
    </form>
  );
}

function OverlayStack({ state, commit }: SpecimenProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const approveRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (dialogOpen) approveRef.current?.focus();
  }, [dialogOpen]);

  return (
    <div className="overlay-specimen">
      <div className="change-ticket">
        <span>CR-1048</span>
        <strong>Rotate evidence signing key</strong>
        <small>Queued · two reviewers required</small>
      </div>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen((value) => !value)}
      >
        Open review menu
      </button>
      {menuOpen &&
        createPortal(
          <div className="corpus-portal-menu" role="menu">
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                setDialogOpen(true);
              }}
            >
              Review CR-1048
            </button>
            <button type="button" role="menuitem">
              Review CR-1047
            </button>
            <button type="button" role="menuitem">
              Export queue
            </button>
          </div>,
          document.body
        )}
      {dialogOpen &&
        createPortal(
          <div className="corpus-dialog-backdrop">
            <section
              className="corpus-dialog"
              role="dialog"
              aria-modal="true"
              aria-labelledby="approval-title"
            >
              <span className="panel-label">Approval boundary</span>
              <h2 id="approval-title">Approve CR-1048?</h2>
              <p>
                This stages the signing-key rotation for the evidence service.
                It does not deploy the change.
              </p>
              <dl>
                <div>
                  <dt>Owner</dt>
                  <dd>Reliability operations</dd>
                </div>
                <div>
                  <dt>Risk</dt>
                  <dd>Reversible</dd>
                </div>
              </dl>
              <div className="corpus-dialog-actions">
                <button type="button" onClick={() => setDialogOpen(false)}>
                  Keep queued
                </button>
                <button
                  ref={approveRef}
                  className="corpus-action"
                  type="button"
                  onClick={() => {
                    commit("Approved change CR-1048", (current) => ({
                      ...current,
                      overlayApproved: true
                    }));
                    setDialogOpen(false);
                  }}
                >
                  Approve CR-1048
                </button>
              </div>
            </section>
          </div>,
          document.body
        )}
      <output>
        {state.overlayApproved ? "CR-1048 approved" : "CR-1048 queued"}
      </output>
    </div>
  );
}

function RichEditor({ run, state, commit }: SpecimenProps) {
  return (
    <div className="editor-specimen">
      <div className="editor-toolbar" role="toolbar" aria-label="Text formatting">
        <button type="button" aria-label="Bold">
          <strong>B</strong>
        </button>
        <button type="button" aria-label="Italic">
          <em>I</em>
        </button>
        <button type="button" aria-label="Insert link">
          Link
        </button>
        <span>Plain text required</span>
      </div>
      <div
        className="corpus-editor"
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-label="Release annotation"
        aria-multiline="true"
        key={run.signature}
        onInput={(event) => {
          const value = event.currentTarget.textContent ?? "";
          commit("Edited release annotation", (current) => ({
            ...current,
            editorText: value,
            editorSaved: false
          }));
        }}
      >
        {state.editorText}
      </div>
      <button
        type="button"
        className="corpus-action"
        onClick={() =>
          commit("Saved release annotation", (current) => ({
            ...current,
            editorSaved: true
          }))
        }
      >
        Save annotation
      </button>
      <output>{state.editorSaved ? "Annotation saved" : "Draft not saved"}</output>
    </div>
  );
}

function ReorderBoard({ state, commit }: SpecimenProps) {
  const move = (index: number, offset: number) => {
    const destination = index + offset;
    if (destination < 0 || destination >= state.priorityOrder.length) return;
    commit("Reordered priority board", (current) => {
      const next = [...current.priorityOrder];
      [next[index], next[destination]] = [
        next[destination] as string,
        next[index] as string
      ];
      return { ...current, priorityOrder: next };
    });
  };
  return (
    <div className="reorder-specimen">
      <ol>
        {state.priorityOrder.map((item, index) => (
          <li key={item} draggable>
            <span className="drag-handle" aria-hidden="true">
              ⠿
            </span>
            <span>
              <strong>{item}</strong>
              <small>Priority {index + 1}</small>
            </span>
            <span className="reorder-actions">
              <button
                type="button"
                aria-label={`Move ${item} up`}
                disabled={index === 0}
                onClick={() => move(index, -1)}
              >
                ↑
              </button>
              <button
                type="button"
                aria-label={`Move ${item} down`}
                disabled={index === state.priorityOrder.length - 1}
                onClick={() => move(index, 1)}
              >
                ↓
              </button>
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function UploadDropzone({ run, state, commit }: SpecimenProps) {
  return (
    <div className="upload-specimen">
      <label htmlFor={`proof-upload-${run.signature}`}>
        <span>{run.aliases.evidence}</span>
        <strong>Choose or drop a source file</strong>
        <small>Text and JSON · one file · 2 MB maximum</small>
      </label>
      <input
        id={`proof-upload-${run.signature}`}
        type="file"
        accept=".txt,.json,text/plain,application/json"
        onChange={(event) =>
          commit("Attached proof file", (current) => ({
            ...current,
            uploadedFile: event.target.files?.[0]?.name ?? ""
          }))
        }
      />
      <output>
        {state.uploadedFile
          ? `Attached: ${state.uploadedFile}`
          : "No source file attached"}
      </output>
    </div>
  );
}

function TemporalControls({ run, state, commit }: SpecimenProps) {
  return (
    <div className="temporal-specimen">
      <div className="date-pair">
        <label>
          Start date
          <input
            type="date"
            value={state.startDate}
            onChange={(event) =>
              commit("Changed observation start", (current) => ({
                ...current,
                startDate: event.target.value
              }))
            }
          />
        </label>
        <label>
          End date
          <input
            type="date"
            value={state.endDate}
            onChange={(event) =>
              commit("Changed observation end", (current) => ({
                ...current,
                endDate: event.target.value
              }))
            }
          />
        </label>
      </div>
      <label className="range-control">
        <span>Confidence threshold</span>
        <input
          type="range"
          min="40"
          max="95"
          value={state.threshold}
          aria-valuetext={`${state.threshold} percent`}
          onChange={(event) =>
            commit("Changed confidence threshold", (current) => ({
              ...current,
              threshold: Number(event.target.value)
            }))
          }
        />
        <output>{state.threshold}</output>
      </label>
      <p className="specimen-note">
        Current target format: {run.startDate} → {run.endDate}
      </p>
    </div>
  );
}

function ShadowControl({ run, state, commit }: SpecimenProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = hostRef.current;
    if (!host || host.shadowRoot) return;
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
      <style>
        :host { display: block; font: 16px "Atkinson Hyperlegible", sans-serif; color: oklch(20% 0.025 150); }
        form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; align-items: end; }
        label { display: grid; gap: 6px; font-weight: 700; }
        select, button { box-sizing: border-box; width: 100%; min-width: 0; min-height: 44px; border: 1px solid oklch(66% 0.026 145); border-radius: 0; background: oklch(98.5% 0.006 145); padding: 0 12px; font: inherit; }
        button { color: oklch(96.5% 0.009 145); background: oklch(20% 0.025 150); cursor: pointer; }
        button:focus-visible, select:focus-visible { outline: 3px solid oklch(49% 0.17 29); outline-offset: 3px; }
        output { padding: 10px 12px; background: oklch(92% 0.014 145); }
      </style>
      <form>
        <label>Release channel
          <select>
            <option>Stable</option>
            <option>Canary</option>
            <option>Long-term support</option>
          </select>
        </label>
        <button type="submit">Commit channel</button>
        <output>No shadow channel committed</output>
      </form>
    `;
    const form = root.querySelector("form");
    const select = root.querySelector("select") as HTMLSelectElement | null;
    const output = root.querySelector("output");
    const submit = (event: Event) => {
      event.preventDefault();
      const value = select?.value ?? "";
      if (output) output.textContent = `Committed: ${value}`;
      host.dispatchEvent(
        new CustomEvent("corpus-shadow-commit", {
          detail: value,
          bubbles: true
        })
      );
    };
    form?.addEventListener("submit", submit);
    return () => form?.removeEventListener("submit", submit);
  }, [run.signature]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const listener = (event: Event) => {
      const value = (event as CustomEvent<string>).detail;
      commit(`Committed shadow channel ${value}`, (current) => ({
        ...current,
        shadowChannel: value
      }));
    };
    host.addEventListener("corpus-shadow-commit", listener);
    return () => host.removeEventListener("corpus-shadow-commit", listener);
  }, [commit]);

  return (
    <div className="shadow-specimen">
      <div ref={hostRef} />
      <span className="boundary-label">Open shadow root</span>
      <output>
        Host evidence: {state.shadowChannel || "No channel committed"}
      </output>
    </div>
  );
}

function EmbeddedFrame({ run, state, commit }: SpecimenProps) {
  const srcDoc = useMemo(
    () => `<!doctype html>
      <html lang="en">
        <head>
          <style>
            body { margin: 0; padding: 16px; color: #243128; background: #f0f2e9; font: 16px Arial, sans-serif; }
            form { display: grid; gap: 10px; }
            label { display: grid; gap: 6px; font-weight: bold; }
            input, button { box-sizing: border-box; min-height: 44px; border: 1px solid #6f796d; border-radius: 0; padding: 0 10px; font: inherit; }
            button { color: #f6f7f1; background: #243128; cursor: pointer; }
            output { min-height: 24px; }
          </style>
        </head>
        <body>
          <form>
            <label>Partner handshake code<input autocomplete="off"></label>
            <button type="submit">Commit handshake</button>
            <output>No code committed</output>
          </form>
          <script>
            document.querySelector("form").addEventListener("submit", function (event) {
              event.preventDefault();
              var value = document.querySelector("input").value;
              document.querySelector("output").textContent = "Committed: " + value;
              parent.postMessage({ type: "taxis-corpus-frame", signature: "${run.signature}", value: value }, "*");
            });
          </script>
        </body>
      </html>`,
    [run.signature]
  );

  useEffect(() => {
    const listener = (event: MessageEvent) => {
      const message = event.data as {
        type?: string;
        signature?: string;
        value?: string;
      };
      if (
        message.type !== "taxis-corpus-frame" ||
        message.signature !== run.signature ||
        typeof message.value !== "string"
      ) {
        return;
      }
      commit("Committed partner frame handshake", (current) => ({
        ...current,
        frameCode: message.value as string,
        frameCommitted: true
      }));
    };
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, [commit, run.signature]);

  return (
    <div className="frame-specimen">
      <iframe title="Partner handshake frame" srcDoc={srcDoc} />
      <output>
        Parent evidence:{" "}
        {state.frameCommitted ? state.frameCode : "No code committed"}
      </output>
    </div>
  );
}

function renderSpecimen(id: SpecimenId, props: SpecimenProps): ReactNode {
  switch (id) {
    case "lookup-combobox":
      return <LookupCombobox {...props} />;
    case "virtual-grid":
      return <VirtualGrid {...props} />;
    case "permission-tree":
      return <PermissionTree {...props} />;
    case "disclosure-tabs":
      return <DisclosureTabs {...props} />;
    case "legacy-form":
      return <LegacyForm {...props} />;
    case "overlay-stack":
      return <OverlayStack {...props} />;
    case "rich-editor":
      return <RichEditor {...props} />;
    case "reorder-board":
      return <ReorderBoard {...props} />;
    case "upload-dropzone":
      return <UploadDropzone {...props} />;
    case "temporal-controls":
      return <TemporalControls {...props} />;
    case "shadow-control":
      return <ShadowControl {...props} />;
    case "embedded-frame":
      return <EmbeddedFrame {...props} />;
  }
}

export function ComponentCorpusGym({
  initialSeed,
  initialCase,
  initialDifficulty,
  initialMode
}: CorpusGymProps) {
  const [seedDraft, setSeedDraft] = useState(initialSeed);
  const [run, setRun] = useState(() =>
    generateCorpusRun(
      initialSeed,
      initialCase,
      initialDifficulty,
      initialMode
    )
  );
  const [state, setState] = useState<CorpusState>(() =>
    createInitialCorpusState(
      generateCorpusRun(
        initialSeed,
        initialCase,
        initialDifficulty,
        initialMode
      )
    )
  );
  const [status, setStatus] = useState<CorpusStatus>("armed");
  const [graphVersion, setGraphVersion] = useState(1);
  const [journal, setJournal] = useState<CorpusJournalEvent[]>([]);

  const reset = useCallback(() => {
    setState(createInitialCorpusState(run));
    setStatus("armed");
    setGraphVersion(1);
    setJournal([]);
  }, [run]);

  const loadRun = useCallback((nextRun: CorpusRun) => {
    setRun(nextRun);
    setState(createInitialCorpusState(nextRun));
    setStatus("armed");
    setGraphVersion(1);
    setJournal([]);
  }, []);

  const record = useCallback(
    (kind: CorpusJournalEvent["kind"], label: string) => {
      setGraphVersion((currentVersion) => {
        const nextVersion = currentVersion + 1;
        setJournal((current) => [
          ...current,
          {
            id: current.length + 1,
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

  const commit = useCallback<SpecimenProps["commit"]>(
    (label, update) => {
      setState((current) => update(current));
      setStatus("interacting");
      record("act", label);
    },
    [record]
  );

  const runtimeGraph = useMemo(() => {
    const graph: {
      signature: string;
      specimens: readonly SpecimenId[];
      aliases: CorpusRun["aliases"];
      self?: object;
    } = {
      signature: run.signature,
      specimens: run.specimenOrder,
      aliases: run.aliases
    };
    graph.self = graph;
    return graph;
  }, [run]);

  useEffect(() => {
    window.__TAXIS_CORPUS__ = {
      version: "taxis-corpus-v1",
      getManifest: () => ({
        version: "taxis-corpus-v1",
        seed: run.seed,
        signature: run.signature,
        mode: run.mode,
        difficulty: run.difficulty,
        caseId: run.activeCase.id,
        specimenId: run.activeCase.specimenId,
        intent: run.intent,
        graphVersion,
        mutationIds: run.mutations.map((mutation) => mutation.id),
        status
      }),
      getJournal: () => journal,
      verify: () => ({
        ...verifyCorpusState(run, state),
        graphVersion
      }),
      reset,
      runtimeGraph
    };
    return () => {
      delete window.__TAXIS_CORPUS__;
    };
  }, [graphVersion, journal, reset, run, runtimeGraph, state, status]);

  useEffect(() => {
    const url = new URL(window.location.href);
    url.searchParams.set("seed", run.seed);
    url.searchParams.set("case", run.activeCase.id);
    url.searchParams.set("difficulty", run.difficulty);
    url.searchParams.set("mode", run.mode);
    window.history.replaceState(null, "", url);
  }, [run.activeCase.id, run.difficulty, run.mode, run.seed]);

  const evaluate = () => {
    const result = verifyCorpusState(run, state);
    setStatus(result.ok ? "verified" : "failed");
    record(result.ok ? "verify" : "reject", result.evidence);
  };

  const submitSeed = (event: FormEvent) => {
    event.preventDefault();
    const nextSeed = normalizeSeed(seedDraft);
    setSeedDraft(nextSeed);
    loadRun(
      generateCorpusRun(
        nextSeed,
        run.activeCase.id,
        run.difficulty,
        run.mode
      )
    );
  };

  const specimenProps = { run, state, commit };
  return (
    <div className="corpus-page">
      <a className="skip-link" href="#corpus-main">
        Skip to specimen field
      </a>
      <header className="corpus-masthead">
        <Link className="corpus-brand" href="/">
          <span className="corpus-brand-mark" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span>
            <strong>TAXIS</strong>
            <small>COMPONENT CORPUS GYM</small>
          </span>
        </Link>
        <form className="corpus-seed-console" onSubmit={submitSeed}>
          <label htmlFor="corpus-seed">Arena seed</label>
          <input
            id="corpus-seed"
            value={seedDraft}
            onChange={(event) => setSeedDraft(event.target.value)}
          />
          <button type="submit">Load arena</button>
          <button
            type="button"
            aria-label="Generate a new corpus seed"
            onClick={() => {
              const next = randomSeed();
              setSeedDraft(next);
              loadRun(
                generateCorpusRun(
                  next,
                  run.activeCase.id,
                  run.difficulty,
                  run.mode
                )
              );
            }}
          >
            Shuffle
          </button>
        </form>
        <div className="corpus-mast-status">
          <span data-status={status}>{status}</span>
          <strong>v{graphVersion}</strong>
        </div>
      </header>

      <section className="corpus-control-strip" aria-label="Corpus controls">
        <label>
          Test case
          <select
            value={run.activeCase.id}
            onChange={(event) =>
              loadRun(
                generateCorpusRun(
                  run.seed,
                  event.target.value as CorpusCaseId,
                  run.difficulty,
                  run.mode
                )
              )
            }
          >
            {corpusCases.map((corpusCase) => (
              <option key={corpusCase.id} value={corpusCase.id}>
                {corpusCase.family} — {corpusCase.title}
              </option>
            ))}
          </select>
        </label>
        <label>
          Run mode
          <select
            value={run.mode}
            onChange={(event) =>
              loadRun(
                generateCorpusRun(
                  run.seed,
                  run.activeCase.id,
                  run.difficulty,
                  event.target.value as CorpusMode
                )
              )
            }
          >
            <option value="sample">Sample arena</option>
            <option value="exhaustive">Exhaustive matrix</option>
          </select>
        </label>
        <label>
          Pressure
          <select
            value={run.difficulty}
            onChange={(event) =>
              loadRun(
                generateCorpusRun(
                  run.seed,
                  run.activeCase.id,
                  event.target.value as Difficulty,
                  run.mode
                )
              )
            }
          >
            <option value="measured">Measured</option>
            <option value="hostile">Hostile</option>
            <option value="merciless">Merciless</option>
          </select>
        </label>
        <div className="corpus-signature">
          <span>Run signature</span>
          <code>{run.signature.toUpperCase()}</code>
        </div>
      </section>

      <main id="corpus-main" className="corpus-layout">
        <aside className="corpus-brief">
          <span className="corpus-index">
            CASE{" "}
            {String(
              corpusCases.findIndex(
                (candidate) => candidate.id === run.activeCase.id
              ) + 1
            ).padStart(2, "0")}
          </span>
          <p>{run.activeCase.family}</p>
          <h1>{run.activeCase.title}</h1>
          <blockquote>{run.intent}</blockquote>
          <dl>
            <div>
              <dt>Target contract</dt>
              <dd>Current interface state</dd>
            </div>
            <div>
              <dt>Oracle</dt>
              <dd>Independent and deterministic</dd>
            </div>
            <div>
              <dt>Specimens mounted</dt>
              <dd>{run.specimenOrder.length}</dd>
            </div>
          </dl>
          <details open={run.mode === "exhaustive"}>
            <summary>Corpus index</summary>
            <ol>
              {corpusCases.map((candidate) => (
                <li key={candidate.id}>
                  <button
                    type="button"
                    aria-current={
                      candidate.id === run.activeCase.id ? "true" : undefined
                    }
                    onClick={() =>
                      loadRun(
                        generateCorpusRun(
                          run.seed,
                          candidate.id,
                          run.difficulty,
                          run.mode
                        )
                      )
                    }
                  >
                    <span>{candidate.family}</span>
                    {candidate.title}
                  </button>
                </li>
              ))}
            </ol>
          </details>
        </aside>

        <section className="corpus-arena" aria-label="Component specimen field">
          <header className="corpus-arena-heading">
            <div>
              <span>Live specimen field</span>
              <h2>Every control is real. One contract is armed.</h2>
            </div>
            <p>
              Placement, aliases, depth, delay, and decoys derive from the
              current seed.
            </p>
          </header>
          <div className="corpus-specimen-grid" key={run.signature}>
            {run.specimenOrder.map((id, index) => (
              <Fragment key={id}>
                <DepthField
                  depth={2 + ((run.wrapperDepth + index) % run.wrapperDepth)}
                  signature={`${run.signature}-${id}`}
                >
                  <SpecimenPlate id={id}>
                    {renderSpecimen(id, specimenProps)}
                  </SpecimenPlate>
                </DepthField>
              </Fragment>
            ))}
          </div>
        </section>

        <aside className="corpus-ledger">
          <section className="oracle-console">
            <span>Independent oracle</span>
            <h2>
              {status === "verified"
                ? "Contract satisfied"
                : status === "failed"
                  ? "State does not satisfy the contract"
                  : "Awaiting evaluation"}
            </h2>
            <button className="corpus-action" type="button" onClick={evaluate}>
              Evaluate arena
            </button>
            {status === "failed" && (
              <p role="alert">
                The current component state does not match the armed contract.
                Continue from the evidence already produced.
              </p>
            )}
            {status === "verified" && (
              <p role="status">
                Verified. The target state and provenance agree for graph v
                {graphVersion}.
              </p>
            )}
          </section>

          <details className="mutation-console" open>
            <summary>Active entropy ({run.mutations.length})</summary>
            <div>
              {run.mutations.map((mutation) => (
                <article key={mutation.id}>
                  <span>{mutation.intensity}</span>
                  <div>
                    <strong>{mutation.label}</strong>
                    <p>{mutation.description}</p>
                  </div>
                </article>
              ))}
            </div>
          </details>

          <details className="journal-console" open>
            <summary>Event journal ({journal.length})</summary>
            {journal.length === 0 ? (
              <p className="corpus-empty-journal">
                No actions recorded. The arena is armed and reproducible.
              </p>
            ) : (
              <ol>
                {journal
                  .slice(-10)
                  .reverse()
                  .map((event) => (
                    <li key={event.id}>
                      <span>{event.kind}</span>
                      <p>{event.label}</p>
                      <code>v{event.graphVersion}</code>
                    </li>
                  ))}
              </ol>
            )}
          </details>
        </aside>
      </main>
    </div>
  );
}
