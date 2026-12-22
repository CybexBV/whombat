/** Gates, garage doors and locks as rows on the phone, on a room page and on a dashboard. */
import { homeAccessWords } from '@whombat/client/home-box-app';
import { type HomeDoor, useHomeDoors } from '@whombat/client/home-box-app/react';
import { View } from 'react-native';
import { useI18n } from '../../../i18n';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { Touchable } from '../../../ui/Touchable';
import {
  AccessActions,
  AccessConfirm,
  AccessMark,
  AccessNotes,
  useAccessPlace,
  useToneColor,
} from './accessParts';

export function AccessRows({
  devices,
  names = [],
  side = 0,
  onOpen,
}: {
  /** The ones to show, in this order; null: all of them. */
  devices: readonly string[] | null;
  /** What they are called, until Home has told how they stand. */
  names?: readonly { id: string; name: string }[];
  /** The card's own padding, where it brings none. */
  side?: number;
  onOpen: (device: string) => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeAccessWords(rawLocale);
  const doors = useHomeDoors(useAccessPlace(), { devices });
  const quiet = (text: string) => (
    <Text size={14} lh={1.5} color={theme.colors.mut} style={{ paddingVertical: 12 }}>
      {text}
    </Text>
  );
  return (
    <View style={{ paddingHorizontal: side }}>
      {doors.failed ? (
        <Touchable
          accessibilityLabel={`${doors.failed} ${w.act.again}`}
          onPress={doors.retry}
          feedback="wash"
        >
          {quiet(`${doors.failed} ${w.act.again}`)}
        </Touchable>
      ) : doors.loading ? (
        names.length ? (
          names.map((n) => <View key={n.id}>{quiet(`${n.name} · ${w.line.reading}`)}</View>)
        ) : (
          quiet(w.line.reading)
        )
      ) : doors.doors.length === 0 ? (
        quiet(w.none)
      ) : (
        doors.doors.map((door, i) => (
          <AccessRow
            key={door.view.device}
            door={door}
            first={i === 0}
            press={doors.press}
            onOpen={() => onOpen(door.view.device)}
          />
        ))
      )}
      <AccessConfirm confirm={doors.confirm} />
    </View>
  );
}

function AccessRow({
  door,
  first,
  press,
  onOpen,
}: {
  door: HomeDoor;
  first: boolean;
  press: ReturnType<typeof useHomeDoors>['press'];
  onOpen: () => void;
}) {
  const theme = useTheme();
  const color = useToneColor();
  const { view } = door;
  return (
    <View
      testID={`access-${view.device}`}
      style={{
        paddingVertical: 12,
        gap: 8,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
        <Touchable
          accessibilityLabel={view.spoken}
          onPress={onOpen}
          feedback="wash"
          ringRadius={10}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
            minHeight: 44,
            flexGrow: 1,
            flexShrink: 1,
            flexBasis: 170,
          }}
        >
          <AccessMark view={view} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text size={15.5} weight={600}>
              {view.name}
            </Text>
            <Text size={14} weight={600} color={color(view.tone) ?? theme.colors.ink}>
              {view.word}
            </Text>
            {view.line ? (
              <Text size={13} lh={1.4} color={color(view.line.tone) ?? theme.colors.mut}>
                {view.line.text}
              </Text>
            ) : null}
          </View>
        </Touchable>
        <AccessActions door={door} onPress={(action, held) => press(view.device, action, held)} />
      </View>
      <AccessNotes door={door} />
    </View>
  );
}
