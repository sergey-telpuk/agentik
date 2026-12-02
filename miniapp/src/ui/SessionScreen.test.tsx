import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  Agent,
  AgentikApi,
  ApiResult,
  StartTaskInput,
  TaskResult,
  TaskState,
  TaskSummary,
  TaskUpdate,
} from "../api/types";
import { SessionScreen } from "./SessionScreen";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const T0 = Date.UTC(2026, 10, 27, 12, 0, 0);

function turn(id: string, prompt: string, state: TaskState, minute: number): TaskSummary {
  return {
    id,
    projectId: "proj-1",
    sessionId: "ses-1",
    agent: "codex",
    prompt,
    state,
    createdAt: T0 + minute * 60_000,
    updatedAt: T0 + minute * 60_000,
    pendingApproval: null,
    lastSeq: 0,
  };
}

function result(taskId: string, state: TaskState, output: string, diff: string | null = null): TaskResult {
  return {
    taskId,
    state,
    output,
    changes: diff === null ? [] : [{ path: "src/a.ts", additions: 1, deletions: 0 }],
    diff,
    diffTruncated: false,
    error: null,
    recovery: null,
    finishedAt: T0,
  };
}

const CODEX: Agent = {
  id: "codex",
  name: "Codex",
  status: "available",
  version: "1",
  models: [
    { id: "big", name: "Big", description: null, isDefault: true },
    { id: "small", name: "Small", description: null, isDefault: false },
  ],
};

interface Harness {
  readonly api: AgentikApi;
  readonly started: StartTaskInput[];
  /** Listener of the stream of one task, for pushing live updates. */
  readonly streams: Map<string, (update: TaskUpdate) => void>;
}

