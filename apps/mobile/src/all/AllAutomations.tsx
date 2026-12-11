/**
 * Compact All Automations tab on mobile when All Whombats is active: mounted only while this tab is open so it adds
 * zero background traffic on Chat and Inbox. Gathers automations and agent schedules from every reachable owned
 * Whombat via `RowScope`, tags each row with its Whombat's coloured dot and name, and routes taps and schedule actions
 * to that Whombat.
 */

import { type AutomationListRow, automationListRows } from '@whombat/client';
import { useAgentSchedules, useAutomations } from '@whombat/client/react';
import { unifiedWords } from '@whombat/client/unified';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { type OnlyTellsYouRow, onlyTellsYouRows } from '../data/automations';
import { useBurrowBase, useViewContext } from '../data/BurrowProvider';
import { useAgentWords } from '../data/useAgent';
import { useAutomationNames } from '../data/useAutomationNames';
import { useI18n } from '../i18n';
import { useAppNavigation } from '../navigation/hooks';
import { isBeside, useBeside } from '../navigation/panes';
import { AutomationListRowView, OnlyTellsYouRowView } from '../screens/AutomationRow';
import { AutomationsScreen } from '../screens/AutomationsScreen';
import { useScheduleActions } from '../screens/agent/scheduleActions';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Screen } from '../ui/headers';
import { SkeletonRows, ThemedRefreshControl } from '../ui/primitives';
import { useBottomRoom } from '../ui/screenBottom';
import { TabTop } from '../ui/topRow';
import { UnreachableLine, useRowWhombats } from './AllChat';
import { useAllData } from './dataContext';
import { useAllOn } from './host';
import { rowKey, unreachableLine } from './model';
import { RowScope, type ScopeValue } from './scope';

/** The Automations tab: every Whombat's Automations with All Whombats on, the open Whombat's own otherwise. */
export function AutomationsTab() {
  return useAllOn() ? <AllAutomationsScreen /> : <AutomationsScreen />;
}

interface BoxAutomations {
  device: string;
  agentName: string;
  rows: readonly AutomationListRow[];
  schedules: readonly OnlyTellsYouRow[];
  loading: boolean;
  failed: boolean;
  scope: ScopeValue | null;
  refetch(): Promise<unknown>;
}

const TONE_PRIORITY: Record<AutomationListRow['state']['tone'], number> = {
  waiting: 0,
  on: 1,
  off: 2,
  draft: 3,
};

function BoxAutomationsCollect({
  device,
  scope,
  onReport,
}: {
  device: string;
  scope: ScopeValue | null;
  onReport: (device: string, value: BoxAutomations | null) => void;
}) {
  const { rawLocale } = useI18n();
  const { slug } = useBurrowBase();
  const view = useViewContext();
  const agent = useAgentWords();
  const names = useAutomationNames();
  const list = useAutomations({ params: { burrow: slug }, query: { view: 'summary' } });
  const schedules = useAgentSchedules({ params: { burrow: slug } }, { retry: false });

  const rows = useMemo(
    () =>
      list.data ? automationListRows(list.data.automations, view.now, view.timeZone, names, rawLocale) : [],
    [list.data, view.now, view.timeZone, names, rawLocale],
  );
  const told = useMemo(
    () =>
      schedules.data
        ? onlyTellsYouRows(schedules.data.schedules, agent.Name, view.timeZone, view.now, rawLocale)
        : [],
    [schedules.data, agent.Name, view.timeZone, view.now, rawLocale],
  );
  const refetch = useCallback(
    () => Promise.allSettled([list.refetch(), schedules.refetch()]),
    [list.refetch, schedules.refetch],
  );

  useEffect(() => {
    onReport(device, {
      device,
      agentName: agent.Name,
      rows,
      schedules: told,
      loading: list.isPending && !list.data,
      failed: Boolean(list.error && !list.data),
      scope,
      refetch,
    });
  }, [device, agent.Name, rows, told, list.isPending, list.data, list.error, scope, refetch, onReport]);

  useEffect(() => () => onReport(device, null), [device, onReport]);
  return null;
}

function ScopedAutomationRow({
  row,
  last,
  tag,
}: {
  row: AutomationListRow;
  last: boolean;
  tag: { name: string; color: string } | null;
}) {
  const navigation = useAppNavigation();
  // On a wide screen the open automation shows beside the list: its row reads as selected.
  const beside = useBeside();
  return (
    <AutomationListRowView
      row={row}
      selected={isBeside(beside, 'Automation', 'id', row.id)}
      last={last}
      tag={tag}
      onPress={() => navigation.navigate('Automation', { id: row.id })}
    />
  );
}

function ScopedScheduleRow({
  row,
  agentName,
  tag,
}: {
  row: OnlyTellsYouRow;
  agentName: string;
  tag: { name: string; color: string } | null;
}) {
  const actions = useScheduleActions(agentName);
  return (
    <OnlyTellsYouRowView
      row={row}
      agentName={agentName}
      busy={actions.busy}
      onPress={actions.press}
      tag={tag}
    />
  );
}

