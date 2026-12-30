import { tailnetTarget } from "@t3tools/client-runtime/connection/tailnet";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import {
  activityStartedAt,
  createThreadActivityTracker,
  selectActivityThreads,
  type ThreadActivity,
  type ThreadActivityKind,
} from "@t3tools/client-runtime/state/thread-activity";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentShellState } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { resolveThreadRequest } from "@t3tools/client-runtime/state/thread-status";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { msg, part, plural, useMessages } from "gt-react-native";
import { useEffect } from "react";
import { AppState, View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { NavigationRow } from "../../components/ui/NavigationRow";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { backgroundConnection, backgroundStatusAtom } from "../../connection/background-connection";
import type { MessageResolver } from "../../i18n/messages";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentProjects } from "../../state/projects";
import { environmentSession } from "../../state/session";
import { environmentShell } from "../../state/shell";
import { environmentThreadShells } from "../../state/threads";
import { workspaceConnections } from "../../state/workspace";
import { visibleNotificationThread } from "../agent-awareness/notificationNavigation";
import { encodeThreadDeepLink } from "../agent-awareness/notificationPayload";
import { selectWorkspaceDetail } from "../layout/workspace/workspace-detail-selection";
import { tailnetPreferencesAtom } from "./tailnet";

function activityRow(thread: EnvironmentThreadShell, get: <T>(atom: Atom.Atom<T>) => T) {
  const { environmentId, projectId, id: threadId } = thread;
  return {
    environmentId,
    threadId,
    title: thread.title,
    project: get(environmentProjects.projectAtom({ environmentId, projectId }))?.title ?? "",
    request: resolveThreadRequest(thread),
    startedAt: activityStartedAt(thread),
  };
}

const activityAtom = Atom.make((get) => {
  const hosts = get(workspaceConnections.environmentsAtom).filter((host) => host.isEnabled);
  const connection = get(workspaceConnections.stateAtom);
  const live = new Map<EnvironmentId, EnvironmentShellState>();
  for (const host of hosts) {
    if (connection.networkStatus === "offline" || host.connectionState !== "connected") continue;
    const shell = get(environmentShell.stateValueAtom(host.environmentId));
    if (shell.status === "live") live.set(host.environmentId, shell);
  }
  const phase =
    live.size > 0
      ? live.size === hosts.length
        ? "connected"
        : "partial"
      : connection.isLoadingConnections ||
          connection.connectionState === "connecting" ||
          connection.connectionState === "connected"
        ? "connecting"
        : connection.connectionState === "reconnecting"
          ? "reconnecting"
          : "offline";
  const host = hosts.length === 1 ? hosts[0] : undefined;
  const prepared = host
    ? Option.getOrNull(get(environmentSession.preparedConnectionValueAtom(host.environmentId)))
    : null;
  const threads = get(environmentThreadShells.navigationThreadShellsAtom);
  const { active, recent, waitingCount } = selectActivityThreads(
    threads.filter((thread) =>
      live.size > 0 ? live.has(thread.environmentId) : phase !== "connecting",
    ),
    live.size > 0 && get(backgroundStatusAtom)?.activityRecent === true,
  );
  return {
    phase,
    live,
    threads,
    hosts,
    liveCount: live.size,
    host: host?.environmentLabel,
    tailnet: !!tailnetTarget(
      get(tailnetPreferencesAtom),
      prepared?.httpBaseUrl ?? host?.displayUrl ?? null,
    ),
    relay: prepared ? prepared.target._tag === "RelayConnectionTarget" : host?.isRelayManaged,
    waitingCount,
    rows: active.map((thread) => activityRow(thread, get)),
    recent: recent.map((thread) => activityRow(thread, get)),
  } as const;
}).pipe(Atom.withLabel("mobile:background-activity"));

type Model = Atom.Type<typeof activityAtom>;

function statusLabel(model: Model, m: MessageResolver) {
  switch (model.phase) {
    case "connected":
      return m(msg("Connected"));
    case "partial":
      return m(msg("Partly connected"));
    case "reconnecting":
      return m(msg("Reconnecting"));
    case "connecting":
      return m(msg("Connecting"));
    case "offline":
      return m(msg("Offline"));
  }
}

function attentionLabel(request: Model["rows"][number]["request"], m: MessageResolver) {
  if (!request) return null;
  if (request === "approval") return m(msg("Needs approval"));
  if (request === "action") return m(msg("Needs action"));
  return m(msg("Needs reply"));
}

function compactText(value: string, limit: number) {
  return Array.from(value.replace(/\s+/gu, " ").trim()).slice(0, limit).join("");
}

function eventLabel(kind: ThreadActivityKind, m: MessageResolver) {
  switch (kind) {
    case "completed":
      return m(msg("Completed"));
    case "failed":
      return m(msg({ context: "agent work status" })`Failed`);
    case "approval":
      return m(msg("Needs approval"));
    case "input":
      return m(msg("Needs reply"));
  }
}