function harness(turns: TaskSummary[], results: Record<string, TaskResult>, agents: Agent[] = [{ ...CODEX, models: [] }]): Harness {
  const started: StartTaskInput[] = [];
  const streams = new Map<string, (update: TaskUpdate) => void>();
  let counter = 0;
  const ok = <T,>(value: T): Promise<ApiResult<T>> => Promise.resolve({ ok: true, value });
  const api = {
    backend: "mock",
    listAgents: () => ok(agents),
    getSession: () => ok({ sessionId: "ses-1", projectId: "proj-1", workingDirectory: "/Users/demo/Projects/full directory path", turns, truncated: false }),
    getResult: (_computer: string, taskId: string) => {
      const found = results[taskId];
      return found === undefined
        ? Promise.resolve<ApiResult<TaskResult>>({ ok: false, error: { code: "not_found", message: "no result" } })
        : ok(found);
    },
    streamEvents: (_computer: string, taskId: string, _after: number, onUpdate: (update: TaskUpdate) => void) => {
      streams.set(taskId, onUpdate);
      return () => streams.delete(taskId);
    },
    startTask: (_computer: string, input: StartTaskInput) => {
      started.push(input);
      counter += 1;
      const id = `new-${counter}`;
      results[id] = result(id, "succeeded", `reply ${counter}`);
      return ok({ ...turn(id, input.prompt, "succeeded", 10 + counter), agent: input.agent });
    },
    cancelTask: (_computer: string, taskId: string) => ok(turn(taskId, "x", "cancel_requested", 0)),
    respondApproval: () => ok({ approvalId: "a", decision: "approve" as const }),
  } as unknown as AgentikApi;
  return { api, started, streams };
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function render(h: Harness, newRequestId: () => string = () => "req"): Promise<void> {
  await act(async () => {
    root.render(
      <SessionScreen
        api={h.api}
        computerId="comp-1"
        projectId="proj-1"
        projectName="Project"
        sessionId="ses-1"
        initialTurn={null}
        now={() => T0}
        copyText={() => Promise.resolve(true)}
        newRequestId={newRequestId}
        onBack={() => undefined}
      />,
    );
  });
  await flush();
  await flush();
}

function composer(): HTMLTextAreaElement {
  const area = document.body.querySelector<HTMLTextAreaElement>("textarea.composer-input");
  if (area === null) throw new Error("no composer");
  return area;
}

async function typeMessage(value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(composer(), value);
    composer().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function sendButton(): HTMLButtonElement {
  const found = [...document.body.querySelectorAll("button")].find((b) => b.classList.contains("composer-send"));
  if (found === undefined) throw new Error("no send button");
  return found;
}

function chip(): HTMLSelectElement | null {
  return document.body.querySelector<HTMLSelectElement>("select.model-chip");
}

function chipLabel(): string | undefined {
  return chip()?.selectedOptions[0]?.textContent ?? undefined;
}

async function pick(model: string): Promise<void> {
  await act(async () => {
    const el = chip();
    if (el === null) throw new Error("no model chip");
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(el, model);
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function send(): Promise<void> {
  await act(async () => {
    sendButton().click();
  });
  await flush();
  await flush();
}

describe("SessionScreen", () => {
  it.each([["claude", "Claude Code"], ["cursor-agent", "Cursor Agent"]])("keeps %s for the reply label and follow-up", async (agent, name) => {
    const h = harness([{ ...turn("t1", "hello", "succeeded", 0), agent }], { t1: result("t1", "succeeded", "answer") }, [{ id: agent, name, status: "available", version: "1", models: [] }]);
    await render(h);
    expect(document.body.querySelector(".bubble-sender")?.textContent).toBe(name);
    await typeMessage("continue");
    await send();
    expect(h.started[0]?.agent).toBe(agent);
    expect([...document.body.querySelectorAll(".bubble-sender")].map(el => el.textContent)).toEqual([name, name]);
  });
  it("renders the turns of a session in order, as user and agent bubbles", async () => {
    const h = harness(
      [turn("t1", "first question", "succeeded", 0), turn("t2", "second question", "succeeded", 5)],
      { t1: result("t1", "succeeded", "first answer"), t2: result("t2", "succeeded", "second answer", "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1,2 @@\n x\n+y") },
    );
    await render(h);

    const text = document.body.textContent ?? "";
    const at = ["first question", "first answer", "second question", "second answer"].map((s) => text.indexOf(s));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);

    expect(document.body.querySelector(".chat-folder-path")?.textContent).toBe("/Users/demo/Projects/full directory path");
    expect(document.body.querySelector(".chat-completion")).toBeNull();
    expect(document.body.querySelectorAll(".bubble-user")).toHaveLength(2);
    expect(document.body.querySelectorAll(".bubble-agent")).toHaveLength(2);
    // A reply that succeeded carries no status chip; the chip is for turns that run or ended otherwise.
    expect(document.body.querySelectorAll(".bubble-agent .chip")).toHaveLength(0);
    // Only the reply with a diff lists changed files; both replies can be copied.
    expect(document.body.querySelectorAll(".bubble-changes")).toHaveLength(1);
    expect(document.body.querySelector(".bubble-changes")?.textContent).toContain("src/a.ts");
    expect([...document.body.querySelectorAll("button")].filter((b) => b.textContent === "Copy")).toHaveLength(2);
  });

  it("sends a follow-up into the same session with a fresh request id each time", async () => {
    const h = harness([turn("t1", "first question", "succeeded", 0)], { t1: result("t1", "succeeded", "first answer") });
    let n = 0;
    await render(h, () => `req-${++n}`);

    await typeMessage("  and then?  ");
    await send();
    await typeMessage("one more thing");
    await send();

    expect(h.started).toEqual([
      { projectId: "proj-1", agent: "codex", prompt: "and then?", requestId: "req-1", sessionId: "ses-1", queue: true },
      { projectId: "proj-1", agent: "codex", prompt: "one more thing", requestId: "req-2", sessionId: "ses-1", queue: true },
    ]);
    const prompts = [...document.body.querySelectorAll(".bubble-user .bubble-text")].map((p) => p.textContent);
    expect(prompts).toEqual(["first question", "and then?", "one more thing"]);
    expect(composer().value).toBe("");
  });

  it("shows prompts, replies, errors and diffs as literal text, never as markup", async () => {
    const hostile = '<img src=x onerror="window.pwned=1"><script>window.pwned=2</script><b>bold</b>';
    const h = harness([turn("t1", hostile, "succeeded", 0)], {
      t1: { ...result("t1", "succeeded", hostile, `+${hostile}`), error: hostile },
    });
    await render(h);

    expect(document.body.querySelector("img:not(.brand-icon)")).toBeNull();
    expect(document.body.querySelector("script")).toBeNull();
    expect(document.body.querySelector(".bubble-text b, .bubble-reply b")).toBeNull();
    expect(document.body.querySelector(".bubble-user .bubble-text")?.textContent).toBe(hostile);
    expect(document.body.querySelector(".bubble-reply")?.textContent).toBe(hostile);
    expect(document.body.querySelector(".diff")?.textContent).toContain(hostile);
    await act(async () => { (document.body.querySelectorAll('[role="tab"]')[1] as HTMLButtonElement).click(); });
    await flush();
    expect(document.body.querySelector('[aria-label="Chat changes"]')?.textContent).toContain(hostile);
    expect(document.body.querySelector('[aria-label="Chat changes"] img')).toBeNull();
    expect((window as { pwned?: number }).pwned).toBeUndefined();
  });

  it.each(["codex", "claude", "cursor-agent"])("steers %s separately from the queue and retains rejected input", async (agent) => {
    const h = harness([{ ...turn("t1", "work", "running", 0), agent }], {}, [{ ...CODEX, id: agent, supportsSteer: true, steerMode: agent === "cursor-agent" ? "interrupt_resume" : "live" }]);
    const steer = vi.fn().mockResolvedValueOnce({ ok: false, error: { code: "not_running", message: "Turn ended" } }).mockResolvedValue({ ok: true, value: { accepted: true } });
    h.api.steerTask = steer;
    await render(h);
    if (agent === "cursor-agent") expect(document.body.textContent).toContain("Steer stops Cursor and resumes this chat");
    await typeMessage("Focus on tests");
    const button = () => [...document.body.querySelectorAll("button")].find(b => b.textContent === "Steer")!;
    await act(async () => button().click()); await flush();
    expect(composer().value).toBe("Focus on tests");
    expect(document.body.textContent).toContain("Turn ended");
    await act(async () => button().click()); await flush();
    expect(steer.mock.calls[0]?.[1]).toBe("t1");
    expect(steer.mock.calls[0]?.[2]).toBe("Focus on tests");
    expect(steer.mock.calls[0]?.[3]).toBe(steer.mock.calls[1]?.[3]);
    expect(h.started).toHaveLength(0);
    expect(composer().value).toBe("");
  });

  it("streams text, ignores replay and replaces fragments with the final answer", async () => {
    const running = turn("t1", "hello", "running", 0);
    const results: Record<string, TaskResult> = {};
    const h = harness([running], results);
    await render(h);
    const push = h.streams.get("t1")!;
    const first = { seq: 2, at: T0, kind: "message" as const, role: "agent" as const, itemId: "m1", delta: true, text: "Hello " };
    await act(async () => push({ task: { ...running, lastSeq: 1 }, events: [{ seq: 1, at: T0, kind: "activity", label: "Thinking…" }] }));
    expect(document.body.querySelector(".turn-activity")?.textContent).toContain("Thinking…");
    await act(async () => push({ task: { ...running, lastSeq: 2 }, events: [first] }));
    expect(document.body.querySelector(".bubble-reply")?.textContent).toBe("Hello ");
    expect(document.body.querySelector(".turn-activity")?.textContent).toContain("Responding…");
    await act(async () => push({ task: { ...running, lastSeq: 3 }, events: [first, { ...first, seq: 3, text: "world" }] }));
    expect(document.body.querySelector(".bubble-reply")?.textContent).toBe("Hello world");
    await act(async () => push({ task: { ...running, lastSeq: 4 }, events: [{ ...first, seq: 4, delta: false, text: "Hello world!" }] }));
    expect(document.body.querySelectorAll(".bubble-reply")).toHaveLength(1);
    expect(document.body.querySelector(".bubble-reply")?.textContent).toBe("Hello world!");
    results.t1 = result("t1", "succeeded", "Hello world!");
    await act(async () => push({ task: { ...running, state: "succeeded", lastSeq: 5 }, events: [] }));
    await flush();
    expect(document.body.querySelectorAll(".bubble-reply")).toHaveLength(1);
    expect(document.body.querySelector(".turn-activity")).toBeNull();
    expect(document.body.querySelector(".chat-completion")).toBeNull();
    expect(document.body.querySelector(".bubble-steps")?.hasAttribute("open")).toBe(false);
  });

  it("allows queuing and finishes without a completion notification", async () => {
    const h = harness([turn("t1", "long job", "running", 0)], {});
    await render(h);

    await typeMessage("next message");
    expect(queueButton().disabled).toBe(false);
    expect(document.body.textContent).toContain("Next messages are queued");
    expect(document.body.querySelector(".bubble-agent .chip-label")?.textContent).toBe("Working…");
    expect(document.body.querySelector(".broccoli-spinner")).not.toBeNull();
    expect(document.body.querySelector("details[open]")).toBeNull();
    // Stopping stays available inside the conversation.
    expect([...document.body.querySelectorAll("button")].some((b) => b.textContent === "Stop response")).toBe(true);
    expect(document.body.textContent?.match(/Continues on your computer\./g)).toHaveLength(1);

    await act(async () => { (document.body.querySelectorAll('[role="tab"]')[1] as HTMLButtonElement).click(); });
    const push = h.streams.get("t1");
    expect(push).toBeDefined();
    const finished = turn("t1", "long job", "succeeded", 0);
    (h.api as unknown as { getResult: unknown }).getResult = () =>
      Promise.resolve({ ok: true, value: result("t1", "succeeded", "done") });
    await act(async () => {
      push?.({ task: finished, events: [] });
    });
    await flush();
    await flush();

    expect(document.body.querySelector(".chat-completion")).toBeNull();
    expect(document.body.querySelector(".page-footer [role=tablist]")).not.toBeNull();
    await act(async () => { (document.body.querySelectorAll('[role="tab"]')[0] as HTMLButtonElement).click(); });
    expect(sendButton().disabled).toBe(false);
    expect(document.body.textContent).not.toContain("Closing the app does not cancel the task");
    expect(document.body.querySelector(".bubble-reply")?.textContent).toBe("done");
  });

  it("queues the chosen model on the computer while the current response runs", async () => {
    const h = harness([{ ...turn("t1", "working", "running", 0), model: "big" }], {}, [CODEX]);
    await render(h);
    await pick("small");
    await typeMessage("check the tests next");
    await act(async () => { queueButton().click(); });
    expect(h.started[0]).toMatchObject({ sessionId: "ses-1", queue: true, model: "small", prompt: "check the tests next" });
    expect(composer().value).toBe("");
  });

  it("keeps the approval flow inside the conversation", async () => {
    const waiting: TaskSummary = {
      ...turn("t1", "needs approval", "awaiting_approval", 0),
      pendingApproval: {
        id: "apr-1",
        taskId: "t1",
        sessionId: "ses-1",
        kind: "command",
        operation: "npm ci",
        scope: "Project",
        reason: "install",
        requestedAt: T0,
        expiresAt: T0 + 600_000,
      },
    };
    const h = harness([waiting], {});
    const spy = vi.spyOn(h.api, "respondApproval");
    await render(h);

    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain("npm ci");
    expect(queueButton().disabled).toBe(true);
    const approve = [...document.body.querySelectorAll("button")].find((b) => b.textContent === "Approve");
    await act(async () => approve?.click());
    await flush();
    expect(spy).toHaveBeenCalledWith("comp-1", { taskId: "t1", approvalId: "apr-1", decision: "approve" });
  });
  it("offers explicit chat-scoped folder access without remembering other operations", async () => {
    const pending = { id: "apr-folder", taskId: "t1", sessionId: "ses-1", kind: "workspace" as const, operation: "Allow Cursor to use this folder?", scope: "/Users/demo/Projects/app", reason: "Read this folder", requestedAt: T0, expiresAt: T0 + 600_000 };
    const h = harness([{ ...turn("t1", "work", "awaiting_approval", 0), pendingApproval: pending }], {});
    const spy = vi.spyOn(h.api, "respondApproval");
    await render(h);
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain(pending.scope);
    const allow = [...document.body.querySelectorAll("button")].find(button => button.textContent === "Allow for this chat");
    expect(allow).toBeDefined();
    await act(async () => allow?.click());
    expect(spy).toHaveBeenCalledWith("comp-1", { taskId: "t1", approvalId: "apr-folder", decision: "approve", rememberSession: true });
  });

  describe("model chip", () => {
    const bothModels = [CODEX];

    it("shows no chip when the agent offers no model choice, and sends no model", async () => {
      const h = harness([turn("t1", "q", "succeeded", 0)], { t1: result("t1", "succeeded", "a") });
      await render(h);
      expect(chip()).toBeNull();
      await typeMessage("next");
      await send();
      expect(h.started[0]).not.toHaveProperty("model");
    });

    it("shows the agent default when the conversation has no model yet, and sends none", async () => {
      const h = harness([turn("t1", "q", "succeeded", 0)], { t1: result("t1", "succeeded", "a") }, bothModels);
      await render(h);
      expect(chipLabel()).toBe("Big");
      await typeMessage("next");
      await send();
      expect(h.started).toHaveLength(1);
      expect(h.started[0]).not.toHaveProperty("model");
    });

    it("shows the model of the last turn and keeps using it", async () => {
      const turns = [{ ...turn("t1", "q", "succeeded", 0), model: "big" }, { ...turn("t2", "q2", "succeeded", 5), model: "small" }];
      const h = harness(turns, { t1: result("t1", "succeeded", "a"), t2: result("t2", "succeeded", "b") }, bothModels);
      await render(h);
      expect(chipLabel()).toBe("Small");
      await typeMessage("next");
      await send();
      expect(h.started[0]).toMatchObject({ sessionId: "ses-1", model: "small" });
    });

    it("sends the model picked in the chip with each follow-up, and the chip then shows it", async () => {
      const h = harness([turn("t1", "q", "succeeded", 0)], { t1: result("t1", "succeeded", "a") }, bothModels);
      await render(h);
      await pick("small");
      expect(chipLabel()).toBe("Small");
      await typeMessage("first follow-up");
      await send();
      expect(h.started[0]).toMatchObject({ prompt: "first follow-up", model: "small" });

      // The next message uses the same pick until it is changed again.
      await typeMessage("second follow-up");
      await send();
      expect(h.started[1]).toMatchObject({ prompt: "second follow-up", model: "small" });

      // Going back to the default sends it explicitly, so the thread switches back.
      await pick("big");
      await typeMessage("third follow-up");
      await send();
      expect(h.started[2]).toMatchObject({ prompt: "third follow-up", model: "big" });
    });

    it("ignores a model of the last turn that the agent no longer offers", async () => {
      const turns = [{ ...turn("t1", "q", "succeeded", 0), model: "retired" }];
      const h = harness(turns, { t1: result("t1", "succeeded", "a") }, bothModels);
      await render(h);
      expect(chipLabel()).toBe("Big");
      await typeMessage("next");
      await send();
      expect(h.started[0]).not.toHaveProperty("model");
    });

    it("lets you select the next model while the current response continues", async () => {
      const h = harness([{ ...turn("t1", "long job", "running", 0), model: "small" }], {}, bothModels);
      await render(h);
      expect(chip()?.disabled).toBe(false);
      expect(chipLabel()).toBe("Small");
      await pick("big");
      expect(chipLabel()).toBe("Big");
      expect(h.started).toHaveLength(0);
      await typeMessage("next");
      expect(queueButton().disabled).toBe(false);

      const push = h.streams.get("t1");
      (h.api as unknown as { getResult: unknown }).getResult = () =>
        Promise.resolve({ ok: true, value: result("t1", "succeeded", "done") });
      await act(async () => {
        push?.({ task: { ...turn("t1", "long job", "succeeded", 0), model: "small" }, events: [] });
      });
      await flush();
      await flush();
      expect(chip()?.disabled).toBe(false);
      expect(sendButton().disabled).toBe(false);
      await send();
      expect(h.started[0]).toMatchObject({ model: "big", sessionId: "ses-1" });
    });
  });
});

function queueButton(): HTMLButtonElement { return document.body.querySelector(".composer-send") as HTMLButtonElement; }
