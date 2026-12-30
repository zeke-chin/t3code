import { part, plural, useGT } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { Alert, Pressable, StyleSheet, View } from "react-native";
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from "react-native-svg";

import { T3Wordmark } from "../../components/T3Wordmark";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { IconButton } from "../../components/ui/IconButton";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import {
  activityModes,
  type ActivityMode,
  type backgroundDurations,
} from "../../connection/background-connection";

type Display = Exclude<ActivityMode, "off">;
const sampleTimes = { 0: null, 15: "14:32", 30: "29:32", 60: "44:32", 180: "2:44:32" };
const sampleHost = "MacBook Pro";
type Phase = "connecting" | "connected" | "reconnecting";

function Wallpaper({ children }: { readonly children: ReactNode }) {
  return (
    <View className="overflow-hidden rounded-t-[42px] rounded-b-2xl bg-[#23385a]">
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        <Svg width="100%" height="100%" viewBox="0 0 360 100" preserveAspectRatio="none">
          <Defs>
            <LinearGradient id="sky" x1="0%" y1="0%" x2="100%" y2="100%">
              <Stop offset="0%" stopColor="#617aa6" />
              <Stop offset="65%" stopColor="#273b60" />
              <Stop offset="100%" stopColor="#17294b" />
            </LinearGradient>
            <LinearGradient id="light" x1="0%" y1="0%" x2="26%" y2="100%">
              <Stop offset="0%" stopColor="#a3bee4" />
              <Stop offset="100%" stopColor="#5875a0" />
            </LinearGradient>
          </Defs>
          <Rect width="360" height="100" fill="url(#sky)" />
          <Path d="M0 0H244Q95 106 0 38Z" fill="url(#light)" opacity={0.58} />
          <Path d="M0 38Q98 108 244 0H310Q175 99 0 111Z" fill="#0b1f41" opacity={0.37} />
          <Path d="M126 100Q245 44 360 76L310 111Z" fill="url(#light)" />
        </Svg>
      </View>
      {children}
    </View>
  );
}

function Caption({ title, hint }: { readonly title: string; readonly hint: string }) {
  return (
    <View className="flex-row flex-wrap items-baseline justify-between gap-x-2 px-1">
      <AppText textRole="footnote" className="font-t3-medium">
        {title}
      </AppText>
      <AppText textRole="caption" className="text-foreground-muted">
        {hint}
      </AppText>
    </View>
  );
}

function PreviewText({
  children,
  color = "white",
  size = 12,
}: {
  readonly children: ReactNode;
  readonly color?: string;
  readonly size?: number;
}) {
  return (
    <AppText
      numberOfLines={1}
      adjustsFontSizeToFit
      minimumFontScale={0.8}
      maxFontSizeMultiplier={1.1}
      className="shrink font-t3-medium"
      style={{ color, fontSize: size }}
    >
      {children}
    </AppText>
  );
}

function SampleCount({
  count,
  onChange,
}: {
  readonly count: number;
  readonly onChange: (count: number) => void;
}) {
  const gt = useGT();
  const label = gt`Working threads`;
  return (
    <ListRowLayout
      label={label}
      accessory={
        <View className="flex-row items-center rounded-xl bg-subtle">
          <IconButton
            icon="minus"
            accessibilityLabel={gt`Decrease ${{ label }}`}
            disabled={count === 0}
            onPress={() => onChange(count - 1)}
          />
          <AppText
            accessibilityLiveRegion="polite"
            textRole="body"
            className="min-w-6 text-center font-t3-medium tabular-nums"
          >
            {count}
          </AppText>
          <IconButton
            icon="plus"
            accessibilityLabel={gt`Increase ${{ label }}`}
            disabled={count === 99}
            onPress={() => onChange(count + 1)}
          />
        </View>
      }
    />
  );
}

