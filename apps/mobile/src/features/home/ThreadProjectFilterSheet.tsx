import { LegendList, type LegendListRef } from "@legendapp/list/react-native";
import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { type TextInputInstance, View } from "react-native";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { EmptyState } from "../../components/ui/EmptyState";
import { SearchField } from "../../components/ui/SearchField";
import { SelectionRow } from "../../components/ui/SelectionRow";
import { Sheet } from "../../components/ui/Sheet";
import { useSheetContentBottomInset } from "../../components/ui/useBarInset";
import { NativeLayoutObserver } from "../../native/NativeLayoutObserver";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { filterProjectScopes } from "../threads/new-task-project-selection";
import type { HomeProjectScope } from "./homeThreadList";

export function ThreadProjectFilterSheet(props: {
  readonly scopes: ReadonlyArray<HomeProjectScope>;
  readonly selectedProjectKey: string | null;
  readonly onSelect: (key: string | null) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(true);
  const [query, setQuery] = useState("");
  const [barHeight, setBarHeight] = useState(56);
  const paddingBottom = useSheetContentBottomInset();
  const input = useRef<TextInputInstance>(null);
  const list = useRef<LegendListRef>(null);
  const searching = query.trim().length > 0;
  const matches = filterProjectScopes(props.scopes, query);
  const choose = (key: string | null) => {
    setOpen(false);
    props.onSelect(key);
  };

  return (
    <Sheet
      title={gt`Filter threads by project`}
      fullHeight
      open={open}
      onShown={() => input.current?.focus()}
      onClose={props.onClose}
    >
      <View className="flex-1">
        <View className="flex-row px-4 pb-3" style={{ paddingTop: barHeight + 8 }}>
          <SearchField
            inputRef={input}
            autoFocus={false}
            placeholder={gt`Search projects`}
            accessibilityLabel={gt`Search projects`}
            clearAccessibilityLabel={gt`Clear search`}
            value={query}
            onChangeText={(value) => {
              setQuery(value);
              void list.current?.scrollToOffset({ offset: 0, animated: false });
            }}
            onSubmit={() => {
              if (searching && matches.length === 1 && matches[0]) choose(matches[0].key);
            }}
          />
        </View>
        <LegendList
          ref={list}
          renderScrollComponent={NativeScrollView}
          data={matches}
          extraData={{ selected: props.selectedProjectKey, searching, count: matches.length }}
          keyExtractor={(scope) => scope.key}
          estimatedItemSize={56}
          recycleItems
          className="flex-1"
          contentInsetAdjustmentBehavior="never"
          automaticallyAdjustKeyboardInsets
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="always"
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom }}
          ListHeaderComponent={
            searching ? null : (
              <SelectionRow
                title={gt`All projects`}
                icon="square.grid.2x2"
                isFirst
                isLast={matches.length === 0}
                selected={props.selectedProjectKey === null}
                onPress={() => choose(null)}
              />
            )
          }
          renderItem={({ item, index }) => (
            <SelectionRow
              title={item.title}
              icon={item.representative.isScratch ? "bubble.left" : undefined}
              leading={
                <ProjectFavicon
                  environmentId={item.representative.environmentId}
                  faviconPath={item.representative.faviconPath}
                  projectIcon={item.representative.projectIcon}
                  projectTitle={item.representative.title}
                  workspaceRoot={item.representative.workspaceRoot}
                  fallbackProjects={groupIconFallbacks(item.projects, item.representative)}
                  size={20}
                />
              }
              selected={props.selectedProjectKey === item.key}
              isFirst={searching && index === 0}
              isLast={index === matches.length - 1}
              onPress={() => choose(item.key)}
            />
          )}
          ListEmptyComponent={
            searching ? (
              <EmptyState
                title={gt`No matching projects`}
                detail={gt`Try a different project name or workspace path.`}
                variant="plain"
              />
            ) : null
          }
        />
        <NativeLayoutObserver onChange={({ safeArea }) => setBarHeight(safeArea.top)} />
      </View>
    </Sheet>
  );
}
