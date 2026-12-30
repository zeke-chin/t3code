import { allocateTailnetRoute, tailnetLocalPort } from "@t3tools/client-runtime/connection/tailnet";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type ConnectionAttemptError,
  connectionRoutes,
  routeHttpBaseUrl,
} from "@t3tools/client-runtime/connection";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Stream from "effect/Stream";
import * as SecureStore from "expo-secure-store";
import { msg, useMessages } from "gt-react-native";

import { environmentCatalog } from "../../connection/catalog";
import { whenProtectedDataAvailable } from "../../lib/protectedData";
import { tailnet, type TailnetStatus } from "../../native/tailnet";
import type { TailnetPreferences } from "../../persistence/mobile-preferences";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";

const startingMessage = msg("Starting Tailscale…");
const keyName = "t3code.tailnet.authKey";
export const tailnetStatusAtom = Atom.make<TailnetStatus>({ state: "off" }).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:tailnet"),
);

export const tailnetPreferencesAtom = Atom.make((get) => {
  const stored = get(mobilePreferencesAtom);
  return AsyncResult.isSuccess(stored) ? stored.value.tailnet : undefined;
}).pipe(Atom.withLabel("mobile:tailnet-preferences"));

interface Binding {
  readonly environmentId: EnvironmentId;
  readonly localPort: number;
  readonly enabled: boolean;
}

const bindingsAtom = Atom.make((get): readonly Binding[] | undefined => {
  const catalog = get(environmentCatalog.catalogValueAtom);
  if (!catalog.isReady) return undefined;
  const bindings: Binding[] = [];
  for (const [environmentId, entry] of catalog.entries) {
    for (const route of connectionRoutes(entry)) {
      const localPort = tailnetLocalPort(routeHttpBaseUrl(route));
      if (localPort === null) continue;
      bindings.push({
        environmentId,
        localPort,
        enabled: entry.enabled && !entry.unsupportedReason,
      });
    }
  }
  return bindings;
}).pipe(
  Atom.withEquality<readonly Binding[] | undefined>(
    (a, b) =>
      a === b ||
      (a !== undefined &&
        b !== undefined &&
        a.length === b.length &&
        a.every(
          (item, i) =>
            item.environmentId === b[i]?.environmentId &&
            item.localPort === b[i]?.localPort &&
            item.enabled === b[i]?.enabled,
        )),
  ),
  Atom.withLabel("mobile:tailnet-bindings"),
);

interface TailnetStartup {
  readonly phase: "starting" | "connecting";
  readonly failure: ConnectionAttemptError | null;
}

const startupAtom = Atom.make((get) => {
  const phases = new Map<EnvironmentId, TailnetStartup>();
  const saved = get(tailnetPreferencesAtom);
  if (!tailnet || !saved?.enabled || !saved.routes.length) return phases;
  const status = get(tailnetStatusAtom);
  const previous = Option.getOrNull(get.self<ReadonlyMap<EnvironmentId, TailnetStartup>>());
  for (const { environmentId, localPort, enabled } of get(bindingsAtom) ?? []) {
    if (!enabled || !saved.routes.some((route) => route.localPort === localPort)) continue;
    const state = AsyncResult.getOrElse(
      get(environmentCatalog.stateAtom(environmentId)),
      () => null,
    );
    if (state?.phase === "connected" || state?.phase === "blocked" || state?.phase === "offline")
      continue;
    const failure = state?.lastFailure ?? null;
    if (failure && !["network", "timeout", "transport"].includes(failure.reason)) continue;
    const route =
      status.state === "running"
        ? status.routes.find((item) => item.localPort === localPort)
        : undefined;
    if (status.state === "starting" || (route && !route.localUrl && !route.routeError)) {
      phases.set(environmentId, { phase: "starting", failure });
    }
    // The supervisor retains the previous failure until the first attempt on the ready route settles.
    if (route?.localUrl && failure && previous?.get(environmentId)?.failure === failure) {
      phases.set(environmentId, { phase: "connecting", failure });
    }
  }
  return phases;
}).pipe(Atom.withLabel("mobile:tailnet-startup"));

export function useTailnetStartupLabel(environmentId: EnvironmentId | null) {
  const m = useMessages();
  const phase = useAtomValue(startupAtom, (phases) =>
    environmentId ? (phases.get(environmentId)?.phase ?? null) : null,
  );
  if (phase === null) return null;
  return m(phase === "starting" ? startingMessage : msg`Connecting…`);
}

