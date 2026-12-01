/**
 * `AgentikApi` over the real stack: Telegram-backed pins, relay signaling, a
 * WebRTC DataChannel, the Noise XX session over it and the inner JSON
 * protocol (AGENTIK.md sections 5-7).
 *
 * Calls that reach the computer need the synchronised session of an open
 * `connect`; without one they fail with `not_connected` instead of queueing.
 * Pairing credentials stay in memory until the computer has seen them.
 *
 * Known gaps, each surfaced to the UI rather than faked:
 * - `listTasks` returns only the tasks this phone started or opened since the
 *   app was opened (refreshed live). `listConversations` is the project
 *   screen's source: it asks the computer for its session list (`session.list`)
 *   and merges it with those local tasks by session id. A computer without the
 *   method keeps the local-only behaviour. Conversation text is held in memory
 *   for the current run only and never persisted on the phone.
 * - The computer reports no display name, so computers are named from their id.
 * - Revoked/replaced/offline outcomes are remembered in memory only; pins
 *   persist just `unconfirmed`/`confirmed`.
 */

import { encodeBase64Url } from "../../encoding";
import type { UntrustedInvitation } from "../../pairing/invitation";
import { pinnedDeviceFromInvitation } from "../../pairing/pin";
import type { AgentikRpcClient } from "../../protocol/client";
import type { SessionEventView, TaskView } from "../../protocol/messages";
import type { RelayClient } from "../../relay/client";
import type { SecureChannelFactory } from "../../secure/seam";
import type { PhoneIdentityStore } from "../../storage/phoneIdentity";
import type { PinnedDevice, PinnedDeviceStore, StoreErrorCode } from "../../storage/pinnedDevices";
import type { TelegramRuntime } from "../../telegram/runtime";
import { detectWebRtc, type WebRtcSupport } from "../../webrtc/support";
import { conversationsFromTasks, mergeConversations } from "../conversations";
import { isFinalState } from "../taskState";
import {
  MAX_PROMPT_LENGTH,
  type AgentikApi,
  type FolderListing,
  type Project,
  type ApiErrorCode,
  type ApiResult,
  type Computer,
  type ComputerStatus,
  type ConversationListing,
  type ConversationSummary,
  type Diagnostics,
  type SessionView,
  type TaskEvent,
  type TaskSummary,
  type TaskUpdate,
} from "../types";
import { ConnectAttempt, type ComputerOutcome, type OpenLink, type PendingPairing } from "./connection";
import { createLiveTerminal } from "./terminal";
import {
  agentsFromInfo,
  apiErrorFrom,
  changesTaskState,
  conversationFromSession,
  isLegacySessionList,
  isUnsupportedMethod,
  taskResultFromView,
  taskSummaryFromView,
  timelineEventFromSession,
  wireDecision,
} from "./mapping";

export interface LiveApiOptions {
  readonly store: PinnedDeviceStore;
  readonly runtime: TelegramRuntime;
  readonly openIdentityStore: () => Promise<PhoneIdentityStore>;
  /** The signaling connection (SDP and ICE only; no application data). */
  readonly createRelayClient: (device: PinnedDevice) => RelayClient;
  /** Opens the WebRTC DataChannel that carries all application data. */
  readonly openLink: OpenLink;
  /** Whether this WebView can open a DataChannel. Defaults to feature detection. */
  readonly webRtcSupport?: () => WebRtcSupport;
  readonly secureChannel: SecureChannelFactory;
  /** Storage facts shown in diagnostics; probing may touch Telegram storage. */
  readonly describeStorage: () => Promise<Diagnostics["storage"]>;
  readonly appVersion: string;
  readonly now?: () => number;
  readonly rpcTimeoutMs?: number;
  /** How long the computer may be absent behind an attached relay before `connect` fails. */
  readonly offlineGraceMs?: number;
  /** Failed signaling attempts in a row after which `connect` fails. */
  readonly maxRelayAttempts?: number;
}

export const DEFAULT_OFFLINE_GRACE_MS = 8000;
export const DEFAULT_MAX_RELAY_ATTEMPTS = 4;
const MAX_RESUME_PAGES = 20;
/** A computer that never answers the session list must not hold the project screen for the full RPC timeout. */
const LIST_TIMEOUT_MS = 10_000;

interface KnownTask {
  readonly computerId: string;
  view: TaskView;
}

