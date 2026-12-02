import { BroccoliSpinner } from "./BroccoliSpinner";
import { BrandIcon } from "./BrandIcon";
/**
 * One turn of a conversation: the user's message and the agent's reply.
 *
 * The prompt, the progress events, the reply, errors and diffs all come from
 * the user or from the computer and are untrusted. They are rendered only as
 * React text children, so markup in them is shown literally and never parsed
 * (AGENTIK.md section 8, "dangerous agent output").
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { isFinalState } from "../api/taskState";
import type { AgentikApi, TaskEvent, TaskResult, TaskSummary } from "../api/types";
import { DiffView } from "./DiffView";
import { agentLabel, clockTime, sentence, taskStatus } from "./format";
import { Notice, StatusChip } from "./kit";
import { Timeline } from "./Timeline";

interface Props {
  readonly api: AgentikApi;
  readonly computerId: string;
  /** The turn as the conversation currently knows it. */
  readonly task: TaskSummary;
  /** Copies text; resolves false when the clipboard is not available. */
  readonly copyText: (text: string) => Promise<boolean>;
  /** Called with every state the computer reports while this turn runs. */
  readonly onTask: (task: TaskSummary) => void;
  readonly onReviewApproval: () => void;
  /** Puts the text of this turn back into the composer. Never sends it. */
  readonly onReuse: (prompt: string) => void;
}

/** Progress is everything the agent did; the user's own message has its own bubble. */
function progressOf(events: readonly TaskEvent[], reply: string): TaskEvent[] {
  return events.filter((e) => {
    if (e.kind === "message" && e.role === "user") return false;
    // The final answer is shown as the reply, not twice.
    return !(e.kind === "message" && reply !== "" && e.text === reply);
  });
}

/** Merge replay-safe message fragments; completed snapshots replace their deltas. */
export function mergeChatEvents(previous: readonly TaskEvent[], fresh: readonly TaskEvent[]): TaskEvent[] {
  const merged = [...previous];
  for (const event of fresh) {
    if (event.kind !== "message" || event.role !== "agent") {
      const index = "itemId" in event && event.itemId ? merged.findIndex(old => old.kind === event.kind && "itemId" in old && old.itemId === event.itemId) : -1;
      if (index >= 0) merged[index] = { ...event, seq: merged[index]?.seq ?? event.seq };
      else merged.push(event);
      continue;
    }
    let index = -1;
    for (let i = merged.length - 1; i >= 0; i--) {
      const old = merged[i];
      if (old?.kind === "message" && old.role === "agent" &&
        (event.itemId ? old.itemId === event.itemId : old.itemId === undefined && old.delta === true)) { index = i; break; }
    }
    const old = merged[index];
    if (index >= 0 && old?.kind === "message") {
      merged[index] = { ...event, seq: old.seq, text: event.delta ? old.text + event.text : event.text };
    } else merged.push(event);
  }
  return merged;
}

