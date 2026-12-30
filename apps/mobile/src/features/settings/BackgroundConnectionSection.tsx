import { threadActivityKinds } from "@t3tools/client-runtime/state/thread-activity";
import { useAtomValue } from "@effect/atom-react";
import { msg, part, plural, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Linking, View } from "react-native";

import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import {
  activityModes,
  backgroundConnection,
  backgroundDurations,
  backgroundStatusAtom,
} from "../../connection/background-connection";
import { useVisibleSecondClock } from "../threads/use-visible-second-clock";
import { SettingsSection } from "./components/SettingsSection";

function durationLabel(minutes: number) {
  if (minutes === 0) return msg("Until turned off");
  if (minutes >= 60) {
    const count = minutes / 60;
    return msg`${plural(
      { count },
      { one: part`${{ count }} hour`, other: part`${{ count }} hours` },
    )}`;
  }
  const count = minutes;
  return msg`${plural(
    { count },
    { one: part`${{ count }} minute`, other: part`${{ count }} minutes` },
  )}`;
}

export function BackgroundConnectionSection({
  standalone = false,
}: {
  readonly standalone?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const [expanded, setExpanded] = useState<"duration" | "activity" | null>(null);
  const [commandFailed, setCommandFailed] = useState(false);
  const status = useAtomValue(backgroundStatusAtom);
  const expiresAt = status?.expiresAtMs;
  const minutes = useVisibleSecondClock(expiresAt !== undefined, (now) =>
    expiresAt === undefined ? 0 : Math.max(1, Math.ceil((expiresAt - now) / 60_000)),
  );
  if (!backgroundConnection || !status) return null;
  const { state } = status;
  const connection = backgroundConnection;
  const alertLabels = {
    completed: gt`Task completed`,
    approval: gt`Needs approval`,
    input: gt`Needs reply`,
    failed: gt`Task failed`,
  };
  const modeLabels = {
    status: gt`Connection status`,
    count: gt`Active thread count`,
    timer: gt`Countdown`,
    off: gt`Off`,
  };
  const run = (action: Promise<unknown>) => {
    setCommandFailed(false);
    void action.catch(() => setCommandFailed(true));
  };
  const description = () => {
    switch (state) {
      case "requesting":
        return gt`Waiting for location permission…`;
      case "active":
        return expiresAt === undefined
          ? m(durationLabel(0))
          : m(
              msg`${plural(
                { minutes },
                {
                  one: part`About ${{ minutes }} minute left`,
                  other: part`About ${{ minutes }} minutes left`,
                },
              )}`,
            );
      case "expired":
        return gt`The timer ended. Background location is off.`;
      case "interrupted":
        return gt`The previous background session ended. Turn it on to start again.`;
      default:
        return undefined;
    }
  };
  const problem = () => {
    if (commandFailed || state === "failed")
      return gt`Couldn't keep connections active in the background. Try again.`;
    if (state === "denied")
      return gt`Enable Location Services and allow T3 Code to use your location while using the app.`;
    if (state === "restricted") return gt`Location access is restricted on this device.`;
    return undefined;
  };

  const section = (
    <SettingsSection
      separated
      problem={problem()}
      footer={gt`Uses approximate location to keep connections active in the background. T3 Code never saves or uploads your location. iOS shows a location indicator and battery use may increase.`}
    >
      <ListToggleRow
        label={gt`Keep connected in the background`}
        value={state === "active" || state === "requesting"}
        description={description()}
        onValueChange={(on) => run(on ? connection.start() : connection.stop())}
      />
      <ListRow
        label={gt`Keep connected for`}
        detail={m(durationLabel(status.minutes))}
        onPress={() => setExpanded(expanded === "duration" ? null : "duration")}
      />
      {expanded === "duration"
        ? backgroundDurations.map((choice) => (
            <ListChoiceRow
              key={choice}
              label={m(durationLabel(choice))}
              selected={choice === status.minutes}
              onPress={() => {
                setExpanded(null);
                run(connection.setDuration(choice));
              }}
            />
          ))
        : null}
      <ListRow
        label={gt`Dynamic Island`}
        detail={modeLabels[status.activityMode]}
        description={
          status.activityFailed
            ? gt`Couldn’t start the Live Activity. Background connections still work.`
            : !status.activityEnabled && status.activityMode !== "off"
              ? gt`Allow Live Activities in iOS Settings.`
              : undefined
        }
        onPress={() => setExpanded(expanded === "activity" ? null : "activity")}
      />
      {expanded === "activity" ? (
        <>
          {activityModes.map((mode) => (
            <ListChoiceRow
              key={mode}
              label={modeLabels[mode]}
              description={
                mode === "timer" && status.minutes === 0
                  ? gt`Shows connection status without a time limit.`
                  : undefined
              }
              selected={mode === status.activityMode}
              onPress={() => run(connection.configureActivity(mode, status.activityTitles))}
            />
          ))}
          <ListToggleRow
            label={gt`Show thread titles when expanded`}
            disabled={status.activityMode === "off"}
            value={status.activityTitles}
            onValueChange={(titles) =>
              run(connection.configureActivity(status.activityMode, titles))
            }
          />
        </>
      ) : null}
      {state === "denied" ||
      state === "restricted" ||
      (!status.activityEnabled && status.activityMode !== "off") ? (
        <ListActionRow label={gt`Open Settings`} onPress={() => run(Linking.openSettings())} />
      ) : null}
    </SettingsSection>
  );
  return (
    <View className={standalone ? "mt-5 gap-5" : "gap-5"}>
      {section}
      {expanded === "activity" && status.activityMode !== "off" ? (
        <SettingsSection
          separated
          title={gt`Dynamic Island alerts`}
          footer={gt`Alerts for the thread you’re viewing are muted. Events within 5 seconds are grouped.`}
        >
          {threadActivityKinds.map((kind) => (
            <ListToggleRow
              key={kind}
              label={alertLabels[kind]}
              value={status.activityAlerts.includes(kind)}
              onValueChange={(enabled) => run(connection.setActivityAlert(kind, enabled))}
            />
          ))}
        </SettingsSection>
      ) : null}
    </View>
  );
}
