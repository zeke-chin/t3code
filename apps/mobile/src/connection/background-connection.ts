import type { ThreadActivityKind } from "@t3tools/client-runtime/state/thread-activity";
import { setBackgroundUse } from "@t3tools/client-runtime/connection";
import {
  enabledEnvironmentIds,
  type EnvironmentCatalogState,
} from "@t3tools/client-runtime/state/connections";
import * as Atom from "effect/reactivity/Atom";
import { requireOptionalNativeModule } from "expo";

import { appAtomRegistry } from "../state/atom-registry";

export const backgroundDurations = [15, 30, 60, 180, 0] as const;
type DurationMinutes = (typeof backgroundDurations)[number];

export const activityModes = ["status", "count", "timer", "off"] as const;
export type ActivityMode = (typeof activityModes)[number];

interface BackgroundStatus {
  readonly activityMode: ActivityMode;
  readonly activityTitles: boolean;
  readonly activityEnabled: boolean;
  readonly activityFailed: boolean;
  readonly activityAlerts: readonly ThreadActivityKind[];
  readonly activitySession?: string;
  readonly state:
    | "off"
    | "requesting"
    | "active"
    | "denied"
    | "restricted"
    | "expired"
    | "interrupted"
    | "failed";
  readonly minutes: DurationMinutes;
  readonly expiresAtMs?: number;
}

interface BackgroundModule {
  readonly available: boolean;
  refresh(): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
  setDuration(minutes: DurationMinutes): Promise<void>;
  configureActivity(mode: ActivityMode, titles: boolean): Promise<void>;
  setActivityAlert(kind: ThreadActivityKind, enabled: boolean): Promise<void>;
  updateActivity(json: string, session: string, titles: boolean, alert: boolean): Promise<void>;
  addListener(
    event: "backgroundConnectionStatus",
    listener: (status: BackgroundStatus) => void,
  ): { remove(): void };
}

const native = requireOptionalNativeModule<BackgroundModule>("T3BackgroundConnection");
export const backgroundConnection = native?.available ? native : null;
export const backgroundStatusAtom = Atom.make<BackgroundStatus | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:background-connection"),
);

export function installBackgroundConnection(catalog: Atom.Atom<EnvironmentCatalogState>) {
  if (!backgroundConnection) return () => {};
  const work = Symbol("background-connection");
  let unsubscribe: (() => void) | undefined;
  const release = () => {
    unsubscribe?.();
    unsubscribe = undefined;
    setBackgroundUse(work, []);
  };
  const listener = backgroundConnection.addListener("backgroundConnectionStatus", (status) => {
    appAtomRegistry.set(backgroundStatusAtom, status);
    if (status.state !== "active") {
      release();
      return;
    }
    unsubscribe ??= appAtomRegistry.subscribe(
      catalog,
      (snapshot) => setBackgroundUse(work, Array.from(enabledEnvironmentIds(snapshot))),
      { immediate: true },
    );
  });
  void backgroundConnection.refresh();
  return () => {
    listener.remove();
    release();
  };
}
