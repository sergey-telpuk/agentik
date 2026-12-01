import { useState } from "react";
import type { AgentikApi } from "../api/types";
import { ConfirmDialog } from "./kit";

export function RenameChat({ api, computerId, sessionId, title, onSaved }: {
  api: AgentikApi; computerId: string; sessionId: string; title: string; onSaved: (title: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    if (busy) return;
    const clean = name.trim();
    if (!clean || Array.from(clean).length > 80 || /[\r\n\t]/.test(clean)) {
      setError("Enter a chat name of 1–80 characters."); return;
    }
    setBusy(true); setError(null);
    try {
      const result = await api.renameSession(computerId, sessionId, clean);
      if (!result.ok) { setError(result.error.message); return; }
      onSaved(clean); setOpen(false);
    } catch { setError("Could not save the name. Try again."); }
    finally { setBusy(false); }
  }
  return <>
    <button type="button" className="icon-button chat-rename" aria-label={`Rename chat: ${title || "Chat"}`} title="Rename chat"
      onClick={() => { setName(title.slice(0, 80)); setError(null); setOpen(true); }}>✎</button>
    {open && <ConfirmDialog title="Rename chat" confirmLabel="Save" busy={busy} error={error} onConfirm={() => void save()} onCancel={() => setOpen(false)}>
      <label className="rename-chat-label">Chat name<input autoFocus type="text" value={name} disabled={busy} maxLength={80}
        onChange={event => setName(event.target.value)} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); void save(); } }} /></label>
      <p className="hint">Saved on your computer.</p>
    </ConfirmDialog>}
  </>;
}
