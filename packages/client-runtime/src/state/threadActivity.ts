import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { scopedThreadKey } from "../environment/scoped.ts";
import type { EnvironmentShellState } from "./environmentShells.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { isThreadWorking, sortWorkingThreadsBySend } from "./threadInbox.ts";
import { resolveThreadRequest } from "./threadStatus.ts";

export const threadActivityKinds = ["completed", "approval", "input", "failed"] as const;
export type ThreadActivityKind = (typeof threadActivityKinds)[number];

export interface ThreadActivity {
  readonly thread: EnvironmentThreadShell;
  readonly kind: ThreadActivityKind;
}

type LiveHost = Pick<EnvironmentShellState, "generation" | "commandHistory" | "removedAt">;
type LiveHosts = ReadonlyMap<EnvironmentId, LiveHost>;
type Highlight = ThreadActivity & { readonly expires: number };

function sameSession(before: LiveHost | undefined, after: LiveHost | undefined) {
  return (
    before &&
    after &&
    before.generation === after.generation &&
    before.commandHistory?.synchronizedSession === after.commandHistory?.synchronizedSession
  );
}
const highlightMs = 15_000;
const alertWindowMs = 5_000;

function requestKind(thread: EnvironmentThreadShell) {
  const request = resolveThreadRequest(thread);
  if (request === "approval") return "approval";
  return request === "input" || request === "action" ? "input" : null;
}

function eventKind(thread: EnvironmentThreadShell): ThreadActivityKind | null {
  const request = requestKind(thread);
  if (request) return request;
  if (thread.latestRun?.status === "failed") return "failed";
  if (
    thread.latestRun?.status === "completed" &&
    !isThreadWorking(thread) &&
    !thread.source?.latestRunQuiet
  )
    return "completed";
  return null;
}

function changed(
  before: EnvironmentThreadShell,
  thread: EnvironmentThreadShell,
  kind: ThreadActivityKind,
) {
  if (kind === "input" || kind === "approval") {
    return (
      requestKind(before) !== kind ||
      before.source?.pendingRuntimeRequest?.id !== thread.source?.pendingRuntimeRequest?.id ||
      (kind === "input" && before.pendingUserInputAt !== thread.pendingUserInputAt)
    );
  }
  const previousRun = before.latestRun;
  if (!previousRun || previousRun.runId !== thread.latestRun?.runId) return false;
  switch (previousRun.status) {
    case "preparing":
    case "queued":
    case "starting":
    case "running":
    case "waiting":
      return true;
    case "completed":
      return kind === "completed" && isThreadWorking(before);
    default:
      return false;
  }
}

/** A snapshot and a new socket both set a baseline. Only subsequent live transitions can alert. */
export function createThreadActivityTracker() {
  let hosts: LiveHosts = new Map();
  let previous = new Map<string, EnvironmentThreadShell>();
  let recent = new Map<string, Highlight>();
  let nextAlert = 0;
  return (input: {
    readonly live: LiveHosts;
    readonly threads: readonly EnvironmentThreadShell[];
    readonly now: number;
    readonly allow: (event: ThreadActivity) => boolean;
  }) => {
    const next = new Map<string, EnvironmentThreadShell>();
    const fresh = new Map<string, Highlight>();
    for (const thread of input.threads) {
      const { environmentId, id: threadId } = thread;
      const host = input.live.get(environmentId);
      if (!host) continue;
      const key = scopedThreadKey({ environmentId, threadId });
      next.set(key, thread);
      const old = previous.get(key);
      const lastHost = hosts.get(environmentId);
      if (!old || !sameSession(lastHost, host)) {
        recent.delete(key);
        continue;
      }
      const retained = recent.get(key);
      if (old === thread && !retained) continue;
      const kind = eventKind(thread);
      if (!kind || !input.allow({ thread, kind })) {
        recent.delete(key);
        continue;
      }
      if (old !== thread && changed(old, thread, kind)) {
        fresh.set(key, { thread, kind, expires: input.now + highlightMs });
      } else if (
        retained &&
        (retained.kind !== kind || retained.thread.latestRun?.runId !== thread.latestRun?.runId)
      ) {
        recent.delete(key);
      }
    }
    const alert = fresh.size > 0 && input.now >= nextAlert;
    for (const [key, event] of recent) {
      if (event.expires <= input.now || fresh.has(key)) continue;
      const thread = next.get(key);
      if (thread) {
        fresh.set(key, { ...event, thread });
      } else if (event.kind === "completed" || event.kind === "failed") {
        // A partial shell can omit a finished thread. Explicit removal or a new session wins.
        const id = event.thread.environmentId;
        const host = input.live.get(id);
        if (
          host &&
          sameSession(hosts.get(id), host) &&
          !host.removedAt.has(event.thread.id) &&
          input.allow(event)
        ) {
          fresh.set(key, event);
        }
      }
    }
    previous = next;
    hosts = input.live;
    if (alert) nextAlert = input.now + alertWindowMs;
    recent = new Map([...fresh].slice(0, 3));
    const highlights = [...recent.values()];
    return {
      alert,
      highlights,
      expiresAt: highlights.length ? Math.min(...highlights.map((event) => event.expires)) : null,
    };
  };
}

/** User requests come before running threads, preserving the working shelf order within each group. */
export function activeThreadsByAttention(threads: readonly EnvironmentThreadShell[]) {
  const waiting: EnvironmentThreadShell[] = [];
  const working: EnvironmentThreadShell[] = [];
  for (const thread of threads) {
    if (resolveThreadRequest(thread)) waiting.push(thread);
    else if (isThreadWorking(thread)) working.push(thread);
  }
  return [...sortWorkingThreadsBySend(waiting), ...sortWorkingThreadsBySend(working)];
}