function snapshot(
  model: Model,
  titles: boolean,
  m: MessageResolver,
  highlights: readonly ThreadActivity[],
) {
  const { rows, phase, hosts, liveCount } = model;
  const status = statusLabel(model, m);
  const encode = (row: Model["rows"][number], index: number, event?: ThreadActivityKind) => {
    const path = encodeThreadDeepLink(row);
    if (!path || path.length > 512) return null;
    const number = index + 1;
    const title = titles && row.title.trim() ? row.title : m(msg`Thread ${{ number }}`);
    return {
      path,
      title: compactText(title, 56),
      project: compactText(row.project || m(msg("No project")), 64),
      event,
      attention: event ? eventLabel(event, m) : attentionLabel(row.request, m),
      startedAt: !event && row.startedAt ? Date.parse(row.startedAt) / 1000 : null,
    };
  };
  const visible = [];
  const limit = liveCount > 0 ? 3 : 2;
  for (const row of rows) {
    if (visible.length === limit) break;
    const item = encode(
      row,
      visible.length,
      row.request === "approval" || row.request === "input" ? row.request : undefined,
    );
    if (item) visible.push(item);
  }
  // A new alert can belong to a thread outside the three displayed rows.
  const latest = highlights[0];
  const highlight = latest
    ? encode(
        activityRow(latest.thread, (atom) => appAtomRegistry.get(atom)),
        0,
        latest.kind,
      )
    : null;
  if (
    highlight?.event === "failed" &&
    visible.length < limit &&
    !visible.some((row) => row.path === highlight.path)
  ) {
    visible.push(highlight);
  }
  for (const row of model.recent) {
    if (visible.length === limit) break;
    const item = encode(row, visible.length, "completed");
    if (item) visible.push(item);
  }
  const count = rows.length;
  const total = hosts.length;
  return JSON.stringify({
    phase,
    status,
    count,
    waitingCount: model.waitingCount,
    host: compactText(
      model.host ?? (total === 0 ? "T3 Code" : m(msg`${{ liveCount }} of ${{ total }} online`)),
      32,
    ),
    route:
      total !== 1
        ? ""
        : model.tailnet
          ? "Tailscale"
          : model.relay
            ? "T3 Connect"
            : m(msg("Direct")),
    message: phase === "connected" || phase === "partial" ? m(msg("No active threads")) : status,
    summary:
      count === 0 && model.recent.length > 0
        ? m(msg("Recently completed"))
        : liveCount > 0
          ? m(
              msg`${plural({ count }, { one: part`${{ count }} active thread`, other: part`${{ count }} active threads` })}`,
            )
          : m(msg("Last synced")),
    labels: {
      stop: m(msg("End keep-alive")),
      confirm: m(msg("End the background connection?")),
      continued: m(msg("Tasks on your computer will keep running.")),
      cancel: m(msg("Cancel")),
      stale: m(msg("Last synced")),
      working: m(msg("Working")),
      waiting: m(msg("Needs attention")),
    },
    highlight,
    rows: visible,
  });
}

export function ConnectionActivityCoordinator() {
  const m = useMessages();
  const status = useAtomValue(backgroundStatusAtom);
  const session =
    status?.activityMode !== "off" && status?.activityEnabled ? status.activitySession : undefined;
  const titles = status?.activityTitles === true;
  const alerts = status?.activityAlerts.join(",") ?? "";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the native activity subscribed only for a user-initiated background session.
  useEffect(() => {
    const connection = backgroundConnection;
    if (!connection || !session) return;
    const enabled = new Set(alerts.split(","));
    const observe = createThreadActivityTracker();
    let last: string | undefined;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    let scheduled: number | null = null;
    const publish = (model: Model) => {
      const visible = AppState.currentState === "active" ? visibleNotificationThread() : null;
      const now = Date.now();
      const { highlights, alert, expiresAt } = observe({
        live: model.live,
        threads: model.threads,
        now,
        allow: ({ thread, kind }) =>
          enabled.has(kind) &&
          (!visible ||
            encodeThreadDeepLink({ environmentId: thread.environmentId, threadId: thread.id }) !==
              visible),
      });
      if (expiresAt !== scheduled) {
        clearTimeout(expiry);
        scheduled = expiresAt;
        if (scheduled !== null) {
          expiry = setTimeout(() => {
            scheduled = null;
            publish(appAtomRegistry.get(activityAtom));
          }, scheduled - now);
        }
      }
      const json = snapshot(model, titles, m, highlights);
      if (json === last && !alert) return;
      last = json;
      void connection.updateActivity(json, session, titles, alert).catch(() => {
        last = undefined;
        console.warn("Could not update the connection Live Activity");
      });
    };
    const unsubscribe = appAtomRegistry.subscribe(activityAtom, publish, { immediate: true });
    return () => {
      clearTimeout(expiry);
      unsubscribe();
    };
  }, [m, session, titles, alerts]);
  return null;
}

export function BackgroundThreadsScreen() {
  const navigation = useNavigation();
  const model = useAtomValue(activityAtom);
  const m = useMessages();
  const showRecent = model.rows.length === 0 && model.recent.length > 0;
  const rows = showRecent ? model.recent : model.rows;
  const subtitle =
    model.liveCount === 0 && model.rows.length > 0 ? m(msg("Last synced")) : statusLabel(model, m);
  return (
    <View className="flex-1 bg-sheet">
      <SheetHeader
        title={showRecent ? m(msg("Recently completed")) : m(msg("Active threads"))}
        subtitle={subtitle}
        onClose={() => navigation.goBack()}
      />
      <NativeScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-2 p-4"
      >
        {rows.length === 0 ? (
          <AppText className="p-6 text-center text-foreground-muted">
            {model.liveCount ? m(msg("No active threads")) : subtitle}
          </AppText>
        ) : null}
        {rows.map((row) => {
          const { environmentId, threadId } = row;
          const host = model.hosts.find((entry) => entry.environmentId === environmentId);
          const attention = model.liveCount > 0 ? attentionLabel(row.request, m) : null;
          return (
            <NavigationRow
              key={encodeThreadDeepLink(row)}
              className="rounded-2xl bg-grouped-card active:bg-subtle"
              title={row.title || m(msg("Untitled thread"))}
              subtitle={[row.project, host?.environmentLabel, attention]
                .filter(Boolean)
                .join(" · ")}
              onPress={() =>
                navigation.dispatch(
                  selectWorkspaceDetail({ name: "Thread", params: { environmentId, threadId } }),
                )
              }
            />
          );
        })}
      </NativeScrollView>
    </View>
  );
}