const publish = (status: TailnetStatus) => appAtomRegistry.set(tailnetStatusAtom, status);

// Serialize Keychain and mapping changes. Probes and T3 pairing requests run outside the queue.
let pending = Promise.resolve();
let hasPendingKey = false;
const pairing = new Map<string, number>();
function enqueue(operation: () => Promise<void>) {
  pending = pending.then(operation).catch(() => publish({ state: "error", message: "storage" }));
  return pending;
}

async function save(config: TailnetPreferences) {
  const result = await runAtomCommand(appAtomRegistry, saveMobilePreferences, { tailnet: config });
  if (!AsyncResult.isSuccess(result)) throw new Error("Could not save Tailscale preferences");
}

async function readyBindings() {
  const current = appAtomRegistry.get(bindingsAtom);
  if (current) return current;
  const result = await Effect.runPromise(
    AtomRegistry.toStream(appAtomRegistry, bindingsAtom).pipe(
      Stream.filter((value) => value !== undefined),
      Stream.runHead,
      Effect.timeoutOption("10 seconds"),
      Effect.map(Option.flatten),
    ),
  );
  if (Option.isNone(result)) throw new Error("Environment catalog unavailable");
  return result.value;
}

async function configure(config: TailnetPreferences, bindings: readonly Binding[], key?: string) {
  if (!tailnet) return;
  const { enabled, hostname } = config;
  if (!tailnet.isValidHostname(hostname)) return publish({ state: "error", message: "config" });
  const routes = config.routes.filter(
    ({ target, localPort }) =>
      pairing.has(target) || bindings.some((item) => item.localPort === localPort),
  );
  const saved = appAtomRegistry.get(tailnetPreferencesAtom);
  if (
    saved?.enabled !== enabled ||
    saved.hostname !== hostname ||
    saved.routes.length !== routes.length ||
    routes.some(
      (route, i) =>
        route.localPort !== saved.routes[i]?.localPort || route.target !== saved.routes[i]?.target,
    )
  ) {
    await save({ enabled, hostname, routes });
  }
  if (!enabled) return;
  const active = routes.filter(
    ({ target, localPort }) =>
      pairing.has(target) || bindings.some((item) => item.localPort === localPort && item.enabled),
  );
  if (key) {
    await SecureStore.setItemAsync(keyName, key, {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    });
  }
  const state = tailnet.getStatus().state;
  const authKey =
    key || (state === "off" || state === "error" ? await SecureStore.getItemAsync(keyName) : null);
  if (authKey) hasPendingKey = true;
  await tailnet.start({ hostname, routes: active, ...(authKey ? { authKey } : {}) });
  publish(tailnet.getStatus());
}

async function refreshBindings() {
  const saved = appAtomRegistry.get(tailnetPreferencesAtom);
  const bindings = appAtomRegistry.get(bindingsAtom);
  if (!saved || !bindings) return;
  await configure(saved, bindings);
}

export function finishTailnetPairing(target: string, paired: boolean) {
  return enqueue(async () => {
    const count = pairing.get(target) ?? 0;
    if (count > 1) pairing.set(target, count - 1);
    else pairing.delete(target);
    // A successful registration can reach the catalog stream just after the command returns.
    if (!paired) await refreshBindings();
  });
}

export function startTailnet(hostname: string, authKey: string) {
  return enqueue(async () => {
    const bindings = await readyBindings();
    const routes = appAtomRegistry.get(tailnetPreferencesAtom)?.routes ?? [];
    await configure({ enabled: true, hostname: hostname.trim(), routes }, bindings, authKey.trim());
  });
}

type PairingStatus =
  | Exclude<TailnetStatus, { state: "running" }>
  | { state: "running"; localUrl: string };

