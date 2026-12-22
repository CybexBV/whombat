/**
 * What needs someone, at the top of a dashboard page on the phone: control paused, someone waiting to join, devices
 * that don't respond or batteries that are low, each a row that leads to where it is dealt with. Nothing while all is
 * well. A dashboard has no connection line of its own, so while the phone can't reach the home the first row says so
 * and from when the page is. What someone hides stays hidden on this phone for this home until there are more.
 */
import { type HealthCounts, type HomeViewOptions, homeHealthSpoken } from '@whombat/client/home-box';
import type { useHomeOverview } from '@whombat/client/home-box/react';
import {
  type DashNoticeHidden,
  type DashNoticeId,
  type DashNoticeWay,
  dashNoticeHiddenText,
  dashNoticeHide,
  dashNoticeKept,
  dashNoticeRows,
  homeDashboardWords,
  homePowers,
  readDashNoticeHidden,
} from '@whombat/client/home-box-app';
import { type useHomeDashboard, useHomeJoins } from '@whombat/client/home-box-app/react';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import type { HomeBoxHere } from '../../../homeBoxApp/here';
import type { KeyValueStore } from '../../../lib/kv';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import {
  BatteryLow,
  ChevronRight,
  type LucideIcon,
  Pause,
  RefreshCw,
  UserPlus,
  WifiOff,
  X,
} from '../../../ui/icons';
import { Touchable } from '../../../ui/Touchable';
import { warnWash } from '../controls';
import { HomeCard } from '../parts';

const ICON: Record<DashNoticeId, LucideIcon> = {
  stale: WifiOff,
  paused: Pause,
  joins: UserPlus,
  devices: WifiOff,
  batteries: BatteryLow,
};

const hiddenKey = (box: string) => `whombat.home-notice.${box.replace(/[^A-Za-z0-9._-]/g, '-')}`;

/** The phone's own store, loaded only when a page asks (the tests have none). */
function hiddenStore(): KeyValueStore | null {
  try {
    return (require('../../../lib/storage') as typeof import('../../../lib/storage')).secureStore;
  } catch {
    return null;
  }
}

// Read once, then known at once on every page of the dashboard.
const known = new Map<string, DashNoticeHidden>();

/** What this phone keeps hidden for this home, coming down with the home's own numbers; null until it is read. */
function useHidden(box: string, health: HealthCounts | null, store: KeyValueStore | null) {
  const kept = useRef(store);
  const [, changed] = useState(0);
  useEffect(() => {
    if (known.has(box)) return;
    let alive = true;
    const read = (text: string | null) => {
      if (!known.has(box)) known.set(box, readDashNoticeHidden(text));
      if (alive) changed((n) => n + 1);
    };
    if (!kept.current) read(null);
    else
      kept.current.get(hiddenKey(box)).then(
        (text) => read(text),
        () => read(null),
      );
    return () => {
      alive = false;
    };
  }, [box]);
  const hidden = known.get(box) ?? null;
  const keep = (next: DashNoticeHidden) => {
    known.set(box, next);
    changed((n) => n + 1);
    void kept.current?.set(hiddenKey(box), dashNoticeHiddenText(next)).catch(() => {});
  };
  const now = hidden && health ? dashNoticeKept(hidden, health) : hidden;
  // biome-ignore lint/correctness/useExhaustiveDependencies: written once for each number that came down
  useEffect(() => {
    if (now && now !== hidden) keep(now);
  }, [now, hidden]);
  return { hidden: now, keep };
}

/** For a test: forgets what was read. */
export function forgetDashNoticeHidden() {
  known.clear();
}

