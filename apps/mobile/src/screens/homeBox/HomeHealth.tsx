/**
 * Device health on the phone (Home API 2.8; docs/decisions/home.md): the line on a device's page, the Needs a look card
 * on Rooms (not responding first, then battery low, each opening its device) and the mark on a room's card. Only a
 * Home box that speaks 2.8 is asked; a Whombat's own Home and an older Home box show none of it. The rows' marks are
 * the views' (`row.health`).
 */
import {
  type DeviceHealth,
  type HealthCounts,
  type HomeTarget,
  type HomeViewOptions,
  homeHealthCardView,
  homeHealthLine,
  homeHealthNeedsLook,
  homeHealthRoomLabel,
  homeHealthRooms,
  homeHealthSpoken,
  homeHealthWords,
} from '@whombat/client/home-box';
import { useHomeHealth } from '@whombat/client/home-box-app/react';
import { useRef } from 'react';
import { View } from 'react-native';
import { useHomeBoxScope } from '../../homeBoxApp/here';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { BatteryLow, CircleAlert, WifiOff } from '../../ui/icons';
import { HomeDoctor } from './HomeDoctor';
import { HomeCard, HomeCardHead, HomeRow, HomeSmallButton } from './parts';
import type { HomeApiVersion } from './rulesTypes';

/**
 * The devices needing a look in the Home box open now, read only while it speaks 2.8 and its counts say so. The
 * version is remembered while the session is away, so the card doesn't come and go with it.
 */
export function useHomeHealthHere(counts: HealthCounts | null | undefined) {
  const scope = useHomeBoxScope();
  const last = useRef<HomeApiVersion | null>(null);
  if (scope?.state.phase === 'open') last.current = scope.state.api;
  const spoken = !!scope && homeHealthSpoken(last.current);
  const health = useHomeHealth(scope?.app ?? null, spoken && homeHealthNeedsLook(counts));
  return spoken ? health : null;
}

export type HomeHealthHere = ReturnType<typeof useHomeHealthHere>;

/** How many devices need a look in each room, from what the card read. */
export function healthRooms(health: HomeHealthHere): ReadonlyMap<string, number> {
  return homeHealthRooms(health?.list?.rows ?? []);
}

/** Home Doctor opens independently of the device list, even if every device answers. */
export function HomeHealthCard(props: Parameters<typeof DeviceHealthCard>[0]) {
  return (
    <>
      <HomeDoctor o={props.o} />
      <DeviceHealthCard {...props} />
    </>
  );
}

/** Needs a look on Rooms. */
function DeviceHealthCard({
  counts,
  health,
  open,
  o,
}: {
  counts: HealthCounts | null | undefined;
  health: HomeHealthHere;
  open: (to: HomeTarget) => void;
  o: HomeViewOptions;
}) {
  const theme = useTheme();
  if (!health) return null;
  const view = homeHealthCardView(counts, health.list, o);
  if (!view) return null;
  const w = homeHealthWords(o.locale).card;
  return (
    <HomeCard>
      <HomeCardHead icon={CircleAlert} warn title={view.title} sub={view.sub} />
      {health.isError ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 10, alignItems: 'flex-start' }}>
          <Text size={13} color={theme.colors.mut}>
            {w.loadError}
          </Text>
          <HomeSmallButton label={w.retry} onPress={health.refetch} />
        </View>
      ) : (
        view.rows.map((r, i) => (
          <HomeRow
            key={r.device}
            first={i === 0}
            name={r.name}
            note={r.place}
            value={r.detail}
            warn
            label={r.spoken}
            onPress={() => open({ kind: 'device', device: r.device })}
          />
        ))
      )}
      {health.more ? (
        <View style={{ paddingHorizontal: 16, paddingVertical: 12, alignItems: 'flex-start' }}>
          <HomeSmallButton label={w.more} disabled={health.loadingMore} onPress={health.more} />
        </View>
      ) : null}
    </HomeCard>
  );
}

/** The line on a device's page while it needs a look. */
export function HealthLine({ health, o }: { health: DeviceHealth | null | undefined; o: HomeViewOptions }) {
  const theme = useTheme();
  const line = homeHealthLine(health, o);
  if (!line) return null;
  const Icon = line.state === 'not_responding' ? WifiOff : BatteryLow;
  return (
    <View
      accessible
      accessibilityLabel={[line.text, line.reason].filter(Boolean).join(' ')}
      style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}
    >
      <Icon size={16} color={theme.colors.warnText} strokeWidth={1.75} style={{ marginTop: 2 }} />
      <Text size={14} lh={1.5} color={theme.colors.ink2} style={{ flex: 1 }}>
        {line.text}
        {line.reason ? (
          <Text size={13} color={theme.colors.mut}>
            {` ${line.reason}`}
          </Text>
        ) : null}
      </Text>
    </View>
  );
}

/** The mark on a room's card: “1 device needs a look”. */
export function RoomHealthMark({ count, o }: { count: number | undefined; o: HomeViewOptions }) {
  const theme = useTheme();
  if (!count) return null;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
      <CircleAlert size={14} color={theme.colors.warnText} strokeWidth={1.75} />
      <Text size={13} color={theme.colors.warnText}>
        {homeHealthRoomLabel(count, o)}
      </Text>
    </View>
  );
}
