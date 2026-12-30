import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const { Children, harness } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => <>{children}</>,
  harness: {
    // The app-wide error slot other features (composer sends, branch refreshes) write to.
    pendingConnectionError: null as string | null,
    connectPress: vi.fn(),
    prepareTailnet: vi.fn(),
    finishTailnet: vi.fn(),
    clipboard: vi.fn(),
    scan: undefined as ((input: { data: string }) => void) | undefined,
    embedded: false,
    isFocused: true,
    navigation: {
      canGoBack: () => true,
      goBack: vi.fn(),
      dispatch: vi.fn(),
      isFocused: () => harness.isFocused,
    },
    leaveSettingsPage: vi.fn(),
    haptics: vi.fn(async () => {}),
  },
}));

vi.mock("react-native", () => ({
  ActivityIndicator: () => null,
  View: Children,
  Pressable: Children,
  Linking: { openSettings: vi.fn() },
  StyleSheet: { absoluteFill: {} },
}));
vi.mock("react-native-svg", () => ({
  default: Children,
  Defs: Children,
  RadialGradient: Children,
  Rect: () => null,
  Stop: () => null,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@react-navigation/native", () => ({
  StackActions: { replace: vi.fn() },
  useIsFocused: () => harness.isFocused,
  useNavigation: () => harness.navigation,
  useRoute: () => ({ name: "ConnectionsNew" }),
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown) =>
    atom === "status" ? { state: "running", ip: "100.80.0.1", routes: [] } : null,
}));
vi.mock("expo-clipboard", () => ({ getStringAsync: harness.clipboard }));
vi.mock("../../native/tailnet", () => ({
  get tailnet() {
    return harness.embedded ? {} : null;
  },
}));
vi.mock("./tailnet", () => ({
  tailnetStatusAtom: "status",
  tailnetPreferencesAtom: "saved",
  prepareTailnetRoute: harness.prepareTailnet,
  finishTailnetPairing: harness.finishTailnet,
  tailnetMessage: () => "Test error",
}));
vi.mock("../../components/ui/useBarInset", () => ({ useBarOverlap: () => 0 }));
vi.mock("../../components/ui/SegmentedControl", () => ({
  SegmentedControl: ({
    options,
    onSelect,
  }: {
    options: { label: string; value: string }[];
    onSelect: (v: string) => void;
  }) => (
    <>
      {options.map((o) => (
        <button key={o.value} aria-label={o.label} onClick={() => onSelect(o.value)} />
      ))}
    </>
  ),
}));
vi.mock("../../components/ui/ListActionRow", () => ({
  ListActionRow: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button aria-label={label} onClick={onPress} />
  ),
}));
vi.mock("../../components/ui/ListInputRow", () => ({ ListInputRow: () => null }));
vi.mock("../settings/components/SettingsSection", () => ({ SettingsSection: Children }));
vi.mock("@clerk/expo", () => ({ useAuth: () => ({ isLoaded: false, isSignedIn: false }) }));
vi.mock("expo-camera", () => ({
  CameraView: ({ onBarcodeScanned }: { onBarcodeScanned: typeof harness.scan }) => {
    harness.scan = onBarcodeScanned;
    return null;
  },
  useCameraPermissions: () => [{ granted: true }, async () => ({ granted: true })],
}));
vi.mock("expo-haptics", () => ({
  notificationAsync: harness.haptics,
  NotificationFeedbackType: { Success: "success", Error: "error" },
}));
vi.mock("../../components/ui/ListRow", () => ({ ListRow: () => null }));
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: Children }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: ({
    accessibilityLabel,
    value,
    onChangeText,
  }: {
    accessibilityLabel: string;
    value: string;
    onChangeText: (value: string) => void;
  }) => (
    <input
      aria-label={accessibilityLabel}
      value={value}
      onChange={(event) => onChangeText(event.currentTarget.value)}
    />
  ),
}));
vi.mock("../../components/ui/FrostedCutout", () => ({ FrostedCutout: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../lib/useUniwindTheme", () => ({ useUniwindTheme: () => ({}) }));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeAppearance: "dark" }),
}));
vi.mock("../settings/components/SettingsScreen", () => ({
  SettingsScreen: ({
    children,
    actions,
  }: {
    children?: ReactNode;
    actions?: ReadonlyArray<{ disabled?: boolean; onPress?: () => void }>;
  }) => (
    <>
      <button
        aria-label="submit"
        disabled={actions?.[0]?.disabled}
        onClick={actions?.[0]?.onPress}
      />
      {children}
    </>
  ),
}));
vi.mock("../settings/settings-navigation", () => ({
  leaveSettingsPage: harness.leaveSettingsPage,
  openSettings: vi.fn(),
}));
vi.mock("../layout/workspace/workspace-selection-store", () => ({
  workspaceHasColumns: () => false,
}));
vi.mock("../cloud/publicConfig", () => ({ hasCloudPublicConfig: () => false }));
vi.mock("../layout/account-presentation", () => ({ openAccount: vi.fn() }));
vi.mock("./CloudEnvironmentRows", () => ({ CloudEnvironmentRows: () => null }));
vi.mock("./environmentSections", () => ({
  splitEnvironmentSections: () => ({ connectedCloudEnvironments: [] }),
}));
vi.mock("./devAutoConnect", () => ({
  autoConnectReport: () => ({ connecting: false, error: null }),
  devAutoConnectAttemptAtom: {},
  pairingLinksAllowed: () => __DEV__,
}));
vi.mock("../../state/use-remote-environment-registry", () => ({
  setPendingConnectionError: (message: string | null) => {
    harness.pendingConnectionError = message;
  },
  useRemoteConnections: () => ({
    connectionPairingUrl: "",
    connectedEnvironments: [],
    pairingConnectionError: harness.pendingConnectionError,
    onChangeConnectionPairingUrl: vi.fn(),
    onConnectPress: harness.connectPress,
    onSetEnvironmentEnabled: vi.fn(),
    onRemoveEnvironmentPress: vi.fn(),
  }),
}));