function ok<T>(value: T): ApiResult<T> {
  return { ok: true, value };
}

function fail<T>(code: ApiErrorCode, message: string): ApiResult<T> {
  return { ok: false, error: { code, message } };
}

function storeErrorCode(code: StoreErrorCode): ApiErrorCode {
  switch (code) {
    case "persistence_unsupported":
    case "pin_mismatch":
    case "storage_failed":
    case "not_found":
      return code;
    default:
      return "invalid";
  }
}

function nameFor(computerId: string): string {
  return `Computer ${computerId.slice(0, 4).toUpperCase()}`;
}

const OUTCOME_STATUS: Readonly<Record<ComputerOutcome, ComputerStatus>> = {
  online: "online",
  offline: "offline",
  replaced: "replaced",
  revoked: "revoked",
};

export function createLiveApi(options: LiveApiOptions): AgentikApi {
  const now = options.now ?? (() => Date.now());
  const pending = new Map<string, PendingPairing>();
  const outcomes = new Map<string, { status: ComputerStatus; lastSeenAt: number | null }>();
  const attempts = new Map<string, ConnectAttempt>();
  const readyListeners = new Map<string, Set<(rpc: AgentikRpcClient) => void>>();
  const tasks = new Map<string, KnownTask>();
  const lastSeq = new Map<string, number>();
  const requests = new Map<string, string>();
  /** The computer's own conversation rows seen in this run, by computer then session id. */
  const computerConversations = new Map<string, Map<string, ConversationSummary>>();
  /** Computers that answered `session.list` as unknown or legacy during their current connection. */
  const listingUnsupported = new Set<string>();

  async function findPin(computerId: string): Promise<PinnedDevice | null> {
    const listed = await options.store.list();
    return listed.ok ? (listed.value.find((d) => d.deviceId === computerId) ?? null) : null;
  }

  function toComputer(device: PinnedDevice): Computer {
    const known = outcomes.get(device.deviceId);
    const status: ComputerStatus =
      known?.status ?? (device.state === "confirmed" ? "online" : "pending_confirmation");
    return {
      id: device.deviceId,
      name: nameFor(device.deviceId),
      status,
      lastSeenAt: known?.lastSeenAt ?? null,
      relayUrl: device.relayUrl,
      pairedAt: device.pinnedAt * 1000,
    };
  }

  function remember(computerId: string, view: TaskView): TaskSummary {
    const known = tasks.get(view.task_id);
    if (known === undefined) tasks.set(view.task_id, { computerId, view });
    else known.view = view;
    return taskSummaryFromView(view, lastSeq.get(view.task_id) ?? 0);
  }

  /** Local tasks of a project with the unfinished ones re-read from the computer. */
  async function refreshedLocalTasks(computerId: string, projectId: string | undefined, rpc: AgentikRpcClient): Promise<KnownTask[]> {
    // No project means every conversation this phone knows on that computer.
    const mine = [...tasks.values()].filter(
      (t) => t.computerId === computerId && (projectId === undefined || t.view.project_id === projectId),
    );
    await Promise.all(
      mine
        .filter((t) => !isFinalState(taskSummaryFromView(t.view, 0).state))
        .map(async (t) => {
          try {
            remember(computerId, (await rpc.getTask(t.view.task_id)).task);
          } catch {
            // Keep the last known state; the task screen reports errors.
          }
        }),
    );
    return mine;
  }

  function forgetTasksOf(computerId: string): void {
    for (const [id, known] of tasks) {
      if (known.computerId !== computerId) continue;
      tasks.delete(id);
      lastSeq.delete(id);
    }
  }

  function session(computerId: string): ApiResult<AgentikRpcClient> {
    const attempt = attempts.get(computerId);
    if (attempt === undefined) return fail("not_connected", "There is no secure session with this computer.");
    if (attempt.revoked) return fail("revoked", "This computer ended access for this phone.");
    if (attempt.rpc === null) return fail("not_connected", "The secure session with this computer is not ready.");
    return ok(attempt.rpc);
  }

  async function call<T>(computerId: string, work: (rpc: AgentikRpcClient) => Promise<T>): Promise<ApiResult<T>> {
    const rpc = session(computerId);
    if (!rpc.ok) return rpc;
    try {
      return ok(await work(rpc.value));
    } catch (err) {
      const error = apiErrorFrom(err);
      return { ok: false, error };
    }
  }

  type ComputerList =
    | { readonly kind: "ok"; readonly rows: ConversationSummary[]; readonly truncated: boolean }
    | { readonly kind: "unsupported" }
    | { readonly kind: "failed"; readonly error: unknown };

  /** Asks the computer for its sessions; every outcome is a value, never a throw. */
  async function fetchComputerList(computerId: string, rpc: AgentikRpcClient, projectId?: string): Promise<ComputerList> {
    if (listingUnsupported.has(computerId)) return { kind: "unsupported" };
    try {
      const listed = await rpc.listSessions(projectId, { timeoutMs: Math.min(options.rpcTimeoutMs ?? LIST_TIMEOUT_MS, LIST_TIMEOUT_MS) });
      const sessions = Array.isArray(listed.sessions) ? listed.sessions : [];
      if (isLegacySessionList(sessions)) {
        listingUnsupported.add(computerId);
        return { kind: "unsupported" };
      }
      const rows = sessions
        .map(conversationFromSession)
        .filter((row): row is ConversationSummary => row !== null && (projectId === undefined || row.projectId === projectId));
      return { kind: "ok", rows, truncated: listed.sessions_truncated === true };
    } catch (err) {
      if (isUnsupportedMethod(err)) {
        listingUnsupported.add(computerId);
        return { kind: "unsupported" };
      }
      return { kind: "failed", error: err };
    }
  }

  function rememberComputerRows(computerId: string, rows: readonly ConversationSummary[], projectId?: string): void {
    const known = computerConversations.get(computerId) ?? new Map<string, ConversationSummary>();
    for (const [id, row] of known) if (projectId === undefined || row.projectId === projectId) known.delete(id);
    for (const row of rows) known.set(row.sessionId, row);
    computerConversations.set(computerId, known);
  }

  function onReady(computerId: string, rpc: AgentikRpcClient): void {
    for (const listener of readyListeners.get(computerId) ?? []) listener(rpc);
    // Warm the conversation list as soon as the secure session is ready, so
    // the project screen can show past conversations even if its own request fails.
    void fetchComputerList(computerId, rpc).then((list) => {
      if (list.kind !== "ok") return;
      const known = computerConversations.get(computerId) ?? new Map<string, ConversationSummary>();
      for (const row of list.rows) known.set(row.sessionId, row);
      computerConversations.set(computerId, known);
    });
  }

  function addReadyListener(computerId: string, listener: (rpc: AgentikRpcClient) => void): () => void {
    let set = readyListeners.get(computerId);
    if (set === undefined) {
      set = new Set();
      readyListeners.set(computerId, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) readyListeners.delete(computerId);
    };
  }

  return {
    backend: "live",
    ...createLiveTerminal({ session }),

    async listComputers() {
      const listed = await options.store.list();
      if (!listed.ok) return fail(storeErrorCode(listed.code), listed.message);
      return ok(listed.value.map(toComputer));
    },

    async pairComputer(invitation: UntrustedInvitation) {
      const pinned = await options.store.pin(pinnedDeviceFromInvitation(invitation, Math.floor(now() / 1000)));
      if (!pinned.ok) return fail(storeErrorCode(pinned.code), pinned.message);
      pending.set(invitation.deviceIdText, {
        invitationId: encodeBase64Url(invitation.invitationId),
        invitationSecret: encodeBase64Url(invitation.invitationSecret),
        expiresAt: invitation.expiresAt,
      });
      outcomes.delete(invitation.deviceIdText);
      return ok(toComputer(pinned.value));
    },

    async forgetComputer(computerId) {
      attempts.get(computerId)?.close();
      attempts.delete(computerId);
      pending.delete(computerId);
      outcomes.delete(computerId);
      computerConversations.delete(computerId);
      listingUnsupported.delete(computerId);
      forgetTasksOf(computerId);
      const removed = await options.store.remove(computerId);
      return removed.ok || removed.code === "not_found" ? ok(null) : fail(storeErrorCode(removed.code), removed.message);
    },

    connect(computerId, onState) {
      attempts.get(computerId)?.close();
      listingUnsupported.delete(computerId);
      const attempt = new ConnectAttempt(
        computerId,
        {
          runtime: options.runtime,
          secureChannel: options.secureChannel,
          createRelayClient: options.createRelayClient,
          openLink: options.openLink,
          webRtcSupport: options.webRtcSupport ?? (() => detectWebRtc()),
          loadIdentity: async () => {
            const store = await options.openIdentityStore();
            const loaded = await store.getOrCreate();
            return loaded.ok ? { ok: true, value: loaded.value } : { ok: false, message: loaded.message };
          },
          findPin,
          markConfirmed: async (id) => {
            const device = await findPin(id);
            if (device !== null && device.state !== "confirmed") await options.store.markConfirmed(id);
          },
          peekPendingPairing: (id) => pending.get(id) ?? null,
          dropPendingPairing: (id) => pending.delete(id),
          computerName: nameFor,
          recordOutcome: (id, outcome) => {
            const previous = outcomes.get(id)?.lastSeenAt ?? null;
            outcomes.set(id, { status: OUTCOME_STATUS[outcome], lastSeenAt: outcome === "online" ? now() : previous });
          },
          onReady,
          now,
          rpcTimeoutMs: options.rpcTimeoutMs ?? 30_000,
          offlineGraceMs: options.offlineGraceMs ?? DEFAULT_OFFLINE_GRACE_MS,
          maxRelayAttempts: options.maxRelayAttempts ?? DEFAULT_MAX_RELAY_ATTEMPTS,
        },
        onState,
      );
      attempts.set(computerId, attempt);
      attempt.start();
      return () => {
        attempt.close();
        if (attempts.get(computerId) === attempt) attempts.delete(computerId);
      };
    },

    async browse(computerId, path) {
      return call(computerId, async (rpc): Promise<FolderListing> => {
        const listed = await rpc.browse(path);
        return {
          path: listed.path,
          parent: listed.parent,
          directories: listed.directories.map((d) => ({ name: d.name, path: d.path })),
        };
      });
    },

    async addProject(computerId, path, name) {
      const trimmed = path.trim();
      if (trimmed === "") return fail("invalid", "Enter the folder to add.");
      return call(computerId, async (rpc): Promise<Project> => {
        const added = await rpc.addProject(trimmed, name);
        return { id: added.project_id, name: added.name, activeTasks: 0 };
      });
    },

    async removeProject(computerId, projectId) {
      return call(computerId, async (rpc): Promise<null> => {
        await rpc.removeProject(projectId);
        return null;
      });
    },

    async listProjects(computerId) {
      return call(computerId, async (rpc) => {
        const { projects } = await rpc.listProjects();
        return projects.map((p) => ({
          id: p.project_id,
          name: p.name,
          activeTasks: [...tasks.values()].filter(
            (t) => t.computerId === computerId && t.view.project_id === p.project_id && !isFinalState(taskSummaryFromView(t.view, 0).state),
          ).length,
        }));
      });
    },

    async listAgents(computerId) {
      return call(computerId, async (rpc) => agentsFromInfo((await rpc.listAgents()).agents));
    },

    async listTasks(computerId, projectId) {
      return call(computerId, async (rpc) => {
        const mine = await refreshedLocalTasks(computerId, projectId, rpc);
        return mine
          .map((t) => taskSummaryFromView(t.view, lastSeq.get(t.view.task_id) ?? 0))
          .sort((a, b) => b.createdAt - a.createdAt);
      });
    },

    async listConversations(computerId, projectId) {
      return call(computerId, async (rpc): Promise<ConversationListing> => {
        const [mine, listed] = await Promise.all([
          refreshedLocalTasks(computerId, projectId, rpc),
          fetchComputerList(computerId, rpc, projectId),
        ]);
        const local = conversationsFromTasks(
          mine.map((t) => taskSummaryFromView(t.view, lastSeq.get(t.view.task_id) ?? 0)),
        );
        if (listed.kind === "ok") {
          rememberComputerRows(computerId, listed.rows, projectId);
          return {
            conversations: mergeConversations(listed.rows, local),
            source: "computer",
            truncated: listed.truncated,
            warning: null,
          };
        }
        if (listed.kind === "unsupported") {
          return { conversations: mergeConversations([], local), source: "local", truncated: false, warning: null };
        }
        // The computer refused this phone: that is not a listing problem.
        const failure = apiErrorFrom(listed.error);
        if (failure.code === "revoked") throw listed.error;
        const cached = [...(computerConversations.get(computerId)?.values() ?? [])].filter((row) => row.projectId === projectId);
        return {
          conversations: mergeConversations(cached, local),
          source: "local",
          truncated: false,
          warning: failure.message,
        };
      });
    },

    async getTask(computerId, taskId) {
      return call(computerId, async (rpc) => remember(computerId, (await rpc.getTask(taskId)).task));
    },

    async getSession(computerId, projectId, sessionId) {
      return call(computerId, async (rpc): Promise<SessionView> => {
        const opened = await rpc.openSession({ project_id: projectId, session_id: sessionId });
        const turns = new Map<string, TaskSummary>();
        for (const view of opened.tasks ?? []) turns.set(view.task_id, remember(computerId, view));
        // A computer that does not list turns yet still knows the ones this phone started.
        for (const known of tasks.values()) {
          if (known.computerId !== computerId || known.view.session_id !== sessionId || turns.has(known.view.task_id)) continue;
          turns.set(known.view.task_id, taskSummaryFromView(known.view, lastSeq.get(known.view.task_id) ?? 0));
        }
        return {
          sessionId: opened.session_id,
          projectId: opened.project_id,
          turns: [...turns.values()].sort((a, b) => a.createdAt - b.createdAt),
          truncated: opened.tasks_truncated === true,
        };
      });
    },

    async clearHistory(computerId) {
      return call(computerId, async (rpc): Promise<null> => {
        await rpc.clearHistory();
        for (const [taskId, known] of tasks) {
          if (known.computerId === computerId) {
            tasks.delete(taskId);
            lastSeq.delete(taskId);
          }
        }
        computerConversations.delete(computerId);
        return null;
      });
    },

    async deleteSession(computerId, projectId, sessionId) {
      return call(computerId, async (rpc): Promise<null> => {
        await rpc.deleteSession(projectId, sessionId);
        // Drop what this phone remembers, so the conversation does not come
        // back from the local list the next time it is merged in.
        for (const [taskId, known] of tasks) {
          if (known.computerId === computerId && known.view.session_id === sessionId) {
            tasks.delete(taskId);
            lastSeq.delete(taskId);
          }
        }
        computerConversations.get(computerId)?.delete(sessionId);
        return null;
      });
    },

    async startTask(computerId, input) {
      const prompt = input.prompt.trim();
      if (prompt === "") return fail("invalid", "Describe the task first.");
      if (prompt.length > MAX_PROMPT_LENGTH) {
        return fail("invalid", `The task description is longer than ${MAX_PROMPT_LENGTH} characters.`);
      }
      const sessionId = input.sessionId ?? null;
      const model = input.model?.trim() ?? "";
      const content = JSON.stringify(
        model === ""
          ? [computerId, input.projectId, sessionId, input.agent, prompt]
          : [computerId, input.projectId, sessionId, input.agent, prompt, model],
      );
      const previous = requests.get(input.requestId);
      if (previous !== undefined && previous !== content) {
        return fail("conflict", "This request id was already used for a different task.");
      }
      requests.set(input.requestId, content);
      // The same request id goes to the computer on every retry, so a lost
      // answer never starts a second task (AGENTIK.md section 7.2).
      return call(computerId, async (rpc) => {
        const result = await rpc.startTask(
          {
            project_id: input.projectId,
            session_id: sessionId,
            agent: input.agent,
            prompt,
            ...(model === "" ? {} : { agent_id: input.agent, model }),
          },
          input.requestId,
        );
        return remember(computerId, result.task);
      });
    },

    streamEvents(computerId, taskId, afterSeq, onUpdate: (update: TaskUpdate) => void) {
      let closed = false;
      let delivered = afterSeq;
      let chain: Promise<void> = Promise.resolve();
      let offEvent: (() => void) | null = null;

      // Deliveries are serialised so a later batch can never overtake an earlier one.
      const enqueue = (work: () => Promise<void>): void => {
        chain = chain.then(() => (closed ? undefined : work())).catch(() => undefined);
      };

      const emit = (view: TaskView, incoming: readonly SessionEventView[]): void => {
        const fresh = incoming.filter((e) => e.task_id === taskId && e.seq > delivered).sort((a, b) => a.seq - b.seq);
        const last = fresh.at(-1);
        if (last !== undefined) delivered = last.seq;
        lastSeq.set(taskId, Math.max(lastSeq.get(taskId) ?? 0, delivered));
        const task = remember(computerId, view);
        const events = fresh
          .map((e) => timelineEventFromSession(e, view.project_id))
          .filter((e): e is TaskEvent => e !== null);
        if (!closed) onUpdate({ task, events });
      };

      const attach = (rpc: AgentikRpcClient): void => {
        offEvent?.();
        offEvent = rpc.onEvent((ev) => {
          if (ev.event !== "session.event" || ev.data.task_id !== taskId) return;
          const data = ev.data;
          enqueue(async () => {
            if (data.seq <= delivered) return;
            const cached = tasks.get(taskId)?.view;
            const view = changesTaskState(data) || cached === undefined ? (await rpc.getTask(taskId)).task : cached;
            emit(view, [data]);
          });
        });
        enqueue(async () => {
          const sessionId = tasks.get(taskId)?.view.session_id ?? (await rpc.getTask(taskId)).task.session_id;
          const batch: SessionEventView[] = [];
          let after = delivered;
          for (let page = 0; page < MAX_RESUME_PAGES; page++) {
            const resumed = await rpc.resumeEvents(sessionId, after);
            batch.push(...resumed.events);
            const next = resumed.events.at(-1)?.seq ?? after;
            if (resumed.truncated !== true || next <= after) break;
            after = next;
          }
          emit((await rpc.getTask(taskId)).task, batch);
        });
      };

      const offReady = addReadyListener(computerId, attach);
      const current = session(computerId);
      if (current.ok) attach(current.value);
      return () => {
        closed = true;
        offEvent?.();
        offReady();
      };
    },

    async cancelTask(computerId, taskId) {
      return call(computerId, async (rpc) => remember(computerId, (await rpc.cancelTask(taskId)).task));
    },

    async respondApproval(computerId, input) {
      return call(computerId, async (rpc) => {
        const result = await rpc.resolveApproval(input.approvalId, wireDecision(input.decision));
        return {
          approvalId: result.approval_id,
          decision: result.status === "accepted" ? ("approve" as const) : ("deny" as const),
        };
      });
    },

    async getResult(computerId, taskId) {
      const rpc = session(computerId);
      if (!rpc.ok) return rpc;
      try {
        const view = (await rpc.value.getTask(taskId)).task;
        remember(computerId, view);
        if (!isFinalState(taskSummaryFromView(view, 0).state)) {
          return fail("not_finished", "The task has not finished yet.");
        }
        let changes = null;
        try {
          changes = await rpc.value.getChanges(taskId);
        } catch {
          // The result is still useful without the diff; the screen shows "no changes".
        }
        return ok(taskResultFromView(view, changes));
      } catch (err) {
        return { ok: false, error: apiErrorFrom(err) };
      }
    },

    async getDiagnostics() {
      const listed = await options.store.list();
      const relays = new Set<string>(listed.ok ? listed.value.map((d) => d.relayUrl) : []);
      const initData = options.runtime.rawInitData();
      return {
        appVersion: options.appVersion,
        backend: "live",
        scenario: null,
        telegram: {
          isMiniApp: options.runtime.isMiniApp,
          platformVersion: options.runtime.platformVersion,
          initDataAvailable: initData !== null && initData !== "",
        },
        storage: await options.describeStorage(),
        relayUrls: [...relays],
      };
    },

    async clearLocalData() {
      for (const attempt of attempts.values()) attempt.close();
      attempts.clear();
      pending.clear();
      outcomes.clear();
      tasks.clear();
      lastSeq.clear();
      requests.clear();
      computerConversations.clear();
      listingUnsupported.clear();
      // resetAll does not validate the stored index, so this also recovers a corrupt one.
      const reset = await options.store.resetAll();
      if (!reset.ok) return fail(storeErrorCode(reset.code), reset.message);
      // The pins above were made for the old phone key, so regenerating it now
      // cannot leave a pin behind. A valid or absent key is kept as it is.
      const identity = await (await options.openIdentityStore()).resetIfCorrupt();
      if (!identity.ok) {
        return fail(
          storeErrorCode(identity.code),
          `Pinned computers were cleared, but the phone key could not be checked: ${identity.message}.`,
        );
      }
      return ok({ phoneKeyRegenerated: identity.value.regenerated });
    },
  };
}
