import { useEffect, useState } from "react";
import type { TelegramRuntime } from "../telegram/runtime";
export function FullscreenButton({ runtime }: { runtime: TelegramRuntime }) {
 const [full, setFull] = useState(false);
 const [busy, setBusy] = useState(false);
 const [error, setError] = useState("");
 useEffect(() => {
  if (runtime.isMiniApp && runtime.watchFullscreen) return runtime.watchFullscreen(setFull);
  const changed = () => setFull(document.fullscreenElement !== null);
  document.addEventListener("fullscreenchange", changed);
  return () => document.removeEventListener("fullscreenchange", changed);
 }, [runtime]);
 async function toggle() {
  setBusy(true); setError("");
  try {
   if (runtime.isMiniApp) {
    if (!runtime.setFullscreen) throw new Error();
    setFull(await runtime.setFullscreen(!full));
   } else if (document.fullscreenElement) await document.exitFullscreen();
   else if (document.documentElement.requestFullscreen) await document.documentElement.requestFullscreen();
   else throw new Error();
  } catch { setError("Полный экран недоступен. Попробуйте открыть приложение в обновлённом Telegram."); }
  finally { setBusy(false); }
 }
 return <div className="app-toolbar"><span>Agentik</span><button type="button" className="button button-ghost" disabled={busy} onClick={() => void toggle()}>{full ? "Выйти из полного экрана" : "На весь экран"}</button>{error && <p role="alert">{error}</p>}</div>;
}