function SampleThreads({
  count,
  connected,
  showTitles,
}: {
  readonly count: number;
  readonly connected: boolean;
  readonly showTitles: boolean;
}) {
  const gt = useGT();
  const sampleLabel = gt`Sample data`;
  const samples = [
    { project: "t3code", title: gt`Speed up Tailscale startup`, color: "#4077da", badge: null },
    { project: "ai-sales", title: gt`Sync Shopify orders`, color: "#c47a42", badge: "S" },
    { project: "cc-runtime", title: gt`Fix reconnect retries`, color: "#298a79", badge: "C" },
  ];
  return (
    <View>
      {samples.slice(0, count).map((sample, index) => {
        const number = index + 1;
        const title = showTitles ? sample.title : gt`Thread ${{ number }}`;
        const elapsed = number * 4;
        const time = gt`${{ elapsed }} min`;
        return (
          <Pressable
            key={sample.project}
            accessibilityRole="button"
            accessibilityLabel={`${title}, ${sample.project}, ${time}`}
            className="min-h-9 flex-row items-center gap-1.5 active:opacity-60"
            onPress={() => Alert.alert(title, `${sample.project} · ${time}\n${sampleLabel}`)}
          >
            <View
              className="size-4 items-center justify-center rounded-[4px]"
              style={{ backgroundColor: sample.color }}
            >
              {sample.badge ? (
                <PreviewText size={10}>{sample.badge}</PreviewText>
              ) : (
                <T3Wordmark height={7} color="white" />
              )}
            </View>
            <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
              <AppText
                numberOfLines={1}
                ellipsizeMode="tail"
                maxFontSizeMultiplier={1.1}
                className="min-w-0 shrink font-t3-medium text-white"
                style={{ fontSize: 13 }}
              >
                {title}
              </AppText>
              <View className="max-w-[42%]">
                <PreviewText size={11} color="#a3a3ab">
                  {sample.project}
                </PreviewText>
              </View>
            </View>
            {connected ? (
              <PreviewText size={11} color="#bcbcc4">
                {time}
              </PreviewText>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

export function ConnectionActivityPreview({
  mode,
  minutes,
  showTitles,
  onConfigure,
}: {
  readonly mode: ActivityMode;
  readonly minutes: (typeof backgroundDurations)[number];
  readonly showTitles: boolean;
  readonly onConfigure: (mode: ActivityMode, titles: boolean) => void;
}) {
  const gt = useGT();
  const [phase, setPhase] = useState<Phase>("connected");
  const [count, setCount] = useState(3);
  const [location, setLocation] = useState(false);
  const [ended, setEnded] = useState(false);
  const [previousMode, setPreviousMode] = useState<Display>("status");
  const visibility = (
    <ListToggleRow
      label={gt`Show Live Activity`}
      value={mode !== "off"}
      onValueChange={(enabled) => {
        if (mode !== "off") setPreviousMode(mode);
        onConfigure(enabled ? previousMode : "off", showTitles);
      }}
    />
  );
  if (mode === "off") return visibility;

  const reset = () => {
    setPhase("connected");
    setCount(3);
    setLocation(false);
    setEnded(false);
  };
  const phases = [
    { value: "connecting", label: gt`Connecting` },
    { value: "connected", label: gt`Connected` },
    { value: "reconnecting", label: gt`Reconnecting` },
  ] as const;
  const compactLabels = {
    status: gt({ context: "Dynamic Island compact display" })`Status`,
    count: gt`Thread count`,
    timer: gt`Countdown`,
  };
  const modes = activityModes
    .filter((value) => value !== "off")
    .map((value) => ({ value, label: compactLabels[value] }));
  const connected = phase === "connected";
  const status = phases.find((p) => p.value === phase)?.label;
  const tint = connected ? "#70e6b7" : "#ffb453";
  const countdown = sampleTimes[minutes];
  const summary = gt`${plural({ count }, { one: part`${{ count }} active thread`, other: part`${{ count }} active threads` })}`;
  const sampleLabel = gt`Sample data`;
  const resetLabel = gt`Reset preview`;
  const phaseMark = (
    <View className="min-w-0 shrink flex-row items-center gap-1">
      {connected ? (
        <View className="size-1.5 rounded-full" style={{ backgroundColor: tint }} />
      ) : (
        <SymbolView name="arrow.clockwise" size={12} tintColor={tint} />
      )}
      <PreviewText color={tint}>{status}</PreviewText>
    </View>
  );
  const select = (choice: Display) => {
    setEnded(false);
    setPhase("connected");
    onConfigure(choice, showTitles);
  };
  const cycle = () => {
    const next = modes.findIndex((item) => item.value === mode) + 1;
    select(modes[next]?.value ?? "status");
  };
  const modeHint = gt`Tap to switch what’s shown`;
  return (
    <View className="pb-1">
      <View className="w-full max-w-[460px] gap-4 self-center px-3 pt-3">
        <View className="gap-2">
          <Caption title={gt`Compact`} hint={modeHint} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Compact`}
            accessibilityHint={modeHint}
            accessibilityValue={{ text: compactLabels[mode] }}
            onPress={cycle}
            className="active:opacity-80"
          >
            <Wallpaper>
              <View className="h-20 flex-row items-start gap-1 px-3 pt-2.5">
                <View className="h-8 min-w-0 flex-1 flex-row items-center justify-center gap-0.5">
                  <PreviewText size={14}>18:40</PreviewText>
                  <SymbolView
                    name={{ ios: "location.fill", android: "public" }}
                    size={11}
                    tintColor="white"
                  />
                </View>
                <View className="h-8 w-[52%] flex-row items-center gap-1">
                  <View className="h-full min-w-0 flex-1 flex-row items-center justify-between gap-1 rounded-full bg-black px-2.5">
                    {ended ? null : (
                      <>
                        <T3Wordmark height={13} color="white" />
                        {connected && mode === "count" ? (
                          <View className="flex-row items-center gap-1">
                            <SymbolView
                              name="bubble.left.and.bubble.right"
                              size={14}
                              tintColor={tint}
                            />
                            <PreviewText color={tint}>{count}</PreviewText>
                          </View>
                        ) : connected && mode === "timer" && countdown ? (
                          <PreviewText color={tint}>{countdown}</PreviewText>
                        ) : (
                          phaseMark
                        )}
                      </>
                    )}
                  </View>
                  {location ? (
                    <View className="size-8 items-center justify-center rounded-full bg-black">
                      <SymbolView
                        name={{ ios: "location.fill", android: "public" }}
                        size={15}
                        tintColor="#409cff"
                      />
                    </View>
                  ) : null}
                </View>
                <View className="h-8 min-w-0 flex-1 flex-row items-center justify-center gap-1">
                  <SymbolView
                    name={{ ios: "cellularbars", android: "smartphone" }}
                    size={14}
                    tintColor="white"
                  />
                  <PreviewText size={10}>5G</PreviewText>
                  <View className="rounded bg-[#37bf68] px-1">
                    <PreviewText size={10}>99</PreviewText>
                  </View>
                </View>
              </View>
            </Wallpaper>
          </Pressable>
        </View>
        <View className="gap-2">
          <Caption
            title={gt`Press and hold to expand`}
            hint={ended ? sampleLabel : gt`Tap a thread for details`}
          />
          <Wallpaper>
            <View className="m-2.5 gap-2 rounded-[34px] bg-black px-3.5 py-3">
              {ended ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={reset}
                  className="min-h-24 items-center justify-center gap-2"
                >
                  <PreviewText color="#afafba">{gt`Preview ended`}</PreviewText>
                  <PreviewText size={14} color="#95bdff">
                    {resetLabel}
                  </PreviewText>
                </Pressable>
              ) : (
                <>
                  <View className="flex-row items-center justify-between gap-2 px-1">
                    <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
                      <T3Wordmark height={13} color="white" />
                      {phaseMark}
                    </View>
                    <View className="max-w-[44%] flex-row items-center gap-1">
                      <SymbolView name="laptopcomputer" size={14} tintColor="#dcdce3" />
                      <PreviewText color="#e4e4eb">{sampleHost}</PreviewText>
                    </View>
                  </View>
                  {count === 0 || phase === "connecting" ? (
                    <View className="min-h-16 items-center justify-center">
                      <PreviewText color="#b4b5bf">
                        {connected ? gt`No active threads` : status}
                      </PreviewText>
                    </View>
                  ) : (
                    <SampleThreads count={count} connected={connected} showTitles={showTitles} />
                  )}
                  <View className="flex-row items-center gap-1.5 border-t border-white/15 pt-2">
                    <PreviewText size={10} color="#c4c4ce">
                      Tailscale
                    </PreviewText>
                    {count > 0 && phase !== "connecting" ? (
                      <PreviewText size={11} color="#a1c4ff">
                        {connected ? summary : gt`Last synced`}
                      </PreviewText>
                    ) : null}
                    {countdown ? (
                      <View className="flex-row items-center gap-0.5">
                        <SymbolView name="timer" size={11} tintColor="#bdbdc6" />
                        <PreviewText size={10} color="#d0d0db">
                          {countdown}
                        </PreviewText>
                      </View>
                    ) : null}
                    <View className="flex-1" />
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={gt`End preview`}
                      onPress={() => setEnded(true)}
                      hitSlop={6}
                      className="min-h-7 max-w-[36%] flex-row items-center gap-1 rounded-full bg-white/15 px-2 active:opacity-70"
                    >
                      <SymbolView name="stop.fill" size={9} tintColor="#ff525e" />
                      <PreviewText size={11}>{gt`End keep-alive`}</PreviewText>
                    </Pressable>
                  </View>
                </>
              )}
            </View>
          </Wallpaper>
        </View>
      </View>
      <View className="gap-2 px-4 pt-4">
        <AppText textRole="footnote" className="font-t3-medium">{gt`Show when compact`}</AppText>
        <SegmentedControl variant="card" options={modes} selected={mode} onSelect={select} />
        {mode === "timer" && !countdown ? (
          <AppText
            textRole="caption"
            className="text-foreground-muted"
          >{gt`Shows connection status without a time limit.`}</AppText>
        ) : null}
      </View>
      <ListToggleRow
        label={gt`Hide thread titles`}
        value={!showTitles}
        onValueChange={(hide) => onConfigure(mode, !hide)}
      />
      {visibility}
      <View className="mx-4 flex-row items-center justify-between border-t border-border-subtle">
        <AppText textRole="footnote" className="shrink text-foreground-muted">
          {sampleLabel}
        </AppText>
        <Pressable
          accessibilityRole="button"
          onPress={reset}
          className="min-h-11 shrink flex-row items-center gap-1 active:opacity-60"
        >
          <SymbolView name="arrow.clockwise" size={14} tintColorClassName="accent-primary-text" />
          <AppText textRole="footnote" className="shrink text-primary-text">
            {resetLabel}
          </AppText>
        </Pressable>
      </View>
      <View className="gap-2 px-4">
        <AppText
          textRole="footnote"
          className="font-t3-medium"
        >{gt`Simulate connection state`}</AppText>
        <SegmentedControl
          variant="card"
          options={phases}
          selected={phase}
          onSelect={(next) => {
            setPhase(next);
            setEnded(false);
          }}
        />
      </View>
      <SampleCount
        count={count}
        onChange={(next) => {
          setCount(next);
          setEnded(false);
        }}
      />
      <ListToggleRow
        label={gt`Simulate the location arrow`}
        value={location}
        onValueChange={setLocation}
      />
    </View>
  );
}