import { ConnectionsNewRouteScreen } from "./ConnectionsNewRouteScreen";

it("splits a pasted pairing link and preserves the code during address edits", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("__DEV__", false);
  harness.pendingConnectionError = null;
  const container = document.createElement("div");
  const root = createRoot(container);

  try {
    act(() => root.render(<ConnectionsNewRouteScreen route={{ params: undefined }} />));
    const address = container.querySelector<HTMLInputElement>('input[aria-label="Address"]')!;
    const code = container.querySelector<HTMLInputElement>('input[aria-label="Code"]')!;
    const enter = (input: HTMLInputElement, value: string) => {
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          value,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };

    enter(code, "manual-code");
    enter(address, "  http://100.82.53.91:3773/pair#token=test-pairing-code\n");
    expect(address.value).toBe("http://100.82.53.91:3773");
    expect(code.value).toBe("test-pairing-code");

    enter(code, "replacement-code");
    for (const value of ["", "100.82.53.92:3773", "http://100.82.53.92:3773/"]) {
      enter(address, value);
      expect(address.value).toBe(value);
      expect(code.value).toBe("replacement-code");
    }
  } finally {
    act(() => root.unmount());
  }
});

it("takes the Tailscale address and code from one scan, and only redeems it on the ready local route", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("__DEV__", false);
  harness.embedded = true;
  harness.connectPress.mockResolvedValue({ ok: true, error: null });
  harness.prepareTailnet.mockResolvedValue({
    state: "running",
    localUrl: "http://127.0.0.1:43773",
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  const button = (name: string) =>
    container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
  try {
    act(() => root.render(<ConnectionsNewRouteScreen route={{ params: undefined }} />));
    act(() => button("Built-in Tailscale").click());
    act(() => harness.scan!({ data: "http://100.80.0.2:22/pair#token=wrong-port" }));
    expect(button("submit").disabled).toBe(true);
    await act(async () => button("Scan again").click());
    act(() =>
      harness.scan!({
        data: "t3code://pair?pairingUrl=http%3A%2F%2F100.80.0.2%3A4871%2Fpair%23token%3Done-time",
      }),
    );
    expect(container.querySelector("input")).toBeNull();
    expect(harness.prepareTailnet).not.toHaveBeenCalled();
    await act(async () => button("submit").click());
    expect(harness.prepareTailnet).toHaveBeenCalledWith("100.80.0.2:4871", "");
    expect(harness.connectPress).toHaveBeenCalledExactlyOnceWith(
      "http://127.0.0.1:43773/#token=one-time",
      undefined,
    );
    expect(harness.finishTailnet).toHaveBeenCalledWith("100.80.0.2:4871", true);
    harness.prepareTailnet.mockResolvedValueOnce({
      state: "running",
      localUrl: "http://127.0.0.1:43774",
    });
    harness.clipboard.mockResolvedValue("https://mac.example.ts.net:8443/pair#token=metrics");
    await act(async () => button("Scan again").click());
    await act(async () => button("Paste pairing link").click());
    await act(async () => button("submit").click());
    expect(harness.prepareTailnet).toHaveBeenLastCalledWith("https://mac.example.ts.net:8443", "");
    expect(harness.connectPress).toHaveBeenLastCalledWith(
      "http://127.0.0.1:43774/#token=metrics",
      undefined,
    );
    harness.prepareTailnet.mockRejectedValueOnce(new Error("Native connection unavailable"));
    await act(async () => button("submit").click());
    expect(harness.finishTailnet).toHaveBeenLastCalledWith(
      "https://mac.example.ts.net:8443",
      false,
    );
    expect(harness.connectPress).toHaveBeenCalledTimes(2);
    expect(button("submit").disabled).toBe(false);
    harness.clipboard.mockResolvedValue("http://192.168.0.5:3773/pair#token=second");
    await act(async () => button("Scan again").click());
    await act(async () => button("Paste pairing link").click());
    expect(button("submit").disabled).toBe(true);
    act(() => button("Direct").click());
    await act(async () => button("submit").click());
    expect(harness.prepareTailnet).toHaveBeenCalledTimes(3);
    expect(harness.connectPress).toHaveBeenLastCalledWith(
      "http://192.168.0.5:3773/#token=second",
      undefined,
    );
  } finally {
    act(() => root.unmount());
    harness.embedded = false;
  }
});

it("allows a system paste into Address when iOS declines a clipboard read", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("__DEV__", false);
  harness.embedded = true;
  harness.clipboard.mockRejectedValueOnce(new Error("Clipboard unavailable"));
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    act(() => root.render(<ConnectionsNewRouteScreen route={{ params: { mode: "tailnet" } }} />));
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Paste pairing link"]')!
        .click(),
    );
    expect(container.querySelector('input[aria-label="Address"]')).not.toBeNull();
    expect(container.textContent).toContain("Touch and hold Address");
    expect(
      container.querySelector<HTMLButtonElement>('button[aria-label="submit"]')?.disabled,
    ).toBe(true);
  } finally {
    act(() => root.unmount());
    harness.embedded = false;
  }
});