export async function prepareTailnetRoute(target: string, authKey: string): Promise<PairingStatus> {
  await enqueue(async () => {
    const bindings = await readyBindings();
    const saved = appAtomRegistry.get(tailnetPreferencesAtom);
    const hostname = saved?.hostname ?? "t3-iphone";
    const routes = saved?.routes ?? [];
    const route = allocateTailnetRoute(
      routes,
      bindings.map((item) => item.localPort),
      target,
    );
    if (!route) return publish({ state: "error", message: "portInUse" });
    pairing.set(target, (pairing.get(target) ?? 0) + 1);
    await configure(
      {
        enabled: true,
        hostname,
        routes: routes.includes(route) ? routes : [...routes, route],
      },
      bindings,
      authKey.trim(),
    );
  });
  const result = await Effect.runPromise(
    AtomRegistry.toStream(appAtomRegistry, tailnetStatusAtom).pipe(
      Stream.map((status): PairingStatus | null => {
        if (status.state === "starting") return null;
        if (status.state !== "running") return status;
        const route = status.routes.find((item) => item.target === target);
        if (route?.routeError) return { state: "error", message: route.routeError };
        return route?.localUrl ? { state: "running", localUrl: route.localUrl } : null;
      }),
      Stream.filter((value) => value !== null),
      Stream.runHead,
      Effect.timeoutOption("60 seconds"),
      Effect.map(Option.flatten),
    ),
  );
  return Option.getOrElse(result, () => ({ state: "error" as const, message: "unreachable" }));
}

export function stopTailnet(reset = false) {
  return enqueue(async () => {
    if (!tailnet) return;
    if (reset) await tailnet.reset();
    else await tailnet.stop();
    publish(tailnet.getStatus());
    await SecureStore.deleteItemAsync(keyName);
    hasPendingKey = false;
    const saved = appAtomRegistry.get(mobilePreferencesAtom);
    if (AsyncResult.isSuccess(saved) && saved.value.tailnet) {
      await save({ ...saved.value.tailnet, enabled: false });
    }
  });
}

export function installTailnet() {
  if (!tailnet) return () => {};
  let disposed = false;
  const unmountStartup = appAtomRegistry.mount(startupAtom);
  const unsubscribe = appAtomRegistry.subscribe(bindingsAtom, (bindings) => {
    if (bindings) void enqueue(refreshBindings);
  });
  const subscription = tailnet.addListener("status", (status) => {
    publish(status);
    if (hasPendingKey && (status.state === "running" || status.state === "needsKey")) {
      void enqueue(async () => {
        await SecureStore.deleteItemAsync(keyName);
        hasPendingKey = false;
      });
    }
  });
  publish(tailnet.getStatus());
  void enqueue(async () => {
    await whenProtectedDataAvailable();
    const stored = await Effect.runPromise(
      AtomRegistry.getResult(appAtomRegistry, mobilePreferencesAtom, { suspendOnWaiting: true }),
    );
    if (disposed) return;
    if (stored.tailnet?.enabled) {
      if (tailnet?.getStatus().state === "off") publish({ state: "starting" });
      const bindings = await readyBindings();
      if (!disposed) await configure(stored.tailnet, bindings);
    }
  });
  return () => {
    disposed = true;
    unmountStartup();
    unsubscribe();
    subscription.remove();
  };
}

export function tailnetMessage(status: TailnetStatus) {
  switch (status.state) {
    case "off":
      return msg`Connect to your Mac over Tailscale without turning on a system VPN.`;
    case "starting":
      return startingMessage;
    case "running":
      return msg`Joined tailnet · ${{ ip: status.ip }}`;
    case "needsKey":
      return msg`Enter a new auth key from the Tailscale admin console.`;
    case "needsApproval":
      return msg`Approve this device in the Tailscale admin console. It will connect automatically.`;
    case "error":
      switch (status.message) {
        case "config":
          return msg`Use letters, numbers or hyphens for the device name.`;
        case "portInUse":
          return msg`The local port is in use. Close the app using it and retry.`;
        case "refused":
          return msg`Your Mac refused the connection. Check the port and enable network access in T3 Code.`;
        case "unreachable":
          return msg`Can't reach your Mac. Check that it's online and allows this device on Tailscale.`;
        case "busy":
          return msg`Too many connections. Wait a moment and retry.`;
        case "peer":
          return msg`This computer was not found on your tailnet. Check its Tailscale address.`;
        case "tls":
          return msg`Could not verify the HTTPS connection. Check the Tailscale address and port.`;
        case "storage":
          return msg`Couldn't access saved settings. Unlock this device and retry.`;
        default:
          return msg`Couldn't start Tailscale. Check your connection and retry.`;
      }
  }
}
