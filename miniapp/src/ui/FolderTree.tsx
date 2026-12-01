import { useEffect, useState } from "react";
import type { AgentikApi, FolderListing } from "../api/types";

interface Props { api: AgentikApi; computerId: string; busy: boolean; onSelect: (path: string) => void; }
function Branch({ api, computerId, busy, onSelect, path, name, initial }: Props & { path: string; name: string; initial?: FolderListing }) {
 const [open, setOpen] = useState(initial !== undefined);
 const [listing, setListing] = useState<FolderListing | null>(initial ?? null);
 const [loading, setLoading] = useState(false);
 const [error, setError] = useState("");
 async function expand() {
  if (open) { setOpen(false); return; }
  setOpen(true);
  if (listing !== null) return;
  setLoading(true); setError("");
  try { const result = await api.browse(computerId, path); if (result.ok) setListing(result.value); else setError(result.error.message); }
  catch { setError("Could not load folders. Collapse and expand to retry."); }
  finally { setLoading(false); }
 }
 return <li>
  <div className="folder-tree-row">
   <button type="button" className="button button-ghost" aria-expanded={open} aria-label={`${open ? "Collapse" : "Expand"} ${name}`} disabled={loading} onClick={() => void expand()}>{open ? "▾" : "▸"}</button>
   <button type="button" className="folder-tree-name" title={path} disabled={busy} onClick={() => onSelect(path)}>📁 {name}<span className="folder-full-path">{path}</span></button>
  </div>
  {open && <><p className="hint" role={error ? "alert" : undefined}>{loading ? "Loading…" : error}</p>
   {listing !== null && <ul>{listing.directories.map(d => <Branch key={d.path} api={api} computerId={computerId} busy={busy} onSelect={onSelect} path={d.path} name={d.name} />)}{listing.directories.length === 0 && <li className="hint">No subfolders</li>}</ul>}
  </>}
 </li>;
}
export function FolderTree(props: Props) {
 const [root, setRoot] = useState<FolderListing | null>(null);
 const [error, setError] = useState("");
 const [atRoot, setAtRoot] = useState(false);
 useEffect(() => {
  let cancelled = false;
  void props.api.browse(props.computerId, atRoot ? "/" : undefined).then(result => {
   if (cancelled) return;
   if (result.ok) { setRoot(result.value); setError(""); } else setError(result.error.message);
  }).catch(() => { if (!cancelled) setError("Could not load folders."); });
  return () => { cancelled = true; };
 }, [props.api, props.computerId, atRoot]);
 return <div className="folder-tree">
  <p className="hint">Use the arrow to expand subfolders. Select a folder by its name.</p>
  {!atRoot && <button type="button" className="button button-ghost" onClick={() => { setRoot(null); setAtRoot(true); }}>All folders</button>}
  {error && <p role="alert">{error}</p>}
  {root === null && !error && <p>Loading folders…</p>}
  {root !== null && <ul aria-label="Folders on computer"><Branch key={root.path} {...props} path={root.path} name={root.path} initial={root} /></ul>}
 </div>;
}