function AllAutomationsScreen() {
  const { rawLocale } = useI18n();
  const w = unifiedWords(rawLocale).switcher;
  const theme = useTheme();
  const bottomRoom = useBottomRoom();
  const data = useAllData();
  const tags = useRowWhombats(data);
  const [byDevice, setByDevice] = useState<ReadonlyMap<string, BoxAutomations>>(() => new Map());

  const report = useCallback((device: string, value: BoxAutomations | null) => {
    setByDevice((cur) => {
      if (value === null ? !cur.has(device) : cur.get(device) === value) return cur;
      const next = new Map(cur);
      if (value === null) next.delete(device);
      else next.set(device, value);
      return next;
    });
  }, []);

  // Reuses the mounted box and every foreign scope already held by `AllData.inboxes` (owners only).
  const sources = useMemo(
    () =>
      data
        ? data.devices.flatMap((d) => {
            const inbox = data.inboxes.get(d);
            return inbox ? [{ device: d, scope: inbox.scope }] : [];
          })
        : [],
    [data],
  );

  const lists = useMemo(
    () =>
      sources.flatMap((s) => {
        const entry = byDevice.get(s.device);
        return entry ? [entry] : [];
      }),
    [sources, byDevice],
  );

  const mergedRows = useMemo(() => {
    const out: { device: string; row: AutomationListRow; scope: ScopeValue | null }[] = [];
    for (const l of lists) {
      for (const row of l.rows) out.push({ device: l.device, row, scope: l.scope });
    }
    out.sort(
      (a, b) =>
        TONE_PRIORITY[a.row.state.tone] - TONE_PRIORITY[b.row.state.tone] ||
        a.row.name.localeCompare(b.row.name),
    );
    return out;
  }, [lists]);

  const mergedSchedules = useMemo(() => {
    const out: { device: string; row: OnlyTellsYouRow; agentName: string; scope: ScopeValue | null }[] = [];
    for (const l of lists) {
      for (const row of l.schedules) {
        out.push({ device: l.device, row, agentName: l.agentName, scope: l.scope });
      }
    }
    return out;
  }, [lists]);

  const [pulling, setPulling] = useState(false);
  const refresh = () => {
    setPulling(true);
    void Promise.allSettled(lists.map((l) => l.refetch())).then(() => setPulling(false));
  };

  const loading =
    sources.length > 0 &&
    mergedRows.length === 0 &&
    mergedSchedules.length === 0 &&
    (lists.length === 0 || lists.some((l) => l.loading));
  const unreachable = unreachableLine(
    {
      boxes: data?.boxes ?? [],
      mounted: data?.mounted ?? '',
      failed: lists.filter((l) => l.failed).map((l) => l.device),
    },
    rawLocale,
  );

  return (
    <Screen>
      <TabTop title={w.allAutomationsTitle} />
      {sources.map((s) => (
        <RowScope key={s.device} scope={s.scope}>
          <BoxAutomationsCollect device={s.device} scope={s.scope} onReport={report} />
        </RowScope>
      ))}
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 18 + bottomRoom }}
        refreshControl={<ThemedRefreshControl refreshing={pulling} onRefresh={refresh} />}
      >
        <UnreachableLine text={unreachable} />
        <View style={{ paddingHorizontal: 16, paddingTop: 12, gap: 16 }}>
          {loading ? (
            <SkeletonRows count={5} lines={2} label={w.allAutomationsTitle} />
          ) : mergedRows.length === 0 && mergedSchedules.length === 0 ? (
            <Text size={15} lh={1.45} color={theme.colors.mut} style={{ paddingVertical: 20 }}>
              {w.allAutomationsEmpty}
            </Text>
          ) : (
            <>
              {mergedRows.length > 0 ? (
                <View
                  style={{
                    borderRadius: 14,
                    borderWidth: 1,
                    borderColor: theme.colors.line,
                    backgroundColor: theme.colors.sf,
                    overflow: 'hidden',
                  }}
                >
                  {mergedRows.map(({ device, row, scope }, i) => (
                    <RowScope key={rowKey(device, row.id)} scope={scope}>
                      <ScopedAutomationRow
                        row={row}
                        last={i === mergedRows.length - 1}
                        tag={tags.get(device) ?? null}
                      />
                    </RowScope>
                  ))}
                </View>
              ) : null}
              {mergedSchedules.length > 0 ? (
                <View style={{ gap: 8 }}>
                  <Text
                    size={12.5}
                    weight={600}
                    color={theme.colors.mut}
                    accessibilityRole="header"
                    style={{ paddingHorizontal: 4 }}
                  >
                    {w.allAutomationsOnlyTells.toUpperCase()}
                  </Text>
                  <View
                    style={{
                      borderRadius: 14,
                      borderWidth: 1,
                      borderColor: theme.colors.line,
                      backgroundColor: theme.colors.sf,
                      overflow: 'hidden',
                    }}
                  >
                    {mergedSchedules.map(({ device, row, agentName, scope }) => (
                      <RowScope key={rowKey(device, row.id)} scope={scope}>
                        <ScopedScheduleRow row={row} agentName={agentName} tag={tags.get(device) ?? null} />
                      </RowScope>
                    ))}
                  </View>
                </View>
              ) : null}
            </>
          )}
        </View>
      </ScrollView>
    </Screen>
  );
}
