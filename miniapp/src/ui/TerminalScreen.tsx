import { useCallback, useEffect, useRef, useState } from "react";
import type { TelegramRuntime } from "../telegram/runtime";
import type { AgentikApi, TerminalClosed } from "../api/types";
import { sentence } from "./format";
import { Notice, Page } from "./kit";
import { TerminalInputQueue } from "./terminal/inputQueue";
import "./terminal/terminal.css";
import { createXtermView, type TerminalSize, type TerminalView, type TerminalViewFactory } from "./terminal/view";

interface Props {
  readonly api: AgentikApi;
  readonly active?: boolean;
  readonly embedded?: boolean;
  readonly runtime?: TelegramRuntime;
  readonly computerId: string;
  readonly projectId: string;
  readonly projectName: string;
  /** Replaceable for tests; defaults to xterm.js, loaded on demand. */
  readonly createView?: TerminalViewFactory;
  readonly onBack: () => void;
}

type Phase =
  | { readonly kind: "opening" }
  | { readonly kind: "open" }
  | ({ readonly kind: "closed" } & TerminalClosed)
  | { readonly kind: "error"; readonly message: string };

/** Keys a phone keyboard lacks, sent as the bytes a terminal would send. */
const KEYS: readonly { readonly label: string; readonly name: string; readonly data: string }[] = [
  { label: "Esc", name: "Escape", data: "\x1b" },
  { label: "Tab", name: "Tab", data: "\t" },
  { label: "Ctrl+C", name: "Control C", data: "\x03" },
  { label: "Ctrl+L", name: "Control L", data: "\x0c" },
  { label: "Ctrl+A", name: "Control A", data: "\x01" },
  { label: "Ctrl+E", name: "Control E", data: "\x05" },
  { label: "Alt+←", name: "Previous word", data: "\x1bb" },
  { label: "Alt+→", name: "Next word", data: "\x1bf" },
  { label: "Ctrl+D", name: "Control D", data: "\x04" },
  { label: "↑", name: "Arrow up", data: "\x1b[A" },
  { label: "↓", name: "Arrow down", data: "\x1b[B" },
  { label: "←", name: "Arrow left", data: "\x1b[D" },
  { label: "→", name: "Arrow right", data: "\x1b[C" },
];

const RESIZE_DEBOUNCE_MS = 150;

export function closedText(closed: TerminalClosed): string {
  switch (closed.reason) {
    case "exited":
      return closed.exitCode === null ? "The shell exited." : `The shell exited with code ${closed.exitCode}.`;
    case "closed":
      return "This terminal was closed.";
    case "idle":
      return "The computer closed this terminal after 30 minutes without activity.";
    case "disconnected":
      return "The connection to the computer was lost, so the computer ended this terminal.";
    case "revoked":
      return "The computer revoked this phone.";
    case "shutdown":
      return "Agentik on the computer stopped.";
    case "lost":
      return "The computer no longer knows this terminal.";
    default:
      return `The terminal ended (${closed.reason}).`;
  }
}

