import { BrandIcon } from "./BrandIcon";
import { FolderTree } from "./FolderTree";
import { useEffect, useId, useState } from "react";
import { MAX_PROMPT_LENGTH, type Agent, type AgentikApi, type AgentId, type Project, type TaskSummary } from "../api/types";
import { sentence } from "./format";
import { Notice, Page, SkeletonList, useBusy } from "./kit";
import { ModelSelect, knownModel } from "./ModelSelect";

interface Props {
  readonly api: AgentikApi;
  readonly computerId: string;
  readonly computerName: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly projectPath?: string;
  /** Offered as a picker when the conversation is started from the home screen. */
  readonly projects?: readonly Project[];
  readonly onFolderSelected?: (project: Project) => void;
  readonly onOpenTerminal?: () => void;
  readonly onProject?: (projectId: string) => void;
  readonly initialPrompt?: string;
  readonly newRequestId: () => string;
  readonly onStarted: (task: TaskSummary) => void;
  readonly onBack: () => void;
}

export function NewTaskScreen({
  api,
  computerId,
  computerName,
  projectId,
  projectName,
  projectPath,
  projects,
  onProject,
  onFolderSelected,
  onOpenTerminal,
  initialPrompt = "",
  newRequestId,
  onStarted,
  onBack,
}: Props) {
  const [showFolders, setShowFolders] = useState(false);
  const [choosingFolder, runChooseFolder] = useBusy();
  const [prompt, setPrompt] = useState(initialPrompt);
  const [agents, setAgents] = useState<Agent[] | null>(null);
  const [agent, setAgent] = useState<AgentId>("");
  // Empty means the agent's own default model.
  const [model, setModel] = useState("");
  const [error, setError] = useState<string | null>(null);
  // One id per submitted content: retrying after a lost response reuses it,
  // so the computer returns the same task instead of starting a second one.
  const [request, setRequest] = useState<{ id: string; content: string } | null>(null);
  const [busy, run] = useBusy();
  const promptId = useId();
  const counterId = useId();
  const modelId = useId();
  const modelHintId = useId();

  useEffect(() => {
    let cancelled = false;
    void api.listAgents(computerId).then((result) => {
      if (cancelled) return;
      if (result.ok) {
        setAgents(result.value);
        // Start on a usable agent: the first one that can run a task.
        const usable = result.value.find((a) => a.status === "available");
        if (usable !== undefined) setAgent(usable.id);
      } else setError(sentence(result.error.message));
    });
    return () => {
      cancelled = true;
    };
  }, [api, computerId]);

  const available = agents?.filter((a) => a.status === "available") ?? [];
  const unavailable = agents?.filter((a) => a.status !== "available") ?? [];
  const selected = agents?.find((a) => a.id === agent);
  const models = selected?.status === "available" ? (selected.models ?? []) : [];
  // A model from another agent's list (or one that vanished) is never sent.
  const chosenModel = knownModel(models, model);
  const trimmed = prompt.trim();
  const tooLong = trimmed.length > MAX_PROMPT_LENGTH;
  const canSubmit = trimmed !== "" && !tooLong && selected?.status === "available" && !busy;

  async function submit(): Promise<void> {
    const content = JSON.stringify([agent, chosenModel, trimmed]);
    const id = request !== null && request.content === content ? request.id : newRequestId();
    setRequest({ id, content });
    const result = await api.startTask(computerId, {
      projectId,
      agent,
      prompt: trimmed,
      requestId: id,
      ...(chosenModel === "" ? {} : { model: chosenModel }),
    });
    if (result.ok) onStarted(result.value);
    else setError(sentence(result.error.message));
  }

  return (
    <Page
      title="New chat"
      subtitle={projectName}
      onBack={onBack} actions={onOpenTerminal && <button type="button" className="button button-secondary" onClick={onOpenTerminal}>Open terminal</button>}
      footer={
        <button
          type="button"
          className="button button-primary button-block"
          disabled={!canSubmit}
          aria-busy={busy}
          onClick={() => void run(submit)}
        >
          {busy ? "Connecting…" : "Send"}
        </button>
      }
    >
      <form
        className="form chat-create"
        onSubmit={(e) => {
          e.preventDefault();
          if (canSubmit) void run(submit);
        }}
      >
        <div className="field">
          <label htmlFor={promptId}>Message</label>
          <textarea
            id={promptId}
            rows={4}
            value={prompt}
            onChange={(e) => {
              setPrompt(e.target.value);
              setError(null);
            }}
            placeholder="For example: check the failing tests and propose a fix"
            aria-describedby={counterId}
            aria-invalid={tooLong}
            disabled={busy}
          />
          <p id={counterId} className={tooLong ? "hint hint-bad" : "hint"}>
            {`${trimmed.length} / ${MAX_PROMPT_LENGTH} characters`}
          </p>
        </div>

        {projects !== undefined && onProject !== undefined && (
          <section className="field">
            <h3>Working folder</h3>
            <p>{projectId === "" ? "Home — default" : projectName}</p>
            {projectPath && <p className="folder-full-path">{projectPath}</p>}
            <p className="hint">You can start chatting right away. To work on a project, choose its folder.</p>
            <button type="button" className="button button-secondary" disabled={busy || choosingFolder} onClick={() => setShowFolders(v => !v)}>{showFolders ? "Hide folders" : "Choose folder"}</button>
            {projectId !== "" && <button type="button" className="button button-ghost" disabled={busy || choosingFolder} onClick={() => onProject("")}>Use Home</button>}
            {showFolders && <FolderTree api={api} computerId={computerId} busy={busy || choosingFolder} onSelect={path => void runChooseFolder(async () => {
              const result = await api.addProject(computerId, path);
              if (result.ok) { onFolderSelected?.(result.value); setShowFolders(false); setError(null); }
              else setError(result.error.message);
            })} />}
          </section>
        )}

        {agents === null && error === null && <SkeletonList rows={1} label="Loading agents" />}

        {agents !== null && agents.length > 0 && (
          <fieldset className="field">
            <legend>Agent</legend>
            {agents?.map((a) => (
              <label key={a.id} className={a.status === "available" ? "choice" : "choice choice-disabled"}>
                <input
                  type="radio"
                  name="agent"
                  value={a.id}
                  checked={agent === a.id}
                  onChange={() => {
                    setAgent(a.id);
                    setModel("");
                  }}
                  disabled={busy || a.status !== "available"}
                />
                <span className="choice-text">
                  <span className="choice-title brand-label"><BrandIcon name={a.id} />{a.name}</span>
                  <span className="hint">{agentLine(a, computerName)}</span>
                </span>
              </label>
            ))}
          </fieldset>
        )}

        {available.length === 0 && agents !== null && (
          <Notice tone="warn" title="No agent is ready">
            <p>
              {unavailable.length === 0
                ? `No coding agent was found on ${computerName}. Install Codex there and sign in.`
                : `${unavailable.length} agent${unavailable.length === 1 ? " was" : "s were"} found on ${computerName}, but none is usable yet. Install Codex there and sign in.`}
            </p>
          </Notice>
        )}

        {selected?.status === "available" && (
          <div className="field">
            <label htmlFor={modelId}>Model</label>
            <ModelSelect
              id={modelId}
              models={models}
              value={chosenModel}
              onChange={setModel}
              disabled={busy || models.length === 0}
              ariaDescribedBy={modelHintId}
            />
            <p id={modelHintId} className="hint">
              {models.length === 0
                ? (selected.modelsNote ?? `${selected.name} offers no model choice here; it uses its own default model.`)
                : (models.find((m) => m.id === chosenModel)?.description ?? "The agent's own default model is used unless you pick one.")}
            </p>
          </div>
        )}

        {selected !== undefined && selected.status !== "available" && (
          <Notice tone="warn" title={`${selected.name} is not available`}>
            <p>{agentLine(selected, computerName)}</p>
          </Notice>
        )}

        <p className="hint">
          {`Runs on ${computerName}${projectId === "" ? " in your home directory" : ` in ${projectName}`}. ${agent !== "cursor-agent" ? "You approve sensitive operations here." : "Approve folder access here. Tool permissions follow your installed Cursor CLI settings; use Terminal to configure them."}`}
        </p>

        {error !== null && (
          <Notice tone="bad" alert title="Message was not sent">
            <p>{error}</p>
          </Notice>
        )}
      </form>
    </Page>
  );
}

/** One plain-text line saying whether an agent can be used. */
function agentLine(a: Agent, computerName: string): string {
  switch (a.status) {
    case "available":
      return `Version ${a.version ?? "unknown"} on ${computerName}`;
    case "not_installed":
      return `Not installed on ${computerName}`;
    case "not_authorized":
      return `Not signed in on ${computerName}`;
    case "unknown":
      return `Sign-in state unknown on ${computerName}${a.statusText !== undefined ? `: ${a.statusText}` : ""}`;
    case "unsupported":
      return a.statusText ?? "Detected, not supported yet";
  }
}
