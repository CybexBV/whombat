/**
 * The Inbox tab, and with All Whombats on, every Whombat's Inbox as one: each Whombat's own Inbox view
 * (`phoneInboxList`), put together group by group (`mergeInboxViews`), drawn by the Inbox's own groups and rows with
 * the Whombat's dot and name first on each row's meta line. A row sits in its Whombat's providers, so its buttons,
 * swipes and sheet act there; what it opens opens on that Whombat. The person's homes add their problems among them
 * while the Inbox shows (`homes.tsx`), each row opening the home's page for it. Over the groups one calm line names a
 * Whombat that can't be reached, and one says when a part of a list couldn't be read.
 */
import { useIsFocused } from '@react-navigation/native';
import type { NeedsYouButton, NeedsYouListRow } from '@whombat/client';
import { needsYouWords } from '@whombat/client';
import { homeStandIn, type MergedInboxEntry, mergeInboxViews } from '@whombat/client/unified';
import type { NeedsYouItem } from '@whombat/core';
import { useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { inboxMoreMenu } from '../data/nativeMenu';
import { needsYouTab, phoneRowOpens } from '../data/needsYou';
import { useI18n } from '../i18n';
import { openHref, useAppNavigation } from '../navigation/hooks';
import { usePaneRole } from '../navigation/panes';
import { DayOff } from '../screens/inbox/DayOff';
import { Group, type InboxRowEach, NeedsYouScreen, SettledBar } from '../screens/NeedsYouScreen';
import { NeedsYouSheet } from '../screens/NeedsYouSheet';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Screen } from '../ui/headers';
import { hasNativeMenu, MenuSheet } from '../ui/nativeMenu';
import { Button, SkeletonRows, ThemedRefreshControl } from '../ui/primitives';
import { TARGET } from '../ui/readState';
import { useBottomRoom } from '../ui/screenBottom';
import { closeSwipeRows } from '../ui/swipeRow';
import { TabTop } from '../ui/topRow';
import { UnreachableLine, useRowWhombats } from './AllChat';
import { type InboxList, useAllData } from './dataContext';
import { HomeInboxRowItem, useAllHomeRows } from './homes';
import { useAllOn } from './host';
import { unreachableLine } from './model';
import { openHrefOn, RowScope } from './scope';

/** The Inbox tab: every Whombat's Inbox with All Whombats on, the open Whombat's own otherwise. */
export function InboxTab() {
  return useAllOn() ? <AllInboxScreen /> : <NeedsYouScreen />;
}

