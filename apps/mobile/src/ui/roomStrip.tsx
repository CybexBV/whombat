/**
 * The Chat tab's rooms (Whombat members-channels.md MC-10…MC-12; app members-channels.md): one row under the title,
 * scrolling sideways when it is too long. Private (with its lock) first for the owner, then each channel as the desktop's
 * channel rows draw it — the `#` in mono, the name, a count pill (`btn` on `btnfg`, mono) when something is new — and
 * the owner's New channel at the end. The room that shows is on `sel`. Each chip is a 44dp target.
 */
import { ScrollView, View } from 'react-native';
import { type RoomEntry, roomLabel } from '../data/rooms';
import { useI18n, useMobileT } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Lock, Plus } from './icons';
import { Touchable } from './Touchable';

const SIDE = 16;

export function RoomStrip({
  rooms,
  shown,
  onPick,
}: {
  rooms: readonly RoomEntry[];
  /** The room that shows now. */
  shown: string | null;
  onPick: (room: RoomEntry) => void;
}) {
  const { t } = useMobileT();
  const { rawLocale } = useI18n();
  const theme = useTheme();
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      accessibilityRole="tablist"
      accessibilityLabel={t('rooms.label')}
      style={{ flexGrow: 0 }}
      contentContainerStyle={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingHorizontal: SIDE - 8,
      }}
    >
      {rooms.map((room) => {
        const on = room.key === shown;
        const isNew = room.kind === 'new';
        return (
          <Touchable
            key={room.key}
            onPress={() => onPick(room)}
            feedback={on ? 'none' : 'wash'}
            ringRadius={10}
            accessibilityRole={isNew ? 'button' : 'tab'}
            accessibilityState={isNew ? undefined : { selected: on }}
            accessibilityLabel={roomLabel(room, rawLocale)}
            style={{ minHeight: 44, justifyContent: 'center' }}
          >
            <View
              style={{
                minHeight: 32,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 6,
                paddingHorizontal: 10,
                borderRadius: 10,
                backgroundColor: on ? theme.colors.sel : 'transparent',
              }}
            >
              {room.kind === 'private' ? (
                <Lock size={14} color={theme.colors.mut} strokeWidth={1.9} />
              ) : room.kind === 'new' ? (
                <Plus size={15} color={theme.colors.mut} strokeWidth={1.9} />
              ) : (
                <Text size={14} mono weight={500} color={theme.colors.mut}>
                  #
                </Text>
              )}
              <Text
                size={14.5}
                weight={on || room.unread > 0 ? 600 : 400}
                color={isNew ? theme.colors.mut : theme.colors.ink}
                numberOfLines={1}
              >
                {room.kind === 'channel' ? room.channel.name : room.label}
              </Text>
              {room.unread > 0 || room.mentions > 0 ? (
                <View
                  importantForAccessibility="no-hide-descendants"
                  accessibilityElementsHidden
                  style={{
                    minWidth: 20,
                    paddingHorizontal: 6,
                    paddingVertical: 1,
                    borderRadius: 999,
                    alignItems: 'center',
                    backgroundColor: theme.colors.btn,
                  }}
                >
                  <Text size={11} mono weight={500} color={theme.colors.btnfg}>
                    {room.mentions > 0 ? `@${room.mentions}` : room.unread > 99 ? '99+' : String(room.unread)}
                  </Text>
                </View>
              ) : null}
            </View>
          </Touchable>
        );
      })}
    </ScrollView>
  );
}
