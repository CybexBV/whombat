/**
 * The person's homes in All Whombats' Inbox on the phone (docs/decisions/multi-box.md): while the Inbox shows, each home
 * this phone is on is held over the person's own sealed session (the same one its pages share), read once it is open,
 * again when the home says something the Inbox shows changed or the person pulls to refresh, and let go when the Inbox
 * goes. In the background the session rests, so nothing is read there. Its problems become at most one row per kind,
 * drawn in the Inbox's row look with the home's house and name first on its line; a tap opens the home's page for it.
 */
import type { HomeBoxEntry } from '@whombat/client/home-box/v2';
import { homeBoxName } from '@whombat/client/home-box-app';
import {
  type HomeHealthRead,
  type HomeHealthWatch,
  type HomeInboxRow,
  homeInboxCount,
  homeInboxRows,
  watchHomeHealth,
} from '@whombat/client/unified';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import { useHomeDevice } from '../homeBoxApp/device';
import { useHomeBoxes } from '../homeBoxApp/entries';
import { holdHomeBox } from '../homeBoxApp/held';
import { useOpenHomePages } from '../homeBoxApp/over';
import { connectHomeBox } from '../homeBoxApp/scope';
import { useI18n } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { tint } from '../ui/glanceColors';
import { ChevronRight, HardDrive, type LucideIcon, Pause, TriangleAlert, UserPlus } from '../ui/icons';
import { Touchable } from '../ui/Touchable';
import { WhombatLogo } from '../ui/WhombatLogo';
import { homeInboxCounted as counted } from './homeCount';

/** A home the Inbox can read: one the person is on, with a way to reach it now. */
function readable(entry: HomeBoxEntry): boolean {
  return entry.state === 'ready' && entry.reach.length > 0;
}

export interface AllHomeRows {
  rows: readonly HomeInboxRow[];
  /** Reads every home again (pull to refresh); one whose session is down is tried again. */
  refresh(): void;
}

/**
 * The homes' rows while `showing` (the Inbox is the screen in front): their sessions are held only then, and what was
 * read goes when it stops, so nothing of a home stays on the phone.
 */
export function useAllHomeRows(showing: boolean): AllHomeRows {
  const device = useHomeDevice();
  const { entries } = useHomeBoxes();
  const { rawLocale } = useI18n();
  const homes = useMemo(() => entries.filter(readable), [entries]);
  const boxes = homes.map((e) => e.box).join('\n');
  const latest = useRef({ homes, locale: rawLocale });
  latest.current = { homes, locale: rawLocale };
  const [health, setHealth] = useState<ReadonlyMap<string, HomeHealthRead>>(new Map());
  const watches = useRef<HomeHealthWatch[]>([]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the holds follow which homes there are (`boxes`), not each new entry object.
  useEffect(() => {
    if (!showing || !device) return;
    const held = latest.current.homes.map((entry) => {
      // Each home's session reads its newest entry and language at every try, as its pages' does.
      const ref = {
        get current() {
          return {
            entry: latest.current.homes.find((e) => e.box === entry.box) ?? null,
            locale: latest.current.locale,
          };
        },
      };
      const hold = holdHomeBox(entry.box, () => connectHomeBox(entry.box, device, ref));
      const watch = watchHomeHealth(hold.connection, (read) =>
        setHealth((cur) => {
          if (cur.get(entry.box) === read) return cur;
          const next = new Map(cur);
          next.set(entry.box, read);
          return next;
        }),
      );
      return { hold, watch };
    });
    watches.current = held.map((h) => h.watch);
    return () => {
      watches.current = [];
      for (const h of held) {
        h.watch.stop();
        h.hold.release();
      }
      setHealth(new Map());
    };
  }, [showing, device, boxes]);

  const rows = useMemo(
    () =>
      homes.flatMap((entry) =>
        homeInboxRows({ box: entry.box, name: homeBoxName(entry) }, health.get(entry.box) ?? null, {
          now: new Date(),
          locale: rawLocale,
        }),
      ),
    [homes, health, rawLocale],
  );
  const count = homeInboxCount(rows);
  useEffect(() => counted.set(count), [count]);
  useEffect(() => () => counted.set(0), []);
  const refresh = useCallback(() => {
    for (const w of watches.current) w.refresh();
  }, []);
  return { rows, refresh };
}

const KIND_ICONS: Record<HomeInboxRow['kind'], LucideIcon> = {
  devices: TriangleAlert,
  joins: UserPlus,
  backup: HardDrive,
  paused: Pause,
};

/** The home's page a row opens: its Rooms, or its People or Settings. */
function pageOf(path: HomeInboxRow['path']): { page?: 'people' | 'settings' } {
  return path === '/people' ? { page: 'people' } : path === '/settings' ? { page: 'settings' } : {};
}

/**
 * A home's row in the Inbox's look: its tile, its words, the home's house and name first on its line, a chevron; the
 * whole row opens the home's page (Rooms with its Needs a look card and pause card, People, or Settings for its
 * backups). It has nothing to swipe.
 */
export function HomeInboxRowItem({ row, first }: { row: HomeInboxRow; first: boolean }) {
  const theme = useTheme();
  const open = useOpenHomePages();
  const color = row.tone === 'warn' ? theme.colors.warn : theme.chart.chart1;
  const Icon = KIND_ICONS[row.kind];
  return (
    <Touchable
      onPress={() => open({ screen: 'box', box: row.box, ...pageOf(row.path) })}
      feedback="wash"
      accessibilityRole="button"
      accessibilityLabel={row.label}
      accessibilityHint={row.hint}
      testID={`home-inbox-row-${row.kind}`}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 11,
        paddingVertical: 11,
        paddingHorizontal: 14,
        minHeight: 52,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{
          width: 28,
          height: 28,
          borderRadius: 9,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: tint(color, 0.14),
        }}
      >
        <Icon size={14} color={color} strokeWidth={1.9} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text size={14.5} weight={600} lh={1.35} numberOfLines={2}>
          {row.title}
        </Text>
        {row.body ? (
          <Text size={13} lh={1.35} color={theme.colors.mut} numberOfLines={3}>
            {row.body}
          </Text>
        ) : null}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 2 }}>
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <WhombatLogo product="home" height={10} />
          </View>
          <Text size={11.5} mono color={theme.colors.mut} numberOfLines={1} style={{ flexShrink: 1 }}>
            {row.home}
          </Text>
        </View>
      </View>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ alignSelf: 'center' }}
      >
        <ChevronRight size={16} color={theme.colors.mut} strokeWidth={1.7} />
      </View>
    </Touchable>
  );
}
