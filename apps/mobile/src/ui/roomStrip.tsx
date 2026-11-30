/**
 * The Chat tab's rooms (Whombat members-channels.md; app members-channels.md): one row under the title,
 * scrolling sideways when it is too long. Private (with its lock) first for the owner, then each channel as the desktop's
 * channel rows draw it — the `#` in mono, the name, a small lock on a channel only the people picked see (for the owner
 * and admins, who pick them), a breathing dot while the assistant works there, a count pill (`btn` on `btnfg`, mono)
 * when something is new or `@n` when the viewer was mentioned — and New channel at the end for the owner and admins.
 * The room that shows is on `sel`. Each chip is a 44dp target.
 */
import { useEffect, useRef } from 'react';
import { Animated, Easing, ScrollView, View } from 'react-native';
import { type RoomEntry, roomLabel } from '../data/rooms';
import { useTheAgentHere } from '../data/useAgent';
import { useI18n, useMobileT } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { useReducedMotion } from './chat';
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
  const assistant = useTheAgentHere()?.name ?? '';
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
            accessibilityLabel={roomLabel(room, rawLocale, assistant)}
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
              {room.kind === 'channel' && room.locked ? (
                <Lock size={12} color={theme.colors.mut} strokeWidth={1.9} />
              ) : null}
              {room.working ? <WorkingDot /> : null}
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

const BREATH_MS = 1100;

/** The assistant works in this room: a small dot in the working colour, breathing unless motion is reduced. */
function WorkingDot() {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const breath = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (reduced) return;
    const step = (toValue: number) =>
      Animated.timing(breath, {
        toValue,
        duration: BREATH_MS,
        easing: Easing.inOut(Easing.quad),
        useNativeDriver: true,
      });
    const loop = Animated.loop(Animated.sequence([step(0.35), step(1)]));
    loop.start();
    return () => {
      loop.stop();
      breath.setValue(1);
    };
  }, [reduced, breath]);
  return (
    <Animated.View
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={{
        width: 7,
        height: 7,
        borderRadius: 3.5,
        backgroundColor: theme.status.working,
        opacity: reduced ? 1 : breath,
      }}
    />
  );
}
