import { ChatChanges } from "./ChatChanges";
import { TerminalScreen } from "./TerminalScreen";
import type { TelegramRuntime } from "../telegram/runtime";
/**
 * A conversation with the agent inside one session: the user's messages and
 * the agent's replies as bubbles, and a composer that sends the next message
 * into the same session, so the agent keeps its context.
 *
 * Everything from the computer is untrusted and shown as plain text.
 */

import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { canRequestCancel, isFinalState } from "../api/taskState";
import { MAX_PROMPT_LENGTH, type AgentikApi, type AgentModel, type TaskSummary } from "../api/types";
import { ApprovalSheet } from "./ApprovalSheet";
import { sentence } from "./format";
import { ConfirmDialog, Notice, Page, SkeletonList, useBusy } from "./kit";
import { ModelSelect, knownModel } from "./ModelSelect";
import { RenameChat } from "./RenameChat";
import { Turn } from "./Turn";

interface Props {
  readonly api: AgentikApi;
  readonly runtime?: TelegramRuntime;
  readonly computerId: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly sessionId: string;
  /** The turn that was just started, shown immediately while the rest loads. */
  readonly initialTurn: TaskSummary | null;
  readonly now: () => number;
  readonly copyText: (text: string) => Promise<boolean>;
  /** Chosen once per message; a retry of the same message reuses it. */
  readonly newRequestId: () => string;
  readonly onBack: () => void;
  readonly onOpenTerminal?: () => void;
}

/** Distance from the bottom, in pixels, within which new content keeps the view pinned. */
const STICK_THRESHOLD = 120;

function scroller(): Element {
  // Some WebViews (and jsdom) do not expose scrollingElement.
  return document.scrollingElement ?? document.documentElement;
}

function withTurn(turns: readonly TaskSummary[], turn: TaskSummary): TaskSummary[] {
  return turns.some((t) => t.id === turn.id) ? [...turns] : [...turns, turn];
}

/** The computer's list wins; turns it did not list yet (just sent) stay at the end. */
function mergeTurns(listed: readonly TaskSummary[], local: readonly TaskSummary[]): TaskSummary[] {
  const known = new Set(listed.map((t) => t.id));
  return [...listed, ...local.filter((t) => !known.has(t.id))];
}

function lastActive(tasks: readonly TaskSummary[]): TaskSummary | null {
  const running = tasks.find(t => !isFinalState(t.state) && t.state !== "accepted");
  if (running) return running;
  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i];
    if (task !== undefined && !isFinalState(task.state)) return task;
  }
  return null;
}