export function DashboardNotice({
  here,
  overview,
  read,
  open,
  o,
  store = hiddenStore(),
}: {
  here: HomeBoxHere;
  overview: ReturnType<typeof useHomeOverview>;
  /** The page's own read. */
  read: Pick<ReturnType<typeof useHomeDashboard>, 'isError' | 'dataUpdatedAt' | 'refetch'>;
  /** Opens where a row leads. */
  open: (to: Exclude<DashNoticeWay, 'retry'>) => void;
  o: HomeViewOptions;
  store?: KeyValueStore | null;
}) {
  const theme = useTheme();
  const { away, state, view } = here;
  const live = state.phase === 'open';
  // While the session is away the last role it said still tells who this is.
  const powers = homePowers(here.role ?? away?.role ?? 'member');
  const joins = useHomeJoins(here.app, live && powers.decide);
  const version = here.version ?? (state.phase === 'open' ? state.api : null);
  const data = overview.data as { health?: HealthCounts } | undefined;
  const health = homeHealthSpoken(version) ? (data?.health ?? null) : null;
  // A saved copy's numbers may be old: they show, but never bring down what is kept.
  const current = live && overview.dataUpdatedAt > 1 && !overview.isError;
  const { hidden, keep } = useHidden(here.box, current ? health : null, store);
  // Not while the app still connects for the first time: that is no lost connection yet.
  const lost = state.phase === 'closed' || (state.phase === 'connecting' && away?.failed === true);
  const failed = live && read.isError;
  const readAt = read.dataUpdatedAt > 1 ? read.dataUpdatedAt : null;
  const rows = dashNoticeRows(
    {
      stale: lost
        ? // Live values kept the page current until the session ended.
          { why: view.line, at: away?.endedAt ?? readAt, retry: view.retry }
        : failed
          ? { why: homeDashboardWords(o.locale).page.failed, at: readAt, retry: true }
          : null,
      pause: overview.data?.pause,
      me: state.phase === 'open' ? (state.you?.name ?? null) : null,
      mayResume: powers.decide,
      joins: powers.decide ? (joins.data?.joins.length ?? 0) : 0,
      health,
      hidden,
    },
    o,
  );
  if (rows.length === 0) return null;
  const press = (to: DashNoticeWay) => {
    if (to !== 'retry') open(to);
    else if (lost) here.connection.retry();
    else void read.refetch();
  };
  return (
    <View style={{ marginTop: 14 }} testID="dash-notice">
      <HomeCard>
        {rows.map((row, i) => {
          const { to } = row;
          const RowIcon = ICON[row.id];
          const End = to === 'retry' ? RefreshCw : ChevronRight;
          const warn = row.id === 'paused';
          const inside = (
            <>
              <View
                style={{
                  width: 30,
                  height: 30,
                  borderRadius: 9,
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: warn ? warnWash(theme).bg : theme.colors.sf2,
                }}
              >
                <RowIcon
                  size={16}
                  color={warn ? theme.colors.warnText : theme.colors.ink2}
                  strokeWidth={1.75}
                />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text size={14.5} weight={600} lh={1.35}>
                  {row.title}
                </Text>
                {row.line ? (
                  <Text size={13} lh={1.4} color={theme.colors.mut}>
                    {row.line}
                  </Text>
                ) : null}
              </View>
              {to ? <End size={to === 'retry' ? 16 : 18} color={theme.colors.mut} /> : null}
            </>
          );
          const style = {
            flex: 1,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
            minHeight: 48,
            paddingVertical: 8,
            paddingLeft: 14,
            paddingRight: row.hide ? 4 : 14,
          } as const;
          return (
            <View
              key={row.id}
              style={{
                flexDirection: 'row',
                alignItems: 'stretch',
                borderTopWidth: i === 0 ? 0 : 1,
                borderTopColor: theme.colors.line,
              }}
            >
              {to ? (
                <Touchable
                  accessibilityRole="button"
                  accessibilityLabel={row.spoken}
                  feedback="wash"
                  onPress={() => press(to)}
                  style={style}
                  testID={`dash-notice-${row.id}`}
                >
                  {inside}
                </Touchable>
              ) : (
                <View
                  accessible
                  accessibilityLabel={row.spoken}
                  style={style}
                  testID={`dash-notice-${row.id}`}
                >
                  {inside}
                </View>
              )}
              {row.hide ? (
                <Touchable
                  accessibilityRole="button"
                  accessibilityLabel={row.hide}
                  feedback="wash"
                  onPress={() => keep(dashNoticeHide(hidden, row.id, health))}
                  style={{ width: 48, alignItems: 'center', justifyContent: 'center' }}
                  testID={`dash-notice-hide-${row.id}`}
                >
                  <X size={16} color={theme.colors.mut} />
                </Touchable>
              ) : null}
            </View>
          );
        })}
      </HomeCard>
    </View>
  );
}
