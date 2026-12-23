/** Which room a new device goes to: shared by adding one and by teaching Home one. */
import { View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Touchable } from '../../ui/Touchable';

export type Room = { id: string; name: string };

/** A row of rooms to choose from, each 44 tall: none, or one. */
export function RoomChoice({
  rooms,
  room,
  onRoom,
  label,
  none,
  disabled = false,
}: {
  rooms: readonly Room[];
  room: string;
  onRoom: (room: string) => void;
  label: string;
  none: string;
  disabled?: boolean;
}) {
  const theme = useTheme();
  if (rooms.length === 0) return null;
  return (
    <View style={{ gap: 6 }}>
      <Text size={13} weight={500} color={theme.colors.ink2}>
        {label}
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {[{ id: '', name: none }, ...rooms].map((r) => {
          const chosen = r.id === room;
          return (
            <Touchable
              key={r.id}
              disabled={disabled}
              accessibilityLabel={r.name}
              accessibilityRole="radio"
              accessibilityState={{ checked: chosen, disabled }}
              feedback="wash"
              ringRadius={10}
              onPress={() => onRoom(r.id)}
              style={{
                minHeight: 44,
                justifyContent: 'center',
                paddingHorizontal: 12,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: chosen ? theme.colors.ink : theme.colors.line2,
                backgroundColor: chosen ? theme.colors.sf2 : theme.colors.sf,
              }}
            >
              <Text size={13.5} weight={chosen ? 600 : 400}>
                {r.name}
              </Text>
            </Touchable>
          );
        })}
      </View>
    </View>
  );
}