export function TerminalScreen({ runtime, api, active = true, embedded = false, computerId, projectId, projectName, createView = createXtermView, onBack }: Props) {
  const [expanded, setExpanded] = useState(false);
  const nativeFullscreen = useRef(false);
  const hostRef = useRef<HTMLDivElement>(null);
  const [command, setCommand] = useState("");
  const [fontSize, setFontSize] = useState(14);
  const [viewportHeight, setViewportHeight] = useState(() => window.visualViewport?.height ?? window.innerHeight);
  useEffect(() => {
    const update = () => setViewportHeight(window.visualViewport?.height ?? window.innerHeight);
    window.visualViewport?.addEventListener("resize", update);
    window.addEventListener("resize", update);
    return () => { window.visualViewport?.removeEventListener("resize", update); window.removeEventListener("resize", update); };
  }, []);
  const [phase, setPhase] = useState<Phase>({ kind: "opening" });
  const [notice, setNotice] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const sessionRef = useRef<string | null>(null);
  const queueRef = useRef<TerminalInputQueue | null>(null);
  const viewRef = useRef<TerminalView | null>(null);
  const endedRef = useRef(false);
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => {
      const view = viewRef.current;
      const id = sessionRef.current;
      if (!view || !id || endedRef.current) return;
      const size = view.fit();
      void api.resizeTerminal(computerId, id, size.cols, size.rows);
    }, 0);
    return () => clearTimeout(timer);
  }, [active, api, computerId]);


  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return;
    let disposed = false;
    let view: TerminalView | null = null;
    let offData: (() => void) | null = null;
    let offStream: (() => void) | null = null;
    let sessionId: string | null = null;
    let size: TerminalSize | null = null;
    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    endedRef.current = false;

    const onResize = (): void => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (view === null || sessionId === null || endedRef.current || host.getClientRects().length === 0) return;
        const next = view.fit();
        if (size !== null && next.cols === size.cols && next.rows === size.rows) return;
        size = next;
        void api.resizeTerminal(computerId, sessionId, next.cols, next.rows);
      }, RESIZE_DEBOUNCE_MS);
    };

    void (async () => {
      let created: TerminalView;
      try {
        created = await createView(host);
      } catch {
        if (!disposed) setPhase({ kind: "error", message: "The terminal could not be loaded. Check the connection and try again." });
        return;
      }
      if (disposed) {
        created.dispose();
        return;
      }
      view = created;
      viewRef.current = created;
      size = created.fit();

      const opened = await api.openTerminal(computerId, { projectId, cols: size.cols, rows: size.rows });
      if (disposed) {
        if (opened.ok) void api.closeTerminal(computerId, opened.value.sessionId);
        return;
      }
      if (!opened.ok) {
        setPhase({ kind: "error", message: sentence(opened.error.message) });
        return;
      }
      const id = opened.value.sessionId;
      sessionId = id;
      sessionRef.current = id;
      const queue = new TerminalInputQueue(
        (data) => api.sendTerminalInput(computerId, id, data),
        (error) => setNotice(sentence(error.message)),
      );
      queueRef.current = queue;
      offData = created.onData((data) => queue.push(data));
      offStream = api.streamTerminal(computerId, id, {
        onOutput: (data) => created.write(data),
        onClosed: (closed) => {
          endedRef.current = true;
          queue.close();
          setPhase({ kind: "closed", ...closed });
        },
      });
      if (!endedRef.current) setPhase({ kind: "open" });
      window.addEventListener("resize", onResize);
      window.visualViewport?.addEventListener("resize", onResize);
    })();

    return () => {
      disposed = true;
      window.removeEventListener("resize", onResize);
      window.visualViewport?.removeEventListener("resize", onResize);
      clearTimeout(resizeTimer);
      offData?.();
      offStream?.();
      queueRef.current?.close();
      queueRef.current = null;
      // Leaving the screen ends the shell: nothing could reattach to it later.
      if (sessionId !== null && !endedRef.current) void api.closeTerminal(computerId, sessionId);
      sessionRef.current = null;
      viewRef.current = null;
      view?.dispose();
    };
  }, [api, computerId, projectId, createView, attempt]);

  const close = useCallback(async () => {
    const id = sessionRef.current;
    if (id === null || endedRef.current) return;
    endedRef.current = true;
    queueRef.current?.close();
    const result = await api.closeTerminal(computerId, id);
    setPhase((current) =>
      current.kind === "closed"
        ? current
        : { kind: "closed", reason: result.ok ? result.value.reason : "closed", exitCode: result.ok ? result.value.exitCode : null },
    );
  }, [api, computerId]);

  const reopen = useCallback(() => {
    setNotice(null);
    setCommand("");
    setFontSize(14);
    setPhase({ kind: "opening" });
    setAttempt((n) => n + 1);
  }, []);

  const sendKey = (data: string): void => {
    queueRef.current?.push(data);
    viewRef.current?.focus();
  };

  async function pasteCommand() {
    try {
      const text = await navigator.clipboard.readText();
      if ([...text].some(char => char.charCodeAt(0) < 32 && char !== "\t")) { setNotice("Paste one command at a time into the command field."); return; }
      setCommand(text); setNotice(null);
    } catch { setNotice("Clipboard access is unavailable. Use Paste from your keyboard in the command field."); }
  }
  async function copySelection() {
    const text = viewRef.current?.selection?.() ?? "";
    if (!text) { setNotice("Select terminal output first, then tap Copy."); return; }
    try { await navigator.clipboard.writeText(text); setNotice(null); }
    catch { setNotice("Use your device's Copy action on selected output."); }
  }
  function changeFont(delta: number) {
    const size = Math.max(10, Math.min(22, fontSize + delta));
    setFontSize(size); viewRef.current?.setFontSize?.(size);
    const fitted = viewRef.current?.fit(); const id = sessionRef.current;
    if (fitted && id) void api.resizeTerminal(computerId, id, fitted.cols, fitted.rows);
  }

  async function toggleFullscreen(): Promise<void> {
    const next = !expanded;
    setExpanded(next);
    try {
      if (runtime?.isMiniApp && runtime.setFullscreen) {
        nativeFullscreen.current = await runtime.setFullscreen(next);
      } else if (next && document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
        nativeFullscreen.current = true;
      } else if (!next && document.fullscreenElement) {
        await document.exitFullscreen();
        nativeFullscreen.current = false;
      }
    } catch { /* The full-window layout also works in clients without native fullscreen. */ }
  }

  useEffect(() => {
    if (!expanded) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = previous; };
  }, [expanded]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const size = viewRef.current?.fit();
      const id = sessionRef.current;
      if (size && id) void api.resizeTerminal(computerId, id, size.cols, size.rows);
    });
    return () => cancelAnimationFrame(frame);
  }, [expanded, api, computerId]);

  useEffect(() => () => {
    if (!nativeFullscreen.current) return;
    if (runtime?.isMiniApp && runtime.setFullscreen) void runtime.setFullscreen(false).catch(() => undefined);
    else if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  }, [runtime]);

  const status =
    phase.kind === "open"
      ? { tone: "ok" as const, label: "Connected" }
      : phase.kind === "opening"
        ? { tone: "info" as const, label: "Opening…" }
        : { tone: "neutral" as const, label: "Closed" };

  return (
    <div className={expanded ? "terminal-screen terminal-screen-full" : "terminal-screen"} style={expanded ? { height: viewportHeight } : undefined}>
    <Page
      title="Terminal"
      subtitle={`${projectName} · ${status.label}`}
      {...(!embedded || expanded ? { onBack } : {})}
      actions={<><button type="button" className="icon-button" aria-label={expanded ? "Exit terminal full screen" : "Full screen terminal"} title={expanded ? "Exit full screen" : "Full screen"} aria-pressed={expanded} onClick={() => void toggleFullscreen()}>⛶</button>{phase.kind === "open" && <button type="button" className="icon-button" aria-label="Close terminal" title="Close terminal" onClick={() => void close()}>×</button>}</>}
      footer={
        phase.kind === "closed" || phase.kind === "error" ? (
          <button type="button" className="button button-primary button-block" onClick={reopen}>
            Open a new terminal
          </button>
        ) : undefined
      }
    >
      {phase.kind === "error" && (
        <Notice tone="bad" alert title="Could not open a terminal">
          <p>{phase.message}</p>
        </Notice>
      )}
      {phase.kind === "closed" && (
        <Notice tone="neutral" title="Closed">
          <p>{closedText(phase)}</p>
        </Notice>
      )}
      {notice !== null && phase.kind === "open" && (
        <Notice tone="warn" alert>
          <p>{notice}</p>
        </Notice>
      )}
      <section className="terminal-workspace" style={expanded ? undefined : { height: Math.max(240, viewportHeight - 190) }}>
      <div ref={hostRef} className="terminal-host" aria-label="Terminal output" />
      {phase.kind === "open" && (
        <><div className="terminal-tools" role="toolbar" aria-label="Terminal tools">
          <button className="button button-small" type="button" onClick={() => viewRef.current?.focus()}>Keyboard</button>
          <button className="button button-small" type="button" onClick={() => void pasteCommand()}>Paste</button>
          <button className="button button-small" type="button" onClick={() => void copySelection()}>Copy</button>
          <button className="button button-small" type="button" aria-label="Smaller terminal text" disabled={fontSize <= 10} onClick={() => changeFont(-1)}>A−</button>
          <button className="button button-small" type="button" aria-label="Larger terminal text" disabled={fontSize >= 22} onClick={() => changeFont(1)}>A+</button>
        </div><div className="terminal-keys" role="toolbar" aria-label="Special keys">
          {KEYS.map((key) => (
            <button key={key.name} type="button" className="button button-small terminal-key" aria-label={key.name} onPointerDown={e => e.preventDefault()} onClick={() => sendKey(key.data)}>
              {key.label}
            </button>
          ))}
        </div>
        <form className="terminal-command" onSubmit={e => { e.preventDefault(); if (command) { queueRef.current?.push(command + "\r"); setCommand(""); } }}>
          <input aria-label="Command input" placeholder="Type a command…" value={command} onChange={e => setCommand(e.target.value)} autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="off" enterKeyHint="send" />
          <button type="submit" className="button button-primary" disabled={!command}>Enter</button>
        </form></>
      )}
      </section>
      <p className="hint terminal-description">
        A full shell on the computer in this chat's working folder, running as your user. It ends when you leave this chat,
        lose the connection, or after 30 minutes without activity.
      </p>
    </Page>
    </div>
  );
}
