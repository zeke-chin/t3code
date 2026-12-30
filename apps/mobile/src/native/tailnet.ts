import type { TailnetRoute } from "@t3tools/client-runtime/connection/tailnet";
import { requireOptionalNativeModule } from "expo";

export interface TailnetRouteStatus extends TailnetRoute {
  readonly localUrl?: string;
  readonly routeError?: string;
}

export type TailnetStatus =
  | { readonly state: "off" | "starting" | "needsApproval" | "needsKey" }
  | {
      readonly state: "running";
      readonly ip: string;
      readonly routes: readonly TailnetRouteStatus[];
      readonly readyOrigin?: string;
    }
  | { readonly state: "error"; readonly message: string };

interface TailnetModule {
  start(config: {
    readonly hostname: string;
    readonly routes: readonly TailnetRoute[];
    readonly authKey?: string;
  }): Promise<void>;
  stop(): Promise<void>;
  reset(): Promise<void>;
  isValidHostname(hostname: string): boolean;
  getStatus(): TailnetStatus;
  addListener(event: "status", listener: (status: TailnetStatus) => void): { remove(): void };
}

export const tailnet = requireOptionalNativeModule<TailnetModule>("T3Tailnet");
