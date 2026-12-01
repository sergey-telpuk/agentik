/**
 * Starting a conversation from the home screen.
 *
 * The user's intent is "tell an agent what to do", not "pick a computer, then
 * a project, then write". So this screen resolves that context itself — the
 * folder used last, or the only one there is — and shows the message box
 * straight away. Picking a different folder stays possible, but is not a step
 * on the way.
 */

import { useEffect, useState } from "react";
import type { AgentikApi, Computer, ConnectionState, Project, TaskSummary } from "../api/types";
import { sentence } from "./format";
import { Empty, Notice, Page, SkeletonList } from "./kit";
import { NewTaskScreen } from "./NewTaskScreen";

interface Props {
  readonly api: AgentikApi;
  readonly newRequestId: () => string;
  /** Where the conversation that was just started should open. */
  readonly onStarted: (computer: Computer, project: Project, task: TaskSummary) => void;
  /** The computers screen, for pairing when there is nothing to write to. */
  readonly onOpenTerminal?: (computer: Computer, project: Project) => void;
  readonly onComputers: () => void;
  readonly onBack: () => void;
}

/**
 * The folder a conversation was last started in, so the next one defaults to
 * it. Kept in memory for this run only: nothing about the user's computers is
 * written to web storage.
 */
let lastProject: { computerId: string; projectId: string } | null = null;

export function rememberLastProject(computerId: string, projectId: string): void {
  lastProject = { computerId, projectId };
}

interface Target {
  readonly computer: Computer;
  readonly projects: readonly Project[];
  readonly project: Project;
}

type State =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly target: Target }
  | { readonly kind: "empty" }
  | { readonly kind: "error"; readonly message: string };

export function StartChatScreen({ api, newRequestId, onStarted, onComputers, onBack, onOpenTerminal }: Props) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [chosen, setChosen] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let disconnect: (() => void) | undefined;
    void (async () => {
      const listed = await api.listComputers();
      if (cancelled) return;
      if (!listed.ok) {
        setState({ kind: "error", message: sentence(listed.error.message) });
        return;
      }
      // A computer that has not confirmed this phone cannot run anything yet.
      const usable = listed.value.filter((c) => c.status !== "pending_confirmation" && c.status !== "revoked" && c.status !== "replaced");
      if (usable.length === 0) {
        setState({ kind: "empty" });
        return;
      }
      const last = lastProject;
      const preferred = usable.find((c) => c.id === last?.computerId) ?? usable[0];
      if (preferred === undefined) {
        setState({ kind: "empty" });
        return;
      }
      // The home screen releases its connection when this screen opens.
      // Establish our own session before asking for folders or agent models.
      const connection = await new Promise<ConnectionState>((resolve) => {
        disconnect = api.connect(preferred.id, (next) => {
          if (next.phase === "ready" || next.phase === "failed" || next.phase === "revoked") resolve(next);
        });
      });
      if (cancelled) return;
      if (connection.phase === "failed" || connection.phase === "revoked") {
        setState({ kind: "error", message: sentence(connection.message) });
        return;
      }
      const projects = await api.listProjects(preferred.id);
      if (cancelled) return;
      if (!projects.ok) {
        setState({ kind: "error", message: sentence(projects.error.message) });
        return;
      }
      const homeFolder = await api.browse(preferred.id);
      if (cancelled) return;
      const home: Project = { id: "", name: "Home", activeTasks: 0, ...(homeFolder.ok ? {path: homeFolder.value.path} : {}) };
      const folders = [home, ...projects.value];
      const project = folders.find((p) => p.id === last?.projectId) ?? home;
      setState({ kind: "ready", target: { computer: { ...preferred, name: connection.phase === "ready" ? connection.computerName : preferred.name }, projects: folders, project } });
    })();
    return () => {
      cancelled = true;
      disconnect?.();
    };
  }, [api, attempt]);

  if (state.kind === "loading") {
    return (
      <Page title="New chat" onBack={onBack}>
        <SkeletonList rows={3} label="Preparing" />
      </Page>
    );
  }

  if (state.kind === "error") {
    return (
      <Page title="New chat" onBack={onBack}>
        <Notice tone="bad" alert title="Could not start">
          <p>{state.message}</p>
          <button type="button" className="button button-primary" onClick={() => {
            setState({ kind: "loading" });
            setAttempt((n) => n + 1);
          }}>Retry</button>
        </Notice>
      </Page>
    );
  }

  if (state.kind === "empty") {
    return (
      <Page title="New chat" onBack={onBack}>
        <Empty
          title="Nothing to write to yet."
          action={
            <button type="button" className="button button-primary" onClick={onComputers}>
              Open computers
            </button>
          }
        >
          <p>An agent works in a folder on your computer. Pair one and add a folder to start a conversation.</p>
        </Empty>
      </Page>
    );
  }

  const { computer, projects } = state.target;
  const project = projects.find((p) => p.id === chosen) ?? state.target.project;

  return (
    <NewTaskScreen
      api={api}
      computerId={computer.id}
      computerName={computer.name}
      projectId={project.id}
      projectName={project.name}
      {...(project.path ? { projectPath: project.path } : {})}
      projects={projects}
      onProject={(id) => setChosen(id)}
      onFolderSelected={selected => {
        setState(s => s.kind === "ready" ? { ...s, target: { ...s.target, projects: [...s.target.projects.filter(p => p.id !== selected.id), selected] } } : s);
        setChosen(selected.id);
      }}
      {...(onOpenTerminal ? { onOpenTerminal: () => onOpenTerminal(computer, project) } : {})}
      newRequestId={newRequestId}
      onStarted={(task) => {
        rememberLastProject(computer.id, project.id);
        onStarted(computer, project, task);
      }}
      onBack={onBack}
    />
  );
}