function AllInboxScreen() {
  const { rawLocale } = useI18n();
  const needsYouTabHere = needsYouTab(rawLocale);
  const needsYouWordsHere = needsYouWords(rawLocale);
  const theme = useTheme();
  const navigation = useAppNavigation();
  const pageList = usePaneRole() === 'list';
  const bottomRoom = useBottomRoom();
  const data = useAllData();
  const tags = useRowWhombats(data);
  const lists = useMemo(
    () =>
      data
        ? data.devices.flatMap((d) => {
            const list = data.inboxes.get(d);
            return list ? [list] : [];
          })
        : [],
    [data],
  );
  // The homes are read only while the Inbox is the screen in front.
  const homes = useAllHomeRows(useIsFocused());
  const merged = useMemo(
    () =>
      mergeInboxViews(
        lists.flatMap((l) => (l.view ? [{ device: l.device, assistant: l.assistant, view: l.view }] : [])),
        rawLocale,
        homes.rows,
      ),
    [lists, rawLocale, homes.rows],
  );
  // Each row's Whombat or home, by the row itself: the rows of different Whombats are different objects, and a home's
  // row stands in the group as its own (`homeStandIn`), drawn as the home's row.
  const { entries, groups, firsts } = useMemo(() => {
    const out = new Map<NeedsYouListRow, MergedInboxEntry>();
    const first = new Set<NeedsYouListRow>();
    const shown = merged.groups.map((g) => {
      const rows = g.entries.map((e) => {
        const row = e.kind === 'home' ? homeStandIn(e.home) : e.row;
        out.set(row, e);
        return row;
      });
      if (rows[0] && !g.fold) first.add(rows[0]);
      return { ...g, rows };
    });
    return { entries: out, groups: shown, firsts: first };
  }, [merged]);
  const deviceOf = (row: NeedsYouListRow): string | null => {
    const entry = entries.get(row);
    return entry?.kind === 'box' ? entry.device : null;
  };
  const listOf = (row: NeedsYouListRow): InboxList | null => {
    const device = deviceOf(row);
    return (device && data?.inboxes.get(device)) || null;
  };
  const each = useMemo<InboxRowEach>(
    () => ({
      key: (row) => entries.get(row)?.key ?? row.id,
      tag: (row) => {
        const entry = entries.get(row);
        return entry?.kind === 'box' ? (tags.get(entry.device) ?? null) : null;
      },
      wrap: (row, node) => {
        const entry = entries.get(row);
        if (entry?.kind === 'home') return <HomeInboxRowItem row={entry.home} first={firsts.has(row)} />;
        const scope = entry ? (data?.inboxes.get(entry.device)?.scope ?? null) : null;
        return <RowScope scope={scope}>{node}</RowScope>;
      },
    }),
    [entries, firsts, tags, data],
  );

  // The sheet keeps its Whombat while it closes, so it slides away in the same place.
  const [open, setOpen] = useState<{ device: string; item: NeedsYouItem | null } | null>(null);
  const [menuFor, setMenuFor] = useState<{ row: NeedsYouListRow; buttons: NeedsYouButton[] } | null>(null);
  const act = (row: NeedsYouListRow, id: string): Promise<void> => {
    const list = listOf(row);
    const button = row.buttons.find((b) => b.id === id);
    if (!list || !button) return Promise.resolve();
    return list.run(row.item, button).then(() => {});
  };
  const press = (row: NeedsYouListRow) => {
    const opens = phoneRowOpens(row);
    const list = listOf(row);
    if (!opens || !list) return;
    if (opens.to === 'href') {
      if (list.scope) openHrefOn(list.scope.hop, opens.href);
      else openHref(opens.href);
    }
    // The open Whombat's item shows on the right page with two pages; any other in its sheet over the list.
    else if (!list.scope && pageList) navigation.navigate('NeedsYouItem', { itemId: row.id });
    else setOpen({ device: list.device, item: row.item });
  };
  const sheetScope = open ? (data?.inboxes.get(open.device)?.scope ?? null) : null;

  const [pulling, setPulling] = useState(false);
  const refresh = (only: readonly InboxList[] = lists) => {
    setPulling(true);
    if (only === lists) homes.refresh();
    void Promise.allSettled(only.map((l) => l.refetch())).then(() => setPulling(false));
  };

  const loading = lists.length === 0 || (lists.every((l) => !l.view) && lists.some((l) => l.loading));
  const unreachable = unreachableLine(
    {
      boxes: data?.boxes ?? [],
      mounted: data?.mounted ?? '',
      failed: lists.filter((l) => l.failed).map((l) => l.device),
    },
    rawLocale,
  );
  const partly = lists.filter((l) => merged.unchecked.includes(l.device));
  const unchecked = partly.length ? (
    <View
      accessibilityLiveRegion="polite"
      style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingHorizontal: 4 }}
    >
      <Text size={14} lh={1.45} color={theme.colors.ink2} style={{ flexShrink: 1 }}>
        {needsYouWordsHere.unchecked}
      </Text>
      <Button
        label={needsYouWordsHere.retry}
        variant="secondary"
        busy={pulling}
        onPress={() => refresh(partly)}
        style={{ minHeight: TARGET }}
      />
    </View>
  ) : null;
  const youEmpty = !groups.some((g) => g.key === 'you');
  const settled = groups.find((g) => g.key === 'settled') ?? null;
  const listed = groups.filter((g) => g.key !== 'settled');
  const onMenu = (row: NeedsYouListRow, buttons: NeedsYouButton[]) => setMenuFor({ row, buttons });

  return (
    <Screen>
      <TabTop title={needsYouTabHere.title} />
      <ScrollView
        onScrollBeginDrag={closeSwipeRows}
        contentContainerStyle={{ paddingBottom: settled ? 18 : 18 + bottomRoom }}
        showsVerticalScrollIndicator={false}
        refreshControl={<ThemedRefreshControl refreshing={pulling} onRefresh={() => refresh()} />}
      >
        <UnreachableLine text={unreachable} />
        <View style={{ paddingHorizontal: 16, paddingTop: 10, gap: 16 }}>
          {loading ? (
            <View accessibilityLabel={needsYouWordsHere.loading} style={{ gap: 4 }}>
              <Text size={15.5} color={theme.colors.ink2} style={{ paddingHorizontal: 4 }}>
                {needsYouWordsHere.loading}
              </Text>
              <SkeletonRows count={4} lines={2} label={needsYouWordsHere.loading} />
            </View>
          ) : merged.empty ? (
            <>
              {unchecked}
              <DayOff
                title={needsYouWordsHere.empty}
                body={needsYouWordsHere.emptyBody}
                action={{
                  label: needsYouWordsHere.backToChat,
                  onPress: () => navigation.navigate('Tabs', { screen: 'ChatRoom' }),
                }}
              />
            </>
          ) : (
            <>
              {unchecked}
              {youEmpty ? <DayOff title={needsYouWordsHere.nothing} /> : null}
              {listed.map((group) => (
                <Group
                  key={group.key}
                  group={group}
                  onPress={press}
                  onAct={act}
                  onMenu={onMenu}
                  each={each}
                />
              ))}
            </>
          )}
        </View>
      </ScrollView>
      {settled ? (
        <View style={{ paddingBottom: bottomRoom }}>
          <SettledBar group={settled} onPress={press} onAct={act} onMenu={onMenu} each={each} />
        </View>
      ) : null}
      <RowScope scope={sheetScope}>
        <NeedsYouSheet
          item={open?.item ?? null}
          onClose={() => setOpen((cur) => (cur ? { ...cur, item: null } : null))}
        />
      </RowScope>
      {hasNativeMenu ? null : (
        <MenuSheet
          spec={menuFor ? inboxMoreMenu(menuFor.buttons, menuFor.row.title) : null}
          visible={menuFor !== null}
          label={needsYouTabHere.moreLabel}
          onClose={() => setMenuFor(null)}
          onPick={(id) => void (menuFor && act(menuFor.row, id))}
        />
      )}
    </Screen>
  );
}
