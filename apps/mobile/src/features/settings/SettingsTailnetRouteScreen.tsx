import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListInputRow } from "../../components/ui/ListInputRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { tailnet } from "../../native/tailnet";
import type { TailnetPreferences } from "../../persistence/mobile-preferences";
import { mobilePreferencesAtom } from "../../state/preferences";
import {
  startTailnet,
  stopTailnet,
  tailnetMessage,
  tailnetStatusAtom,
} from "../connection/tailnet";
import { BackgroundConnectionSection } from "./BackgroundConnectionSection";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";

export function TailnetSettingsLink() {
  const navigation = useNavigation();
  const gt = useGT();
  const status = useAtomValue(tailnetStatusAtom);
  const description = useMessages()(tailnetMessage(status));
  if (!tailnet) return null;
  return (
    <View className="mt-5">
      <SettingsSection>
        <ListRow
          label={gt`Built-in Tailscale`}
          icon="point.3.connected.trianglepath.dotted"
          description={description}
          onPress={() => navigation.navigate("SettingsTailnet")}
        />
      </SettingsSection>
    </View>
  );
}

export function SettingsTailnetRouteScreen() {
  const gt = useGT();
  const saved = useAtomValue(mobilePreferencesAtom);
  return (
    <SettingsScreen title={gt`Built-in Tailscale`}>
      {tailnet && AsyncResult.isSuccess(saved) ? <TailnetForm saved={saved.value.tailnet} /> : null}
    </SettingsScreen>
  );
}

function TailnetForm({ saved }: { readonly saved: TailnetPreferences | undefined }) {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const barOverlap = useBarOverlap();
  const status = useAtomValue(tailnetStatusAtom);
  const description = useMessages()(tailnetMessage(status));
  const [hostname, setHostname] = useState(saved?.hostname ?? "t3-iphone");
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const enabled = saved?.enabled === true || status.state !== "off";
  const editable =
    status.state === "off" || status.state === "needsKey" || status.state === "error";
  const canConnect = hostname.trim() !== "" && (status.state !== "needsKey" || key.trim() !== "");

  const connect = async () => {
    if (saving || !canConnect) return;
    setSaving(true);
    setKey("");
    await startTailnet(hostname, key);
    setSaving(false);
  };

  const disconnect = async (reset: boolean) => {
    setSaving(true);
    setKey("");
    setHostname(saved?.hostname ?? "t3-iphone");
    await stopTailnet(reset);
    setSaving(false);
  };

  const reset = () => {
    void Dialog.confirm({
      title: gt`Reset Tailscale?`,
      message: gt`This deletes the node keys on this device. Remove the device separately in the Tailscale admin console.`,
      confirmText: gt`Reset`,
      destructive: true,
      onConfirm: () => void disconnect(true),
    });
  };

  return (
    <ScreenScrollView
      contentInsetAdjustmentBehavior="never"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      className="flex-1"
      contentContainerClassName="gap-5 px-5"
      contentContainerStyle={{
        paddingTop: barOverlap + 16,
        paddingBottom: Math.max(insets.bottom, 18) + 18,
      }}
    >
      <SettingsSection problem={status.state === "error" ? description : undefined}>
        <ListToggleRow
          label={gt`Use built-in Tailscale`}
          value={enabled}
          description={status.state === "error" ? undefined : description}
          disabled={saving}
          onValueChange={(on) => {
            if (!on) return void disconnect(false);
            void connect();
          }}
        />
      </SettingsSection>

      <BackgroundConnectionSection />

      {enabled ? (
        <>
          <SettingsSection
            separated
            title={gt`Connection`}
            footer={
              editable
                ? gt`The auth key joins this device to your tailnet. Choose a Mac when you add an environment.`
                : undefined
            }
          >
            <ListInputRow
              label={gt`Device name`}
              value={hostname}
              keyboard="verbatim"
              disabled={!editable || saving}
              onChangeText={setHostname}
            />
            {editable ? (
              <ListInputRow
                label={gt`Auth key`}
                placeholder="tskey-auth-…"
                secret
                value={key}
                disabled={saving}
                saving={saving}
                onChangeText={setKey}
                onSubmit={() => void connect()}
              />
            ) : null}
          </SettingsSection>
          {status.state === "running" ? (
            <Button
              fullWidth
              tone="primary"
              icon="plus"
              label={gt`Add environment`}
              onPress={() => navigation.navigate("SettingsEnvironmentNew", { mode: "tailnet" })}
            />
          ) : editable ? (
            <Button
              fullWidth
              tone="primary"
              label={status.state === "error" ? gt`Retry` : gt`Connect`}
              loading={saving}
              disabled={!canConnect}
              onPress={() => void connect()}
            />
          ) : null}
        </>
      ) : null}

      {saved ? (
        <SettingsSection>
          <ListActionRow
            tone="danger"
            label={gt`Reset Tailscale`}
            disabled={saving}
            onPress={reset}
          />
        </SettingsSection>
      ) : null}
    </ScreenScrollView>
  );
}
