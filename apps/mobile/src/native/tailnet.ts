import { requireOptionalNativeModule } from "expo";

export type TailnetStatus =
  | { readonly state: "off" | "starting" | "needsApproval" | "needsKey" }
  | {
      readonly state: "running";
      readonly ip: string;
      readonly target?: string;
      readonly localUrl?: string;
      readonly routeError?: string;
    }
  | { readonly state: "error"; readonly message: string };

interface TailnetModule {
  start(config: {
    readonly hostname: string;
    readonly target: string;
    readonly localPort: number;
    readonly authKey?: string;
  }): Promise<void>;
  stop(): Promise<void>;
  reset(): Promise<void>;
  isValid(hostname: string, target: string): boolean;
  getStatus(): TailnetStatus;
  addListener(event: "status", listener: (status: TailnetStatus) => void): { remove(): void };
}

export const tailnet = requireOptionalNativeModule<TailnetModule>("T3Tailnet");
