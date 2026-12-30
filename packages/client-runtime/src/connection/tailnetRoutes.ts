import { isSharedAddressSpaceHost } from "@t3tools/shared/hostClassification";
import * as Schema from "effect/Schema";

// Older iOS builds saved a single target and paired it at this exact loopback origin.
const firstPort = 43773;
const lastPort = 49151;

const TailnetRoute = Schema.Struct({ target: Schema.String, localPort: Schema.Int });
export type TailnetRoute = typeof TailnetRoute.Type;
const TailnetPreferences = Schema.Struct({
  enabled: Schema.Boolean,
  hostname: Schema.String,
  routes: Schema.Array(TailnetRoute),
});
export type TailnetPreferences = typeof TailnetPreferences.Type;
const isPreferences = Schema.is(TailnetPreferences);
const isLegacy = Schema.is(
  Schema.Struct({
    enabled: Schema.Boolean,
    hostname: Schema.String,
    target: Schema.String,
  }),
);

// A bare Tailscale IP is shorthand for T3's default port. A URL uses its scheme's default.
export function tailnetPairingTarget(address: string): string | null {
  const value = address.trim().toLowerCase();
  const secure =
    /^https:\/\/((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2}ts\.net)(?::([1-9]\d{0,4}))?\/?$/u.exec(
      value,
    );
  if (secure) {
    const port = Number(secure[2] ?? 443);
    return port <= 65535 ? "https://" + secure[1] + ":" + port : null;
  }
  const direct = /^(http:\/\/)?(100(?:\.(?:0|[1-9]\d{0,2})){3})(?::([1-9]\d{0,4}))?\/?$/u.exec(
    value,
  );
  if (!direct?.[2] || !isSharedAddressSpaceHost(direct[2])) return null;
  const port = Number(direct[3] ?? (direct[1] ? 80 : 3773));
  return port <= 65535 ? direct[2] + ":" + port : null;
}

export function readTailnetPreferences(input: unknown): TailnetPreferences | undefined {
  if (!isPreferences(input) && !isLegacy(input)) return undefined;
  const { enabled, hostname } = input;
  const saved = "routes" in input ? input.routes : [{ target: input.target, localPort: firstPort }];
  const routes: TailnetRoute[] = [];
  for (const { localPort, target } of saved) {
    if (localPort < firstPort || localPort > lastPort || tailnetPairingTarget(target) !== target)
      continue;
    if (routes.some((route) => route.localPort === localPort || route.target === target)) continue;
    routes.push({ localPort, target });
  }
  return { enabled, hostname, routes };
}

export function tailnetLocalPort(url: string | null): number | null {
  if (!url) return null;
  const match = /^http:\/\/127\.0\.0\.1:(\d{5})\/?$/u.exec(url);
  const port = Number(match?.[1]);
  return port >= firstPort && port <= lastPort ? port : null;
}

export function tailnetTarget(saved: TailnetPreferences | undefined, url: string | null) {
  const port = tailnetLocalPort(url);
  return saved?.routes.find((route) => route.localPort === port)?.target;
}

// The catalog owns credentials by origin. Never point a saved origin at a new peer.
export function allocateTailnetRoute(
  routes: readonly TailnetRoute[],
  occupied: Iterable<number>,
  target: string,
): TailnetRoute | null {
  if (tailnetPairingTarget(target) !== target) return null;
  const existing = routes.find((route) => route.target === target);
  if (existing) return existing;
  const taken = new Set(occupied);
  for (const route of routes) taken.add(route.localPort);
  for (let localPort = firstPort; localPort <= lastPort; localPort++) {
    if (!taken.has(localPort)) return { localPort, target };
  }
  return null;
}
