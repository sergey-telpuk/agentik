import { useEffect, useState } from "react";
import type { AgentikApi } from "../api/types";
import { ConfirmDialog, Section } from "./kit";

/** This name belongs to the authenticated client, not the computer. */
export function ClientName({ api, computerId }: { api: AgentikApi; computerId: string }) {
  const [name, setName] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (editing) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const result = await api.getClientName(computerId);
        if (!cancelled && result.ok) setName(result.value);
      } catch {
        // Keep the last known name while a connection is temporarily unavailable.
      } finally {
        if (!cancelled) timer = setTimeout(() => void refresh(), 3000);
      }
    }
    void refresh();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [api, computerId, editing]);
  async function save() {
    if (busy) return;
    const clean = draft.trim();
    if (!clean || Array.from(clean).length > 64 || /\p{Cc}/u.test(clean)) {
      setError("Enter a device name of 1–64 characters."); return;
    }
    setBusy(true); setError(null);
    try {
      const result = await api.renameClient(computerId, clean);
      if (!result.ok) { setError(result.error.message); return; }
      setName(result.value); setEditing(false);
    } catch { setError("Could not save the name. Try again."); }
    finally { setBusy(false); }
  }
  return <Section title="This device">
    <div className="button-row">
      <strong>{name || "Unnamed device"}</strong>
      <button type="button" className="button button-secondary" onClick={() => { setDraft(name ?? ""); setError(null); setEditing(true); }}>Rename this device</button>
    </div>
    <p className="hint">Your name in the connected-device list on this computer.</p>
    {editing && <ConfirmDialog title="Rename this device" confirmLabel="Save" busy={busy} error={error} onConfirm={() => void save()} onCancel={() => setEditing(false)}>
      <label className="rename-chat-label">Device name<input type="text" autoFocus value={draft} maxLength={64} disabled={busy}
        onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); void save(); } }} /></label>
      <p className="hint">Saved on the computer. Your pairing stays connected.</p>
    </ConfirmDialog>}
  </Section>;
}