export function Turn({ api, computerId, task, copyText, onTask, onReviewApproval, onReuse }: Props) {
  const lastSeq = useRef(0);
  const [events, setEvents] = useState<readonly TaskEvent[]>([]);
  const [result, setResult] = useState<TaskResult | null>(null);
  const [resultError, setResultError] = useState<string | null>(null);
  const [copied, setCopied] = useState<"idle" | "copied" | "failed">("idle");
  const final = isFinalState(task.state);
  const taskId = task.id;

  useEffect(() => {
    return api.streamEvents(computerId, taskId, 0, (update) => {
      onTask(update.task);
      const fresh = update.events.filter(e => e.seq > lastSeq.current);
      if (fresh.length > 0) {
        lastSeq.current = Math.max(lastSeq.current, ...fresh.map(e => e.seq));
        setEvents(previous => mergeChatEvents(previous, fresh));
      }
    });
  }, [api, computerId, taskId, onTask]);

  useEffect(() => {
    if (!final) return;
    let cancelled = false;
    void api.getResult(computerId, taskId).then((r) => {
      if (cancelled) return;
      if (r.ok) setResult(r.value);
      else setResultError(sentence(r.error.message));
    });
    return () => {
      cancelled = true;
    };
  }, [api, computerId, taskId, final]);

  const status = taskStatus(task.state);
  const reply = result?.output ?? "";
  const progress = useMemo(() => progressOf(events, reply), [events, reply]);
  const messages = events.filter((e): e is Extract<TaskEvent, { kind: "message" }> => e.kind === "message" && e.role === "agent");
  const visibleProgress = progress.filter(e => e.kind !== "state");
  const pending = task.pendingApproval;
  const latestActivity = [...progress].reverse().find(event => event.kind === "command" || event.kind === "file_change" || event.kind === "message" || event.kind === "activity");
  const thinking = task.state === "running" && latestActivity?.kind === "activity" && latestActivity.label === "Thinking…";
  const activityText = latestActivity?.kind === "command" ? `Command: ${latestActivity.command}`
    : latestActivity?.kind === "file_change" ? `Updated ${latestActivity.path}`
    : latestActivity?.kind === "activity" ? latestActivity.label : null;
  const activeLabel = task.state === "accepted" ? "Queued"
    : task.state === "starting" ? "Starting agent…"
    : thinking ? "Thinking…" : task.state === "running" ? (latestActivity?.kind === "message" ? "Responding…" : "Working…") : status.label;

  async function copy(text: string): Promise<void> {
    setCopied((await copyText(text)) ? "copied" : "failed");
  }

  return (
    <li className="turn">
      <div className="bubble bubble-user">
        <p className="bubble-text plain">{task.prompt}</p>
        <time className="bubble-time" dateTime={new Date(task.createdAt).toISOString()}>
          {clockTime(task.createdAt)}
        </time>
      </div>

      <div className="bubble bubble-agent" role="group" aria-label="Agent reply">
        <div className="bubble-head">
          <span className="bubble-sender brand-label"><BrandIcon name={task.agent} />{agentLabel(task.agent)}</span>
        </div>

        {pending !== null && (
          <div className="attention-row">
            <span>The agent is waiting for your decision.</span>
            <button type="button" className="button button-primary button-small" onClick={onReviewApproval}>
              Review request
            </button>
          </div>
        )}

        {result === null && visibleProgress.length > 0 && (
          <div className="streaming-reply" aria-label="Response in progress" aria-busy={!final}>
            {visibleProgress.map(event => event.kind === "steer" ? <div key={event.seq} className="bubble bubble-user"><small>Steer</small><p className="plain">{event.text}</p></div> : event.kind === "message" ?
              <div key={event.seq} className="bubble-reply plain">{event.text}</div> : event.kind === "activity" ? null :
              <details key={event.seq} className="live-tool">
                <summary>{event.kind === "command" ? event.command : event.kind === "file_change" ? `Changed ${event.path}` : "Permission and status"}</summary>
                <Timeline events={[event]} agentName={agentLabel(task.agent)} />
              </details>)}
          </div>
        )}
        {result !== null && visibleProgress.length > 0 && (
          <details className="bubble-steps">
            <summary>{`Activity (${visibleProgress.length})`}</summary>
            <Timeline events={visibleProgress} agentName={agentLabel(task.agent)} />
          </details>
        )}

        {final && result === null && resultError === null && messages.length === 0 && (
          <p className="hint" role="status">
            Loading the reply…
          </p>
        )}
        {resultError !== null && (
          <Notice tone="bad" alert title="Could not load the reply">
            <p>{resultError}</p>
          </Notice>
        )}

        {result?.state === "recovery_required" && (
          <Notice tone="bad" title="The outcome is unknown">
            <p className="plain">{result.recovery}</p>
            <ul className="bullets">
              <li>Agentik never restarts such a task automatically, because it may already have run.</li>
              <li>Check the project on the computer before sending anything new.</li>
            </ul>
            <button type="button" className="button button-secondary" onClick={() => onReuse(task.prompt)}>
              Put this message back in the composer
            </button>
          </Notice>
        )}

        {result?.state === "failed" && result.error !== null && (
          <Notice tone="bad" title="Error reported by the computer">
            <p className="plain">{result.error}</p>
          </Notice>
        )}

        {result !== null && reply !== "" && (
          <>
            <div className="bubble-reply plain">{reply}</div>
            <div className="bubble-actions">
              <button type="button" className="button button-ghost button-small" onClick={() => void copy(reply)}>
                Copy
              </button>
              <span className="hint" aria-live="polite">
                {copied === "copied" && "Copied to the clipboard."}
                {copied === "failed" && "Copy is not available here. Select the text and copy it manually."}
              </span>
            </div>
          </>
        )}

        {result !== null && reply === "" && result.state === "succeeded" && (
          <p className="hint">The agent returned no text.</p>
        )}

        {task.state !== "succeeded" && <div className="turn-activity" role="status">
          {task.state === "running" ? <><BroccoliSpinner /><span className="chip-label">{thinking ? "Thinking…" : activityText ?? activeLabel}</span></> : <StatusChip tone={status.tone} label={activeLabel} pulse={status.pulse} />}
        </div>}

        {result?.diff !== null && result?.diff !== undefined && (
          <div className="bubble-changes">
            <h3 className="bubble-changes-title">Changed files</h3>
            <ul className="file-list">
              {result.changes.map((c) => (
                <li key={c.path}>
                  <span className="mono">{c.path}</span>
                  <span className="diffstat">
                    <span className="add">+{c.additions}</span> <span className="del">−{c.deletions}</span>
                  </span>
                </li>
              ))}
            </ul>
            <DiffView diff={result.diff} />
            {result.diffTruncated && <p className="hint">The diff is truncated. The full change is on the computer.</p>}
          </div>
        )}
      </div>
    </li>
  );
}
