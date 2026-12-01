import { useEffect, useState } from "react";
import type { AgentikApi, TaskResult, TaskSummary } from "../api/types";
import { isFinalState } from "../api/taskState";
import { DiffView } from "./DiffView";
import { Notice } from "./kit";

export function ChatChanges({ api, computerId, tasks }: { api: AgentikApi; computerId: string; tasks: readonly TaskSummary[] }) {
  const [results, setResults] = useState<TaskResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const signature = tasks.map(t => `${t.id}:${t.state}`).join("|");
  useEffect(() => {
    let cancelled = false;
    void Promise.all(tasks.filter(t => isFinalState(t.state)).map(t => api.getResult(computerId, t.id))).then(items => {
      if (cancelled) return;
      setError(null);
      setResults(items.flatMap(item => item.ok ? [item.value] : []));
      if (items.some(item => !item.ok)) setError("Some changes could not be loaded. Reopen this tab to retry.");
    }).catch(() => { if (!cancelled) setError("Could not load changes. Reopen this tab to retry."); });
    return () => { cancelled = true; };
    // Task identity and state are the inputs; response rendering does not trigger a refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, computerId, signature]);
  const changed = results?.filter(result => result.diff || result.changes.length);
  return <section aria-label="Chat changes">
    {error && <Notice tone="bad" title="Could not load changes"><p>{error}</p></Notice>}
    {results === null && !error && <p role="status">Loading changes…</p>}
    {changed?.length === 0 && <p className="hint">No diff was reported by the agent. This does not mean that no files were changed. Claude Code and Cursor do not currently report diffs here.</p>}
    {changed?.map((result, index) => <section className="chat-change-set" key={result.taskId}>
      <h3>Response {index + 1}</h3>
      <ul className="file-list">{result.changes.map(file => <li key={file.path}><span className="mono">{file.path}</span><span className="diffstat"><span className="add">+{file.additions}</span> <span className="del">−{file.deletions}</span></span></li>)}</ul>
      {result.diff && <DiffView diff={result.diff} />}
      {result.diffTruncated && <p className="hint">The diff is truncated. The full change is on your computer.</p>}
    </section>)}
  </section>;
}