export function SessionScreen({
  api,
  runtime,
  computerId,
  projectId,
  projectName,
  sessionId,
  initialTurn,
  now,
  copyText,
  newRequestId,
  onBack,
  onOpenTerminal,
}: Props) {
  const [tab, setTab] = useState<"chat" | "changes" | "terminal">("chat");
  const [terminalOpened, setTerminalOpened] = useState(false);
  const openTerminal = () => { setTerminalOpened(true); setTab("terminal"); };
  const [workingDirectory, setWorkingDirectory] = useState("");
  const [chatTitle, setChatTitle] = useState("");
  const [turns, setTurns] = useState<readonly TaskSummary[] | null>(initialTurn === null ? null : [initialTurn]);
  // The freshest state of every turn, from the stream or from a stop request.
  const [latest, setLatest] = useState<Readonly<Record<string, TaskSummary>>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [draft, setDraft] = useState("");
  const [sendError, setSendError] = useState<string | null>(null);
  // One id per submitted content: retrying after a lost response reuses it,
  // so the computer returns the same turn instead of starting a second one.
  const [request, setRequest] = useState<{ id: string; content: string } | null>(null);
  // The agent's models, for the chip in the composer. Empty hides the chip.
  const [steerMode, setSteerMode] = useState<"live" | "interrupt_resume">("live");
  const [supportsSteer, setSupportsSteer] = useState(false);
  const [models, setModels] = useState<readonly AgentModel[]>([]);
  // The model picked in the chip; null follows the model of the last turn.
  const [picked, setPicked] = useState<string | null>(null);
  const [sheetFor, setSheetFor] = useState<string | null>(null);
  const [confirmStop, setConfirmStop] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);
  const [sending, runSend] = useBusy();
  const [stopping, runStop] = useBusy();
  const autoOpened = useRef(new Set<string>());
  const stick = useRef(true);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 160)}px`;
  }, [draft]);
  const composerId = useId();
  const counterId = useId();

  useEffect(() => {
    let cancelled = false;
    void api.getSession(computerId, projectId, sessionId).then((result) => {
      if (cancelled) return;
      if (result.ok) {
        setTurns((previous) => mergeTurns(result.value.turns, previous ?? []));
        setWorkingDirectory(result.value.workingDirectory ?? "");
        setChatTitle(result.value.title || result.value.turns[0]?.prompt || "Chat");
        setTruncated(result.value.truncated);
        setLoadError(null);
      } else {
        setLoadError(sentence(result.error.message));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [api, computerId, projectId, sessionId]);

  const sessionAgent = turns?.[0]?.agent ?? initialTurn?.agent ?? "codex";
  useEffect(() => {
    let cancelled = false;
    void api.listAgents(computerId).then((result) => {
      if (cancelled || !result.ok) return;
      const selected = result.value.find((a) => a.id === sessionAgent);
      setSupportsSteer(selected?.supportsSteer === true);
      setSteerMode(selected?.steerMode ?? "live");
      setModels(selected?.status === "available" ? (selected.models ?? []) : []);
    });
    return () => {
      cancelled = true;
    };
  }, [api, computerId, sessionAgent]);

  const onTask = useCallback((task: TaskSummary) => {
    setLatest((previous) => (previous[task.id] === task ? previous : { ...previous, [task.id]: task }));
  }, []);

  const tasks = (turns ?? []).map((t) => latest[t.id] ?? t);
  const active = lastActive(tasks);
  const pending = active?.pendingApproval ?? null;

  useEffect(() => {
    const onScroll = (): void => {
      const el = scroller();
      stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_THRESHOLD;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const signature = tasks.map((t) => `${t.id}:${t.state}:${t.lastSeq}`).join("|");
  useLayoutEffect(() => {
    if (tab !== "chat") return;
    const el = scroller();
    if (stick.current && typeof el.scrollTo === "function") el.scrollTo({ top: el.scrollHeight });
  }, [signature, tab]);

  useEffect(() => {
    if (pending !== null && !autoOpened.current.has(pending.id)) {
      autoOpened.current.add(pending.id);
      setSheetFor(pending.id);
    }
  }, [pending]);

  // What the chip shows and the next message uses: the pick, else the model of
  // the last turn, else the agent's default (empty: no override is sent).
  const lastModel = tasks[tasks.length - 1]?.model ?? "";
  const chosenModel = knownModel(models, picked ?? lastModel);

  const trimmed = draft.trim();
  const tooLong = trimmed.length > MAX_PROMPT_LENGTH;
  const loaded = turns !== null;
  const canSend = loaded && trimmed !== "" && !tooLong && !sending;

  async function send(): Promise<void> {
    const content = JSON.stringify([sessionId, trimmed, chosenModel]);
    const id = request !== null && request.content === content ? request.id : newRequestId();
    setRequest({ id, content });
    const result = await api.startTask(computerId, {
      projectId,
      agent: sessionAgent,
      prompt: trimmed,
      requestId: id,
      sessionId,
      queue: true,
      ...(chosenModel === "" ? {} : { model: chosenModel }),
    });
    if (result.ok) {
      stick.current = true;
      setTurns((previous) => withTurn(previous ?? [], result.value));
      setDraft("");
      setSendError(null);
      setRequest(null);
    } else {
      setSendError(sentence(result.error.message));
    }
  }

  async function steer(): Promise<void> {
    if (!active || !api.steerTask) return;
    const content = JSON.stringify(["steer", active.id, trimmed]);
    const id = request?.content === content ? request.id : newRequestId();
    setRequest({ id, content });
    const result = await api.steerTask(computerId, active.id, trimmed, id);
    if (result.ok && result.value.accepted) {
      setDraft(""); setSendError(null); setRequest(null); stick.current = true;
    } else setSendError(result.ok ? "The agent did not accept the instruction." : sentence(result.error.message));
  }

  async function stopTurn(): Promise<void> {
    if (active === null) return;
    const result = await api.cancelTask(computerId, active.id);
    if (result.ok) {
      onTask(result.value);
      setConfirmStop(false);
      setStopError(null);
    } else {
      setStopError(sentence(result.error.message));
    }
  }

  let stopControl = null;
  if (active !== null && active.state === "cancel_requested") {
    stopControl = (
      <button type="button" className="button button-secondary button-block" disabled aria-busy="true">
        Stopping… waiting for the computer
      </button>
    );
  } else if (active !== null) {
    stopControl = (
      <button
        type="button"
        className="button button-destructive-outline button-block"
        onClick={() => setConfirmStop(true)}
        disabled={!canRequestCancel(active.state)}
      >
        Stop response
      </button>
    );
  }

  const footer = (
    <div className="composer-area">
      {stopControl}
      {active && <p className="hint">Next messages are queued on your computer.{supportsSteer && (steerMode === "interrupt_resume" ? " Steer stops Cursor and resumes this chat with your instruction." : " Steer redirects the current response now.")}</p>}
      {sendError !== null && (
        <Notice tone="bad" alert title="The message was not sent">
          <p>{sendError}</p>
        </Notice>
      )}
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          if (canSend) void runSend(send);
        }}
      >
        <label htmlFor={composerId} className="visually-hidden">
          Message to the agent
        </label>
        <textarea
          ref={inputRef}
          id={composerId}
          className="composer-input"
          rows={1}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            setSendError(null);
          }}
          placeholder="Message the agent"
          aria-describedby={counterId}
          aria-invalid={tooLong}
          disabled={sending}
        />
        <div className="composer-actions">
          {supportsSteer && api.steerTask && active?.state === "running" && <button type="button" className="button button-secondary button-small" disabled={!canSend} onClick={() => void runSend(steer)} title="Guide the current response now">Steer</button>}
          {models.length > 0 && (
            <ModelSelect
              className="model-chip"
              compact
              models={models}
              value={chosenModel}
              onChange={setPicked}
              disabled={sending}
              ariaLabel="Model for the next message"
            />
          )}
        </div>
        <button type="submit" className="button button-primary composer-send" disabled={!canSend} aria-busy={sending}>
          <span className="visually-hidden">{sending ? "Sending…" : active ? "Queue message" : "Send"}</span>
          <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5m-6 6 6-6 6 6" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
      </form>
      <p id={counterId} className={tooLong ? "hint hint-bad" : trimmed.length >= MAX_PROMPT_LENGTH * 0.9 ? "hint" : "visually-hidden"}>
        {active !== null
          ? "Your next message will wait on the computer and run after this response."
          : `${trimmed.length} / ${MAX_PROMPT_LENGTH} characters`}
      </p>
    </div>
  );

  const bottomBar = (
    <div className="chat-bottom-bar">
      <div className="chat-tabs" role="tablist" aria-label="Chat views">
        {(["chat", "changes", "terminal"] as const).map(item => <button type="button" role="tab" key={item} aria-selected={tab === item}
          onClick={() => item === "terminal" ? openTerminal() : setTab(item)}>{item === "chat" ? "Chat" : item === "changes" ? "Changes" : "Terminal"}</button>)}
      </div>
      {tab === "chat" && footer}
    </div>
  );

  return (
    <Page title={chatTitle || "Chat"} subtitle={workingDirectory ? <span className="chat-folder-path"><svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7V5h6l2 2h10v13H3z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" /></svg><span>{workingDirectory}</span></span> : projectName} onBack={tab === "chat" ? onBack : () => setTab("chat")} footer={bottomBar} actions={<><RenameChat api={api} computerId={computerId} sessionId={sessionId} title={chatTitle} onSaved={setChatTitle} />{onOpenTerminal && <button type="button" className="button button-secondary terminal-shortcut" onClick={openTerminal} aria-label="Open terminal">Open terminal</button>}</>}>
      <div hidden={tab !== "chat"}>
      {loadError !== null && (
        <Notice tone="bad" alert title={turns === null ? "Could not load the chat" : "Could not refresh the chat"}>
          <p>{loadError}</p>
        </Notice>
      )}
      {turns === null && loadError === null && <SkeletonList rows={4} label="Loading chat" />}
      {truncated && <p className="hint">Earlier messages are not shown. They are stored on the computer.</p>}
      {turns !== null && (
        <ol className="conversation" aria-label="Conversation">
          {tasks.map((task) => (
            <Fragment key={task.id}>
            <Turn
              key={task.id}
              api={api}
              computerId={computerId}
              task={task}
              copyText={copyText}
              onTask={onTask}
              onReviewApproval={() => setSheetFor(task.pendingApproval?.id ?? null)}
              onReuse={setDraft}
            />
            {task.state === "accepted" && task.id !== active?.id && <li><button type="button" className="button button-small" onClick={() => { void api.cancelTask(computerId, task.id).then(result => { if (result.ok) onTask(result.value); else setSendError(sentence(result.error.message)); }); }}>Remove queued message</button></li>}
            </Fragment>
          ))}
        </ol>
      )}
      {active !== null && (
        <p className="hint keep-running">
          Continues on your computer.
        </p>
      )}

      </div>
      {tab === "changes" && <ChatChanges api={api} computerId={computerId} tasks={tasks} />}
      {terminalOpened && <div hidden={tab !== "terminal"} className="chat-terminal-panel"><TerminalScreen embedded api={api} {...(runtime ? { runtime } : {})} computerId={computerId} projectId={projectId} projectName={workingDirectory || projectName} active={tab === "terminal"} onBack={() => setTab("chat")} /></div>}
      {pending !== null && sheetFor === pending.id && (
        <ApprovalSheet
          key={pending.id}
          api={api}
          computerId={computerId}
          request={pending}
          now={now}
          onDecided={() => setSheetFor(null)}
          onClose={() => setSheetFor(null)}
        />
      )}

      {confirmStop && (
        <ConfirmDialog
          title="Stop this task?"
          confirmLabel="Stop response"
          cancelLabel="Keep running"
          destructive
          busy={stopping}
          error={stopError}
          onConfirm={() => void runStop(stopTurn)}
          onCancel={() => {
            setConfirmStop(false);
            setStopError(null);
          }}
        >
          <p>The computer asks the agent to stop. Changes already made stay in the project.</p>
          <p className="hint">The task shows “cancelled” only after the computer confirms the stop.</p>
        </ConfirmDialog>
      )}
    </Page>
  );
}
