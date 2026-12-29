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
const port = 43773;
export const tailnetStatusAtom = Atom.make<TailnetStatus>({ state: "off" }).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:tailnet"),
);

const localUrl = `http://127.0.0.1:${port}`;
export const isTailnetRoute = (url: string | null) =>
  tailnet !== null && (url === localUrl || url === `${localUrl}/`);

const tailnetEnvironmentAtom = Atom.make((get) => {
  const catalog = get(environmentCatalog.catalogValueAtom);
  if (!catalog.isReady) return undefined;
  for (const [id, entry] of catalog.entries) {
    if (connectionRoutes(entry).some((route) => isTailnetRoute(routeHttpBaseUrl(route)))) return id;
  }
  return null;
}).pipe(Atom.withLabel("mobile:tailnet-environment"));

export const tailnetPreferencesAtom = Atom.make((get) => {
  const stored = get(mobilePreferencesAtom);
  return AsyncResult.isSuccess(stored) ? stored.value.tailnet : undefined;
}).pipe(Atom.withLabel("mobile:tailnet-preferences"));

interface TailnetStartup {
  readonly environmentId: EnvironmentId;
  readonly phase: "starting" | "connecting";
  readonly failure: ConnectionAttemptError | null;
}

const startupAtom = Atom.make((get): TailnetStartup | null => {
  const environmentId = tailnet && get(tailnetEnvironmentAtom);
  if (!environmentId) return null;
  const saved = get(tailnetPreferencesAtom);
  if (!saved?.enabled || !saved.target) return null;
  const entry = get(environmentCatalog.catalogValueAtom).entries.get(environmentId);
  if (!entry?.enabled || entry.unsupportedReason !== undefined) return null;
  const state = AsyncResult.getOrElse(get(environmentCatalog.stateAtom(environmentId)), () => null);
  if (state?.phase === "connected" || state?.phase === "blocked" || state?.phase === "offline")
    return null;
  const failure = state?.lastFailure ?? null;
  if (failure && !["network", "timeout", "transport"].includes(failure.reason)) return null;
  const status = get(tailnetStatusAtom);
  if (
    status.state === "starting" ||
    (status.state === "running" && !status.localUrl && !status.routeError)
  ) {
    return { environmentId, phase: "starting", failure };
  }
  // The supervisor retains the previous failure while the first attempt on the ready route runs.
  const previous = Option.getOrNull(get.self<TailnetStartup | null>());
  if (
    status.state === "running" &&
    status.localUrl &&
    failure &&
    previous?.environmentId === environmentId &&
    previous.failure === failure
  ) {
    return { environmentId, phase: "connecting", failure };
  }
  return null;
}).pipe(Atom.withLabel("mobile:tailnet-startup"));

export function useTailnetStartupLabel(environmentId: EnvironmentId | null) {
  const m = useMessages();
  const phase = useAtomValue(startupAtom, (startup) =>
    startup?.environmentId === environmentId ? startup.phase : null,
  );
  if (phase === null) return null;
  return m(phase === "starting" ? startingMessage : msg`Connecting…`);
}

const publish = (status: TailnetStatus) => appAtomRegistry.set(tailnetStatusAtom, status);

// Serialize Keychain changes with startup so a late read cannot re-enable a stopped node.
let pending = Promise.resolve();
let hasPendingKey = false;
function enqueue(operation: () => Promise<void>) {
  pending = pending.then(operation).catch(() => publish({ state: "error", message: "storage" }));
  return pending;
}

async function save({ enabled, hostname, target }: TailnetPreferences) {
  const result = await runAtomCommand(appAtomRegistry, saveMobilePreferences, {
    tailnet: { enabled, hostname, target },
  });
  if (!AsyncResult.isSuccess(result)) throw new Error("Could not save Tailscale preferences");
}

