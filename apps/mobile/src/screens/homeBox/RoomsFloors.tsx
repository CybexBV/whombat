/**
 * A floor on Home's Rooms on the phone: its heading folds and opens its rooms and says how many there are and how many
 * lights are on, with All off beside it; rooms without devices are one quiet line at the end for whoever may manage
 * them. What someone folds or opens is kept on this phone for this home.
 */
import {
  type HomeFloorFolds,
  type HomeFoldFloorView,
  homeFloorFoldsText,
  readHomeFloorFolds,
} from '@whombat/client/home-box-app';
import { type ReactNode, useState } from 'react';
import { View } from 'react-native';
import type { KeyValueStore } from '../../lib/kv';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { ChevronDown, ChevronUp } from '../../ui/icons';
import { Touchable } from '../../ui/Touchable';
import { homeKeptStore, useHomeKept } from './homeKept';

const NONE: HomeFloorFolds = new Map();

/** The floors this person folded or opened in this home, and how to change one. */
export function useFloorFolds(
  box: string,
  floors: readonly { id: string }[],
  store: KeyValueStore | null = homeKeptStore(),
) {
  const { kept, keep } = useHomeKept('home-floors', box, readHomeFloorFolds, store);
  const folds = kept ?? NONE;
  const set = (floor: string, open: boolean) => {
    const next = new Map(folds).set(floor, open);
    keep(next, homeFloorFoldsText(next, floors));
  };
  return { folds, set };
}

export function FloorSection({
  floor,
  onOpen,
  openRoom,
  end,
  children,
}: {
  floor: HomeFoldFloorView;
  onOpen: (open: boolean) => void;
  /** Opens one of its rooms without devices. */
  openRoom: (room: string) => void;
  /** Beside the heading: its All off. */
  end?: ReactNode;
  /** Its rooms as cards. */
  children: ReactNode;
}) {
  const theme = useTheme();
  const Chevron = floor.open ? ChevronUp : ChevronDown;
  const said = (
    <>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text
          size={19}
          weight={700}
          tracking={-0.01}
          lh={1.25}
          // The heading itself is the button while it folds.
          {...(floor.folds ? {} : { accessibilityRole: 'header' as const })}
        >
          {floor.name}
        </Text>
        {floor.count || floor.lights ? (
          <Text size={13.5} color={theme.colors.mut}>
            {floor.count}
            {floor.count && floor.lights ? ' · ' : null}
            {floor.lights ? (
              <Text size={13.5} weight={600} color={theme.colors.ink2}>
                {floor.lights}
              </Text>
            ) : null}
          </Text>
        ) : null}
      </View>
      {floor.folds ? <Chevron size={20} color={theme.colors.mut} strokeWidth={1.75} /> : null}
    </>
  );
  const row = {
    flexGrow: 1,
    flexShrink: 1,
    // Beside All off while both fit; larger text puts All off under it.
    flexBasis: 170,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 10,
    minHeight: 48,
    paddingHorizontal: 2,
  };
  return (
    <View style={{ gap: 10, marginTop: 4 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
        {floor.folds ? (
          <Touchable
            accessibilityRole="button"
            accessibilityLabel={[floor.name, floor.count, floor.lights].filter(Boolean).join(', ')}
            accessibilityState={{ expanded: floor.open }}
            feedback="wash"
            ringRadius={theme.radii.button}
            onPress={() => onOpen(!floor.open)}
            style={row}
          >
            {said}
          </Touchable>
        ) : (
          <View style={row}>{said}</View>
        )}
        {end}
      </View>
      {floor.open ? children : null}
      {floor.open && floor.empty ? <EmptyRooms empty={floor.empty} openRoom={openRoom} /> : null}
    </View>
  );
}

/** The rooms without devices: one quiet line that shows them, each opening its own page. */
function EmptyRooms({
  empty,
  openRoom,
}: {
  empty: NonNullable<HomeFoldFloorView['empty']>;
  openRoom: (room: string) => void;
}) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const Chevron = open ? ChevronUp : ChevronDown;
  return (
    <View style={{ gap: 6 }}>
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={empty.label}
        accessibilityState={{ expanded: open }}
        feedback="wash"
        ringRadius={theme.radii.button}
        onPress={() => setOpen(!open)}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          minHeight: 44,
          paddingHorizontal: 2,
        }}
      >
        <Text size={14} color={theme.colors.mut} style={{ flex: 1 }}>
          {empty.label}
        </Text>
        <Chevron size={20} color={theme.colors.mut} strokeWidth={1.75} />
      </Touchable>
      {open ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {empty.rooms.map((room) => (
            <Touchable
              key={room.id}
              accessibilityRole="button"
              accessibilityLabel={room.name}
              feedback="wash"
              ringRadius={theme.radii.button}
              onPress={() => openRoom(room.id)}
              style={{
                minHeight: 44,
                maxWidth: '100%',
                paddingHorizontal: 14,
                justifyContent: 'center',
                borderRadius: theme.radii.button,
                borderWidth: 1,
                borderColor: theme.colors.line2,
              }}
            >
              <Text size={14} numberOfLines={1}>
                {room.name}
              </Text>
            </Touchable>
          ))}
        </View>
      ) : null}
    </View>
  );
}
