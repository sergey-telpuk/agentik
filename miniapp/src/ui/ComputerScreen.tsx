import { ClientName } from "./ClientName";
import { useEffect, useState } from "react";
import type { Agent, AgentikApi, Computer, ConnectionState } from "../api/types";
import { CONNECTION_STEPS, connectionText, sentence } from "./format";
import { ConfirmDialog, Notice, Page, Section, SettingsButton, SkeletonList, StatusChip } from "./kit";

interface Props {
  readonly api: AgentikApi;
  readonly computer: Computer;
  readonly connection: ConnectionState | null;
  readonly onRetry: () => void;
  readonly onPair: () => void;
  readonly onForget: () => void;
  readonly onSettings: () => void;
  readonly onChats: () => void;
  readonly onBack: () => void;
}

type Loaded =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly agents: Agent[] }
  | { readonly kind: "error"; readonly message: string };

const STEP_ORDER = ["connecting", "handshaking", "awaiting_local_approval", "synchronizing", "ready"];

function ConnectionProgress({ connection, skipConfirm }: { connection: ConnectionState | null; skipConfirm: boolean }) {
  const phase = connection?.phase ?? "connecting";
  const reached = phase === "failed" || phase === "revoked" ? -1 : STEP_ORDER.indexOf(phase);
  const steps = CONNECTION_STEPS.filter((s) => !(skipConfirm && s.phase === "awaiting_local_approval"));
  return (
    <ol className="progress" aria-label="Connection steps">
      {steps.map((step) => {
        const index = STEP_ORDER.indexOf(step.phase);
        const state = reached > index ? "done" : reached === index ? "current" : "todo";
        return (
          <li key={step.phase} className={`progress-step progress-${state}`} aria-current={state === "current" ? "step" : undefined}>
            <span className="progress-dot" aria-hidden="true" />
            <span className="progress-label">
              {step.label}
              <span className="visually-hidden">
                {state === "done" ? " (done)" : state === "current" ? " (in progress)" : " (not started)"}
              </span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export function ComputerScreen({ api, computer, connection, onRetry, onPair, onForget, onSettings, onChats, onBack }: Props) {
  const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });
  const [confirmingForget, setConfirmingForget] = useState(false);
  const ready = connection?.phase === "ready";
  const name = connection?.phase === "ready" ? connection.computerName : computer.name;

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    void api.listAgents(computer.id).then((agents) => {
      if (cancelled) return;
      if (!agents.ok) setLoaded({ kind: "error", message: sentence(agents.error.message) });
      else setLoaded({ kind: "ready", agents: agents.value });
    });
    return () => {
      cancelled = true;
    };
  }, [api, computer.id, ready]);

  const text = connectionText(connection, name);
  const inProgress = connection === null || !["ready", "failed", "revoked"].includes(connection.phase);

  return (
    <Page title={name} subtitle="Computer settings" onBack={onBack} actions={<SettingsButton onClick={onSettings} />}>
      <div className={`connection connection-${text.tone}`} aria-live="polite">
        <div className="connection-head">
          <StatusChip tone={text.tone} label={text.label} pulse={inProgress} />
        </div>
        <p className="connection-detail">{text.detail}</p>
        {connection?.phase === "awaiting_local_approval" && connection.verificationCode !== undefined && (
          <p className="connection-detail">
            Check that the computer shows the same code: <span className="mono">{connection.verificationCode}</span>
          </p>
        )}
        {connection?.phase !== "ready" && connection?.phase !== "failed" && (
          <ConnectionProgress connection={connection} skipConfirm={computer.status !== "pending_confirmation"} />
        )}
        {connection?.phase === "failed" && (
          <div className="button-row">
            {connection.retryable ? (
              <button type="button" className="button button-primary" onClick={onRetry}>
                Retry
              </button>
            ) : connection.reason === "not_paired" ? (
              <button type="button" className="button button-primary" onClick={onPair}>
                Pair with invitation
              </button>
            ) : (
              <button type="button" className="button button-destructive" onClick={() => setConfirmingForget(true)}>
                Forget this computer
              </button>
            )}
          </div>
        )}
      </div>

      {connection?.phase === "failed" && connection.reason === "computer_offline" && (
        <p className="hint">An unreachable computer means neither success nor a stopped task. Nothing new is accepted until it is back.</p>
      )}

      {ready && <ClientName api={api} computerId={computer.id} />}
      {ready && loaded.kind === "ready" && (
        <Section title="Installed agents">
          <div className="button-row">{loaded.agents.map((agent) => <AgentBadge key={agent.id} agent={agent} />)}</div>
          <p className="hint">Choose an agent and model when starting a chat.</p>
        </Section>
      )}
      {ready && <button type="button" className="button button-primary button-block" onClick={onChats}>Open chats</button>}
      {ready && loaded.kind === "loading" && <SkeletonList rows={1} label="Loading agents" />}
      {ready && loaded.kind === "error" && <Notice tone="warn"><p>{loaded.message}</p></Notice>}
      {connection?.phase !== "failed" || connection.retryable ? (
        <button type="button" className="button button-ghost forget-button" onClick={() => setConfirmingForget(true)}>
          Forget this computer
        </button>
      ) : null}
      {confirmingForget && (
        <ConfirmDialog
          title={`Forget ${name}?`}
          confirmLabel="Forget computer"
          destructive
          onConfirm={onForget}
          onCancel={() => setConfirmingForget(false)}
        >
          <p>This removes the pinned key from this phone only.</p>
          <p className="hint">
            The computer keeps its record of this phone until you revoke it there. To use the computer again you need a
            new invitation from it.
          </p>
        </ConfirmDialog>
      )}
    </Page>
  );
}

function AgentBadge({ agent }: { agent: Agent }) {
  return agent.status === "available" ? (
    <span className="hint">
      {agent.name} {agent.version}
    </span>
  ) : (
    <StatusChip tone="warn" label={`${agent.name} unavailable`} />
  );
}