async function connect(config: TailnetPreferences, key?: string) {
  if (!tailnet) return;
  const { hostname, target } = config;
  if (!tailnet.isValid(hostname, target)) return publish({ state: "error", message: "config" });
  const saved = appAtomRegistry.get(tailnetPreferencesAtom);
  if (!saved?.enabled || saved.target !== target || saved.hostname !== hostname) await save(config);
  if (key) {
    await SecureStore.setItemAsync(keyName, key, {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    });
  }
  const authKey = key || (await SecureStore.getItemAsync(keyName));
  hasPendingKey = Boolean(authKey);
  await tailnet.start({ hostname, target, localPort: port, ...(authKey ? { authKey } : {}) });
  publish(tailnet.getStatus());
}

// A previous version saved the target before pairing, even for non-T3 ports.
async function pairedTarget() {
  const target = appAtomRegistry.get(tailnetPreferencesAtom)?.target;
  if (!target) return "";
  const owner = await Effect.runPromise(
    AtomRegistry.toStream(appAtomRegistry, tailnetEnvironmentAtom).pipe(
      Stream.filter((value) => value !== undefined),
      Stream.runHead,
      Effect.timeoutOption("10 seconds"),
      Effect.map(Option.flatten),
    ),
  );
  if (Option.isNone(owner)) return undefined;
  return owner.value ? target : "";
}

export function releaseUnpairedRoute(target: string) {
  return enqueue(async () => {
    const saved = appAtomRegistry.get(tailnetPreferencesAtom);
    if (
      !saved?.enabled ||
      target !== saved.target ||
      appAtomRegistry.get(tailnetEnvironmentAtom) !== null
    )
      return;
    if (tailnet?.getStatus().state === "running") await connect({ ...saved, target: "" });
  });
}

export function startTailnet(hostname: string, authKey: string) {
  return enqueue(async () => {
    const target = await pairedTarget();
    if (target === undefined) return publish({ state: "error", message: "storage" });
    await connect({ enabled: true, hostname: hostname.trim(), target }, authKey.trim());
  });
}

export async function prepareTailnetRoute(target: string, authKey: string): Promise<TailnetStatus> {
  // Never redirect a saved environment's authenticated sockets to a different machine.
  const bound = await pairedTarget();
  if (bound === undefined) return { state: "error", message: "storage" };
  if (bound && target !== bound) return { state: "error", message: "otherMac" };
  const hostname = appAtomRegistry.get(tailnetPreferencesAtom)?.hostname ?? "t3-iphone";
  await enqueue(() => connect({ enabled: true, hostname, target }, authKey.trim()));
  const result = await Effect.runPromise(
    AtomRegistry.toStream(appAtomRegistry, tailnetStatusAtom).pipe(
      Stream.filter(
        (s) => s.state !== "starting" && (s.state !== "running" || s.target !== undefined),
      ),
      Stream.runHead,
      Effect.timeoutOption("60 seconds"),
      Effect.map(Option.flatten),
    ),
  );
  const current = Option.getOrNull(result);
  if (!current || (current.state === "running" && current.target !== target)) {
    return { state: "error", message: "unreachable" };
  }
  return current.state === "running" && current.routeError
    ? { state: "error", message: current.routeError }
    : current;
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
  let previousOwner = appAtomRegistry.get(tailnetEnvironmentAtom);
  const unsubscribe = appAtomRegistry.subscribe(tailnetEnvironmentAtom, (owner) => {
    const target = appAtomRegistry.get(tailnetPreferencesAtom)?.target;
    if (previousOwner && owner === null && target) void releaseUnpairedRoute(target);
    previousOwner = owner;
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
      const paired = await pairedTarget();
      if (disposed) return;
      if (paired === undefined) return publish({ state: "error", message: "storage" });
      await connect({ ...stored.tailnet, target: paired });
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
          return msg`Local port 43773 is in use. Close the app using it and retry.`;
        case "refused":
          return msg`Your Mac refused the connection. Check the port and enable network access in T3 Code.`;
        case "unreachable":
          return msg`Can't reach your Mac. Check that it's online and allows this device on Tailscale.`;
        case "busy":
          return msg`Too many connections. Wait a moment and retry.`;
        case "otherMac":
          return msg`Built-in Tailscale is already paired with another address. Remove that route before changing computers.`;
        case "storage":
          return msg`Couldn't access saved settings. Unlock this device and retry.`;
        default:
          return msg`Couldn't start Tailscale. Check your connection and retry.`;
      }
  }
}
